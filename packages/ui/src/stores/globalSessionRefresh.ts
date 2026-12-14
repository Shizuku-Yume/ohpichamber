import { canonicalClient } from '@/api/canonicalClient';
import {
  isSessionDiscoveryFailed,
  resetWorkspaceDirectories,
  splitGlobalSessionsByArchived,
} from '@/stores/globalSessions';
import { raiseSessionOrderingBaselines } from '@/sync/session-ordering';
import { mergeHostSession, mergeRelistedHostSessions, releaseRelistedRetiredIds } from '@/sync/event-reducer';
import { ensureChatsRootDirectory } from '@/lib/chatDirectories';
import { retry, STARTUP_RETRY } from '@/sync/retry';
import { buildGlobalSessionStructure } from './globalSessionStructure';
import type { LoadResult, GlobalSessionMutation, GlobalSessionsStateSlice } from './globalSessionStoreTypes';
import {
  loadGeneration,
  invalidateSessionDiscovery,
  discoverChildSessions,
  bindKnownWorkspaceDirectories,
  bindDerivedSessionWorkspaces,
  normalizeDirectorySet,
  fetchDirectoryPages,
} from './globalSessionDiscovery';
import {
  buildSessionsByDirectory,
  readPersistedSessionSeed,
  isSameSessionRecord,
  sameSessionList,
  replaceSessionsForDirectories,
  addUnlistedLiveSessions,
  applySnapshot,
  overlayMutationsSince,
  buildReviewTransferMap,
  buildManagedChatSessionsState,
} from './globalSessionSnapshot';
import { applySessionMutations } from './globalSessionMutations';

let inflightLoad: Promise<LoadResult> | null = null;
let inflightHead: Promise<boolean> | null = null;
let completeLoadAt = 0;

export const isGlobalSessionLoadFresh = (completeMaxAgeMs: number): boolean =>
  completeLoadAt > 0 && Date.now() - completeLoadAt < completeMaxAgeMs;

export const createGlobalSessionRefresh: GlobalSessionsStateSlice<
  | 'resetForRuntimeSwitch'
  | 'loadSessions'
  | 'refreshSessionHead'
  | 'clearWorkspaceDiscoveryErrors'
  | 'refreshSessionsForDirectories'
