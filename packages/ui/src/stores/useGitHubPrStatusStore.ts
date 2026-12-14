import React from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ChangeRequestLiveSummary, SourceControlReadContext } from '@/lib/api/types';
import { hasSameSourceControlReadContext } from '@/lib/source-control/identity';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { trackedItemKey, type TrackedThread } from '@/lib/trackedItems/model';
import {
  boundEntries,
  createEntry,
  getIdentityFromEntry,
  mergeParams,
  parseStatusKey,
  type PrStatusEntry,
  type SourceControlStatusStore,
} from './gitHubPrStatusEntries';
import {
  findResolvedSiblingEntry,
  getActiveContexts,
  getActiveContextsDirectoryKey,
  getFreshestSourceControlEntryForBranch,
} from './gitHubPrStatusBranches';
import { prStatusPersistence } from './gitHubPrStatusPersistence';
import { createPrStatusRefresh } from './gitHubPrStatusRefresh';
import { applyLiveSummary, getBranchTrackedPull, getCachedPrSummary, type PrVisualSummary } from './gitHubPrStatusSummaries';

export { getGitHubPrStatusKey, getSourceControlStatusKey, type SourceControlStatus } from './gitHubPrStatusEntries';
export {
  getActiveSourceControlStatusKeys,
  getBoundStatusKeysForBranches,
  getFreshestActiveSourceControlStatusForBranch,
  getFreshestBranchStatusForDirectory,
  getFreshestSourceControlStatusForBranch,
} from './gitHubPrStatusBranches';
export { getBranchTrackedPull, getLinkedChangeRequestVisualSummary, type PrVisualSummary } from './gitHubPrStatusSummaries';

const PR_BOOTSTRAP_RETRY_DELAYS_MS = [2_000, 5_000] as const;
const WATCH_RETURN_FLOOR_MS = 60_000;

const timers = new Map<string, number>();
const bootstrapTimers = new Map<string, number[]>();
let activeContextsRequestId = 0;
const activeContextsRequestsByDirectory = new Map<string, Map<string, number>>();
const activeContextsCommitByDirectory = new Map<string, number>();

const hasSameReadContexts = (left: SourceControlReadContext[], right: SourceControlReadContext[]): boolean => (
  left.length === right.length && left.every((context, index) => {
    const candidate = right[index];
    return candidate !== undefined && hasSameSourceControlReadContext(context, candidate);
  })
);

