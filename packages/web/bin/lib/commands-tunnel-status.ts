import { isString } from '../../server/lib/shared/object-guards.js';
import type { TunnelCommandOptions } from './commands-tunnel.js';
import { requestJson } from './cli-http.js';
import { discoverRunningInstances, resolveTunnelProviders } from './cli-lifecycle.js';
import { formatModeRequirements, type TunnelModeRequirements } from './commands-tunnel-output.js';
import {
  intro as clackIntro,
  outro as clackOutro,
  log as clackLog,
  isJsonMode,
  isQuietMode,
  printJson,
  logStatus,
  formatProviderWithIcon as clackFormatProviderWithIcon,
} from '../cli-output.js';

interface TunnelStatusLineBody {
  active?: unknown;
  provider?: string;
  mode?: string;
  url?: string;
}

interface TunnelStatusLine {
  status: 'success' | 'neutral';
  line: string;
  detail: string;
}

type TunnelProviderList = Awaited<ReturnType<typeof resolveTunnelProviders>>['providers'];

async function resolveTunnelReadEntries(options: TunnelCommandOptions) {
  const running = await discoverRunningInstances();

  if (options.explicitPort) {
    const found = running.find((entry) => entry.port === options.port);
    if (!found) {
      throw new Error(`No running OhPiChamber instance found on port ${options.port}.`);
    }
    return [found];
  }

  if (running.length === 0) {
    throw new Error('No running OhPiChamber instance found. Start one with `ohpichamber serve`.');
  }

  return running;
}

function formatTunnelStatusLine(statusBody: TunnelStatusLineBody | null | undefined, port: number): TunnelStatusLine {
  const active = Boolean(statusBody?.active);
  const provider = statusBody?.provider || 'unknown';
  const mode = statusBody?.mode || 'unknown';
  const url = statusBody?.url || 'n/a';
  return {
    status: active ? 'success' : 'neutral',
    line: `port ${port} ${active ? 'active' : 'inactive'} (${clackFormatProviderWithIcon(provider)}/${mode})`,
    detail: url,
  };
}

function annotateTunnelProvidersForOutput(providers: TunnelProviderList) {
  return providers.map((provider) => {
    const modes: readonly TunnelModeRequirements[] = Array.isArray(provider?.modes) ? provider.modes : [];
    return {
      ...provider,
      modes: modes.map((mode) => ({
        ...mode,
        displayRequires: formatModeRequirements(mode),
      })),
    };
  });
}

export async function listTunnelProviders(options: TunnelCommandOptions) {
  const result = await resolveTunnelProviders(options, {
    readPorts: async () => (await discoverRunningInstances()).map((entry) => entry.port),
  });
  if (isJsonMode(options)) {
    printJson({ providers: annotateTunnelProvidersForOutput(result.providers), source: result.source });
    return;
  }
  if (isQuietMode(options)) {
    for (const provider of result.providers) {
      const modes = Array.isArray(provider?.modes) ? provider.modes : [];
      const providerId = provider?.provider || 'unknown';
      process.stdout.write(`provider ${providerId} modes ${modes.length}\n`);
      for (const mode of modes) {
        const requires = formatModeRequirements(mode).replace(/,\s+/g, ',');
        process.stdout.write(`mode ${mode?.key || 'unknown'} requires ${requires}\n`);
      }
    }
    return;
  }
  clackIntro('Tunnel Providers');
  for (const provider of result.providers) {
    const modes = Array.isArray(provider?.modes) ? provider.modes : [];
    clackLog.success(`${clackFormatProviderWithIcon(provider.provider)} — ${modes.length} mode(s)`);
    for (const mode of modes) {
      const label = mode.label || mode.key;
      const requires = formatModeRequirements(mode);
      clackLog.step(`${mode.key} — ${label}\n  requires: ${requires}`);
    }
  }
  clackOutro(`${result.providers.length} provider(s)`);
}

export async function checkTunnelReadiness(options: TunnelCommandOptions) {
  const entries = await resolveTunnelReadEntries(options);
  const provider = isString(options.provider) && options.provider.trim().length > 0
    ? options.provider.trim().toLowerCase()
    : 'cloudflare';

  const results = [];
  for (const entry of entries) {
    try {
      const { response, body } = await requestJson(entry.port, `/api/ohpichamber/tunnel/check?provider=${encodeURIComponent(provider)}`);
      if (!response.ok) {
        results.push({ port: entry.port, error: body?.detail || `check ${response.status}` });
        continue;
      }
      results.push({ port: entry.port, result: body });
    } catch (error) {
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
      const providerId = result.result?.provider || provider;
      if (result.result?.available) {
        process.stdout.write(`port ${result.port} ready ${providerId} ${result.result?.version || 'unknown'}\n`);
      } else {
        process.stdout.write(`port ${result.port} not-ready ${providerId} ${result.result?.message || 'not ready'}\n`);
      }
    }
    return;
  }

  clackIntro('Tunnel Ready');
  for (const result of results) {
    if (result.error) {
      logStatus('error', `port ${result.port} failed`, result.error);
      continue;
    }

    logStatus(
      result.result?.available ? 'success' : 'warning',
      `port ${result.port} provider ${clackFormatProviderWithIcon(result.result?.provider || provider)}`,
      result.result?.available
        ? `ready (${result.result?.version || 'unknown version'})`
        : (result.result?.message || 'not ready'),
    );
  }
  clackOutro(`${results.length} instance(s)`);
}

export async function showTunnelStatus(options: TunnelCommandOptions) {
  const entries = await resolveTunnelReadEntries(options);

  const results = [];
  for (const entry of entries) {
    try {
      const { response, body } = await requestJson(entry.port, '/api/ohpichamber/tunnel/status');
      if (!response.ok) {
        results.push({ port: entry.port, error: body?.detail || `status ${response.status}` });
        continue;
      }
      results.push({ port: entry.port, status: body });
    } catch (error) {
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
      const active = Boolean(result.status?.active);
      const provider = result.status?.provider || 'unknown';
      const mode = result.status?.mode || 'unknown';
      const url = result.status?.url || 'n/a';
      process.stdout.write(`port ${result.port} ${active ? 'active' : 'inactive'} ${provider}/${mode} ${url}\n`);
    }
    return;
  }

  clackIntro('Tunnel Status');
  for (const result of results) {
    if (result.error) {
      logStatus('error', `port ${result.port} failed`, result.error);
      continue;
    }
    const sl = formatTunnelStatusLine(result.status, result.port);
    logStatus(sl.status, sl.line, sl.detail);
  }
  clackOutro(`${results.length} instance(s)`);
}
