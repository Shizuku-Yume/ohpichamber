import React from 'react';
import { create } from 'zustand';

import type { UsageStats, UsageToolsResponse } from '@ohpichamber/agent-contract';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import type { SourceControlBindingRead, SourceControlProviderBinding } from '@/lib/source-control/types';
import { getSourceControlAuthKey, useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import { canonicalClient } from '@/api/canonicalClient';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';

import { isPreset, isSameLocalDay, rangeWindow, type CustomRange, type UsageRange } from './usageStatsModel';

/**
 * In-memory cache of Stats page reports for the app session, one entry per
 * (runtime, time zone, range, project, provider). Reopening the page or going back to a filter
 * shows the cached report without refetching; only a key with nothing cached
 * loads on its own, and the refresh button forces a new read. A runtime
 * switch drops every entry and ignores answers still in flight.
 *
 * `7d`/`30d` are relative to now: an entry reports the range it was fetched
 * for (`stats.range`) and when (`fetchedAt`), which the page shows.
 *
 * `1d` is the one range that expires: its name says today, so a report read on
 * an earlier local day is dropped and read again, whether or not it was forced.
 */

export type UsageStatsRequest = { range: UsageRange; projectDirectory: string | null; providerId?: string | null };
export type UsageStatsEntry = {
  stats: UsageStats | null;
  fetchedAt: number | null;
  loading: boolean;
  error: string | null;
};

type ReportWindow = ReturnType<typeof rangeWindow> & { timezone: string };
export type UsageStatsFetcher = (request: UsageStatsRequest, signal: AbortSignal, window: ReportWindow) => Promise<UsageStats>;

export type UsageToolsEntry = {
  tools: UsageToolsResponse | null;
  loading: boolean;
  error: string | null;
};

export type UsageToolsFetcher = (
  request: UsageStatsRequest,
  range: UsageStats['range'],
  signal: AbortSignal,
  timezone: string,
) => Promise<UsageToolsResponse>;

export const viewerTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export const usageStatsKey = (runtimeKey: string, request: UsageStatsRequest, timezone = viewerTimeZone()): string => {
  const { range, providerId, projectDirectory } = request;
  return JSON.stringify([runtimeKey, timezone, isPreset(range) ? range : [range.start, range.end], projectDirectory, providerId ?? null]);
};

type UsageStatsStore = {
  entries: Record<string, UsageStatsEntry>;
  range: UsageRange;
  lastCustom: CustomRange | null;
  setRange: (range: UsageRange) => void;
  selectedProvider: string | null;
  setSelectedProvider: (provider: string | null) => void;
  settingsRefreshRequest: number;
  refreshSettingsReport: () => void;
  /**
   * Loads a report for the request under the current runtime. Without `force`
   * this only reads a key that has no report, no error and no read running,
   * or whose `1d` report is from an earlier local day.
   */
  load: (request: UsageStatsRequest, options?: { force?: boolean }) => Promise<void>;
  toolEntries: Record<string, UsageToolsEntry>;
  toolsRequested: boolean;
  loadTools: (request: UsageStatsRequest, options?: { force?: boolean; timezone?: string }) => Promise<void>;
  reset: () => void;
};

type UsageScope = {
  directory: string;
  projectId: string;
  workspaceId?: string;
  shared?: {
    count: number;
    authority: string;
    account: SourceControlProviderBinding;
  };
};

const reportScopes = new WeakMap<UsageStats['range'], UsageScope>();
const accountIsCurrent = (provider: SourceControlProviderBinding) => {
  const entry = useSourceControlAuthStore.getState().entries[getSourceControlAuthKey(provider)];
  return entry?.hasChecked && !entry.isLoading && entry.status?.status === 'connected'
    && entry.status.accounts.some((account) => account.id === provider.accountId && account.current
      && account.status === 'valid' && account.usable !== false && account.providerUserStatus === 'available');
};

function boundRepository(read: SourceControlBindingRead) {
  const { repository, binding } = read;
  if (read.status !== 'bound' || !binding || binding.state !== 'bound' || repository.bare
    || !repository.repositoryId || repository.repositoryId !== binding.repositoryId
    || binding.revision !== read.revision || binding.configRevision !== repository.configRevision
    || binding.providers.length !== 1) return null;
  const provider = binding.providers[0];
  if (provider.readiness !== 'ready' || !provider.endpoint || !provider.accountId
    || !provider.instance || !provider.provider || !accountIsCurrent(provider)) return null;
  const { accountId, instance, primaryRemote } = provider;
  return {
    account: { provider: provider.provider, instance, accountId, primaryRemote },
    repositoryId: repository.repositoryId,
    revision: binding.revision,
  };
}

async function resolveUsageScope(directory: string, signal: AbortSignal): Promise<UsageScope> {
  const { workspaceId, projectId } = await canonicalClient.resolveWorkspace(directory, { signal });
  signal.throwIfAborted();
  const local = { directory, projectId, workspaceId };
  const apis = getRegisteredRuntimeAPIs();
  if (!apis) return local;
  try {
    const worktrees = await apis.git.listGitWorktrees(directory);
    signal.throwIfAborted();
    const paths = new Set(worktrees.filter((worktree) => !worktree.prunable).map((worktree) => worktree.path));
    if (paths.size < 2 || !paths.has(directory)) return local;
    const selected = boundRepository(await apis.sourceControl.repositoryBinding(directory));
    signal.throwIfAborted();
    if (!selected) return local;
    const inventory = await canonicalClient.listWorkspaces(projectId);
    signal.throwIfAborted();
    const ids = new Set(inventory.items.map((item) => item.workspaceId));
    if (Object.keys(inventory.errors).length || inventory.items.some((item) => item.projectId !== projectId)
      || ids.size !== inventory.items.length || ids.size !== paths.size || !ids.has(workspaceId)) return local;
    const unmatched = new Set(ids);
    unmatched.delete(workspaceId);
    for (const path of paths) {
      if (path === directory) continue;
      const member = await canonicalClient.resolveWorkspace(path, { signal });
      signal.throwIfAborted();
      if (member.projectId !== projectId || !unmatched.delete(member.workspaceId)) return local;
      const checkout = boundRepository(await apis.sourceControl.repositoryBinding(path));
      signal.throwIfAborted();
      if (!checkout || checkout.repositoryId !== selected.repositoryId || checkout.revision !== selected.revision
        || checkout.account.provider !== selected.account.provider || checkout.account.instance !== selected.account.instance
        || checkout.account.accountId !== selected.account.accountId || checkout.account.primaryRemote !== selected.account.primaryRemote) return local;
    }
    if (unmatched.size || !accountIsCurrent(selected.account)) return local;
    const authority = JSON.stringify([getRuntimeKey(), projectId, workspaceId, selected, [...ids].sort()]);
    return { directory, projectId, shared: { count: ids.size, authority, account: selected.account } };
  } catch {
    signal.throwIfAborted();
    console.warn('[usage] Repository membership unavailable; using only the selected workspace.');
    return local;
  }
}

const sameScope = (left?: UsageScope, right?: UsageScope) =>
  left?.directory === right?.directory && left?.projectId === right?.projectId && left?.workspaceId === right?.workspaceId
  && left?.shared?.authority === right?.shared?.authority;

class ScopeChanged extends Error {
  constructor() { super('Usage scope changed. Refresh the report.'); }
}

async function verifySharedScope(scope: UsageScope | undefined, signal: AbortSignal) {
  if (scope?.shared && !sameScope(scope, await resolveUsageScope(scope.directory, signal))) throw new ScopeChanged();
}

const fetchFromCanonical: UsageStatsFetcher = async ({ projectDirectory, providerId }, signal, window) => {
  const scope = projectDirectory ? await resolveUsageScope(projectDirectory, signal) : undefined;
  signal.throwIfAborted();
  const stats = await canonicalClient.getUsageStats({
    ...window,
    workspaceId: scope?.workspaceId, projectId: scope?.projectId,
    providerId: providerId ?? undefined,
  }, { signal });
  signal.throwIfAborted();
  await verifySharedScope(scope, signal);
  if (scope) reportScopes.set(stats.range, scope);
  return stats;
};

const fetchToolsFromCanonical: UsageToolsFetcher = async ({ projectDirectory, providerId }, window, signal, timezone) => {
  const scope = projectDirectory ? await resolveUsageScope(projectDirectory, signal) : undefined;
  signal.throwIfAborted();
  if (!sameScope(scope, reportScopes.get(window))) throw new ScopeChanged();
  const tools = await canonicalClient.getUsageTools({
    from: window.from, to: window.to, timezone, providerId: providerId ?? undefined,
    workspaceId: scope?.workspaceId, projectId: scope?.projectId,
  }, { signal });
  signal.throwIfAborted();
  await verifySharedScope(scope, signal);
  return tools;
};

const isExpiredToday = (request: UsageStatsRequest, entry: UsageStatsEntry | undefined, at: number): boolean =>
  request.range === '1d' && entry?.fetchedAt != null && !isSameLocalDay(entry.fetchedAt, at);

export function createUsageStatsStore(
  fetcher: UsageStatsFetcher,
  runtimeKey: () => string,
  now: () => number = Date.now,
  toolsFetcher: UsageToolsFetcher = fetchToolsFromCanonical,
) {
  let controller = new AbortController();
  const currentToolReads = new Map<string, symbol>();

  return create<UsageStatsStore>()((set, get) => {
    const patch = (key: string, next: Partial<UsageStatsEntry>) =>
      set((state) => {
        const previous = state.entries[key] ?? { stats: null, fetchedAt: null, loading: false, error: null };
        return { entries: { ...state.entries, [key]: { ...previous, ...next } } };
      });

    const patchTools = (key: string, next: Partial<UsageToolsEntry>) =>
      set((state) => {
        const previous = state.toolEntries[key] ?? { tools: null, loading: false, error: null };
        return { toolEntries: { ...state.toolEntries, [key]: { ...previous, ...next } } };
      });

    const discardScope = (key: string, error: string | null) => {
      currentToolReads.delete(key);
      set((state) => {
        const { [key]: _tools, ...toolEntries } = state.toolEntries;
        return { toolEntries };
      });
      if (error) patch(key, { stats: null, fetchedAt: null, loading: false, error });
    };

    return {
      entries: {},
      toolEntries: {},
      toolsRequested: false,
      range: '30d',
      lastCustom: null,
      setRange: (range) => set(isPreset(range) ? { range } : { range, lastCustom: range }),
      selectedProvider: null,
      setSelectedProvider: (provider) => set({ selectedProvider: provider }),
      settingsRefreshRequest: 0,
      refreshSettingsReport: () => set((state) => ({ settingsRefreshRequest: state.settingsRefreshRequest + 1 })),
      load: async (request, options) => {
        const runtime = runtimeKey();
        const timezone = viewerTimeZone();
        const key = usageStatsKey(runtime, request, timezone);
        const entry = get().entries[key];
        if (entry?.loading) return;
        const startedAt = now();
        const expired = isExpiredToday(request, entry, startedAt);
        if (!options?.force && !expired && (entry?.stats || entry?.error)) return;

        const { signal } = controller;
        if (expired) {
          patch(key, { stats: null, fetchedAt: null, loading: true, error: null });
          currentToolReads.delete(key);
          set((state) => {
            const { [key]: _expiredTools, ...toolEntries } = state.toolEntries;
            return { toolEntries };
          });
        } else {
          patch(key, { loading: true });
        }
        try {
          const stats = await fetcher(request, signal, { ...rangeWindow(request.range, new Date(startedAt)), timezone });
          if (signal.aborted || runtimeKey() !== runtime) return;
          // Written under the key the read started for: switching filters
          // while it runs never lets it land on another filter.
          if (entry?.stats && !sameScope(reportScopes.get(entry.stats.range), reportScopes.get(stats.range))) discardScope(key, null);
          patch(key, { stats, fetchedAt: startedAt, loading: false, error: null });
          // A refreshed report moves the window: any tool read still in flight
          // answered for the old one and must not land, and the tools shown
          // follow the report that is now on screen.
          if (get().toolsRequested) {
            currentToolReads.delete(key);
            if (get().toolEntries[key]) patchTools(key, { loading: false });
            void get().loadTools(request, { force: true, timezone });
          }
        } catch (error) {
          if (signal.aborted || runtimeKey() !== runtime) return;
          if (error instanceof ScopeChanged || (entry?.stats && reportScopes.get(entry.stats.range)?.shared)) {
            return discardScope(key, error instanceof Error ? error.message : String(error));
          }
          // A failed read keeps the last report; it never becomes zeros.
          patch(key, { loading: false, error: error instanceof Error ? error.message : String(error) });
        }
      },

      loadTools: async (request, options) => {
        const runtime = runtimeKey();
        const timezone = options?.timezone ?? viewerTimeZone();
        const key = usageStatsKey(runtime, request, timezone);
        const window = get().entries[key]?.stats?.range;
        if (!window) return;
        set({ toolsRequested: true });
        const entry = get().toolEntries[key];
        if (entry?.loading) return;
        if (!options?.force && (entry?.tools || entry?.error)) return;

        const { signal } = controller;
        const read = Symbol('usage tools read');
        currentToolReads.set(key, read);
        const isDropped = () => signal.aborted || runtimeKey() !== runtime || currentToolReads.get(key) !== read;
        // The report may have moved window without superseding this read (a
        // refresh that started after it): its answer names the old bounds.
        const windowMoved = () => get().entries[key]?.stats?.range !== window;
        patchTools(key, { loading: true });
        try {
          const tools = await toolsFetcher(request, window, signal, timezone);
          if (isDropped()) return;
          if (windowMoved()) {
            patchTools(key, { loading: false });
            void get().loadTools(request, { force: true, timezone });
            return;
          }
          patchTools(key, { tools, loading: false, error: null });
        } catch (error) {
          if (isDropped()) return;
          if (windowMoved()) {
            patchTools(key, { loading: false });
            void get().loadTools(request, { force: true, timezone });
            return;
          }
          if (error instanceof ScopeChanged || reportScopes.get(window)?.shared) {
            return discardScope(key, error instanceof Error ? error.message : String(error));
          }
          patchTools(key, { loading: false, error: error instanceof Error ? error.message : String(error) });
        }
      },

      reset: () => {
        controller.abort();
        controller = new AbortController();
        set({ entries: {}, toolEntries: {}, selectedProvider: null });
      },
    };
  });
}

export const useUsageStatsStore = createUsageStatsStore(fetchFromCanonical, getRuntimeKey);

const TODAY_CHECK_INTERVAL_MS = 60_000;

export function useTodayRollover(enabled: boolean, load: () => void): void {
  React.useEffect(() => {
    if (!enabled) return undefined;
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') load();
    };
    const interval = window.setInterval(load, TODAY_CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, load]);
}

export const selectUsageToolsEntry = (
  state: Pick<UsageStatsStore, 'toolEntries'>,
  request: UsageStatsRequest,
  timezone = viewerTimeZone(),
): UsageToolsEntry | undefined => state.toolEntries[usageStatsKey(getRuntimeKey(), request, timezone)];

export const selectUsageStatsEntry = (
  state: Pick<UsageStatsStore, 'entries'>,
  request: UsageStatsRequest,
  timezone = viewerTimeZone(),
): UsageStatsEntry | undefined => state.entries[usageStatsKey(getRuntimeKey(), request, timezone)];

subscribeRuntimeEndpointChanged(() => useUsageStatsStore.getState().reset());

export const selectSharedUsageCheckoutCount = (state: Pick<UsageStatsStore, 'entries'>, directory: string): number => {
  let latest: UsageStatsEntry | undefined;
  for (const entry of Object.values(state.entries)) {
    if (!entry.stats || reportScopes.get(entry.stats.range)?.directory !== directory) continue;
    if (!latest || (entry.fetchedAt ?? 0) >= (latest.fetchedAt ?? 0)) latest = entry;
  }
  if (!latest?.stats || latest.error || latest.loading || latest.stats.partial) return 0;
  return reportScopes.get(latest.stats.range)?.shared?.count ?? 0;
};

useSourceControlAuthStore.subscribe((state, previous) => {
  if (state.entries === previous.entries) return;
  const usage = useUsageStatsStore.getState();
  for (const entry of Object.values(usage.entries)) {
    const shared = entry.stats && reportScopes.get(entry.stats.range)?.shared;
    if (shared && !accountIsCurrent(shared.account)) {
      usage.reset();
      return;
    }
  }
});
