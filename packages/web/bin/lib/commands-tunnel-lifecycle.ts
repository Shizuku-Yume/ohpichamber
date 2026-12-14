import { isString } from '../../server/lib/shared/object-guards.js';
import type { TunnelCommandDependencies, TunnelCommandOptions } from './commands-tunnel.js';
import { requestJson } from './cli-http.js';
import type { LifecycleInstance } from './cli-lifecycle.js';
import { buildTunnelProfileAddCommand, buildTunnelStartReplayCommand } from './cli-tunnel-utils.js';
import { resolveTunnelStartConfig } from './commands-tunnel-config.js';
import { prepareTunnelInstance, resolveTargetInstance } from './commands-tunnel-instances.js';
import {
  displayTunnelQrCode,
  isPromptCancelled,
  shouldDisplayTunnelQr,
  tunnelStartError,
} from './commands-tunnel-output.js';
import {
  intro as clackIntro,
  outro as clackOutro,
  confirm as clackConfirm,
  cancel as clackCancel,
  isJsonMode,
  isQuietMode,
  shouldRenderHumanOutput,
  canPrompt,
  createSpinner,
  printJson,
  logStatus,
  formatProviderWithIcon as clackFormatProviderWithIcon,
} from '../cli-output.js';

interface TunnelStartPayload {
  provider: string;
  mode: string;
  connectTtlMs?: number;
  sessionTtlMs?: number;
  configPath?: string | null;
  token?: string;
  hostname?: string;
  httpsPort?: number | undefined;
  managedRemoteTunnelPresetId?: string;
  managedRemoteTunnelPresetName?: string;
}

export async function startTunnel(options: TunnelCommandOptions, deps: TunnelCommandDependencies) {
  const { boldText, setCancelCleanup, ensureTunnelProfilesMigrated } = deps;
  const config = await resolveTunnelStartConfig(options, ensureTunnelProfilesMigrated);
  if (!config) return;
  const { provider, mode, hostname, token, selectedProfile, connectTtlMs, sessionTtlMs } = config;

  if (options.dryRun) {
    const dryRunResult = {
      ok: true,
      dryRun: true,
      provider,
      mode,
      hostname: hostname || null,
      hasToken: isString(token) && token.trim().length > 0,
      profile: selectedProfile ? selectedProfile.name : null,
      configPath: options.configPath || null,
      connectTtlMs: connectTtlMs ?? null,
      sessionTtlMs: sessionTtlMs ?? null,
      httpsPort: options.httpsPort ?? null,
    };
    if (isJsonMode(options)) {
      printJson(dryRunResult);
    } else if (!isQuietMode(options)) {
      clackIntro('Tunnel Start (dry-run)');
      logStatus('info', `Would start ${clackFormatProviderWithIcon(provider)}/${mode}`, hostname || '(ephemeral URL)');
      clackOutro('dry-run complete (no changes applied)');
    }
    return;
  }

  const target = await prepareTunnelInstance(options, deps);
  if (!target) return;
  const { instance, generatedUiPassword } = target;

  if (selectedProfile && mode === 'managed-remote') {
    const tokenSyncPayload = {
      presetId: selectedProfile.id,
      presetName: selectedProfile.name,
      managedRemoteTunnelHostname: hostname,
      managedRemoteTunnelToken: token,
    };
    const { response: presetResponse, body: presetBody } = await requestJson(instance.port, '/api/ohpichamber/tunnel/managed-remote-token', {
      method: 'PUT',
      body: JSON.stringify(tokenSyncPayload),
    });
    if (!presetResponse.ok || !presetBody?.ok) {
      throw new Error(presetBody?.detail || `Failed to sync tunnel profile token (${presetResponse.status})`);
    }
  }

  const payload: TunnelStartPayload = { provider, mode };
  if (connectTtlMs !== undefined) payload.connectTtlMs = connectTtlMs;
  if (sessionTtlMs !== undefined) payload.sessionTtlMs = sessionTtlMs;
  if (options.configPath === null) payload.configPath = null;
  if (isString(options.configPath)) payload.configPath = options.configPath;
  if (isString(token)) payload.token = token;
  if (isString(hostname)) payload.hostname = hostname;
  payload.httpsPort = options.httpsPort;
  if (selectedProfile) {
    payload.managedRemoteTunnelPresetId = selectedProfile.id;
    payload.managedRemoteTunnelPresetName = selectedProfile.name;
  }

  const spin = createSpinner(options);
  spin?.start(`Starting ${clackFormatProviderWithIcon(provider)}/${mode} tunnel...`);

  let response;
  let body;
  try {
    ({ response, body } = await requestJson(instance.port, '/api/ohpichamber/tunnel/start', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 60000,
    }));
  } catch (error) {
    if (error instanceof Error && /\/api\/ohpichamber\/tunnel\/start/.test(error.message) && /timed out/.test(error.message)) {
      spin?.error('Tunnel start timed out');
      throw new Error(
        `Tunnel start timed out after 60s. cloudflared may still be starting; check with \`ohpichamber tunnel status --port ${instance.port}\`. Run \`ohpichamber logs -p ${instance.port}\` for details.`
      );
    }
    spin?.error('Tunnel start failed');
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message} Run \`ohpichamber logs -p ${instance.port}\` for details.`);
  }

  if (!response.ok || !body?.ok) {
    spin?.error('Tunnel start failed');
    throw tunnelStartError(instance.port, response.status, body?.detail, body?.details?.reason);
  }

  spin?.clear();

  const replayCommand = buildTunnelStartReplayCommand({
    port: instance.port,
    provider,
    mode,
    profileName: selectedProfile?.name,
    configPath: options.configPath,
    hostname,
    httpsPort: options.httpsPort,
    connectTtlMs,
    sessionTtlMs,
    qr: options.qr === true,
    noQr: options.noQr === true,
    includeTokenPlaceholder: !selectedProfile && mode === 'managed-remote' && isString(token) && token.trim().length > 0,
    tokenViaStdin: options.tokenStdin === true,
    tokenFileProvided: isString(options.tokenFile) && options.tokenFile.trim().length > 0,
  });

  if (isJsonMode(options)) {
    const startOutput = { port: instance.port, replayCommand, ...body };
    if (generatedUiPassword) startOutput.password = generatedUiPassword;
    printJson(startOutput);
  } else if (isQuietMode(options)) {
    const quietUrl = body.connectUrl || body.url || 'n/a';
    process.stdout.write(`port ${instance.port} ${quietUrl}${generatedUiPassword ? ` pass:${generatedUiPassword}` : ''}\n`);
  } else {
    console.log('');
    clackIntro(boldText('Tunnel Started'));
    logStatus('success', `port ${instance.port} ${clackFormatProviderWithIcon(body.provider)}/${body.mode}`);
    logStatus('success', body.connectUrl || body.url || 'n/a');
    if (generatedUiPassword) {
      logStatus('success', 'UI password', generatedUiPassword);
      logStatus('warning', 'save this password', 'it is not shown again');
    }
    if (body.replacedTunnel) {
      const revokedBootstrapCount = Number.isFinite(body.revokedBootstrapCount) ? body.revokedBootstrapCount : 0;
      const invalidatedSessionCount = Number.isFinite(body.invalidatedSessionCount) ? body.invalidatedSessionCount : 0;
      const previousMode = isString(body?.replaced?.mode) ? body.replaced.mode : 'unknown';
      logStatus(
        'warning',
        `replaced previous ${previousMode} tunnel`,
        `revoked ${revokedBootstrapCount}, invalidated ${invalidatedSessionCount}`,
      );
    }
    clackOutro('');

    const optionalTips = [
      { line: 'Check status', detail: 'ohpichamber tunnel status' },
      { line: 'Stop tunnel', detail: 'ohpichamber tunnel stop' },
      { line: 'If needed, repeat with same settings', detail: replayCommand },
    ];

    if (!selectedProfile && mode === 'managed-remote' && isString(hostname) && hostname.trim().length > 0) {
      const profileSaveCommand = buildTunnelProfileAddCommand({ provider, hostname });
      optionalTips.push({ line: 'Optional: save reusable profile (stores hostname + token locally)', detail: profileSaveCommand });
      optionalTips.push({ line: 'Start from saved profile', detail: 'ohpichamber tunnel start --profile <name>' });
    }

    console.log('');
    clackIntro('Optional Tips');
    for (const tip of optionalTips) {
      logStatus('info', tip.line, tip.detail);
    }
    clackOutro('');
  }

  setCancelCleanup(null);

  if (shouldDisplayTunnelQr(options)) {
    const url = body.connectUrl || body.url;
    if (isString(url) && url.length > 0) {
      await displayTunnelQrCode(url);
    }
  }
}

