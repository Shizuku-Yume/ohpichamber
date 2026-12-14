import { z } from 'zod';

import { isCapacitorApp } from '@/lib/platform';
import { getActiveRelayDescriptor, getActiveRelayTunnel } from '@/lib/relay/runtime-tunnel';
import { createRelayTunnelClient, isRelayLimitReached } from '@/lib/relay/tunnel-client';

import {
  normalizeConnectionUrl, relayCandidateOf, type MobileRelayConfig, type MobileTransportCandidate,
} from './mobileConnectionCandidates';
import {
  MOBILE_CONNECT_TIMEOUT_MS, MOBILE_FAST_PROBE_TIMEOUT_MS, RELAY_CONNECT_TIMEOUT_MS,
  logConnect, readAccessRefusal, readHealthServerId, readSessionStatus, requestDirectOnce, requestWithTimeout,
  type MobileAccessBlock, type MobileFetchResponse,
} from './mobileConnectionRequests';
import { fetchThroughRelayOnce, fetchThroughRelayWithRetry } from './mobileRelayFetch';
import { mobileHeadersForUrl, type MobileRequestHeaders } from './mobileRequestHeaders';

export type ConnectionFailure = MobileAccessBlock | { status: 'unreachable' } | { status: 'relay-limit' };

export type HeldRelayTunnel = { client: ReturnType<typeof createRelayTunnelClient>; owned: boolean };

export const releaseHeldRelayTunnel = (tunnel: HeldRelayTunnel | undefined): void => {
  if (tunnel?.owned) tunnel.client.close();
};

type ProbeResult =
  | { status: 'ok'; transport: ChosenTransport; sessionToken?: string }
  | { status: 'needs-login' }
  | ConnectionFailure;

const relaySessionOutcome = async (
  session: Response, relay: MobileRelayConfig, tunnel: HeldRelayTunnel,
): Promise<ProbeResult> => {
  const status = await readSessionStatus(session);
  if (status.block) return status.block;
  if (session.status === 401) return { status: 'needs-login' };
  if (!session.ok && session.status !== 404) return { status: 'unreachable' };
  if (status.disabled !== true && status.authenticated === false) return { status: 'needs-login' };
  return { status: 'ok', transport: { kind: 'relay', relay, tunnel } };
};

const probeRelaySession = async (
  relay: MobileRelayConfig,
  token: string | undefined,
  timeoutMs: number,
): Promise<ProbeResult> => {
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  const runtimeTunnel = connectedRuntimeTunnelFor(relay);
  if (runtimeTunnel) {
    const { response: session, failure } = await fetchThroughRelayOnce(runtimeTunnel, '/auth/session', { headers }, timeoutMs);
    logConnect('relay:session', { shared: true, ok: session?.ok === true, status: session?.status ?? null, hasToken: Boolean(token), error: failure });
    if (session) return relaySessionOutcome(session, relay, { client: runtimeTunnel, owned: false });
  }
  const client = createRelayTunnelClient(relay);
  let held = false;
  try {
    const { response: session, failure } = await fetchThroughRelayWithRetry(client, '/auth/session', { headers }, timeoutMs);
    logConnect('relay:session', { shared: false, ok: session?.ok === true, status: session?.status ?? null, hasToken: Boolean(token), error: failure });
    if (!session) return { status: isRelayLimitReached(client.getStatus()) ? 'relay-limit' : 'unreachable' };
    const result = await relaySessionOutcome(session, relay, { client, owned: true });
    held = result.status === 'ok';
    return result;
  } finally {
    if (!held) client.close();
  }
};

export type ChosenTransport =
  | { kind: 'direct'; url: string; serverId?: string }
  | { kind: 'relay'; relay: MobileRelayConfig; tunnel?: HeldRelayTunnel };

export const directServerIdOf = (transport: ChosenTransport): string | undefined => (transport.kind === 'direct' ? transport.serverId : undefined);

