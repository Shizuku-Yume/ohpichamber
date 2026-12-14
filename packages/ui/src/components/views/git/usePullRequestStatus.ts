import React from 'react';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useRepositoryHost } from '@/components/references/referenceSources';
import { useIsGitRepo } from '@/stores/useGitStore';
import { getSourceControlAuthKey, getSourceControlReadContextAuthState, useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import { getSourceControlStatusKey, useBranchTrackedPulls, useGitHubPrStatusStore } from '@/stores/useGitHubPrStatusStore';
import { useTrackedItems } from '@/lib/trackedItems/interest';
import type { Project, SourceControlAPI, SourceControlCapabilities, SourceControlReadContext } from '@/lib/api/types';
import { useI18n, type I18nKey, type I18nParams } from '@/lib/i18n';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useSourceControlDescriptorOf } from '@/lib/source-control/providers/registry';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { getDetectedUpstreamContextKey, loadDetectedUpstreamRepo } from './detectedUpstreamRepo';
import { reconcileUnknownMutationOutcome } from './sourceControlMutationOutcome';
import { joinProjectPath } from '@/lib/source-control/projectPath';
import type { PullRequestSectionProps } from './PullRequestSection';

const PR_ACTION_REFRESH_DELAYS_MS = [2_000, 5_000] as const;

