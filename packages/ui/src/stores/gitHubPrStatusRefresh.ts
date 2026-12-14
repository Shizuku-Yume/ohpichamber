import type { StoreApi } from 'zustand';
import type { ChangeRequestStatus } from '@/lib/api/types';
import { runBackgroundNetworkTask } from '@/lib/background-network';
import { mapWithConcurrency } from '@/lib/concurrency';
import { getRuntimeKey } from '@/lib/runtime-switch';
import {
  createBoundEntryIdentity,
  getIdentityFromEntry,
  getParamsIdentity,
  getSourceControlStatusKey,
  getStatusChangeRequest,
  type PrRuntimeParams,
  type PrStatusEntry,
  type SourceControlStatus,
  type SourceControlStatusStore,
} from './gitHubPrStatusEntries';

const PR_REVALIDATE_TTL_MS = 90_000;
const PR_STATUS_REFRESH_CONCURRENCY = 4;

const PR_STATUS_NETWORK_CONCURRENCY = 2;
let prStatusNetworkActive = 0;
const prStatusNetworkWaiters: Array<() => void> = [];

const acquirePrStatusNetworkSlot = (): Promise<void> => {
  if (prStatusNetworkActive < PR_STATUS_NETWORK_CONCURRENCY) {
    prStatusNetworkActive += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    prStatusNetworkWaiters.push(resolve);
  });
};

const releasePrStatusNetworkSlot = (): void => {
  const next = prStatusNetworkWaiters.shift();
  if (next) {
    next();
    return;
  }
  prStatusNetworkActive = Math.max(0, prStatusNetworkActive - 1);
};

const withStatusAliases = (status: ChangeRequestStatus): SourceControlStatus => ({
  ...status,
  connected: true,
  pr: status.changeRequest,
  checks: status.ci?.summary,
  repo: status.project ? { ...status.project, repo: status.project.name } : null,
});

const getAuthChecked = (params: PrRuntimeParams): boolean => params.authChecked ?? false;
const getConnected = (params: PrRuntimeParams): boolean | null => params.connected ?? null;

const getSignatureFromEntry = (entry: PrStatusEntry | null | undefined): string | null => {
  const identity = getIdentityFromEntry(entry);
  if (!identity?.directory || !identity.branch) {
    return null;
  }
  return JSON.stringify([
    identity.runtimeKey, identity.provider, identity.instance, identity.directory, identity.branch, identity.remoteName ?? 'auto',
    identity.accountId, identity.repositoryId, identity.bindingRevision,
  ]);
};

const getKeysBySignature = (entries: Record<string, PrStatusEntry>, signature: string): string[] => {
  return Object.entries(entries)
    .filter(([, entry]) => getSignatureFromEntry(entry) === signature)
    .map(([key]) => key);
};

const getFetchableParams = (entry: PrStatusEntry | undefined) => {
  const params = entry?.params;
  if (!entry || !params?.canShow || !params.sourceControl?.changeRequestStatus || !params.readContext) return null;
  return {
    ...params,
    sourceControl: params.sourceControl,
    readContext: params.readContext,
    remoteName: params.remoteName ?? entry.resolvedRemoteName ?? entry.identity?.remoteName ?? null,
  };
};

type FetchableParams = NonNullable<ReturnType<typeof getFetchableParams>>;

const pickFetchParamsForSignature = (
  entries: SourceControlStatusStore['entries'],
  keys: string[],
  preferredKey: string,
): FetchableParams | null => {
  const preferred = getFetchableParams(entries[preferredKey]);
  if (preferred) return preferred;
  let fallback: FetchableParams | null = null;
  for (const key of keys) {
    const entry = entries[key];
    const params = getFetchableParams(entry);
    if (!params) continue;
    if (entry?.resolvedRemoteName) return params;
    if (!fallback || (!fallback.remoteName && params.remoteName)) fallback = params;
  }
  return fallback;
};

const refreshedEntry = (
  current: PrStatusEntry,
  response: ChangeRequestStatus,
  params: FetchableParams,
  runtimeKey: string,
): PrStatusEntry => {
  const lastRefreshAt = Date.now();
  const previousTime = current.status?.fetchedAt;
  if (previousTime != null && response.fetchedAt != null && response.fetchedAt < previousTime) {
    return { ...current, lastRefreshAt };
  }

  const previous = getStatusChangeRequest(current.status);
  const pull = response.changeRequest;
  const status = withStatusAliases(
    pull && previous && pull.number === previous.number && pull.url === previous.url
      && !pull.body?.trim() && previous.body?.trim()
      ? { ...response, changeRequest: { ...pull, body: previous.body } }
      : response,
  );
  const resolvedRemoteName = status.resolvedRemoteName ?? current.resolvedRemoteName ?? params.remoteName;
  const identity = getIdentityFromEntry(current) ?? createBoundEntryIdentity(params.readContext, params.branch, runtimeKey);
  return {
    ...current,
    status,
    lastRefreshAt,
    resolvedRemoteName,
    identity: { ...identity, remoteName: resolvedRemoteName ?? identity.remoteName },
  };
};

