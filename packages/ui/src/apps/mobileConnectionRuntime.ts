import { isCapacitorApp } from '@/lib/platform';
import { adoptRelayTunnel, getActiveRelayTunnel, isRelayModeActive } from '@/lib/relay/runtime-tunnel';
import { type createRelayTunnelClient, isRelayLimitReached } from '@/lib/relay/tunnel-client';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';

import {
  directCandidates, isSameConnectionUrl, normalizeConnectionUrl, pushServerIdOf, relayCandidateOf,
  relayConnectionRuntimeKey, secureTokenKeyOf, type MobileRelayConfig, type MobileSavedConnection,
  type MobileTransportCandidate,
} from './mobileConnectionCandidates';
import {
  directServerIdOf, probeConnectionCandidates, releaseHeldRelayTunnel, validateMobileConnectionSession,
  type ChosenTransport,
} from './mobileConnectionProbe';
import {
  MOBILE_FAST_PROBE_TIMEOUT_MS, RELAY_CONNECT_TIMEOUT_MS, logConnect, raceWithTimeout,
  readHealthServerId, readSessionStatus, requestWithTimeout,
} from './mobileConnectionRequests';
import {
  migrateLegacyInlineTokens, persistMobileConnection, readConnectionHeaders, readConnections, readLastTransports,
  serializeCandidate, upsertMobileConnection, writeLastTransport,
} from './mobileConnectionStorage';
import { mobileHeadersForUrl, type MobileRequestHeaders } from './mobileRequestHeaders';
import { readSecureToken, writeSecureToken } from './mobileSecureStorage';

const switchToRelayRuntime = (
  relay: MobileRelayConfig,
  clientToken: string | null,
  grant?: string,
  runtimeKey?: string,
  liveTunnel?: ReturnType<typeof createRelayTunnelClient>,
): void => {
  const apiBaseUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const descriptor = {
    relayUrl: relay.relayUrl,
    serverId: relay.serverId,
    hostEncPubJwk: relay.hostEncPubJwk,
    ...(grant ? { grant } : {}),
  };
  if (liveTunnel) {
    adoptRelayTunnel(descriptor, liveTunnel);
  }
  switchRuntimeEndpoint({
    apiBaseUrl,
    clientToken,
    runtimeKey: runtimeKey ?? relayConnectionRuntimeKey(relay),
    relay: descriptor,
  });
};

export const switchToTransport = (
  transport: ChosenTransport,
  token: string | null,
  options?: { runtimeKey?: string; grant?: string; requestHeaders?: MobileRequestHeaders },
): void => {
  autoConnectSuppressed = false;
  if (options?.runtimeKey) writeLastTransport(options.runtimeKey, transport.kind);
  if (transport.kind === 'relay') {
    switchToRelayRuntime(transport.relay, token, options?.grant, options?.runtimeKey, transport.tunnel?.client);
  } else {
    switchRuntimeEndpoint({ apiBaseUrl: transport.url, clientToken: token, runtimeKey: options?.runtimeKey, requestHeaders: mobileHeadersForUrl(transport.url, options?.requestHeaders) });
  }
  scheduleCandidateRefresh();
};

export const getAutoConnectTargetLabel = (): string | null => {
  const candidate = readConnections()[0];
  return candidate?.label?.trim() ? candidate.label : null;
};

export type AutoConnectOutcome =
  | { status: 'connected' }
  | { status: 'no-candidate' }
  | { status: 'unreachable'; label: string }
  | { status: 'relay-limit'; label: string }
  | { status: 'needs-login'; label: string };

let autoConnectSuppressed = false;

export const suppressAutoConnectUntilManualConnect = (): void => {
  autoConnectSuppressed = true;
};

let connectionSelectionGeneration = 0;
let notificationSwitchCount = 0;

