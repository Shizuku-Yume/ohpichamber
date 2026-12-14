import type { PairingEndpointCandidate } from '@/lib/connectionPayload';
import type { MobileRequestHeaders } from './mobileRequestHeaders';

export type MobileRelayConfig = {
  relayUrl: string;
  serverId: string;
  hostEncPubJwk: JsonWebKey;
};

export type MobileTransportCandidate =
  | { kind: 'direct'; url: string }
  | { kind: 'relay'; relay: MobileRelayConfig };

export type MobileSavedConnection = {
  id: string;
  label: string;
  candidates: MobileTransportCandidate[];
  serverId?: string;
  pushServerId?: string;
  lastUsedAt: number;
  hasToken?: boolean;
  clientToken?: string;
  requestHeadersKey?: string;
  requestHeaders?: MobileRequestHeaders;
};

export type MobilePendingConnection = {
  id: string;
  label: string;
  candidates: MobileTransportCandidate[];
  serverId?: string;
  relay?: MobileRelayConfig;
  relayGrant?: string;
  requestHeaders?: MobileRequestHeaders;
};

export type MobileConnectInput = {
  id?: string;
  url?: string;
  candidates?: MobileTransportCandidate[];
  clientToken?: string;
  label?: string;
  relay?: MobileRelayConfig;
  relayGrant?: string;
  requestHeaders?: Record<string, string>;
};

export const normalizeConnectionUrl = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const url = new URL(withScheme);
  url.hash = '';
  url.search = '';
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString().replace(/\/+$/, '');
};

export const getConnectionLabel = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export const getConnectionStorageKey = (url: string): string => {
  try {
    return normalizeConnectionUrl(url);
  } catch {
    return url.trim().replace(/\/+$/g, '');
  }
};

export const isSameConnectionUrl = (left: string, right: string): boolean =>
  getConnectionStorageKey(left) === getConnectionStorageKey(right);

export const relayConnectionRuntimeKey = (relay: MobileRelayConfig): string =>
  `relay:${relay.serverId}@${relay.relayUrl.trim()}`;

const canonicalRelayUrl = (relay: MobileRelayConfig): string => `relay://${relay.serverId}`;

export const directCandidates = (connection: { candidates: MobileTransportCandidate[] }): Array<{ kind: 'direct'; url: string }> =>
  connection.candidates.filter((c): c is { kind: 'direct'; url: string } => c.kind === 'direct');

export const relayCandidateOf = (connection: { candidates: MobileTransportCandidate[] }): MobileRelayConfig | null => {
  const found = connection.candidates.find((c) => c.kind === 'relay');
  return found && found.kind === 'relay' ? found.relay : null;
};

export const connectionDisplayUrl = (connection: { candidates: MobileTransportCandidate[] }): string => {
  const direct = directCandidates(connection)[0];
  if (direct) return direct.url;
  const relay = relayCandidateOf(connection);
  return relay ? canonicalRelayUrl(relay) : '';
};

type MobileConnectionIdentity = { candidates: MobileTransportCandidate[]; serverId?: string; pushServerId?: string };

const authServerIdOf = (connection: MobileConnectionIdentity): string | null =>
  connection.serverId || relayCandidateOf(connection)?.serverId || null;

export const pushServerIdOf = (connection: MobileConnectionIdentity): string | null =>
  authServerIdOf(connection) || connection.pushServerId || null;

export const secureTokenKeyOf = (connection: MobileConnectionIdentity): string => {
  const relay = relayCandidateOf(connection);
  if (relay) return relayConnectionRuntimeKey(relay);
  if (connection.serverId) return `server:${connection.serverId}`;
  const direct = directCandidates(connection)[0];
  return direct ? getConnectionStorageKey(direct.url) : '';
};

export const isSameDevice = (a: MobileConnectionIdentity, b: MobileConnectionIdentity): boolean => {
  const aServerId = authServerIdOf(a);
  const bServerId = authServerIdOf(b);
  if (aServerId && bServerId) return aServerId === bServerId;
  return candidateSetsMatch(a.candidates, b.candidates);
};

export const candidateSetsMatch = (a: MobileTransportCandidate[], b: MobileTransportCandidate[]): boolean => {
  const aRelay = a.find((c) => c.kind === 'relay');
  const aServerId = aRelay && aRelay.kind === 'relay' ? aRelay.relay.serverId : null;
  const aUrls = new Set(a.filter((c) => c.kind === 'direct').map((c) => getConnectionStorageKey(c.url)));
  return b.some((c) => {
    if (c.kind === 'relay') return aServerId !== null && c.relay.serverId === aServerId;
    return aUrls.has(getConnectionStorageKey(c.url));
  });
};

export const directCandidatesFromUrl = (url: string): MobileTransportCandidate[] => {
  const normalized = (() => {
    try {
      return normalizeConnectionUrl(url);
    } catch {
      return '';
    }
  })();
  return normalized ? [{ kind: 'direct', url: normalized }] : [];
};

export const buildCandidatesFromInput = (input: MobileConnectInput): MobileTransportCandidate[] => {
  if (input.candidates && input.candidates.length > 0) return input.candidates;
  const list: MobileTransportCandidate[] = [];
  if (typeof input.url === 'string' && input.url.trim() && !/^relay:\/\//i.test(input.url.trim())) {
    list.push(...directCandidatesFromUrl(input.url));
  }
  if (input.relay) list.push({ kind: 'relay', relay: input.relay });
  return list;
};

export const parseRelayConfig = (value: unknown): MobileRelayConfig | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.relayUrl !== 'string' || !record.relayUrl.trim()) return null;
  if (typeof record.serverId !== 'string' || !record.serverId.trim()) return null;
  const jwk = record.hostEncPubJwk;
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) return null;
  const key = jwk as Record<string, unknown>;
  if (key.kty !== 'EC' || key.crv !== 'P-256') return null;
  if (typeof key.x !== 'string' || !key.x || typeof key.y !== 'string' || !key.y) return null;
  return {
    relayUrl: record.relayUrl,
    serverId: record.serverId,
    hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y },
  };
};

export const pairingCandidatesToMobile = (candidates: PairingEndpointCandidate[]): MobileTransportCandidate[] =>
  [...candidates]
    .sort((left, right) => {
      const delta = (left.priority ?? 100) - (right.priority ?? 100);
      if (delta !== 0) return delta;
      const rank = (c: PairingEndpointCandidate): number => (c.type === 'relay' ? 2 : c.url.startsWith('https://') ? 0 : 1);
      return rank(left) - rank(right);
    })
    .flatMap((c): MobileTransportCandidate[] => {
      if (c.type === 'relay') {
        const relay = parseRelayConfig({ relayUrl: c.relayUrl, serverId: c.serverId, hostEncPubJwk: c.hostEncPubJwk });
        return relay ? [{ kind: 'relay', relay }] : [];
      }
      return directCandidatesFromUrl(c.url);
    });
