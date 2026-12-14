import type { TunnelCommandDependencies, TunnelCommandOptions } from './commands-tunnel.js';
import { EXIT_CODE, TunnelCliError } from './cli-errors.js';
import { fetchSystemInfoFromPort, waitForServerHealth } from './cli-http.js';
import {
  discoverRunningInstances,
  getLatestInstance,
  inspectTunnelAttachability,
  isDesktopRuntimeForPort,
  type LifecycleInstance,
} from './cli-lifecycle.js';
import { buildLocalUrl, generateUiPassword, hasUiPasswordConfigured, isUnsafeBrowserPort } from './cli-network.js';
import type { ServeOptions } from './commands-serve.js';
import { isPromptCancelled } from './commands-tunnel-output.js';
import {
  select as clackSelect,
  cancel as clackCancel,
  shouldRenderHumanOutput,
  canPrompt,
  createProgress,
  logStatus,
} from '../cli-output.js';

type TargetServeCommand = (options: ServeOptions) => ReturnType<TunnelCommandDependencies['serveCommand']>;
type TargetInstance = LifecycleInstance & { autoStarted?: true };

interface TargetInstanceRequest {
  options: TunnelCommandOptions;
  serveCommand: TargetServeCommand;
  allowAutoStart: boolean;
  requireAll?: boolean;
  rejectDesktopRuntime?: boolean;
}

export function resolveTargetInstance(request: TargetInstanceRequest & { requireAll: true }): Promise<TargetInstance | LifecycleInstance[]>;
export function resolveTargetInstance(request: TargetInstanceRequest & { requireAll?: false }): Promise<TargetInstance>;
export async function resolveTargetInstance({
  options,
  serveCommand,
  allowAutoStart,
  requireAll = false,
  rejectDesktopRuntime = false,
}: TargetInstanceRequest): Promise<TargetInstance | LifecycleInstance[]> {
  let running = await discoverRunningInstances();

  if (options.all && requireAll) {
    if (running.length === 0) {
      throw new Error('No running OhPiChamber instance found. Start one with `ohpichamber serve`.');
    }
    return running;
  }

  if (options.explicitPort) {
    const found = running.find((entry) => entry.port === options.port);
    if (found) {
      if (rejectDesktopRuntime) {
        const attachability = await inspectTunnelAttachability(found.port, { requireHealthy: true });
        if (!attachability.attachable) {
          if (attachability.reason === 'desktop') {
            throw new Error(
              `Port ${options.port} is used by OhPiChamber Desktop app. Tunnel attach requires a CLI instance from \`ohpichamber serve\`.`
            );
          }
          throw new Error(
            `Port ${options.port} is not an attachable OhPiChamber tunnel instance. Ensure it is healthy and running OhPiChamber CLI runtime.`
          );
        }
      }
      return found;
    }

    if (rejectDesktopRuntime) {
      const systemInfo = await fetchSystemInfoFromPort(options.port, globalThis.fetch, options.host);
      if (isDesktopRuntimeForPort(systemInfo, options.port)) {
        throw new Error(
          `Port ${options.port} is used by OhPiChamber Desktop app. Tunnel attach requires a CLI instance from \`ohpichamber serve\`.`
        );
      }
    }

    if (allowAutoStart) {
      await serveCommand({
        port: options.port,
        explicitPort: true,
        host: options.host,
        uiPassword: options.uiPassword,
        apiOnly: options.apiOnly,
        suppressUnsafePortWarning: true,
        suppressUiPasswordWarning: true,
        suppressStartupSummary: true,
      });
      running = await discoverRunningInstances();
      const started = running.find((entry) => entry.port === options.port);
      if (started) return { ...started, autoStarted: true };
    }
    throw new Error(`No running OhPiChamber instance found on port ${options.port}.`);
  }

  if (rejectDesktopRuntime) {
    const attachableEntries: LifecycleInstance[] = [];
    let sawDesktop = false;
    for (const entry of running) {
      const attachability = await inspectTunnelAttachability(entry.port, { requireHealthy: true });
      if (attachability.reason === 'desktop') {
        sawDesktop = true;
      }
      if (attachability.attachable) {
        attachableEntries.push(entry);
      }
    }

    if (attachableEntries.length === 1 && attachableEntries[0]) {
      return attachableEntries[0];
    }

    if (attachableEntries.length > 1) {
      const ports = attachableEntries.map((entry) => entry.port).join(', ');
      throw new Error(`Multiple attachable OhPiChamber instances found: ${ports}. Use --port <port> or --all.`);
    }

    if (allowAutoStart) {
      const startedPort = await serveCommand({
        ...options,
        explicitPort: false,
        suppressUnsafePortWarning: true,
        suppressUiPasswordWarning: true,
        suppressStartupSummary: true,
      });
      running = await discoverRunningInstances();
      const started = running.find((entry) => entry.port === startedPort) || getLatestInstance(running);
      if (started) return { ...started, autoStarted: true };
    }

    if (sawDesktop) {
      throw new Error('Only OhPiChamber Desktop instance(s) detected. Tunnel attach requires a CLI instance from `ohpichamber serve`.');
    }

    throw new Error('No attachable OhPiChamber instance found. Start one with `ohpichamber serve`.');
  }

  if (running.length === 1 && running[0]) {
    return running[0];
  }

  if (running.length === 0) {
    if (allowAutoStart) {
      const startedPort = await serveCommand({
        ...options,
        explicitPort: false,
        suppressUnsafePortWarning: true,
        suppressUiPasswordWarning: true,
      });
      running = await discoverRunningInstances();
      const started = running.find((entry) => entry.port === startedPort) || getLatestInstance(running);
      if (started) return { ...started, autoStarted: true };
    }
    throw new Error('No running OhPiChamber instance found. Start one with `ohpichamber serve`.');
  }

  const ports = running.map((entry) => entry.port).join(', ');
  throw new Error(`Multiple OhPiChamber instances found: ${ports}. Use --port <port> or --all.`);
}