export const useGitHubPrStatusStore = create<SourceControlStatusStore>()(
  persist(
    (set, get) => {
      const { refresh, refreshTargets, reset } = createPrStatusRefresh(set, get);
      return {
        refresh,
        refreshTargets,
        entries: {},
        activeContextRegistrations: {},
        activeRequestCount: 0,
        totalRequestCount: 0,

        resetForRuntimeSwitch: () => {
          reset();
          for (const timerId of timers.values()) window.clearInterval(timerId);
          for (const timerIds of bootstrapTimers.values()) timerIds.forEach((timerId) => window.clearTimeout(timerId));
          timers.clear();
          bootstrapTimers.clear();
          activeContextsRequestsByDirectory.clear();
          activeContextsCommitByDirectory.clear();
          set((state) => ({
            activeRequestCount: 0,
            activeContextRegistrations: {},
            entries: Object.fromEntries(Object.entries(state.entries).map(([key, entry]) => [key, {
              ...entry,
              watchers: 0,
              isLoading: false,
              params: null,
              paramsRevision: entry.paramsRevision + 1,
            }])),
          }));
        },

        beginActiveContextsLoad: (runtimeKey, directory, ownerId) => {
          const directoryKey = getActiveContextsDirectoryKey(runtimeKey, directory);
          const requestId = ++activeContextsRequestId;
          const requests = activeContextsRequestsByDirectory.get(directoryKey) ?? new Map<string, number>();
          requests.set(ownerId, requestId);
          activeContextsRequestsByDirectory.set(directoryKey, requests);
          return requestId;
        },

        commitActiveContexts: (runtimeKey, directory, ownerId, requestId, contexts) => {
          const directoryKey = getActiveContextsDirectoryKey(runtimeKey, directory);
          const requests = activeContextsRequestsByDirectory.get(directoryKey);
          const latestPendingRequestId = requests ? Math.max(...requests.values()) : 0;
          const latestCommittedRequestId = activeContextsCommitByDirectory.get(directoryKey) ?? 0;
          if (requests?.get(ownerId) !== requestId
            || latestPendingRequestId !== requestId
            || latestCommittedRequestId > requestId) {
            return false;
          }
          activeContextsCommitByDirectory.set(directoryKey, requestId);
          set((state) => {
            const directoryRegistrations = state.activeContextRegistrations[directoryKey] ?? {};
            if (directoryRegistrations[ownerId]
              && Object.values(directoryRegistrations).every((registration) => hasSameReadContexts(registration.contexts, contexts))) {
              return state;
            }

            const activeOwnerIds = [...Object.keys(directoryRegistrations), ownerId];
            return {
              activeContextRegistrations: {
                ...state.activeContextRegistrations,
                [directoryKey]: Object.fromEntries(
                  activeOwnerIds.map((activeOwnerId) => [activeOwnerId, { requestId, contexts }]),
                ),
              },
            };
          });
          return true;
        },

        releaseActiveContexts: (runtimeKey, directory, ownerId) => {
          const directoryKey = getActiveContextsDirectoryKey(runtimeKey, directory);
          const requests = activeContextsRequestsByDirectory.get(directoryKey);
          requests?.delete(ownerId);
          if (requests?.size === 0) {
            activeContextsRequestsByDirectory.delete(directoryKey);
          }
          set((state) => {
            if (!state.activeContextRegistrations[directoryKey]?.[ownerId]) return state;
            const registrations = { ...state.activeContextRegistrations };
            const directoryRegistrations = { ...registrations[directoryKey] };
            delete directoryRegistrations[ownerId];
            if (Object.keys(directoryRegistrations).length === 0) {
              delete registrations[directoryKey];
            } else {
              registrations[directoryKey] = directoryRegistrations;
            }
            return { activeContextRegistrations: registrations };
          });
        },

        ensureEntry: (key) => {
          set((state) => {
            if (state.entries[key]) {
              return state;
            }
            const sibling = findResolvedSiblingEntry(state.entries, key);
            const seeded: PrStatusEntry = sibling
              ? {
                ...createEntry(),
                status: sibling.status,
                isInitialStatusResolved: true,
                resolvedRemoteName: sibling.resolvedRemoteName ?? sibling.status?.resolvedRemoteName ?? null,
              }
              : createEntry();
            return {
              entries: boundEntries({
                ...state.entries,
                [key]: seeded,
              }, key),
            };
          });
        },

        setParams: (key, params) => {
          set((state) => {
            const current = state.entries[key] ?? createEntry();
            const target = parseStatusKey(key);
            const entries = { ...state.entries };
            if (target && !target.accountId) {
              for (const [entryKey, entry] of Object.entries(entries)) {
                if (entryKey === key || entry.watchers > 0 || !entry.status) continue;
                const parsed = parseStatusKey(entryKey);
                if (!parsed
                  || parsed.runtimeKey !== target.runtimeKey
                  || parsed.directory !== target.directory
                  || parsed.branch !== target.branch) continue;
                const sameAuthority = target.accountId
                  ? parsed.provider === target.provider
                  && parsed.instance === target.instance
                  && parsed.accountId === target.accountId
                  && parsed.repositoryId === target.repositoryId
                  && parsed.bindingRevision === target.bindingRevision
                  : parsed.provider === target.provider && parsed.instance === target.instance;
                if (sameAuthority) continue;
                entries[entryKey] = { ...entry, status: null, isInitialStatusResolved: false };
              }
            }
            return {
              entries: { ...entries, [key]: mergeParams(current, params) },
            };
          });
        },

        startWatching: (key) => {
          set((state) => {
            const current = state.entries[key] ?? createEntry();
            return {
              entries: {
                ...state.entries,
                [key]: {
                  ...current,
                  watchers: current.watchers + 1,
                },
              },
            };
          });

          if (timers.has(key)) {
            return;
          }

          const runBootstrapRefresh = (delayMs: number) => {
            const timerId = window.setTimeout(() => {
              if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
                return;
              }
              const entry = get().entries[key];
              if (!entry || entry.watchers <= 0) {
                return;
              }
              if (entry.status?.pr) {
                return;
              }
              void get().refresh(key, { force: true, silent: true, markInitialResolved: true });
            }, delayMs);
            const existing = bootstrapTimers.get(key) ?? [];
            existing.push(timerId);
            bootstrapTimers.set(key, existing);
          };

          void get().refresh(key, { force: true, silent: true, markInitialResolved: true });
          PR_BOOTSTRAP_RETRY_DELAYS_MS.forEach((delay) => runBootstrapRefresh(delay));

          timers.set(key, 0);
        },

        noteBranchActivity: (directory) => {
          for (const [key, entry] of Object.entries(get().entries)) {
            if (entry.watchers > 0 && getIdentityFromEntry(entry)?.directory === directory) {
              void get().refresh(key, { force: true, silent: true, markInitialResolved: true });
            }
          }
        },

        noteWindowReturned: () => {
          const floor = Date.now() - WATCH_RETURN_FLOOR_MS;
          for (const [key, entry] of Object.entries(get().entries)) {
            if (entry.watchers > 0 && Math.max(entry.lastRefreshAt, entry.lastDiscoveryPollAt) < floor) {
              void get().refresh(key, { force: true, silent: true, markInitialResolved: true });
            }
          }
        },

        stopWatching: (key) => {
          set((state) => {
            const current = state.entries[key];
            if (!current) {
              return state;
            }

            const watchers = Math.max(0, current.watchers - 1);
            return {
              entries: {
                ...state.entries,
                [key]: {
                  ...current,
                  watchers,
                },
              },
            };
          });

          const entry = get().entries[key];
          if (entry && entry.watchers > 0) {
            return;
          }

          const timerId = timers.get(key);
          if (typeof timerId === 'number') {
            window.clearInterval(timerId);
          }
          timers.delete(key);

          const pendingBootstrapTimers = bootstrapTimers.get(key);
          if (pendingBootstrapTimers && pendingBootstrapTimers.length > 0) {
            pendingBootstrapTimers.forEach((id) => {
              window.clearTimeout(id);
            });
          }
          bootstrapTimers.delete(key);
        },

        applyTrackedPulls: (records) => {
          const states = new Map<string, { state: ChangeRequestLiveSummary; fetchedAt: number }>();
          for (const { key, record } of records) {
            if (record.type === 'pull' && record.item.accountId && record.state) states.set(key, { state: record.state, fetchedAt: record.fetchedAt });
          }
          if (states.size === 0) return;
          set((prev) => {
            let nextEntries: Record<string, PrStatusEntry> | null = null;
            for (const [key, entry] of Object.entries(prev.entries)) {
              const target = getBranchTrackedPull(entry);
              const live = target ? states.get(trackedItemKey(target)) : undefined;
              if (!live || !entry.status || (entry.status.fetchedAt ?? 0) > live.fetchedAt) continue;
              const status = applyLiveSummary(entry.status, live.state, live.fetchedAt);
              if (!status) continue;
              nextEntries = nextEntries ?? { ...prev.entries };
              nextEntries[key] = { ...entry, status, lastRefreshAt: Date.now() };
            }
            return nextEntries ? { entries: nextEntries } : prev;
          });
        },

        updateStatus: (key, updater) => {
          set((state) => {
            const current = state.entries[key] ?? createEntry();
            return {
              entries: {
                ...state.entries,
                [key]: {
                  ...current,
                  status: updater(current.status),
                },
              },
            };
          });
        },

        clearDirectoryStatus: (directory) => {
          set((state) => {
            let changed = false;
            const entries = { ...state.entries };
            for (const [key, entry] of Object.entries(entries)) {
              if (parseStatusKey(key)?.directory !== directory
                || (!entry.status && !entry.isInitialStatusResolved && !entry.params)) continue;
              entries[key] = {
                ...entry,
                status: null,
                isLoading: false,
                isInitialStatusResolved: false,
                params: null,
                paramsRevision: entry.paramsRevision + 1,
              };
              changed = true;
            }
            return changed ? { entries } : state;
          });
        },
      };
    },
    prStatusPersistence,
  ),
);