const RELAY_RACE_HEADSTART_MS = 1_500;

export const probeConnectionCandidates = async (
  candidates: MobileTransportCandidate[],
  token: string | undefined,
  options?: { fast?: boolean; requestHeaders?: MobileRequestHeaders; relayFirst?: boolean; expectedServerId?: string },
): Promise<ProbeResult> => {
  const requestOptions = options?.fast ? { totalTimeoutMs: MOBILE_FAST_PROBE_TIMEOUT_MS } : undefined;
  const expectedServerId = options?.expectedServerId ?? relayCandidateOf({ candidates })?.serverId ?? null;
  const relayCandidate = candidates.find((c): c is Extract<MobileTransportCandidate, { kind: 'relay' }> => c.kind === 'relay') ?? null;
  const directList = candidates.filter((c): c is Extract<MobileTransportCandidate, { kind: 'direct' }> => c.kind === 'direct');

  const probeDirectChain = async (): Promise<ProbeResult> => {
    const directProbes = directList.map((candidate) => {
      const url = normalizeConnectionUrl(candidate.url) || candidate.url;
      const headers = mobileHeadersForUrl(url, options?.requestHeaders);
      const redirect: RequestRedirect | undefined = Object.keys(headers).length ? 'error' : undefined;
      const health = requestWithTimeout(`${url}/health`, { method: 'GET', headers: mobileHeadersForUrl(url, options?.requestHeaders), redirect }, requestOptions);
      return { url, headers, redirect, health };
    });
    for (const probe of directProbes) {
      const { url, headers, redirect } = probe;
      if (token) headers.Authorization = `Bearer ${token}`;
      const health = await probe.health;
      logConnect('probe:direct:health', { url, ok: health?.ok === true, status: health?.status ?? null, source: health?.source ?? null });
      if (!health?.ok) {
        const block = await readAccessRefusal(health);
        if (block) return block;
        continue;
      }
      const reportedServerId = await readHealthServerId(health);
      if (expectedServerId && reportedServerId && reportedServerId !== expectedServerId) {
        logConnect('probe:server-id-mismatch', { url });
        continue;
      }
      const session = await requestWithTimeout(`${url}/auth/session`, { method: 'GET', credentials: token ? 'omit' : 'include', headers, redirect }, requestOptions);
      logConnect('probe:direct:session', { url, ok: session?.ok === true, status: session?.status ?? null, source: session?.source ?? null, hasToken: Boolean(token) });
      if (!session) continue;
      const status = await readSessionStatus(session);
      if (status.block) return status.block;
      const bootstrapPasswordless = isCapacitorApp() && status.disabled === true && (!token || session.status === 401);
      if (session.status === 401 && !bootstrapPasswordless) return { status: 'needs-login' };
      if (!session.ok && session.status !== 404 && !bootstrapPasswordless) continue;
      if (status.disabled !== true && status.authenticated === false) return { status: 'needs-login' };
      const authDisabled = status.disabled === true;
      if (bootstrapPasswordless) {
        const bootstrap = await requestWithTimeout(`${url}/auth/session`, {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, redirect,
          body: JSON.stringify({ issueSessionToken: true, trustDevice: true }),
        }, requestOptions);
        if (!bootstrap?.ok) return await readAccessRefusal(bootstrap) ?? { status: 'unreachable' };
        const parsed = z.object({ sessionToken: z.string().trim().min(1) }).safeParse(await bootstrap.json().catch(() => null));
        if (!parsed.success) return { status: 'unreachable' };
        return { status: 'ok', transport: { kind: 'direct', url }, sessionToken: parsed.data.sessionToken };
      }
      if (!token && isCapacitorApp() && !authDisabled && status.scope !== 'client') return { status: 'needs-login' };
      return { status: 'ok', transport: { kind: 'direct', url, serverId: reportedServerId } };
    }
    return { status: 'unreachable' };
  };

  const probeRelay = async (): Promise<ProbeResult> => {
    if (!relayCandidate) return { status: 'unreachable' };
    return probeRelaySession(
      relayCandidate.relay, token, options?.fast ? MOBILE_FAST_PROBE_TIMEOUT_MS : MOBILE_CONNECT_TIMEOUT_MS,
    );
  };

  if (!relayCandidate) return probeDirectChain();
  if (directList.length === 0) return probeRelay();

  return new Promise<ProbeResult>((resolve) => {
    let settled = false;
    let relayStarted = false;
    let headstartTimer: number | undefined;
    let directResult: ProbeResult | null = null;
    let relayResult: ProbeResult | null = null;

    const closeUnusedRelayTunnel = (result: ProbeResult | null) => {
      if (result?.status === 'ok' && result.transport.kind === 'relay') releaseHeldRelayTunnel(result.transport.tunnel);
    };
    const finish = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const startRelayProbe = () => {
      if (relayStarted || settled) return;
      relayStarted = true;
      if (headstartTimer !== undefined) {
        window.clearTimeout(headstartTimer);
        headstartTimer = undefined;
      }
      void probeRelay().then((result) => {
        relayResult = result;
        if (settled) {
          closeUnusedRelayTunnel(result);
          return;
        }
        if (result.status !== 'unreachable' && result.status !== 'relay-limit') {
          finish(result);
          return;
        }
        if (directResult) finish(result);
      });
    };

    void probeDirectChain().then((result) => {
      directResult = result;
      if (settled) return;
      if (result.status !== 'unreachable' && result.status !== 'relay-limit') {
        if (headstartTimer !== undefined) window.clearTimeout(headstartTimer);
        closeUnusedRelayTunnel(relayResult);
        finish(result);
        return;
      }
      if (relayResult) {
        finish(relayResult);
        return;
      }
      startRelayProbe();
    });

    if (options?.relayFirst) startRelayProbe();
    else headstartTimer = window.setTimeout(startRelayProbe, RELAY_RACE_HEADSTART_MS);
  });
};