const connectSavedConnection = async (
  candidate: MobileSavedConnection,
  options: { fast: boolean; skipIfConnected?: boolean; selectionGeneration?: number; allowDuringNotificationSwitch?: boolean; expectedServerId?: string },
): Promise<AutoConnectOutcome> => {
  let token: string | undefined;
  if (isCapacitorApp()) {
    if (candidate.hasToken) {
      token = await readSecureToken(secureTokenKeyOf(candidate));
      if (!token) return { status: 'no-candidate' };
    }
  } else {
    token = candidate.clientToken;
    if (!token && candidate.hasToken) return { status: 'no-candidate' };
  }

  let requestHeaders: MobileRequestHeaders | undefined;
  try {
    requestHeaders = await readConnectionHeaders(candidate);
  } catch {
    return { status: 'unreachable', label: candidate.label };
  }
  const relayFirst = readLastTransports().get(secureTokenKeyOf(candidate)) === 'relay';
  const result = await probeConnectionCandidates(candidate.candidates, token, { fast: options.fast, requestHeaders, relayFirst, expectedServerId: options.expectedServerId });
  logConnect('auto-connect:probe', { status: result.status, candidates: candidate.candidates.map((c) => c.kind), relayFirst });
  if (result.status === 'needs-login') return { status: 'needs-login', label: candidate.label };
  if (result.status === 'relay-limit') return { status: 'relay-limit', label: candidate.label };
  if (result.status !== 'ok') return { status: 'unreachable', label: candidate.label };
  const isSuperseded = (options.selectionGeneration !== undefined
    && options.selectionGeneration !== connectionSelectionGeneration)
    || (!options.allowDuringNotificationSwitch && notificationSwitchCount > 0);
  if (isSuperseded || (options.skipIfConnected && getRuntimeApiBaseUrl())) {
    if (result.transport.kind === 'relay') releaseHeldRelayTunnel(result.transport.tunnel);
    logConnect('auto-connect:superseded', {});
    return { status: 'no-candidate' };
  }
  try {
    if (result.sessionToken) {
      if (!await writeSecureToken(secureTokenKeyOf(candidate), result.sessionToken)) return { status: 'unreachable', label: candidate.label };
      token = result.sessionToken;
    }
    await persistMobileConnection({ id: candidate.id, label: candidate.label, candidates: candidate.candidates, clientToken: token, pushServerId: directServerIdOf(result.transport) });
  } catch {
    if (result.transport.kind === 'relay') releaseHeldRelayTunnel(result.transport.tunnel);
    return { status: 'unreachable', label: candidate.label };
  }
  switchToTransport(result.transport, token ?? null, { runtimeKey: secureTokenKeyOf(candidate), requestHeaders });
  return { status: 'connected' };
};

export const autoConnectLastInstance = async (options?: { fast?: boolean; skipIfConnected?: boolean }): Promise<AutoConnectOutcome> => {
  const selectionGeneration = connectionSelectionGeneration;
  if (autoConnectSuppressed || notificationSwitchCount > 0) {
    logConnect('auto-connect:suppressed', {});
    return { status: 'no-candidate' };
  }
  const fast = options?.fast !== false;
  await migrateLegacyInlineTokens();
  const candidate = readConnections()[0];
  logConnect('auto-connect:start', { hasCandidate: Boolean(candidate), fast });
  if (!candidate) return { status: 'no-candidate' };
  return connectSavedConnection(candidate, {
    fast,
    skipIfConnected: options?.skipIfConnected,
    selectionGeneration,
  });
};

export type SavedInstanceSwitchOutcome = 'active' | 'switched' | 'unavailable';

const savedConnectionsAnsweringAs = async (serverId: string): Promise<MobileSavedConnection[]> => {
  const answers = await Promise.all(readConnections().filter((entry) => !pushServerIdOf(entry)).map(async (entry) => {
    const requestHeaders = await readConnectionHeaders(entry).catch(() => undefined);
    for (const candidate of directCandidates(entry)) {
      const url = normalizeConnectionUrl(candidate.url) || candidate.url;
      const headers = mobileHeadersForUrl(url, requestHeaders);
      const health = await requestWithTimeout(`${url}/health`, { method: 'GET', headers, redirect: Object.keys(headers).length ? 'error' : undefined });
      if (health?.ok && await readHealthServerId(health) === serverId) return [entry];
    }
    return [];
  }));
  return answers.flat();
};

export const switchToSavedInstance = async (serverId: string): Promise<SavedInstanceSwitchOutcome> => {
  if (!serverId) return 'unavailable';
  await migrateLegacyInlineTokens();
  const identified = readConnections().filter((entry) => pushServerIdOf(entry) === serverId);
  const connections = identified.length > 0 ? identified : await savedConnectionsAnsweringAs(serverId);
  if (connections.length === 0) {
    logConnect('notification:switch-missing', { serverId });
    return 'unavailable';
  }
  connectionSelectionGeneration += 1;
  if (connections.some((connection) => secureTokenKeyOf(connection) === getRuntimeKey())) return 'active';
  const selectionGeneration = connectionSelectionGeneration;
  notificationSwitchCount += 1;
  try {
    for (const connection of connections) {
      if (selectionGeneration !== connectionSelectionGeneration) return 'unavailable';
      const outcome = await connectSavedConnection(connection, {
        fast: false,
        selectionGeneration,
        allowDuringNotificationSwitch: true,
        expectedServerId: serverId,
      });
      logConnect('notification:switch', { serverId, status: outcome.status });
      if (outcome.status === 'connected') return 'switched';
    }
    return 'unavailable';
  } finally {
    notificationSwitchCount = Math.max(0, notificationSwitchCount - 1);
  }
};

type ActiveSessionCheck = 'valid' | 'invalid' | 'relay-limit';

