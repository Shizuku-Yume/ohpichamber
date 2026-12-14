import { create } from 'zustand';
import type { Session } from '@ohpichamber/agent-contract';
import { subscribeWorkspaceDirectories } from '@/stores/globalSessions';
import { raiseSessionOrderingBaselines } from '@/sync/session-ordering';
import {
  persistGlobalSessionSnapshot,
  persistManagedChatSessions,
  readGlobalSessionSnapshot,
  readManagedChatSessions,
} from '@/sync/persist-cache';
import { getChatsRoot, isChatDirectoryPath } from '@/lib/chatDirectories';
import { countSyncPerformance } from '@/sync/performance-diagnostics';
import { buildSubagentChildSessionRecord } from './subagentSessionTitle';
import { buildGlobalSessionStructure, resolveGlobalSessionDirectory } from './globalSessionStructure';
import type { LoadResult, GlobalSessionsState } from './globalSessionStoreTypes';
import {
  buildSessionsByDirectory,
  readPersistedSessionSeed,
  sameSessionList,
  applySnapshot,
  overlayMutationsSince,
  buildManagedChatSessionsState,
} from './globalSessionSnapshot';
import { mutationRevisionPatch, applySessionMutations } from './globalSessionMutations';
import { isGlobalSessionLoadFresh, createGlobalSessionRefresh } from './globalSessionRefresh';

export { mergeSessionDirectoryMetadata, resolveGlobalSessionDirectory } from './globalSessionStructure';

const initialState = buildManagedChatSessionsState(readPersistedSessionSeed());

export const useGlobalSessionsStore = create<GlobalSessionsState>((set, get, store) => ({
  ...initialState,
  mutationRevision: 0,
  mutationRevisionBySessionId: new Map(),
  hasLoaded: false,
  managedChatsHydrated: false,
  status: 'idle',
  globalRefreshFailed: false,
  discoveryErrors: new Map(),
  failedChildDiscoveryParents: new Set(),

  applySnapshot: (activeSessions, archivedSessions, status = 'ready') => {
    raiseSessionOrderingBaselines(activeSessions);
    set((state) => {
      const next = applySnapshot(state, activeSessions, archivedSessions, status);
      return status === 'error' ? next : { ...next, globalRefreshFailed: false };
    });
  },

  applySessionMutations: (mutations) => {
    if (mutations.length === 0) return;
    set((state) => applySessionMutations(state, mutations));
  },

  noteDeferredSessionUpdate: (sessionId) => {
    set((state) => mutationRevisionPatch(state, [sessionId]));
  },

  rehydrateManagedChatSessions: () => {
    const state = get();
    if (state.managedChatsHydrated || state.hasLoaded) return;
    const hydrated = overlayMutationsSince(state, readPersistedSessionSeed(), state.archivedSessions, 0);
    const unchanged = sameSessionList(hydrated.activeSessions, state.activeSessions)
      && sameSessionList(hydrated.archivedSessions, state.archivedSessions);
    set(unchanged
      ? { managedChatsHydrated: true }
      : { ...buildManagedChatSessionsState(hydrated.activeSessions, hydrated.archivedSessions), managedChatsHydrated: true });
  },

  ...createGlobalSessionRefresh(set, get, store),

  upsertSession: (session) => {
    set((state) => applySessionMutations(state, [{ type: 'upsert', session }]));
  },

  upsertSessions: (sessions) => {
    if (sessions.length === 0) return;
    set((state) => applySessionMutations(
      state,
      sessions.map((session) => ({ type: 'upsert' as const, session })),
    ));
  },

  upsertSubagents: (parent, children) => {
    set((state) => applySessionMutations(state, children.flatMap((child) => {
      if (child.childSessionId === undefined) return [];
      const previous = state.entityById.get(child.childSessionId);
      if (child.parentSessionId !== parent.sessionId || child.childSessionId === parent.rootSessionId
        || (previous && previous.parentSessionId !== parent.sessionId)) return [];
      return [{ type: 'upsert' as const, session: buildSubagentChildSessionRecord(parent, child, previous) }];
    })));
  },

  removeSessions: (ids) => {
    const idSet = ids instanceof Set ? ids : new Set(ids);
    if (idSet.size === 0) {
      return;
    }

    set((state) => applySessionMutations(
      state,
      [...idSet].map((sessionId) => ({ type: 'remove' as const, sessionId })),
    ));
  },

  archiveSessions: (ids, archivedAt = Date.now()) => {
    const idSet = ids instanceof Set ? ids : new Set(ids);
    if (idSet.size === 0) {
      return;
    }

    set((state) => {
      const movedSessions: Session[] = [];
      for (const sessionId of idSet) {
        const session = state.entityById.get(sessionId);
        if (!session || session.archivedAt !== undefined) continue;
        movedSessions.push({ ...session, archivedAt });
      }

      if (movedSessions.length === 0) {
        return mutationRevisionPatch(state, idSet);
      }
      const patch = applySessionMutations(
        state,
        movedSessions.map((session) => ({ type: 'upsert' as const, session })),
      );
      return {
        ...patch,
        ...mutationRevisionPatch(state, idSet),
      };
    });
  },
}));