export const validateMobileConnectionSession = async (input: {
  url: string;
  clientToken?: string | null;
  requestHeaders?: MobileRequestHeaders;
}, options?: { fast?: boolean }): Promise<boolean> => {
  let url = '';
  try {
    url = normalizeConnectionUrl(input.url);
  } catch {
    return false;
  }
  if (!url) return false;

  const token = input.clientToken?.trim() || undefined;
  const headers = mobileHeadersForUrl(url, input.requestHeaders);
  const redirect = Object.keys(headers).length ? 'error' : undefined;
  if (token) headers.Authorization = `Bearer ${token}`;
  const requestOptions = options?.fast ? { totalTimeoutMs: MOBILE_FAST_PROBE_TIMEOUT_MS } : undefined;

  const health = await requestWithTimeout(`${url}/health`, { method: 'GET', headers, redirect }, requestOptions);
  if (!health?.ok) return false;

  const session = await requestWithTimeout(`${url}/auth/session`, { method: 'GET', credentials: token ? 'omit' : 'include', headers, redirect }, requestOptions);
  if (!session || (!session.ok && session.status !== 404)) return false;

  const status = await readSessionStatus(session);
  return !status.block && !(status.disabled !== true && status.authenticated === false);
};

export type LiveTransport =
  | { kind: 'direct'; url: string; serverId?: string; source: MobileFetchResponse['source'] }
  | { kind: 'relay'; relay: MobileRelayConfig; tunnel: ReturnType<typeof createRelayTunnelClient>; owned: boolean };

export const postOnLiveTransport = async (transport: LiveTransport, path: string, init: RequestInit) => {
  const request = { ...init, method: 'POST' };
  return transport.kind === 'relay'
    ? fetchThroughRelayOnce(transport.tunnel, path, request, RELAY_CONNECT_TIMEOUT_MS)
    : { response: await requestDirectOnce(transport.source, `${transport.url}${path}`, request), failure: null };
};

