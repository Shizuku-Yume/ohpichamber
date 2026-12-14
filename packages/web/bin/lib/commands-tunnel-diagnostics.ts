import type { TunnelCommandDependencies, TunnelCommandOptions } from './commands-tunnel.js';
import { isRecord, isString } from '../../server/lib/shared/object-guards.js';
import type { JsonValue } from '../../server/lib/shared/json-values.js';
import type { resolveDoctorPortStatuses } from './cli-lifecycle.js';
import type { TunnelProfile } from './cli-tunnel-profiles.js';
import type { TunnelDoctorResponse } from './commands-tunnel-doctor.js';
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

type TunnelDoctorCheck = {
  id?: JsonValue | undefined;
  status?: JsonValue | undefined;
  label?: JsonValue | undefined;
  detail?: JsonValue | undefined;
};

type TunnelDoctorMode = TunnelDoctorResponse['modes'][number];

interface Diagnostics {
  boldText: TunnelCommandDependencies['boldText'];
  portStatuses: Awaited<ReturnType<typeof resolveDoctorPortStatuses>>['statuses'];
  providerOption: string;
  doctorProfile: TunnelProfile | null | undefined;
  doctorResult: TunnelDoctorResponse | null;
  doctorError: string | null | undefined;
}

interface TroubleshootingHint {
  key: string;
  code: string;
  lines: string[];
}

function isDoctorCheck(value: JsonValue | undefined): value is TunnelDoctorCheck {
  return isRecord(value);
}

function isDoctorModeReady(modeEntry: TunnelDoctorMode) {
  return modeEntry.ready === true || (isRecord(modeEntry.summary) && modeEntry.summary.ready === true);
}

function listDoctorModeBlockers(modeEntry: TunnelDoctorMode) {
  return Array.isArray(modeEntry.blockers)
    ? modeEntry.blockers
    : (Array.isArray(modeEntry.checks)
      ? modeEntry.checks
        .filter((c): c is TunnelDoctorCheck => isDoctorCheck(c) && c.status === 'fail' && c.id !== 'startup_readiness')
        .map((c) => c.detail || c.label || c.id)
      : []);
}

function assertDoctorCheckPresent(value: JsonValue | undefined) {
  if (value === null || value === undefined) {
    if ('Bun' in globalThis) {
      throw new TypeError(`${value} is not an object (evaluating 'check.status')`);
    }
    throw new TypeError(`Cannot read properties of ${value} (reading 'status')`);
  }
}