export const createPrStatusRefresh = (
  set: StoreApi<SourceControlStatusStore>['setState'],
  get: StoreApi<SourceControlStatusStore>['getState'],
): Pick<SourceControlStatusStore, 'refresh' | 'refreshTargets'> & { reset: () => void } => {
  const inFlightBySignature = new Map<string, symbol>();
  const lastRefreshBySignature = new Map<string, number>();
  let prRuntimeGeneration = 0;

  return {
    reset: () => {
      prRuntimeGeneration += 1;
      inFlightBySignature.clear();
      lastRefreshBySignature.clear();
    },
    refresh: async (key, options) => {
      const state = get();
      const entry = state.entries[key];
      const signature = getSignatureFromEntry(entry);

      if (!entry || !signature) {
        return;
      }
      const signatureKeys = getKeysBySignature(state.entries, signature);
      const hasExistingPr = signatureKeys.some((signatureKey) => Boolean(state.entries[signatureKey]?.status?.pr));
      if (options?.onlyExistingPr && !hasExistingPr) {
        return;
      }
      const lastRefreshAt = lastRefreshBySignature.get(signature) ?? 0;
      if (!options?.force && Date.now() - lastRefreshAt < PR_REVALIDATE_TTL_MS) {
        return;
      }
      if (inFlightBySignature.has(signature)) {
        return;
      }

      const params = pickFetchParamsForSignature(state.entries, signatureKeys, key);
      if (!params) {
        return;
      }

      const requestToken = Symbol(signature);
      const runtimeGeneration = prRuntimeGeneration;
      const paramsRevision = entry.paramsRevision;
      const runtimeKey = entry.params?.runtimeKey ?? entry.identity?.runtimeKey ?? getRuntimeKey();
      const isCurrent = () => (
        runtimeGeneration === prRuntimeGeneration
        && runtimeKey === getRuntimeKey()
        && inFlightBySignature.get(signature) === requestToken
        && get().entries[key]?.paramsRevision === paramsRevision
      );
      inFlightBySignature.set(signature, requestToken);

      const updateEntries = (update: (current: PrStatusEntry) => PrStatusEntry) => {
        set((prev) => {
          const entries = { ...prev.entries };
          for (const target of signatureKeys) {
            const current = entries[target];
            if (current && current.paramsRevision === state.entries[target]?.paramsRevision) {
              entries[target] = update(current);
            }
          }
          return { entries };
        });
      };
      const finish = (resolve: (current: PrStatusEntry) => PrStatusEntry) => {
        if (!isCurrent()) return;
        updateEntries((current) => ({
          ...resolve(current),
          isLoading: options?.silent ? current.isLoading : false,
          isInitialStatusResolved: options?.markInitialResolved === false ? current.isInitialStatusResolved : true,
        }));
      };

      const disconnected = getAuthChecked(params) && getConnected(params) === false;
      try {
        if (disconnected) {
          finish((current) => ({
            ...current,
            status: {
              identity: getParamsIdentity(params),
              connected: false,
              project: null,
              branch: params.branch,
              changeRequest: null,
              pr: null,
              repo: null,
            },
            error: null,
          }));
          return;
        }

        updateEntries((current) => ({ ...current, isLoading: options?.silent ? current.isLoading : true, error: null }));
        set((prev) => ({
          activeRequestCount: prev.activeRequestCount + 1,
          totalRequestCount: prev.totalRequestCount + 1,
        }));
        await acquirePrStatusNetworkSlot();
        let next: ChangeRequestStatus | null | undefined;
        try {
          next = await runBackgroundNetworkTask(async () => {
            if (!isCurrent()) return null;
            lastRefreshBySignature.set(signature, Date.now());
            return params.sourceControl.changeRequestStatus(params.readContext, params.branch, { force: options?.force });
          });
        } finally {
          releasePrStatusNetworkSlot();
        }
        if (next) finish((current) => refreshedEntry(current, next, params, runtimeKey));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        finish((current) => ({ ...current, error: message || 'Failed to load PR status' }));
      } finally {
        if (inFlightBySignature.get(signature) === requestToken) inFlightBySignature.delete(signature);
        if (!disconnected && runtimeGeneration === prRuntimeGeneration) {
          set((prev) => ({ activeRequestCount: Math.max(0, prev.activeRequestCount - 1) }));
        }
      }
    },

    refreshTargets: async (targets, options) => {
      const keys = Array.from(new Set(
        targets
          .map((target) => {
            const directory = target.context?.directory ?? target.directory?.trim() ?? '';
            const branch = target.branch.trim();
            if (!target.context || !directory || !branch) {
              return null;
            }
            return getSourceControlStatusKey(target.context, branch);
          })
          .filter((key): key is string => Boolean(key)),
      ));

      await mapWithConcurrency(keys, PR_STATUS_REFRESH_CONCURRENCY, (key) => get().refresh(key, options));
    },
  };
};
