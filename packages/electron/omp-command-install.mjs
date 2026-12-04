import path from 'node:path';
import os from 'node:os';
import { withoutInjectedEnv } from 'ohpichamber/server/lib/injected-env.js';
import { materializeOmpRuntimeCopy } from './agent-runtime.mjs';

/**
 * @typedef {import('./agent-runtime.mjs').AgentRuntimeResolution} OmpAgentRuntime
 */

const trimVersion = (value) => {
  if (value === undefined || value === null) return '';
  const text = String(value).trim();
  return text.length > 0 ? text : '';
};

export const ompRuntimeVersion = (agentRuntime) => {
  const direct = trimVersion(agentRuntime?.cli?.version ?? agentRuntime?.ompVersion);
  if (direct) return direct;
  const packages = Array.isArray(agentRuntime?.manifest?.packages) ? agentRuntime.manifest.packages : [];
  const found = packages.find((item) => item?.name === '@oh-my-pi/pi-coding-agent')?.version;
  return trimVersion(found) || 'unknown';
};

export const ompRuntimeId = (agentRuntime) => {
  const direct = trimVersion(agentRuntime?.cli?.id);
  if (direct) return direct;
  const version = ompRuntimeVersion(agentRuntime);
  const bunVersion = trimVersion(agentRuntime?.bunVersion) || 'unknown';
  return `omp-${version}-bun${bunVersion}`;
};

const resolveCliEntry = (agentRuntime) => {
  const entrypoint = trimVersion(agentRuntime?.cli?.entrypoint);
  if (entrypoint) return entrypoint;
  return path.join(agentRuntime.root, 'cli', 'dist', 'cli.js');
};

/**
 * @param {object} options
 * @param {OmpAgentRuntime} options.agentRuntime
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.homeDir]
 * @param {NodeJS.Platform} [options.platform]
 * @param {string} [options.appUpdateMessage]
 */
export const buildOmpCommandContext = ({
  agentRuntime,
  env = process.env,
  homeDir = os.homedir(),
  platform = process.platform,
  appUpdateMessage,
}) => {
  /** @type {{ platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homeDir: string, runtime: { bunPath: string, cliEntry: string, version: string, id: string }, appUpdateMessage?: string }} */
  const context = {
    platform,
    env: withoutInjectedEnv(env),
    homeDir,
    runtime: {
      bunPath: agentRuntime.bunPath,
      cliEntry: resolveCliEntry(agentRuntime),
      version: ompRuntimeVersion(agentRuntime),
      id: ompRuntimeId(agentRuntime),
    },
  };
  if (appUpdateMessage) {
    context.appUpdateMessage = String(appUpdateMessage);
  }
  return context;
};

const DESKTOP_UPDATE_MESSAGE = 'This omp is provided by the OhPiChamber desktop app. Update the app to update OMP.';

const resolveVersionsRootFor = (env, homeDir) => {
  const override = env.OHPICHAMBER_DATA_DIR;
  const dataDir = override && String(override).trim()
    ? path.resolve(String(override).trim())
    : path.join(homeDir, '.config', 'ohpichamber');
  return path.join(dataDir, 'omp-runtime', 'versions');
};

/**
 * @param {object} [options]
 * @param {() => OmpAgentRuntime | null | undefined} [options.getAgentRuntime]
 * @param {{ info: (...args: unknown[]) => void, warn: (...args: unknown[]) => void }} [options.log]
 */
export const startOmpCommandInstall = ({ getAgentRuntime, log } = {}) => {
  const logger = log ?? console;
  const run = async () => {
    const agentRuntime = getAgentRuntime?.();
    if (!agentRuntime?.bunPath || !agentRuntime?.root) return;
    const env = withoutInjectedEnv(process.env);
    const homeDir = os.homedir();
    const { ensureOmpCommand } = await import('ohpichamber/server/lib/omp-command/index.js');
    if (agentRuntime.cli) {
      await materializeOmpRuntimeCopy(agentRuntime, resolveVersionsRootFor(env, homeDir));
    }
    const outcome = await ensureOmpCommand(buildOmpCommandContext({
      agentRuntime,
      env,
      homeDir,
      appUpdateMessage: DESKTOP_UPDATE_MESSAGE,
    }));
    if (outcome?.state === 'installed') {
      logger.info(`[electron] omp command available at ${outcome.launcherPath}`);
    } else if (outcome?.state === 'path-missing' && outcome.pathHint) {
      logger.info(`[electron] omp command installed at ${outcome.launcherPath}; ${outcome.pathHint}`);
    }
  };
  return run().catch((error) => {
    logger.warn('[electron] omp command install failed:', error?.message || error);
  });
};