export const useFreshestSourceControlVisualSummaryForBranch = (
  directory: string | null,
  branch: string | null,
): PrVisualSummary | null => {
  const cacheKey = directory && branch ? JSON.stringify(['source-control-branch', getRuntimeKey(), directory, branch]) : null;
  return useGitHubPrStatusStore((state) => {
    if (!directory || !branch || !cacheKey) return null;
    const directoryKey = getActiveContextsDirectoryKey(getRuntimeKey(), directory);
    const contexts = getActiveContexts(state.activeContextRegistrations[directoryKey]);
    const entry = getFreshestSourceControlEntryForBranch(state.entries, contexts, branch);
    return getCachedPrSummary(cacheKey, entry?.status, entry?.identity?.provider ?? null);
  });
};

export const useBranchTrackedPulls = (keys: readonly string[]): TrackedThread<'pull'>[] => {
  const followed = (entries: Record<string, PrStatusEntry>) => keys.flatMap((key) => {
    const target = getBranchTrackedPull(entries[key]);
    return target ? [target] : [];
  });
  const signature = useGitHubPrStatusStore((state) => followed(state.entries).map(trackedItemKey).join('\n'));
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  return React.useMemo(() => followed(useGitHubPrStatusStore.getState().entries), [keys, signature]);
};