> = (set, get) => ({
  resetForRuntimeSwitch: () => {
    invalidateSessionDiscovery();
    completeLoadAt = 0;
    inflightLoad = null;
    inflightHead = null;
    resetWorkspaceDirectories();
    set({
      ...buildManagedChatSessionsState(readPersistedSessionSeed()),
      mutationRevision: 0,
      mutationRevisionBySessionId: new Map(),
      hasLoaded: false,
      managedChatsHydrated: false,
      status: 'idle',
      globalRefreshFailed: false,
      discoveryErrors: new Map(),
      failedChildDiscoveryParents: new Set(),
    });
  },

  loadSessions: async (fallbackActive) => {
    if (inflightLoad) {
      return inflightLoad;
    }

    const generation = loadGeneration;
    const baselineRevision = get().mutationRevision;
    const loadPromise = (async () => {
      let rootsReady = false;
      try {
        await ensureChatsRootDirectory();
        if (generation !== loadGeneration) return { activeSessions: [], archivedSessions: [] };
        rootsReady = true;
        get().rehydrateManagedChatSessions();
        let attempt = 0;
        return await retry(async () => {
          if (generation !== loadGeneration) throw new Error('Runtime changed before session discovery');
          attempt += 1;
          const result = await canonicalClient.listSessions();
          const retryPartial = attempt < (STARTUP_RETRY.attempts ?? 3)
            && Object.values(result.errors).some((code) => code === 'SERVICE_UNAVAILABLE');
          if (generation !== loadGeneration) return { activeSessions: [], archivedSessions: [] };
          const binding = await bindKnownWorkspaceDirectories(generation);

          if (generation !== loadGeneration) {
            // Runtime switched mid-load: this snapshot belongs to the previous
            // instance — drop it.
            return { activeSessions: [], archivedSessions: [] };
          }
          await bindDerivedSessionWorkspaces(result.items, binding.projectRootsById, generation);
          if (generation !== loadGeneration) return { activeSessions: [], archivedSessions: [] };
          const children = await discoverChildSessions(result.items, get().entityById, generation);
          if (generation !== loadGeneration) return { activeSessions: [], archivedSessions: [] };
          set((state) => {
            const incoming = [...result.items, ...children.sessions];
            const incomingIds = new Set(incoming.map((session) => session.sessionId));
            const retained = [...state.activeSessions, ...state.archivedSessions].filter((session) => (
              !incomingIds.has(session.sessionId) && (isSessionDiscoveryFailed(session, result.errors)
                || (session.parentSessionId !== undefined && (children.failedParents.has(session.parentSessionId)
                  || isSessionDiscoveryFailed(state.entityById.get(session.parentSessionId) ?? session, result.errors))))
            ));
            const { active, archived } = splitGlobalSessionsByArchived([
              ...mergeRelistedHostSessions(incoming, state.entityById),
              ...retained,
            ]);
            const reconciled = overlayMutationsSince(state, active, archived, baselineRevision);
            const newErrors = new Map<string, string>(Object.entries(result.errors)
              .filter(([, code]) => !retryPartial || code !== 'SERVICE_UNAVAILABLE'));
            const retainedIds = releaseRelistedRetiredIds(incomingIds, new Set([...reconciled.activeSessions, ...reconciled.archivedSessions].map((session) => session.sessionId)));
            const failedChildDiscoveryParents = new Set([...state.failedChildDiscoveryParents]
              .filter((parentId) => retainedIds.has(parentId) && !children.succeededParents.has(parentId)));
            for (const parentId of children.failedParents) failedChildDiscoveryParents.add(parentId);
            for (const parentId of failedChildDiscoveryParents) newErrors.set(parentId, 'SERVICE_UNAVAILABLE');
            // Complete scopes reconcile during warmup; failed scopes retain their records.
            return {
              ...applySnapshot(state, reconciled.activeSessions, reconciled.archivedSessions, retryPartial ? 'loading' : 'ready', !retryPartial || state.hasLoaded, newErrors),
              failedChildDiscoveryParents,
              globalRefreshFailed: false,
            };
          });
          const committed = get();
          raiseSessionOrderingBaselines(committed.activeSessions);
          if (retryPartial) throw Object.assign(new Error('Session discovery is temporarily unavailable'), { status: 503 });
          completeLoadAt = committed.discoveryErrors.size === 0 ? Date.now() : 0;
          binding.adoptGuessedSession();
          return { activeSessions: committed.activeSessions, archivedSessions: committed.archivedSessions };
        }, STARTUP_RETRY);
      } catch (error) {
        if (generation !== loadGeneration) {
          return { activeSessions: [], archivedSessions: [] };
        }
        if (!rootsReady) {
          // No classification authority arrived. Preserve both memory and the
          // persisted snapshot so a retry can hydrate it after root recovery.
          set({ status: 'error', globalRefreshFailed: true });
          const state = get();
          return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
        }
        console.warn('[GlobalSessions] Failed to load sessions, using fallback snapshot:', error);
        set((state) => {
          const reconciled = overlayMutationsSince(
            state,
            addUnlistedLiveSessions(state.activeSessions, state.archivedSessions, fallbackActive),
            state.archivedSessions,
            baselineRevision,
          );
          return {
            ...applySnapshot(state, reconciled.activeSessions, reconciled.archivedSessions, 'error'),
            globalRefreshFailed: true,
          };
        });
        const committed = get();
        return { activeSessions: committed.activeSessions, archivedSessions: committed.archivedSessions };
      }
    })();

    inflightLoad = loadPromise;
    set({ status: 'loading' });
    const clearInflightLoad = () => {
      if (inflightLoad === loadPromise) {
        inflightLoad = null;
      }
    };
    void loadPromise.then(clearInflightLoad, clearInflightLoad);
    return loadPromise;
  },

  refreshSessionHead: async () => {
    if (inflightLoad) {
      await inflightLoad;
      return get().status === 'ready';
    }
    if (inflightHead) return inflightHead;
    // Only a complete load establishes the baseline this pass compares to.
    if (!get().hasLoaded || get().failedChildDiscoveryParents.size > 0) {
      await get().loadSessions();
      return get().status === 'ready';
    }
    const generation = loadGeneration;
    const baselineRevision = get().mutationRevision;
    const headPromise = (async () => {
      try {
        const result = await canonicalClient.listSessions();
        if (generation !== loadGeneration) return false;
        set((state) => {
          const mutations: GlobalSessionMutation[] = [];
          for (const session of result.items) {
            const existing = state.entityById.get(session.sessionId);
            const mutated = (state.mutationRevisionBySessionId.get(session.sessionId) ?? 0) > baselineRevision;
            if (mutated && !existing) continue;
            const merged = mutated && existing
              ? mergeHostSession(existing, session)
              : mergeHostSession(session, existing);
            if (!existing || !isSameSessionRecord(existing, merged)) mutations.push({ type: 'upsert', session: merged });
          }
          const discovered = mutations.length > 0 ? applySessionMutations(state, mutations) : state;
          const discoveryErrors = new Map(Object.entries(result.errors));
          for (const parentId of state.failedChildDiscoveryParents) discoveryErrors.set(parentId, 'SERVICE_UNAVAILABLE');
          return { ...discovered, discoveryErrors, globalRefreshFailed: false };
        });
        raiseSessionOrderingBaselines(result.items.flatMap((session) => {
          const committed = get().entityById.get(session.sessionId);
          return committed && committed.archivedAt === undefined ? [committed] : [];
        }));
        return true;
      } catch (error) {
        if (generation === loadGeneration) console.warn('[GlobalSessions] Failed to refresh session head:', error);
        return false;
      }
    })();
    inflightHead = headPromise;
    void headPromise.finally(() => { if (inflightHead === headPromise) inflightHead = null; });
    return headPromise;
  },

  clearWorkspaceDiscoveryErrors: (workspaceId) => {
    set((state) => {
      const discoveryErrors = new Map(state.discoveryErrors);
      for (const identity of discoveryErrors.keys()) {
        if (!state.failedChildDiscoveryParents.has(identity)
          && (identity === workspaceId || state.entityById.get(identity)?.workspaceId === workspaceId)) discoveryErrors.delete(identity);
      }
      return discoveryErrors.size === state.discoveryErrors.size ? state : { discoveryErrors };
    });
  },

  refreshSessionsForDirectories: async (directories, fallbackActive) => {
    const directorySet = normalizeDirectorySet(directories);
    if (directorySet.size === 0) {
      const state = get();
      return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
    }

    const generation = loadGeneration;
    const baselineRevision = get().mutationRevision;
    try {
      await ensureChatsRootDirectory();
    } catch {
      const state = get();
      return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
    }
    if (generation !== loadGeneration) {
      const state = get();
      return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
    }
    get().rehydrateManagedChatSessions();
    const fetched = await fetchDirectoryPages(directorySet, (workspaceId) => get().clearWorkspaceDiscoveryErrors(workspaceId));

    if (generation !== loadGeneration) {
      const state = get();
      return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
    }
    const children = await discoverChildSessions(fetched.sessions, get().entityById, generation);
    if (generation !== loadGeneration) {
      const state = get();
      return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
    }

    if (fetched.errors.length > 0) {
      console.warn('[GlobalSessions] Failed to refresh sessions for some directories:', fetched.errors[0]);
    }

    const { active, archived } = splitGlobalSessionsByArchived([...fetched.sessions, ...children.sessions].map((session) => (
      mergeHostSession(session, get().entityById.get(session.sessionId))
    )));
    const refreshedActiveIds = active.map((session) => session.sessionId);

    set((state) => {
      // Directory root discovery cannot prove a child disappeared. Only a
      // successful list for that child's parent authorizes replacement.
      const preservedChildren = state.activeSessions.filter((session) => session.parentSessionId !== undefined
        && !children.succeededParents.has(session.parentSessionId));
      const preservedArchivedChildren = state.archivedSessions.filter((session) => session.parentSessionId !== undefined
        && !children.succeededParents.has(session.parentSessionId));
      let nextArchivedSessions = replaceSessionsForDirectories(state.archivedSessions, [...archived, ...preservedArchivedChildren], fetched.directories, fetched.failures);
      if (sameSessionList(state.archivedSessions, nextArchivedSessions)) {
        nextArchivedSessions = state.archivedSessions;
      }

      let nextActiveSessions = replaceSessionsForDirectories(state.activeSessions, [...active, ...preservedChildren], fetched.directories, fetched.failures);
      nextActiveSessions = addUnlistedLiveSessions(nextActiveSessions, nextArchivedSessions, fallbackActive?.filter((session) => (
        !session.parentSessionId || !children.succeededParents.has(session.parentSessionId)
      )));
      if (sameSessionList(state.activeSessions, nextActiveSessions)) {
        nextActiveSessions = state.activeSessions;
      }

      const reconciled = overlayMutationsSince(state, nextActiveSessions, nextArchivedSessions, baselineRevision);
      nextActiveSessions = reconciled.activeSessions;
      nextArchivedSessions = reconciled.archivedSessions;

      const nextSessionsByDirectory = nextActiveSessions === state.activeSessions
        ? state.sessionsByDirectory
        : buildSessionsByDirectory(nextActiveSessions);
      const activeChanged = nextActiveSessions !== state.activeSessions;
      const archivedChanged = nextArchivedSessions !== state.archivedSessions;
      const failedChildDiscoveryParents = new Set(state.failedChildDiscoveryParents);
      const discoveryErrors = new Map(state.discoveryErrors);
      for (const parentId of children.succeededParents) {
        if (failedChildDiscoveryParents.delete(parentId) && !fetched.failures[parentId]) discoveryErrors.delete(parentId);
      }
      for (const parentId of children.failedParents) {
        failedChildDiscoveryParents.add(parentId);
        discoveryErrors.set(parentId, 'SERVICE_UNAVAILABLE');
      }

      if (
        !activeChanged
        && !archivedChanged
        && nextSessionsByDirectory === state.sessionsByDirectory
        && children.failedParents.size === 0
        && ![...children.succeededParents].some((parentId) => state.failedChildDiscoveryParents.has(parentId))
      ) {
        return state;
      }

      return {
        failedChildDiscoveryParents,
        discoveryErrors,
        activeSessions: nextActiveSessions,
        archivedSessions: nextArchivedSessions,
        entityById: new Map([...nextActiveSessions, ...nextArchivedSessions].map((session) => [session.sessionId, session])),
        structure: activeChanged ? buildGlobalSessionStructure(nextActiveSessions) : state.structure,
        sessionsByDirectory: nextSessionsByDirectory,
        reviewTransferBySessionId: nextActiveSessions === state.activeSessions
          ? state.reviewTransferBySessionId
          : buildReviewTransferMap(nextActiveSessions),
      };
    });

    const state = get();
    raiseSessionOrderingBaselines(refreshedActiveIds.flatMap((sessionId) => {
      const session = state.entityById.get(sessionId);
      return session && session.archivedAt === undefined ? [session] : [];
    }));
    return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
  },
});