const validateActiveRuntimeSession = async (input: {
  url: string;
  clientToken?: string | null;
  requestHeaders?: MobileRequestHeaders;
}, options?: { fast?: boolean }): Promise<ActiveSessionCheck> => {
  if (!isRelayModeActive()) return await validateMobileConnectionSession(input, options) ? 'valid' : 'invalid';
  const session = await raceWithTimeout(
    options?.fast ? MOBILE_FAST_PROBE_TIMEOUT_MS : RELAY_CONNECT_TIMEOUT_MS,
    runtimeFetch('/auth/session').then((response): Response | null => response).catch(() => null),
  );
  if (!session) return isRelayLimitReached(getActiveRelayTunnel()?.getStatus()) ? 'relay-limit' : 'valid';
  if (session.status === 401) return 'invalid';
  if (!session.ok && session.status !== 404) return 'valid';
  const status = await readSessionStatus(session);
  return status.block || (status.disabled !== true && status.authenticated === false) ? 'invalid' : 'valid';
};

const transportMatchesCurrentRuntime = (transport: ChosenTransport): boolean =>
  transport.kind === 'relay'
    ? isRelayModeActive()
    : !isRelayModeActive() && isSameConnectionUrl(transport.url, getRuntimeApiBaseUrl());

const findActiveConnection = (): MobileSavedConnection | null => {
  const runtimeKey = getRuntimeKey();
  if (!runtimeKey) return null;
  return readConnections().find((connection) => secureTokenKeyOf(connection) === runtimeKey) ?? null;
};

export const isActiveRuntimeConnection = (connection: MobileSavedConnection): boolean => {
  const runtimeKey = getRuntimeKey();
  return Boolean(runtimeKey) && secureTokenKeyOf(connection) === runtimeKey;
};

type ReprobeOutcome = 'switched' | 'unchanged' | 'unreachable' | 'relay-limit' | 'needs-login' | 'no-connection';

export const reprobeActiveConnection = async (options?: { fast?: boolean }): Promise<ReprobeOutcome> => {
  if (notificationSwitchCount > 0) return 'unchanged';
  const fast = options?.fast !== false;
  const active = findActiveConnection();
  if (!active) {
    logConnect('reprobe:no-connection', { runtimeKey: Boolean(getRuntimeKey()) });
    return 'no-connection';
  }
  const selectionGeneration = connectionSelectionGeneration;

  let token: string | undefined;
  if (isCapacitorApp()) {
    token = active.hasToken ? await readSecureToken(secureTokenKeyOf(active)) : undefined;
  } else {
    token = active.clientToken;
  }
  if (!token && active.hasToken) {
    logConnect('reprobe:no-token', { hasToken: true });
    return 'unreachable';
  }
  logConnect('reprobe:start', { candidates: active.candidates.map((c) => c.kind), fast, hasToken: Boolean(token) });

  const currentIndex = active.candidates.findIndex(
    (candidate) => transportMatchesCurrentRuntime(candidate.kind === 'relay' ? { kind: 'relay', relay: candidate.relay } : { kind: 'direct', url: candidate.url }),
  );

  const higher = currentIndex >= 0 ? active.candidates.slice(0, currentIndex) : active.candidates;
  let requestHeaders: MobileRequestHeaders | undefined;
  try {
    requestHeaders = await readConnectionHeaders(active);
  } catch {
    return 'unreachable';
  }
  const better = await probeConnectionCandidates(higher, token, { fast, requestHeaders });
  logConnect('reprobe:better', { status: better.status, probed: higher.length });
  if (better.status === 'ok') {
    if (selectionGeneration !== connectionSelectionGeneration || notificationSwitchCount > 0) {
      if (better.transport.kind === 'relay') releaseHeldRelayTunnel(better.transport.tunnel);
      return 'unchanged';
    }
    try {
      if (better.sessionToken) {
        if (!await writeSecureToken(secureTokenKeyOf(active), better.sessionToken)) return 'unreachable';
        token = better.sessionToken;
      }
      await persistMobileConnection({ id: active.id, label: active.label, candidates: active.candidates, clientToken: token });
    } catch {
      if (better.transport.kind === 'relay') releaseHeldRelayTunnel(better.transport.tunnel);
      return 'unreachable';
    }
    switchToTransport(better.transport, token ?? null, { runtimeKey: secureTokenKeyOf(active), requestHeaders });
    return 'switched';
  }
  if (better.status === 'needs-login') return 'needs-login';

  let current: ActiveSessionCheck | null = null;
  if (currentIndex >= 0) {
    current = await validateActiveRuntimeSession({ url: getRuntimeApiBaseUrl(), clientToken: token, requestHeaders }, { fast });
    logConnect('reprobe:current', { current });
    if (current === 'valid') {
      scheduleCandidateRefresh();
      return 'unchanged';
    }
  }

  // 3. Current transport is dead — fall through to lower-priority candidates. A
  // rejected credential is re-probed on the current transport too, so an expired
  // passwordless session is renewed (or reports needs-login) instead of dropped.
  const lower = currentIndex >= 0 ? active.candidates.slice(currentIndex + (current === 'invalid' ? 0 : 1)) : [];
  const fallback = await probeConnectionCandidates(lower, token, { fast, requestHeaders });
  logConnect('reprobe:fallback', { status: fallback.status, probed: lower.length });
  if (fallback.status === 'ok') {
    if (selectionGeneration !== connectionSelectionGeneration || notificationSwitchCount > 0) {
      if (fallback.transport.kind === 'relay') releaseHeldRelayTunnel(fallback.transport.tunnel);
      return 'unchanged';
    }
    try {
      if (fallback.sessionToken) {
        if (!await writeSecureToken(secureTokenKeyOf(active), fallback.sessionToken)) return 'unreachable';
        token = fallback.sessionToken;
      }
      await persistMobileConnection({ id: active.id, label: active.label, candidates: active.candidates, clientToken: token });
    } catch {
      if (fallback.transport.kind === 'relay') releaseHeldRelayTunnel(fallback.transport.tunnel);
      return 'unreachable';
    }
    switchToTransport(fallback.transport, token ?? null, { runtimeKey: secureTokenKeyOf(active), requestHeaders });
    return 'switched';
  }
  if (fallback.status === 'needs-login') return 'needs-login';
  if ([better.status, fallback.status, current].includes('relay-limit')) return 'relay-limit';
  return 'unreachable';
};