export const chosenTransport = (live: LiveTransport): ChosenTransport =>
  live.kind === 'direct'
    ? { kind: 'direct', url: live.url, serverId: live.serverId }
    : { kind: 'relay', relay: live.relay, tunnel: { client: live.tunnel, owned: live.owned } };

export const releaseLiveTransport = (transport: LiveTransport | null, adopted: boolean): void => {
  if (transport?.kind === 'relay' && transport.owned && !adopted) transport.tunnel.close();
};

const sameHostKey = (left: JsonWebKey, right: JsonWebKey): boolean =>
  left.kty === right.kty && left.crv === right.crv && left.x === right.x && left.y === right.y;

export const connectedRuntimeTunnelFor = (relay: MobileRelayConfig): ReturnType<typeof createRelayTunnelClient> | null => {
  const tunnel = getActiveRelayTunnel();
  const active = getActiveRelayDescriptor();
  if (!tunnel || !active || tunnel.getStatus().state !== 'connected') return null;
  const sameServer = active.relayUrl === relay.relayUrl
    && active.serverId === relay.serverId
    && sameHostKey(active.hostEncPubJwk, relay.hostEncPubJwk);
  return sameServer ? tunnel : null;
};

export const establishLiveTransport = async (
  candidates: MobileTransportCandidate[],
  requestHeaders?: MobileRequestHeaders,
): Promise<{ status: 'ok'; transport: LiveTransport } | ConnectionFailure> => {
  let relayLimited = false;
  const expectedServerId = relayCandidateOf({ candidates })?.serverId ?? null;
  for (const candidate of candidates) {
    if (candidate.kind === 'relay') {
      const runtimeTunnel = connectedRuntimeTunnelFor(candidate.relay);
      if (runtimeTunnel) {
        const shared = await fetchThroughRelayOnce(runtimeTunnel, '/health', undefined, MOBILE_CONNECT_TIMEOUT_MS);
        logConnect('establish:relay:health', { shared: true, ok: shared.response?.ok === true, status: shared.response?.status ?? null, error: shared.failure });
        if (shared.response?.ok) return { status: 'ok', transport: { kind: 'relay', relay: candidate.relay, tunnel: runtimeTunnel, owned: false } };
        const block = await readAccessRefusal(shared.response);
        if (block) return block;
      }
      const tunnel = createRelayTunnelClient(candidate.relay);
      let held = false;
      try {
        const { response: health, failure } = await fetchThroughRelayWithRetry(tunnel, '/health', undefined, RELAY_CONNECT_TIMEOUT_MS);
        logConnect('establish:relay:health', { shared: false, ok: health?.ok === true, status: health?.status ?? null, error: failure });
        if (health?.ok) {
          held = true;
          return { status: 'ok', transport: { kind: 'relay', relay: candidate.relay, tunnel, owned: true } };
        }
        const block = await readAccessRefusal(health);
        if (block) return block;
        relayLimited ||= isRelayLimitReached(tunnel.getStatus());
      } finally {
        if (!held) tunnel.close();
      }
      continue;
    }
    const url = normalizeConnectionUrl(candidate.url) || candidate.url;
    const headers = mobileHeadersForUrl(url, requestHeaders);
    const health = await requestWithTimeout(`${url}/health`, { method: 'GET', headers, redirect: Object.keys(headers).length ? 'error' : undefined });
    logConnect('establish:direct:health', { ok: health?.ok === true, status: health?.status ?? null });
    if (!health?.ok) {
      const block = await readAccessRefusal(health);
      if (block) return block;
      continue;
    }
    const serverId = await readHealthServerId(health);
    if (expectedServerId && serverId && serverId !== expectedServerId) {
      logConnect('establish:server-id-mismatch', { url });
      continue;
    }
    return { status: 'ok', transport: { kind: 'direct', url, serverId, source: health.source } };
  }
  return { status: relayLimited ? 'relay-limit' : 'unreachable' };
};