subscribeWorkspaceDirectories(() => {
  const state = useGlobalSessionsStore.getState();
  if (state.activeSessions.length === 0) return;
  useGlobalSessionsStore.setState({
    structure: buildGlobalSessionStructure(state.activeSessions),
    sessionsByDirectory: buildSessionsByDirectory(state.activeSessions),
  });
});
/**
 * Before the first complete load the store holds a non-authoritative seed and
 * live upserts. Persist the saved snapshot plus explicit mutations until a
 * complete discovery succeeds; partial discovery cannot retire unread scopes.
 */
const persistGlobalSnapshotFrom = (state: GlobalSessionsState, previous: GlobalSessionsState): void => {
  if (state.hasLoaded) {
    if (state.activeSessions !== previous.activeSessions || state.sessionsByDirectory !== previous.sessionsByDirectory || !previous.hasLoaded) {
      persistGlobalSessionSnapshot(state.activeSessions.filter((session) => !isChatDirectoryPath(resolveGlobalSessionDirectory(session))));
    }
    return;
  }
  if (state.mutationRevision !== previous.mutationRevision || state.sessionsByDirectory !== previous.sessionsByDirectory) {
    persistGlobalSessionSnapshot(overlayMutationsSince(state, readGlobalSessionSnapshot(), [], 0).activeSessions.filter((session) => !isChatDirectoryPath(resolveGlobalSessionDirectory(session))));
  }
};

useGlobalSessionsStore.subscribe((state, previous) => {
  countSyncPerformance('globalSessionPublications');
  // Both snapshots split sessions by the chats root, so they wait for it.
  if (getChatsRoot() === null) return;
  if (
    state.activeSessions !== previous.activeSessions
    || state.sessionsByDirectory !== previous.sessionsByDirectory
    || (!state.managedChatsHydrated && state.mutationRevision !== previous.mutationRevision)
    || (state.hasLoaded && !previous.hasLoaded)
  ) {
    const sessions = !state.hasLoaded && !state.managedChatsHydrated
      ? overlayMutationsSince(state, readManagedChatSessions(), [], 0).activeSessions
      : state.activeSessions;
    const previousChats = new Set(readManagedChatSessions().map((session) => session.sessionId));
    persistManagedChatSessions(sessions.filter((session) => (
      isChatDirectoryPath(resolveGlobalSessionDirectory(session))
      || (resolveGlobalSessionDirectory(session) === null && previousChats.has(session.sessionId))
    )));
  }
  persistGlobalSnapshotFrom(state, previous);
});

export const ensureGlobalSessionsLoaded = async (fallbackActive?: Session[]): Promise<LoadResult> => {
  const state = useGlobalSessionsStore.getState();
  if (state.hasLoaded && state.status !== 'error') {
    return {
      activeSessions: state.activeSessions,
      archivedSessions: state.archivedSessions,
    };
  }
  return state.loadSessions(fallbackActive);
};

export const refreshGlobalSessions = async (fallbackActive?: Session[]): Promise<LoadResult> => {
  return useGlobalSessionsStore.getState().loadSessions(fallbackActive);
};

export const refreshGlobalSessionsWhenShown = async (completeMaxAgeMs: number, fallbackActive?: Session[]): Promise<void> => {
  const state = useGlobalSessionsStore.getState();
  const fresh = state.status === 'ready' && isGlobalSessionLoadFresh(completeMaxAgeMs);
  if (fresh) await state.refreshSessionHead();
  else await state.loadSessions(fallbackActive);
};

export const refreshRecentGlobalSessions = (): Promise<boolean> => (
  useGlobalSessionsStore.getState().refreshSessionHead()
);

export const refreshGlobalSessionsForDirectories = async (
  directories: Iterable<string>,
  fallbackActive?: Session[],
): Promise<LoadResult> => {
  return useGlobalSessionsStore.getState().refreshSessionsForDirectories(directories, fallbackActive);
};