const CANDIDATE_REFRESH_DELAY_MS = 5_000;

type CandidateRefreshResult = 'updated' | 'unchanged' | 'skipped';

let candidateRefreshInFlight = false;

const refreshActiveConnectionCandidates = async (): Promise<CandidateRefreshResult> => {
  if (candidateRefreshInFlight) return 'skipped';
  const active = findActiveConnection();
  if (!active) {
    logConnect('candidates:refresh-skip', { reason: 'no-active-connection' });
    return 'skipped';
  }
  const relay = relayCandidateOf(active);
  if (!relay) {
    logConnect('candidates:refresh-skip', { reason: 'no-relay-candidate' });
    return 'skipped';
  }
  candidateRefreshInFlight = true;
  try {
    const response = await raceWithTimeout(
      RELAY_CONNECT_TIMEOUT_MS,
      runtimeFetch('/api/client-auth/connection/candidates').then((r): Response | null => r).catch(() => null),
    );
    if (!response?.ok) {
      logConnect('candidates:refresh-skip', { reason: 'fetch-failed', status: response?.status ?? null });
      return 'skipped';
    }
    const payload = await response.json().catch(() => null) as { serverId?: unknown; candidates?: unknown } | null;
    if (!payload || payload.serverId !== relay.serverId) {
      logConnect('candidates:refresh-skip', { reason: 'server-id-mismatch' });
      return 'skipped';
    }
    const reported = Array.isArray(payload.candidates) ? payload.candidates : [];
    const lanUrls: string[] = [];
    for (const entry of reported) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      if (record.type !== 'lan' || typeof record.url !== 'string') continue;
      try {
        const url = normalizeConnectionUrl(record.url);
        if (url && !lanUrls.includes(url)) lanUrls.push(url);
      } catch {
        // invalid URL → drop
      }
    }
    if (lanUrls.length === 0) {
      logConnect('candidates:refresh-skip', { reason: 'no-lan-reported' });
      return 'skipped';
    }
    const preservedHttps = directCandidates(active).filter((candidate) => candidate.url.startsWith('https://'));
    const next: MobileTransportCandidate[] = [
      ...lanUrls.map((url): MobileTransportCandidate => ({ kind: 'direct', url })),
      ...preservedHttps,
      { kind: 'relay', relay },
    ];
    const unchanged = JSON.stringify(active.candidates.map(serializeCandidate)) === JSON.stringify(next.map(serializeCandidate));
    if (unchanged) return 'unchanged';
    logConnect('candidates:refreshed', { lanCount: lanUrls.length });
    await upsertMobileConnection({ id: active.id, label: active.label, candidates: next });
    return 'updated';
  } finally {
    candidateRefreshInFlight = false;
  }
};

const scheduleCandidateRefresh = (): void => {
  if (typeof window === 'undefined') return;
  window.setTimeout(() => {
    void (async () => {
      const result = await refreshActiveConnectionCandidates().catch((): CandidateRefreshResult => 'skipped');
      logConnect('candidates:refresh-result', { result });
      if (result === 'updated' && isRelayModeActive()) {
        await reprobeActiveConnection().catch(() => null);
      }
    })();
  }, CANDIDATE_REFRESH_DELAY_MS);
};
