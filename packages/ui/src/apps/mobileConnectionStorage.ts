import { z } from 'zod';

import { isCapacitorApp } from '@/lib/platform';

import {
  connectionDisplayUrl, directCandidatesFromUrl, getConnectionLabel, getConnectionStorageKey,
  isSameDevice, normalizeConnectionUrl, parseRelayConfig, secureTokenKeyOf,
  type MobileConnectInput, type MobileSavedConnection, type MobileTransportCandidate,
} from './mobileConnectionCandidates';
import { mobileHeadersForUrl, mobileRequestHeadersSchema, type MobileRequestHeaders } from './mobileRequestHeaders';
import {
  KEYCHAIN_ACCESS_WHEN_UNLOCKED, MOBILE_SECURE_STORAGE_PREFIX, deleteSecureHeaders, deleteSecureToken,
  logStorage, nativeSecure, readSecureToken, withTimeout, writeSecureToken,
} from './mobileSecureStorage';

const MOBILE_CONNECTIONS_STORAGE_KEY = 'ohpichamber.mobile.connections.v1';
export const MOBILE_CONNECTIONS_CHANGED_EVENT = 'ohpichamber:mobile-connections-changed';

const notifyConnectionsChanged = (): void => void window.dispatchEvent(new Event(MOBILE_CONNECTIONS_CHANGED_EVENT));

const mobileHeadersKeySchema = z.string().startsWith(`${MOBILE_SECURE_STORAGE_PREFIX}headers.`);

const pushServerIdSchema = z.string().trim().min(1);

const MOBILE_CONNECTIONS_LIMIT = 12;

const parseCandidate = (value: unknown): MobileTransportCandidate | null => {
  if (!value || typeof value !== 'object') return null;
  const c = value as Record<string, unknown>;
  if (c.kind === 'direct') {
    return typeof c.url === 'string' && c.url.trim() ? { kind: 'direct', url: c.url } : null;
  }
  if (c.kind === 'relay') {
    const relay = parseRelayConfig(c.relay);
    return relay ? { kind: 'relay', relay } : null;
  }
  return null;
};

const migrateLegacyCandidates = (c: Record<string, unknown>): MobileTransportCandidate[] => {
  if (c.mode === 'relay') {
    const relay = parseRelayConfig(c.relay);
    return relay ? [{ kind: 'relay', relay }] : [];
  }
  return typeof c.url === 'string' ? directCandidatesFromUrl(c.url) : [];
};