export async function prepareTunnelInstance(
  options: TunnelCommandOptions,
  { serveCommand, stopCommand, setCancelCleanup }: Pick<TunnelCommandDependencies, 'serveCommand' | 'stopCommand' | 'setCancelCleanup'>,
): Promise<{ instance: TargetInstance; generatedUiPassword: string | null } | undefined> {
  if (!options.explicitPort && canPrompt(options)) {
    const runningInstances = await discoverRunningInstances();
    if (runningInstances.length > 1) {
      const safeInstances = runningInstances.filter((entry) => !isUnsafeBrowserPort(entry.port));
      if (safeInstances.length === 0) {
        throw new TunnelCliError(
          'All discovered OhPiChamber instance ports are browser-unsafe. Start or target a safe port (3000, 5173, 8080, or high ephemeral).',
          EXIT_CODE.USAGE_ERROR,
        );
      }

      const attachabilityResults = await Promise.all(
        safeInstances.map(async (entry) => ({
          entry,
          attachability: await inspectTunnelAttachability(entry.port, { requireHealthy: true }),
        }))
      );
      const attachableSafeInstances = attachabilityResults
        .filter((item) => item.attachability.attachable)
        .map((item) => item.entry);

      if (attachableSafeInstances.length === 0) {
        throw new TunnelCliError(
          'No attachable OhPiChamber CLI instances found on safe ports. Start one with `ohpichamber serve --port 3000`.',
          EXIT_CODE.USAGE_ERROR,
        );
      }

      const selectedPort = await clackSelect({
        message: 'Select OhPiChamber instance port',
        options: attachableSafeInstances.map((entry) => ({
          value: entry.port,
          label: `port ${entry.port}`,
        })),
      });
      if (isPromptCancelled(selectedPort)) {
        clackCancel('Tunnel start cancelled.');
        return;
      }
      options.port = Number(selectedPort);
      options.explicitPort = true;
    }
  }

  let generatedUiPassword: string | null = null;
  const serveProtected = (serveOptions: ServeOptions) => {
    if (hasUiPasswordConfigured(serveOptions.uiPassword)) return serveCommand(serveOptions);
    generatedUiPassword = generateUiPassword();
    options.uiPassword = generatedUiPassword;
    return serveCommand({ ...serveOptions, uiPassword: generatedUiPassword });
  };
  const instance = await resolveTargetInstance({ options, serveCommand: serveProtected, allowAutoStart: true, rejectDesktopRuntime: true });
  if (instance?.autoStarted && shouldRenderHumanOutput(options)) {
    logStatus(
      'info',
      `Using auto-started instance on port ${instance.port}`,
      `logs: ohpichamber logs -p ${instance.port}`,
    );
  }

  if (instance?.autoStarted) {
    setCancelCleanup(async () => {
      await stopCommand({ explicitPort: true, port: instance.port }).catch(() => undefined);
    });
  }

  if (instance?.autoStarted) {
    const healthProgress = await createProgress(options, { max: 60 });
    healthProgress?.start(`Waiting for OhPiChamber on port ${instance.port} to become healthy (up to 60s)...`);
    let progressedSeconds = 0;
    const healthy = await waitForServerHealth(instance.port, {
      timeoutMs: 60000,
      intervalMs: 250,
      onTick({ elapsedMs, complete }) {
        if (!healthProgress) return;
        const elapsedSeconds = Math.min(60, Math.floor(elapsedMs / 1000));
        const delta = elapsedSeconds - progressedSeconds;
        if (delta > 0) {
          healthProgress.advance(delta);
          progressedSeconds = elapsedSeconds;
          healthProgress.message(`Waiting for OhPiChamber health (${progressedSeconds}s / 60s)...`);
        }
        if (complete && progressedSeconds < 60) {
          const remaining = 60 - progressedSeconds;
          if (remaining > 0) {
            healthProgress.advance(remaining);
            progressedSeconds = 60;
          }
        }
      },
    });
    if (!healthy) {
      healthProgress?.stop('OhPiChamber is still starting');
      throw new Error(
        `OhPiChamber on port ${instance.port} is still starting after 60s. Startup time can vary by machine performance. ` +
        `Wait another minute, then check health with \`curl -fsS ${buildLocalUrl(instance.port, '/health')}\`. ` +
        `If health is OK, retry tunnel start with \`ohpichamber tunnel start --port ${instance.port}\`. ` +
        `For diagnostics run \`ohpichamber logs -p ${instance.port}\`.`
      );
    }
    healthProgress?.stop(`Instance ${instance.port} is healthy`);
  }
  return { instance, generatedUiPassword };
}