function useDetectedUpstreamRepo(
  directory: string,
  sourceControl: SourceControlAPI,
  readContext: SourceControlReadContext | null,
) {
  const contextKey = readContext ? getDetectedUpstreamContextKey(readContext) : null;
  const [state, setState] = React.useState<{
    contextKey: string | null;
    detectedUpstream: Project | null;
    upstreamBranches: string[];
  }>({ contextKey: null, detectedUpstream: null, upstreamBranches: [] });

  React.useEffect(() => {
    if (!directory || !readContext || !contextKey) return;

    let cancelled = false;
    void (async () => {
      try {
        const result = await loadDetectedUpstreamRepo(sourceControl, readContext);
        if (!cancelled) setState({
          contextKey,
          detectedUpstream: result.upstream,
          upstreamBranches: result.branches,
        });
      } catch {
        // Preserve the last authoritative result for this context.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [contextKey, directory, readContext, sourceControl]);

  return state.contextKey === contextKey
    ? { detectedUpstream: state.detectedUpstream, upstreamBranches: state.upstreamBranches }
    : { detectedUpstream: null, upstreamBranches: [] };
}

export function usePullRequestStatus({ directory, branch, baseBranch }: PullRequestSectionProps) {
  const { t: translate } = useI18n();
  const repositoryHost = useRepositoryHost(directory);
  const descriptorOf = useSourceControlDescriptorOf();
  const hostDescriptor = descriptorOf(repositoryHost?.provider);
  const changeRequestTerm = hostDescriptor.terminology.changeRequest;
  const createByPush = hostDescriptor.features.createByPush;
  const t = React.useCallback(
    (key: I18nKey, params?: I18nParams) => translate(changeRequestCopy(key, changeRequestTerm), params),
    [changeRequestTerm, translate],
  );

  const { sourceControl } = useRuntimeAPIs();
  // The binding route answers 422 for a folder that is no repository, so its
  // read waits for the probe to say this folder is one.
  const isGitRepo = useIsGitRepo(directory);
  const sourceControlAuthEntries = useSourceControlAuthStore((state) => state.entries);

  const ensurePrStatusEntry = useGitHubPrStatusStore((state) => state.ensureEntry);
  const setPrStatusParams = useGitHubPrStatusStore((state) => state.setParams);
  const beginActiveSourceControlContextsLoad = useGitHubPrStatusStore((state) => state.beginActiveContextsLoad);
  const commitActiveSourceControlContexts = useGitHubPrStatusStore((state) => state.commitActiveContexts);
  const releaseActiveSourceControlContexts = useGitHubPrStatusStore((state) => state.releaseActiveContexts);
  const sourceControlContextsOwnerId = React.useId();
  const startPrStatusWatching = useGitHubPrStatusStore((state) => state.startWatching);
  const stopPrStatusWatching = useGitHubPrStatusStore((state) => state.stopWatching);
  const refreshPrStatus = useGitHubPrStatusStore((state) => state.refresh);

  const binding = useRepositoryBinding(directory, sourceControl, isGitRepo === true);
  const runtimeKey = binding.scope.runtimeKey;
  React.useEffect(() => {
    if (!directory) return;
    const capturedRuntimeKey = binding.scope.runtimeKey;
    const contextRequestId = beginActiveSourceControlContextsLoad(capturedRuntimeKey, directory, sourceControlContextsOwnerId);
    const activeContexts = binding.contexts.filter((context) => getSourceControlReadContextAuthState(
      sourceControlAuthEntries[getSourceControlAuthKey(context)], context,
    ).connected);
    commitActiveSourceControlContexts(capturedRuntimeKey, directory, sourceControlContextsOwnerId, contextRequestId, activeContexts);
    return () => {
      releaseActiveSourceControlContexts(capturedRuntimeKey, directory, sourceControlContextsOwnerId);
    };
  }, [beginActiveSourceControlContextsLoad, binding.contexts, binding.scope.runtimeKey, commitActiveSourceControlContexts, directory, releaseActiveSourceControlContexts, sourceControlAuthEntries, sourceControlContextsOwnerId]);
  const readContexts = binding.contexts;
  const readContext = readContexts[0] ?? null;

  const hostAuthChecked = useSourceControlAuthStore((state) => repositoryHost
    ? state.entries[getSourceControlAuthKey(repositoryHost)]?.hasChecked === true
    : false);
  const selectedRemoteName = readContext?.primaryRemote ?? null;
  const sourceControlAuthKey = React.useMemo(
    () => readContext ? getSourceControlAuthKey(readContext) : '',
    [readContext],
  );
  const sourceControlAuthEntry = useSourceControlAuthStore((state) => state.entries[sourceControlAuthKey]);
  const sourceControlAuth = readContext
    ? getSourceControlReadContextAuthState(sourceControlAuthEntry, readContext)
    : { authChecked: sourceControlAuthEntry?.hasChecked ?? false, connected: false };
  const sourceControlAuthChecked = sourceControlAuth.authChecked;
  const [capabilityReload, setCapabilityReload] = React.useState(0);
  const [capabilityState, setCapabilityState] = React.useState<
    | { key: string; status: 'loading' | 'error'; capabilities: null }
    | { key: string; status: 'ready'; capabilities: SourceControlCapabilities }
  >({ key: '', status: 'loading', capabilities: null });
  const { detectedUpstream, upstreamBranches } = useDetectedUpstreamRepo(
    directory,
    sourceControl,
    readContext,
  );

  React.useEffect(() => {
    if (!readContext) return;
    let cancelled = false;
    const key = getSourceControlAuthKey(readContext);
    setCapabilityState({ key, status: 'loading', capabilities: null });
    void sourceControl.capabilities(readContext)
      .then((capabilities) => {
        if (!cancelled) setCapabilityState({ key, status: 'ready', capabilities });
      })
      .catch(() => {
        if (!cancelled) setCapabilityState({ key, status: 'error', capabilities: null });
      });
    return () => {
      cancelled = true;
    };
  }, [capabilityReload, readContext, sourceControl]);

  const currentCapabilityState = capabilityState.key === sourceControlAuthKey ? capabilityState : null;
  const sourceControlCapabilities = currentCapabilityState?.status === 'ready'
    ? currentCapabilityState.capabilities
    : null;

  const isFork = detectedUpstream !== null;
  const canShow = Boolean(directory && branch && baseBranch && (branch !== baseBranch || isFork || createByPush));

  const prStatusKey = React.useMemo(
    () => readContext ? getSourceControlStatusKey(readContext, branch) : '',
    [branch, readContext],
  );
  const mutationScopeKeyRef = React.useRef(prStatusKey);
  mutationScopeKeyRef.current = prStatusKey;
  const isMutationScopeCurrent = React.useCallback((capturedRuntimeKey: string, capturedStatusKey: string) => (
    capturedRuntimeKey === getRuntimeKey() && capturedStatusKey === mutationScopeKeyRef.current
  ), []);
  const statusEntry = useGitHubPrStatusStore((state) => state.entries[prStatusKey]);
  const followedKeys = React.useMemo(() => (prStatusKey ? [prStatusKey] : []), [prStatusKey]);
  useTrackedItems(useBranchTrackedPulls(followedKeys));

  const isLoading = statusEntry?.isLoading ?? false;
  const status = sourceControlAuth.connected ? statusEntry?.status ?? null : null;
  const error = binding.error ? t('settings.sourceControl.instance.status.operationFailed') : statusEntry?.error ?? null;
  const isInitialStatusResolved = statusEntry?.isInitialStatusResolved ?? false;

  const pendingActionRefreshTimersRef = React.useRef<number[]>([]);

  const pr = status?.changeRequest ?? status?.pr ?? null;
  const statusIdentity = status?.identity ?? readContext;
  const statusProject = React.useMemo(() => status?.project ?? (status?.repo && statusIdentity
    ? { ...status.repo, ...statusIdentity, id: joinProjectPath(status.repo.owner, status.repo.repo), name: status.repo.repo }
    : null), [status?.project, status?.repo, statusIdentity]);
  const isHistoricalPr = pr?.state === 'merged' || pr?.state === 'closed';
  const livePr = isHistoricalPr ? null : pr;

  const checks = status?.ci?.summary ?? status?.checks ?? null;

  const [isManualRefreshing, setIsManualRefreshing] = React.useState(false);
  const manualRefreshMountedRef = React.useRef(true);
  React.useEffect(() => {
    manualRefreshMountedRef.current = true;
    return () => { manualRefreshMountedRef.current = false; };
  }, []);
  const refresh = React.useCallback(async (options?: { force?: boolean; onlyExistingPr?: boolean; silent?: boolean; markInitialResolved?: boolean }) => {
    await refreshPrStatus(prStatusKey, options);
  }, [prStatusKey, refreshPrStatus]);

  const scheduleActionRefresh = React.useCallback((capturedRuntimeKey: string, capturedStatusKey: string) => {
    pendingActionRefreshTimersRef.current.forEach((timerId) => {
      window.clearTimeout(timerId);
    });
    pendingActionRefreshTimersRef.current = PR_ACTION_REFRESH_DELAYS_MS.map((delayMs) => window.setTimeout(() => {
      if (!isMutationScopeCurrent(capturedRuntimeKey, capturedStatusKey)) return;
      void refreshPrStatus(capturedStatusKey, { force: true, silent: true, markInitialResolved: true });
    }, delayMs));
  }, [isMutationScopeCurrent, refreshPrStatus]);

  const reconcileUnknownOutcome = React.useCallback(async (
    error: Error,
    capturedRuntimeKey: string,
    capturedStatusKey: string,
  ): Promise<void> => {
    await reconcileUnknownMutationOutcome({
      error,
      isCurrent: () => isMutationScopeCurrent(capturedRuntimeKey, capturedStatusKey),
      refresh: () => refreshPrStatus(capturedStatusKey, { force: true, silent: true, markInitialResolved: true }),
      scheduleRefresh: () => scheduleActionRefresh(capturedRuntimeKey, capturedStatusKey),
    });
  }, [isMutationScopeCurrent, refreshPrStatus, scheduleActionRefresh]);

  React.useEffect(() => {
    if (!readContext || !prStatusKey) return;
    ensurePrStatusEntry(prStatusKey);
    setPrStatusParams(prStatusKey, {
      directory,
      branch,
      remoteName: readContext.primaryRemote,
      canShow,
      identity: readContext,
      readContext,
      sourceControl,
      authChecked: sourceControlAuth.authChecked,
      connected: sourceControlAuth.connected,
    });
  }, [
    branch,
    canShow,
    directory,
    ensurePrStatusEntry,
    prStatusKey,
    readContext,
    sourceControl,
    sourceControlAuth.authChecked,
    sourceControlAuth.connected,
    setPrStatusParams,
  ]);

  const PR_MANUAL_REFRESH_MIN_SPIN_MS = 600;
  const refreshManually = React.useCallback(async () => {
    if (isManualRefreshing) return;
    setIsManualRefreshing(true);
    const startedAt = Date.now();
    try {
      await refresh({ force: true });
      if (pr && status?.repo && statusIdentity) {
        const item = { owner: status.repo.owner, repo: status.repo.repo, number: pr.number };
        await sourceControl.refreshProviderReads(statusIdentity, { item }).catch(() => undefined);
      }
    } finally {
      const remaining = PR_MANUAL_REFRESH_MIN_SPIN_MS - (Date.now() - startedAt);
      if (remaining > 0) await new Promise((resolve) => window.setTimeout(resolve, remaining));
      if (manualRefreshMountedRef.current) setIsManualRefreshing(false);
    }
  }, [isManualRefreshing, pr, refresh, sourceControl, status?.repo, statusIdentity]);

  React.useEffect(() => {
    if (!readContext || !prStatusKey) return;
    startPrStatusWatching(prStatusKey);
    return () => {
      stopPrStatusWatching(prStatusKey);
    };
  }, [prStatusKey, readContext, startPrStatusWatching, stopPrStatusWatching]);

  React.useEffect(() => {
    if (!readContext || !prStatusKey || !sourceControlAuth.connected) return;
    void refresh({ markInitialResolved: true });
  }, [prStatusKey, readContext, refresh, sourceControlAuth.connected]);

  React.useEffect(() => {
    if (!canShow || !readContext || !sourceControlAuth.connected) {
      return;
    }
    void refresh({ force: true, silent: true, markInitialResolved: true });
  }, [canShow, readContext, refresh, sourceControlAuth.connected]);

  React.useEffect(() => {
    const refreshWhenStale = () => {
      const lastRefreshAt = useGitHubPrStatusStore.getState().entries[prStatusKey]?.lastRefreshAt ?? 0;
      if (Date.now() - lastRefreshAt > 60_000) {
        void refresh({ force: true, silent: true });
      }
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      refreshWhenStale();
    };

    window.addEventListener('focus', refreshWhenStale);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refreshWhenStale);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [prStatusKey, refresh]);

  React.useEffect(() => {
    if (sourceControlAuthChecked && !sourceControlAuth.connected) {
      void refresh({ force: true, silent: true, markInitialResolved: true });
    }
  }, [refresh, sourceControlAuth.connected, sourceControlAuthChecked]);

  React.useEffect(() => {
    return () => {
      pendingActionRefreshTimersRef.current.forEach((timerId) => {
        window.clearTimeout(timerId);
      });
      pendingActionRefreshTimersRef.current = [];
    };
  }, [prStatusKey, runtimeKey]);

  return {
    t, repositoryHost, descriptorOf, createByPush, binding, readContext, hostAuthChecked, sourceControlAuthChecked,
    selectedRemoteName, detectedUpstream, upstreamBranches, canShow, prStatusKey, sourceControlCapabilities,
    capabilitiesUnavailable: currentCapabilityState?.status === 'error',
    retryCapabilities: () => setCapabilityReload((value) => value + 1),
    status, pr, statusProject, statusIdentity, livePr, isHistoricalPr, checks, error, isLoading, isInitialStatusResolved,
    isManualRefreshing, refreshManually, refresh, scheduleActionRefresh, isMutationScopeCurrent, reconcileUnknownOutcome,
  };
}

export type PullRequestStatus = ReturnType<typeof usePullRequestStatus>;