export const readConnections = (): MobileSavedConnection[] => {
  if (typeof window === 'undefined') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(window.localStorage.getItem(MOBILE_CONNECTIONS_STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const native = isCapacitorApp();
  return parsed
    .flatMap((item): MobileSavedConnection[] => {
      if (!item || typeof item !== 'object') return [];
      const c = item as Record<string, unknown>;
      if (typeof c.id !== 'string') return [];
      const candidates = Array.isArray(c.candidates)
        ? c.candidates.map(parseCandidate).filter((x): x is MobileTransportCandidate => Boolean(x))
        : migrateLegacyCandidates(c);
      if (candidates.length === 0) return [];
      const inlineToken = typeof c.clientToken === 'string' && c.clientToken.trim() ? c.clientToken : undefined;
      const label = typeof c.label === 'string' && c.label.trim() ? c.label : getConnectionLabel(connectionDisplayUrl({ candidates }));
      const base: MobileSavedConnection = {
        id: c.id,
        label,
        candidates,
        serverId: typeof c.serverId === 'string' && c.serverId.trim() ? c.serverId : undefined,
        pushServerId: pushServerIdSchema.safeParse(c.pushServerId).data,
        lastUsedAt: typeof c.lastUsedAt === 'number' ? c.lastUsedAt : 0,
        requestHeadersKey: native ? mobileHeadersKeySchema.safeParse(c.requestHeadersKey).data : undefined,
        requestHeaders: native ? undefined : mobileRequestHeadersSchema.safeParse(c.requestHeaders).data,
      };
      if (native) return [{ ...base, hasToken: Boolean(c.hasToken) || Boolean(inlineToken) }];
      return [{ ...base, clientToken: inlineToken, hasToken: Boolean(inlineToken) }];
    })
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
};

export const serializeCandidate = (c: MobileTransportCandidate): unknown =>
  c.kind === 'relay'
    ? { kind: 'relay', relay: { relayUrl: c.relay.relayUrl, serverId: c.relay.serverId, hostEncPubJwk: c.relay.hostEncPubJwk } }
    : { kind: 'direct', url: c.url };

const writeConnections = (connections: MobileSavedConnection[]): boolean => {
  if (typeof window === 'undefined') return false;
  const native = isCapacitorApp();
  const serialized = connections.slice(0, MOBILE_CONNECTIONS_LIMIT).map((c) => {
    const shared = {
      id: c.id,
      label: c.label,
      candidates: c.candidates.map(serializeCandidate),
      serverId: c.serverId,
      pushServerId: c.pushServerId,
      lastUsedAt: c.lastUsedAt,
    };
    return native
      ? { ...shared, hasToken: Boolean(c.hasToken || c.clientToken), requestHeadersKey: c.requestHeadersKey }
      : { ...shared, clientToken: c.clientToken, requestHeaders: c.requestHeaders };
  });
  try {
    window.localStorage.setItem(MOBILE_CONNECTIONS_STORAGE_KEY, JSON.stringify(serialized));
    notifyConnectionsChanged();
    return true;
  } catch (error) {
    console.warn('[mobile-storage] failed to persist connection metadata', error);
    return false;
  }
};

const upsertConnectionInList = (
  connections: MobileSavedConnection[],
  draft: { id?: string; label: string; candidates: MobileTransportCandidate[]; serverId?: string; pushServerId?: string; clientToken?: string; hasToken?: boolean },
): MobileSavedConnection[] => {
  const existing = (draft.id ? connections.find((item) => item.id === draft.id) : undefined)
    ?? connections.find((item) => isSameDevice(item, draft));
  const native = isCapacitorApp();
  const next: MobileSavedConnection = {
    id: draft.id || existing?.id || crypto.randomUUID(),
    label: draft.label,
    candidates: draft.candidates,
    serverId: draft.serverId ?? existing?.serverId,
    pushServerId: draft.pushServerId ?? existing?.pushServerId,
    requestHeadersKey: existing?.requestHeadersKey,
    requestHeaders: existing?.requestHeaders,
    lastUsedAt: Date.now(),
    ...(native
      ? { hasToken: draft.hasToken ?? (Boolean(draft.clientToken) || existing?.hasToken || false) }
      : { clientToken: draft.clientToken ?? existing?.clientToken, hasToken: Boolean(draft.clientToken ?? existing?.clientToken) }),
  };
  return [
    next,
    ...connections.filter((item) => item.id !== next.id && !isSameDevice(item, next)),
  ].slice(0, MOBILE_CONNECTIONS_LIMIT);
};

export class MobileConnectionStorageError extends Error {}

export class MobileHeaderStorageError extends MobileConnectionStorageError {
  constructor() { super('Mobile header storage unavailable'); }
}

export const readConnectionHeaders = async (connection?: MobileSavedConnection): Promise<MobileRequestHeaders | undefined> => {
  if (!connection) return undefined;
  if (!isCapacitorApp()) return connection.requestHeaders;
  const prefixedKey = connection.requestHeadersKey;
  if (!prefixedKey) return undefined;
  const data = await withTimeout(nativeSecure.internalGetItem({ prefixedKey, sync: false }).then((result) => result.data), null);
  if (!data) throw new MobileHeaderStorageError();
  try {
    const headers = mobileRequestHeadersSchema.parse(JSON.parse(data));
    normalizeConnectionUrl(headers.url);
    mobileHeadersForUrl(headers.url, headers);
    return headers;
  } catch {
    throw new MobileHeaderStorageError();
  }
};

export const loadMobileConnectionHeaders = async (id: string): Promise<MobileRequestHeaders | undefined> =>
  readConnectionHeaders(readConnections().find((connection) => connection.id === id));

export const resolveConnectionHeaders = async (
  input: MobileConnectInput,
  candidates: MobileTransportCandidate[],
  saved?: MobileSavedConnection,
): Promise<MobileRequestHeaders | undefined> => {
  if (input.requestHeaders === undefined) return readConnectionHeaders(saved);
  const url = normalizeConnectionUrl(input.url || connectionDisplayUrl({ candidates }));
  const values = mobileHeadersForUrl(url, { url, values: input.requestHeaders });
  return Object.keys(values).length ? { url, values } : undefined;
};

export const migrateLegacyInlineTokenRecords = async (
  records: unknown[],
  migrateToken: (url: string, token: string) => Promise<boolean>,
): Promise<{ records: unknown[]; migrated: number; failed: number }> => {
  let migrated = 0;
  let failed = 0;
  const next = await Promise.all(records.map(async (item) => {
    if (!item || typeof item !== 'object') return item;
    const record = item as Record<string, unknown>;
    const url = typeof record.url === 'string' ? record.url : null;
    const token = typeof record.clientToken === 'string' ? record.clientToken.trim() : '';
    if (!url || !token) return item;
    if (!await migrateToken(url, token)) {
      failed += 1;
      return item;
    }
    migrated += 1;
    const { clientToken: _removed, ...metadata } = record;
    void _removed;
    return { ...metadata, hasToken: true };
  }));
  return { records: next, migrated, failed };
};

export const migrateLegacyInlineTokens = async (): Promise<void> => {
  if (typeof window === 'undefined' || !isCapacitorApp()) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(window.localStorage.getItem(MOBILE_CONNECTIONS_STORAGE_KEY) || '[]');
  } catch {
    return;
  }
  if (!Array.isArray(parsed)) return;
  const legacy = parsed.filter((item): item is { url: string; clientToken: string } =>
    Boolean(item) && typeof item === 'object'
    && typeof (item as { url?: unknown }).url === 'string'
    && typeof (item as { clientToken?: unknown }).clientToken === 'string'
    && Boolean((item as { clientToken: string }).clientToken.trim()));
  if (legacy.length === 0) return;
  logStorage('secure:migrate-start', { count: legacy.length });
  const result = await migrateLegacyInlineTokenRecords(parsed, async (url, token) => {
    const key = getConnectionStorageKey(url);
    if (!await writeSecureToken(key, token)) return false;
    return await readSecureToken(key) === token;
  });
  if (result.migrated > 0) {
    try {
      window.localStorage.setItem(MOBILE_CONNECTIONS_STORAGE_KEY, JSON.stringify(result.records));
    } catch (error) {
      console.warn('[mobile-storage] failed to finalize secure token migration', error);
      return;
    }
  }
  logStorage('secure:migrate-done', { migrated: result.migrated, failed: result.failed });
};

export const loadMobileConnections = async (): Promise<MobileSavedConnection[]> => {
  await migrateLegacyInlineTokens();
  return readConnections();
};

export const persistMobileConnection = async (
  connection: { id?: string; label: string; candidates: MobileTransportCandidate[]; serverId?: string; pushServerId?: string; clientToken?: string; requestHeaders?: MobileRequestHeaders | null },
  options?: { storeToken?: boolean },
): Promise<MobileSavedConnection[]> => {
  let newHeadersKey: string | undefined;
  if (isCapacitorApp() && connection.requestHeaders) {
    const prefixedKey = `${MOBILE_SECURE_STORAGE_PREFIX}headers.${crypto.randomUUID()}`;
    const ok = await withTimeout(nativeSecure.internalSetItem({ prefixedKey, data: JSON.stringify(connection.requestHeaders), sync: false, access: KEYCHAIN_ACCESS_WHEN_UNLOCKED }).then(() => true), false);
    if (!ok) throw new MobileHeaderStorageError();
    newHeadersKey = prefixedKey;
  }
  const previous = readConnections();
  const next = upsertConnectionInList(previous, connection);
  if (connection.requestHeaders !== undefined) {
    next[0].requestHeadersKey = newHeadersKey;
    next[0].requestHeaders = isCapacitorApp() ? undefined : connection.requestHeaders ?? undefined;
  }
  if (options?.storeToken && isCapacitorApp() && connection.clientToken) {
    if (!await writeSecureToken(secureTokenKeyOf(next[0]), connection.clientToken)) {
      if (newHeadersKey) await deleteSecureHeaders(newHeadersKey);
      throw new MobileConnectionStorageError('Mobile token storage unavailable');
    }
  }
  if (!writeConnections(next)) {
    if (newHeadersKey) {
      await deleteSecureHeaders(newHeadersKey);
      throw new MobileHeaderStorageError();
    }
    throw new MobileConnectionStorageError('Mobile connection storage unavailable');
  }
  for (const item of previous) {
    if (item.requestHeadersKey && !next.some((saved) => saved.requestHeadersKey === item.requestHeadersKey)) {
      await deleteSecureHeaders(item.requestHeadersKey);
    }
  }
  return next;
};

export const upsertMobileConnection = async (
  connection: Parameters<typeof persistMobileConnection>[0],
): Promise<MobileSavedConnection[]> => {
  return persistMobileConnection(connection, { storeToken: true });
};

export const deleteMobileConnection = async (id: string): Promise<MobileSavedConnection[]> => {
  const connections = readConnections();
  const removed = connections.find((connection) => connection.id === id) ?? null;
  const next = connections.filter((connection) => connection.id !== id);
  if (!writeConnections(next)) throw new MobileHeaderStorageError();
  if (removed?.requestHeadersKey) await deleteSecureHeaders(removed.requestHeadersKey);
  if (removed && isCapacitorApp()) await deleteSecureToken(secureTokenKeyOf(removed));
  if (removed) writeLastTransport(secureTokenKeyOf(removed), null);
  return next;
};

const MOBILE_LAST_TRANSPORT_STORAGE_KEY = 'ohpichamber.mobile.lastTransport.v1';

const lastTransportSchema = z.enum(['direct', 'relay']);

export const readLastTransports = (): Map<string, z.infer<typeof lastTransportSchema>> => {
  const transports = new Map<string, z.infer<typeof lastTransportSchema>>();
  if (typeof window === 'undefined') return transports;
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(MOBILE_LAST_TRANSPORT_STORAGE_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object') return transports;
    for (const [runtimeKey, value] of Object.entries(parsed)) {
      const kind = lastTransportSchema.safeParse(value);
      if (kind.success) transports.set(runtimeKey, kind.data);
    }
  } catch {
    // An unreadable record reads as none.
  }
  return transports;
};

export const writeLastTransport = (runtimeKey: string, kind: MobileTransportCandidate['kind'] | null): void => {
  const next = readLastTransports();
  if (kind) next.set(runtimeKey, kind);
  else next.delete(runtimeKey);
  try {
    window.localStorage.setItem(MOBILE_LAST_TRANSPORT_STORAGE_KEY, JSON.stringify(Object.fromEntries(next)));
  } catch {
    // Without the record the next launch gives direct its head start, as before.
  }
};
