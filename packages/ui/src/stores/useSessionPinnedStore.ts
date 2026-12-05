import { create } from 'zustand';
import type { Session } from '@ohpichamber/agent-contract';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { getPinnedSessionKey, isSessionPinnedInMetadata } from '@/lib/sessionPins';
import { resolveGlobalSessionDirectory } from './globalSessionStructure';
import { useGlobalSessionsStore } from './useGlobalSessionsStore';

export { getPinnedSessionKey, isSessionPinned } from '@/lib/sessionPins';

type SessionPinnedStore = {
  pendingPins: ReadonlyMap<string, boolean>;
};

export const useSessionPinnedStore = create<SessionPinnedStore>(() => ({
  pendingPins: new Map(),
}));

const derivePinnedIds = (
  activeSessions: readonly Session[],
  archivedSessions: readonly Session[],
  entityById: ReadonlyMap<string, Session>,
  pendingPins: ReadonlyMap<string, boolean>,
  runtimeKey: string,
): Set<string> => {
  const ids = new Set<string>();
  const fold = (session: Session): void => {
    const directory = resolveGlobalSessionDirectory(session);
    if (!directory || !isSessionPinnedInMetadata(session)) return;
    const key = getPinnedSessionKey(runtimeKey, directory, session.sessionId);
    if (key) ids.add(key);
  };
  for (const session of activeSessions) fold(session);
  for (const session of archivedSessions) fold(session);
  for (const session of entityById.values()) fold(session);
  for (const [key, pinned] of pendingPins) {
    if (pinned) ids.add(key);
    else ids.delete(key);
  }
  return ids;
};

const sameIds = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean => (
  left.size === right.size && [...left].every((key) => right.has(key))
);

let cacheActive: readonly Session[] | null = null;
let cacheArchived: readonly Session[] | null = null;
let cacheEntities: ReadonlyMap<string, Session> | null = null;
let cachePending: ReadonlyMap<string, boolean> | null = null;
let cacheRuntimeKey = '';
let cacheIds: Set<string> = new Set();

const pinnedIdsFor = (pendingPins: ReadonlyMap<string, boolean>): Set<string> => {
  const state = useGlobalSessionsStore.getState();
  const runtimeKey = getRuntimeKey();
  if (
    cacheActive !== state.activeSessions
    || cacheArchived !== state.archivedSessions
    || cacheEntities !== state.entityById
    || cachePending !== pendingPins
    || cacheRuntimeKey !== runtimeKey
  ) {
    const next = derivePinnedIds(state.activeSessions, state.archivedSessions, state.entityById, pendingPins, runtimeKey);
    cacheIds = cacheActive !== null && sameIds(next, cacheIds) ? cacheIds : next;
    cacheActive = state.activeSessions;
    cacheArchived = state.archivedSessions;
    cacheEntities = state.entityById;
    cachePending = pendingPins;
    cacheRuntimeKey = runtimeKey;
  }
  return cacheIds;
};

export const readPinnedSessionIds = (): Set<string> => pinnedIdsFor(useSessionPinnedStore.getState().pendingPins);

export const usePinnedSessionIds = (): Set<string> => {
  const pendingPins = useSessionPinnedStore((state) => state.pendingPins);
  return useGlobalSessionsStore(() => pinnedIdsFor(pendingPins));
};

export const setPendingPin = (key: string, pinned: boolean | null): void => {
  const pendingPins = new Map(useSessionPinnedStore.getState().pendingPins);
  if (pinned === null) pendingPins.delete(key);
  else pendingPins.set(key, pinned);
  useSessionPinnedStore.setState({ pendingPins });
};

export const clearPinnedSession = (runtimeKey: string, directory: string, sessionId: string): void => {
  const key = getPinnedSessionKey(runtimeKey, directory, sessionId);
  if (!key) return;
  setPendingPin(key, null);
};

export const resetSessionPinsForRuntimeSwitch = (): void => {
  cacheActive = null;
  cacheArchived = null;
  cacheEntities = null;
  cachePending = null;
  cacheRuntimeKey = '';
  cacheIds = new Set();
  useSessionPinnedStore.setState({ pendingPins: new Map() });
};
