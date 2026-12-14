import type { TunnelCommandDependencies, TunnelCommandOptions } from './commands-tunnel.js';
import { isString } from '../../server/lib/shared/object-guards.js';
import type { JsonValue } from '../../server/lib/shared/json-values.js';
import { requestJson, type JsonRequestOptions } from './cli-http.js';
import { resolveDoctorPortStatuses } from './cli-lifecycle.js';
import {
  normalizeProfileHostname,
  normalizeProfileToken,
  resolveToken,
  resolveProfileByName,
  type TunnelProfile,
} from './cli-tunnel-profiles.js';
import { createSpinner } from '../cli-output.js';
import { printTunnelDiagnostics } from './commands-tunnel-diagnostics.js';

type TunnelDoctorMode = {
  mode: string;
  ready?: JsonValue | undefined;
  blockers?: JsonValue | undefined;
  checks?: JsonValue | undefined;
  summary?: JsonValue | undefined;
};

export interface TunnelDoctorResponse {
  ok: true;
  provider?: JsonValue | undefined;
  providerChecks: JsonValue[];
  modes: TunnelDoctorMode[];
}

interface TunnelDoctorRequestBody {
  managedRemoteTunnelTokenProvided: boolean;
  managedRemoteTunnelHostnameProvided: boolean;
  managedRemoteTunnelToken?: string;
}

function isDoctorRecord(value: unknown): value is { ok?: unknown; providerChecks?: unknown; modes?: unknown } {
  return Boolean(value) && typeof value === 'object';
}

function isDoctorModeRecord(value: unknown): value is { mode?: unknown; ready?: unknown; blockers?: unknown; checks?: unknown; summary?: unknown } {
  return Boolean(value) && typeof value === 'object';
}

function isDoctorModeEntry(value: unknown): value is TunnelDoctorMode {
  if (!isDoctorModeRecord(value) || typeof value.mode !== 'string') return false;
  if (typeof value.ready === 'boolean' && Array.isArray(value.blockers)) return true;
  if (Array.isArray(value.checks) && isDoctorModeRecord(value.summary) && typeof value.summary.ready === 'boolean') return true;
  return false;
}

export function isValidTunnelDoctorResponse(body: unknown): body is TunnelDoctorResponse {
  if (!isDoctorRecord(body)) {
    return false;
  }
  if (body.ok !== true) {
    return false;
  }
  if (!Array.isArray(body.providerChecks)) {
    return false;
  }
  if (!Array.isArray(body.modes)) {
    return false;
  }
  return body.modes.every((entry) => isDoctorModeEntry(entry));
}