export function printTunnelDiagnostics(
  options: TunnelCommandOptions,
  { boldText, portStatuses, providerOption, doctorProfile, doctorResult, doctorError }: Diagnostics,
) {
  if (isJsonMode(options)) {
    const cliPorts = portStatuses
      .filter((s) => s.available)
      .map((s) => ({ port: s.port, type: 'cli', available: true }));
    const desktopPorts = portStatuses
      .filter((s) => !s.available)
      .map((s) => ({ port: s.port, type: 'desktop', available: false }));
    printJson({
      ports: [...cliPorts, ...desktopPorts],
      provider: doctorResult ? {
        id: doctorResult.provider,
        checks: doctorResult.providerChecks || [],
      } : null,
      modes: doctorResult?.modes || [],
      error: doctorError || undefined,
    });
    return;
  }

  if (isQuietMode(options)) {
    const cliPorts = portStatuses.filter((s) => s.available).map((s) => s.port);
    process.stdout.write(`cli-ports ${cliPorts.join(',') || 'none'}\n`);
    if (doctorError) {
      process.stderr.write(`doctor-error ${doctorError}\n`);
      return;
    }
    if (!doctorResult) {
      process.stdout.write('doctor unavailable\n');
      return;
    }

    const providerLabel = doctorResult.provider || providerOption || 'unknown';
    process.stdout.write(`provider ${providerLabel}\n`);
    const modes = Array.isArray(doctorResult.modes) ? doctorResult.modes : [];
    for (const modeEntry of modes) {
      const ready = isDoctorModeReady(modeEntry);
      if (ready) {
        process.stdout.write(`mode ${modeEntry.mode} ready\n`);
        continue;
      }

      const blockers = listDoctorModeBlockers(modeEntry);
      process.stdout.write(`mode ${modeEntry.mode} not-ready ${blockers.length || 0}\n`);
      for (const blocker of blockers) {
        process.stdout.write(`blocker ${modeEntry.mode} ${String(blocker)}\n`);
      }
    }
    return;
  }

  const cliPorts = portStatuses.filter((s) => s.available);
  const unavailablePorts = portStatuses.filter((s) => !s.available);

  clackIntro(boldText('Ports'));
  for (const entry of cliPorts) {
    logStatus('success', `port ${entry.port} — CLI (available)`);
  }
  const desktopUnavailablePorts: (number | null | undefined)[] = [];
  for (const entry of unavailablePorts) {
    const isDesktop = isString(entry?.line) && entry.line.includes('desktop runtime');
    if (isDesktop) {
      desktopUnavailablePorts.push(entry.port);
      logStatus('error', `port ${entry.port} — Desktop (tunneling not supported)`);
      continue;
    }
    logStatus('error', `port ${entry.port} — No running instance`);
  }
  if (desktopUnavailablePorts.length > 0) {
    clackLog.message('Only CLI instances (ohpichamber serve) support tunneling.');
  }

  if (cliPorts.length === 0 && unavailablePorts.length === 0) {
    logStatus('warning', 'No running instances found', 'Start one with `ohpichamber serve`.');
    clackOutro('No ports available');
    return;
  }
  if (cliPorts.length === 0) {
    logStatus('warning', 'No CLI instances available for tunneling', 'Start one with `ohpichamber serve`.');
    clackOutro('No CLI ports available');
    return;
  }
  clackOutro(`${cliPorts.length} CLI ${cliPorts.length === 1 ? 'port' : 'ports'} available`);
  console.log('');

  if (doctorProfile) {
    logStatus('info', 'Using saved profile for managed-remote checks', `${doctorProfile.name} (${doctorProfile.provider}/${doctorProfile.mode})`);
    console.log('');
  }

  if (doctorError) {
    clackIntro(boldText('Provider'));
    logStatus('error', 'Provider diagnostics failed', doctorError);
    clackOutro('Failed');
    return;
  }
  if (!doctorResult) {
    clackIntro(boldText('Provider'));
    logStatus('warning', 'Could not reach a running instance for diagnostics');
    clackOutro('Unavailable');
    return;
  }

  const providerLabel = clackFormatProviderWithIcon(isString(doctorResult.provider) ? doctorResult.provider : 'unknown');
  clackIntro(boldText(`Provider: ${providerLabel}`));

  let providerPassCount = 0;
  for (const entry of (doctorResult.providerChecks || [])) {
    assertDoctorCheckPresent(entry);
    const check: TunnelDoctorCheck = isDoctorCheck(entry) ? entry : {};
    const passed = check.status === 'pass';
    if (passed) {
      providerPassCount++;
      logStatus('success', `${check.label}${check.detail ? ` — ${check.detail}` : ''}`);
    } else {
      logStatus('error', check.detail ? `${check.label}\n${check.detail}` : `${check.label}`);
    }
  }

  const depCheck = (doctorResult.providerChecks || []).find(
    (c): c is TunnelDoctorCheck => isDoctorCheck(c) && (c.id === 'dependency' || c.id === 'provider_dependency'),
  );
  if (depCheck && depCheck.status !== 'pass') {
    clackOutro('1 blocker — resolve before checking modes');
    return;
  }
  clackOutro(`${providerPassCount} ${providerPassCount === 1 ? 'check' : 'checks'} passed`);
  console.log('');

  printDoctorModes(doctorResult, boldText);
}