export async function stopTunnel(
  options: TunnelCommandOptions,
  serveCommand: TunnelCommandDependencies['serveCommand'],
) {
  let entries: LifecycleInstance[];
  if (options.all) {
    const resolvedEntries = await resolveTargetInstance({ options, serveCommand, allowAutoStart: false, requireAll: true });
    entries = Array.isArray(resolvedEntries) ? resolvedEntries : [resolvedEntries];
    if (entries.length > 1 && !options.force && canPrompt(options)) {
      const shouldStop = await clackConfirm({
        message: `Stop tunnels on all ${entries.length} instances?`,
      });
      if (isPromptCancelled(shouldStop) || !shouldStop) {
        clackCancel('Tunnel stop cancelled.');
        return;
      }
    }
  } else {
    entries = [await resolveTargetInstance({ options, serveCommand, allowAutoStart: false })];
  }

  const results = [];
  for (const entry of entries) {
    const tunnelStopSpin = shouldRenderHumanOutput(options) ? createSpinner(options) : null;
    tunnelStopSpin?.start(`Stopping tunnel on port ${entry.port}...`);
    try {
      const { response, body } = await requestJson(entry.port, '/api/ohpichamber/tunnel/stop', {
        method: 'POST',
      });
      if (!response.ok) {
        tunnelStopSpin?.error(`Failed to stop tunnel on port ${entry.port}`);
        results.push({ port: entry.port, error: body?.detail || `stop ${response.status}` });
        continue;
      }
      tunnelStopSpin?.stop(`Stopped tunnel on port ${entry.port}`);
      results.push({ port: entry.port, result: body });
    } catch (error) {
      tunnelStopSpin?.error(`Failed to stop tunnel on port ${entry.port}`);
      results.push({ port: entry.port, error: error instanceof Error ? error.message : String(error) });
    }
  }

  if (isJsonMode(options)) {
    printJson({ instances: results });
    return;
  }

  if (isQuietMode(options)) {
    for (const result of results) {
      if (result.error) {
        process.stderr.write(`port ${result.port} failed: ${result.error}\n`);
        continue;
      }
      process.stdout.write(`port ${result.port} stopped\n`);
    }
    return;
  }

  clackIntro('Tunnel Stop');
  for (const result of results) {
    if (result.error) {
      logStatus('error', `port ${result.port} failed`, result.error);
      continue;
    }
    logStatus('success', `port ${result.port} stopped`, `revoked ${result.result?.revokedBootstrapCount || 0}, invalidated ${result.result?.invalidatedSessionCount || 0}`);
  }
  clackOutro(`${results.length} instance(s)`);
}