export async function runTunnelDoctor(
  options: TunnelCommandOptions,
  { boldText, ensureTunnelProfilesMigrated }: Pick<TunnelCommandDependencies, 'boldText' | 'ensureTunnelProfilesMigrated'>,
) {
  const doctorSpin = createSpinner(options);
  doctorSpin?.start('Running tunnel diagnostics...');

  const { statuses: portStatuses, availableEntries } = await resolveDoctorPortStatuses(options);

  doctorSpin?.message('Checking provider...');
  let providerOption = isString(options.provider) && options.provider.trim().length > 0
    ? options.provider.trim().toLowerCase()
    : '';

  let doctorProfile: TunnelProfile | null | undefined = null;
  let doctorHostnameOverride = isString(options.hostname) ? options.hostname.trim() : '';
  const explicitHostnameProvided = doctorHostnameOverride.length > 0;
  const explicitTokenProvided = Boolean(options.tokenStdin)
    || (isString(options.token) && options.token.trim().length > 0)
    || (isString(options.tokenFile) && options.tokenFile.trim().length > 0);
  let doctorTokenValue = resolveToken(options);
  let hasSavedManagedRemoteProfile = false;
  const normalizedMode = isString(options.mode) ? options.mode.trim().toLowerCase() : '';

  if (isString(options.profile) && options.profile.trim().length > 0) {
    const store = ensureTunnelProfilesMigrated();
    const resolved = resolveProfileByName(store.profiles, options.profile, providerOption || options.provider);
    if (!resolved.profile) {
      throw new Error(resolved.error);
    }
    doctorProfile = resolved.profile;
  } else if (!doctorHostnameOverride && !explicitTokenProvided && (!normalizedMode || normalizedMode === 'managed-remote')) {
    const store = ensureTunnelProfilesMigrated();
    const remoteProfiles = store.profiles.filter((entry) => {
      if (entry.mode !== 'managed-remote') return false;
      if (!providerOption) return true;
      return entry.provider === providerOption;
    });
    hasSavedManagedRemoteProfile = remoteProfiles.some((entry) => {
      const savedHostname = normalizeProfileHostname(entry.hostname);
      const savedToken = normalizeProfileToken(entry.token);
      return Boolean(savedHostname && savedToken);
    });
    if (remoteProfiles.length === 1) {
      doctorProfile = remoteProfiles[0];
    }
  }

  if (doctorProfile) {
    providerOption = providerOption || doctorProfile.provider;
    if (!doctorHostnameOverride && isString(doctorProfile.hostname)) {
      doctorHostnameOverride = doctorProfile.hostname.trim();
    }
    if ((!doctorTokenValue || doctorTokenValue.trim().length === 0) && isString(doctorProfile.token)) {
      doctorTokenValue = doctorProfile.token.trim();
    }
  }

  let doctorResult: TunnelDoctorResponse | null = null;
  let doctorError: string | null | undefined = null;
  const diagnosticsEntries = [...availableEntries].sort((a, b) => b.mtime - a.mtime);
  if (diagnosticsEntries.length > 0) {
    const query = new URLSearchParams();
    if (providerOption) query.set('provider', providerOption);
    if (isString(options.mode) && options.mode.trim().length > 0) {
      query.set('mode', options.mode.trim().toLowerCase());
    }
    if (isString(options.configPath)) query.set('configPath', options.configPath);
    if (doctorHostnameOverride.length > 0) {
      query.set('managedRemoteTunnelHostname', doctorHostnameOverride);
    }
    if (hasSavedManagedRemoteProfile) {
      query.set('hasSavedManagedRemoteProfile', '1');
    }
    const doctorBody: TunnelDoctorRequestBody = {
      managedRemoteTunnelTokenProvided: explicitTokenProvided,
      managedRemoteTunnelHostnameProvided: explicitHostnameProvided,
    };
    if (isString(doctorTokenValue) && doctorTokenValue.trim().length > 0) {
      doctorBody.managedRemoteTunnelToken = doctorTokenValue;
    }

    const failedPorts: string[] = [];
    for (const diagnosticsEntry of diagnosticsEntries) {
      try {
        doctorSpin?.message(`Diagnosing provider on port ${diagnosticsEntry.port}...`);
        const doctorFetchOptions: JsonRequestOptions = { timeoutMs: 10000 };
        if (Object.keys(doctorBody).length > 0) {
          doctorFetchOptions.method = 'POST';
          doctorFetchOptions.body = JSON.stringify(doctorBody);
        }
        const { response, body } = await requestJson(
          diagnosticsEntry.port,
          `/api/ohpichamber/tunnel/doctor?${query.toString()}`,
          doctorFetchOptions,
        );
        if (response.ok && body?.ok && isValidTunnelDoctorResponse(body)) {
          doctorResult = body;
          doctorError = null;
          break;
        }

        const looksIncompatible = response.ok && (!isDoctorRecord(body) || !body.ok);
        const fallbackError = looksIncompatible
          ? `port ${diagnosticsEntry.port}: doctor endpoint unavailable or incompatible (restart this CLI instance)`
          : `port ${diagnosticsEntry.port}: ${body?.detail || `doctor ${response.status}`}`;
        failedPorts.push(fallbackError);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failedPorts.push(`port ${diagnosticsEntry.port}: ${message}`);
      }
    }

    if (!doctorResult) {
      doctorError = failedPorts.length > 0
        ? failedPorts[0]
        : 'No compatible CLI instance found for tunnel doctor.';
    }
  }

  doctorSpin?.clear();
  printTunnelDiagnostics(options, { boldText, portStatuses, providerOption, doctorProfile, doctorResult, doctorError });
}