function printDoctorModes(doctorResult: TunnelDoctorResponse, boldText: Diagnostics['boldText']) {
  const DOCTOR_NOISE_CHECK_IDS = new Set(['startup_readiness', 'quick_mode_prerequisites']);
  const modes = doctorResult.modes || [];
  if (modes.length === 0) {
    return;
  }

  clackIntro(boldText('Modes'));
  let totalBlockers = 0;
  const troubleshootingHints: TroubleshootingHint[] = [];
  for (const modeEntry of modes) {
    const isReady = isDoctorModeReady(modeEntry);
    if (isReady) {
      const passDetail = Array.isArray(modeEntry.checks)
        ? modeEntry.checks.find((c): c is TunnelDoctorCheck => isDoctorCheck(c) && c.status === 'pass' && !(isString(c.id) && DOCTOR_NOISE_CHECK_IDS.has(c.id)))?.detail
        : null;
      logStatus('success', `${modeEntry.mode} — Ready${passDetail ? ` (${passDetail})` : ''}`);
    } else {
      const blockers = listDoctorModeBlockers(modeEntry);
      totalBlockers += blockers.length;
      const blockerCount = blockers.length;
      const blockerWord = blockerCount === 1 ? 'blocker' : 'blockers';
      logStatus('error', `${modeEntry.mode} — Not ready${blockerCount > 0 ? ` (${blockerCount} ${blockerWord})` : ''}`);
      for (const blocker of blockers) {
        clackLog.message(`  ${blocker}`);
      }

      const normalizedBlockers = blockers.map((blocker) => String(blocker).toLowerCase());
      const isManagedRemote = modeEntry.mode === 'managed-remote';
      const hasTokenIssue = normalizedBlockers.some((line) => line.includes('token')
        || line.includes('unauthorized')
        || line.includes('forbidden')
        || line.includes('authentication')
        || line.includes('auth'));
      const hasPortOrOriginIssue = normalizedBlockers.some((line) => line.includes('port')
        || line.includes('localhost')
        || line.includes('127.0.0.1')
        || line.includes('connection refused')
        || line.includes('dial tcp'));

      if (isManagedRemote && (hasPortOrOriginIssue || hasTokenIssue)) {
        troubleshootingHints.push({
          key: 'managed-remote-port',
          code: '[PORT_MISMATCH]',
          lines: [
            'Cloudflare target must match the active OhPiChamber CLI port.',
            'Example: `http://127.0.0.1:<port>`',
            'If CLI picked a different port, update Cloudflare or run `ohpichamber serve --port <port>`.',
          ],
        });
      }

      if (isManagedRemote && hasTokenIssue) {
        troubleshootingHints.push({
          key: 'managed-remote-token',
          code: '[QR_PREFETCH_TOKEN]',
          lines: [
            'Some QR readers pre-fetch scanned URLs.',
            'Pre-fetch can consume one-time bootstrap tokens.',
            'If validation fails, generate a fresh token/QR and use it immediately in one browser/device.',
          ],
        });
      }
    }
  }
  clackOutro(totalBlockers > 0 ? `Done (${totalBlockers} ${totalBlockers === 1 ? 'issue' : 'issues'})` : 'All modes ready');

  const dedupedHints: TroubleshootingHint[] = [];
  const seenHintKeys = new Set<string>();
  for (const hint of troubleshootingHints) {
    if (!seenHintKeys.has(hint.key)) {
      seenHintKeys.add(hint.key);
      dedupedHints.push(hint);
    }
  }

  if (dedupedHints.length > 0) {
    console.log('');
    clackIntro(boldText('Suggestion notes'));
    for (const hint of dedupedHints) {
      const lines = Array.isArray(hint.lines) ? hint.lines : [];
      const detail = lines.length > 0 ? lines.map((line) => `  ${line}`).join('\n') : undefined;
      logStatus('info', hint.code || '[NOTE]', detail);
    }
    clackOutro(`${dedupedHints.length} ${dedupedHints.length === 1 ? 'suggestion' : 'suggestions'}`);
  }
}
