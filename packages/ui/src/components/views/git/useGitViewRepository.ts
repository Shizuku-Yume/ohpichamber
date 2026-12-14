import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useShallow } from 'zustand/react/shallow';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { normalizePath } from '@/lib/pathNormalization';
import { useGitStore, useGitStatus, useGitBranches, useGitLog, useIsGitRepo, useGitLoadingStatus } from '@/stores/useGitStore';
import { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { useWorktreeBootstrapPending } from '@/hooks/useWorktreeBootstrapPending';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useWorkingDiffFreshness } from './useWorkingDiffFreshness';
import { useDetectedWorktreeMetadata } from '@/hooks/useDetectedWorktreeRoot';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { getSessionWorktreeRepairActions } from '@/sync/session-worktree-contract';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { findWorktreeHoldingDirectory } from '@/lib/worktrees/worktreePaths';
import { getGitWorktreeBootstrapStatus } from '@/lib/gitApi';
import { useGitConflictActions } from './useGitConflictActions';
import { useGitRepositoryRefresh } from './useGitRepositoryRefresh';

export function useGitViewRepository(isActive: boolean) {
 const { git, sourceControl } = useRuntimeAPIs();

 // The panel's tabs belong to the open view's folder; the repository shown is the same folder.
 const panelDirectory = useEffectiveDirectory();
 const currentDirectory = panelDirectory ?? undefined;
 const [worktreeBootstrapSnapshot, setWorktreeBootstrapSnapshot] = React.useState<{
  directory: string;
  status: 'pending' | 'ready' | 'failed' | null;
 } | null>(null);
 const [postBootstrapRefresh, setPostBootstrapRefresh] = React.useState<{
  directory: string;
  status: 'refreshing' | 'failed';
 } | null>(null);
 const currentSessionId = useSessionUIStore((s) => s.currentSessionId);
 const newSessionDraft = useSessionUIStore((s) => s.newSessionDraft);
 const setDraftBootstrapPendingDirectory = useSessionUIStore((s) => s.setDraftBootstrapPendingDirectory);
 const worktreeMap = useSessionWorktreeStore((s) => s.worktreeMetadata);
 const availableWorktrees = useSessionWorktreeStore((s) => s.availableWorktrees);
 const normalizedCurrentDirectory = normalizePath(currentDirectory);
 const inferredWorktreeMetadata = React.useMemo(() => {
  if (!normalizedCurrentDirectory) {
   return undefined;
  }

  return findWorktreeHoldingDirectory(availableWorktrees, normalizedCurrentDirectory)
   ?? findWorktreeHoldingDirectory(worktreeMap.values(), normalizedCurrentDirectory);
 }, [availableWorktrees, normalizedCurrentDirectory, worktreeMap]);
 const storeWorktreeMetadata = React.useMemo(() => {
  if (currentSessionId) {
   return worktreeMap.get(currentSessionId) ?? inferredWorktreeMetadata;
  }

  if (newSessionDraft?.open) {
   return inferredWorktreeMetadata;
  }

  return undefined;
 }, [currentSessionId, inferredWorktreeMetadata, newSessionDraft?.open, worktreeMap]);

 // The root the view is anchored to (session/worktree context stays keyed on
 // it). When the root is not itself a repository and the user picked a nested
 // one, `gitDirectory` is the effective repository all git data and actions
 // operate on. The hook owns probing, discovery, auto-select, and
 // stale-selection recovery; data fetching below keys off its result.
 const { rootIsGitRepo, gitDirectory, nestedRepos, repositoryOptions } = useNestedGitDirectory(
  currentDirectory ?? null,
  { enabled: isActive, recheckOnOpen: true },
 );
 const isGitRepo = useIsGitRepo(gitDirectory ?? null);
 const status = useGitStatus(gitDirectory ?? null);

 // Authoritative session↔worktree attachment for repair action display
 const worktreeAttachment = useSessionWorktreeStore((s) =>
  currentSessionId ? s.getAttachment(currentSessionId) : undefined
 );
 const repairActions = worktreeAttachment ? getSessionWorktreeRepairActions(worktreeAttachment) : [];

 // When an authoritative attachment exists, derive worktree-related fields from it
 // rather than from the live detected worktree metadata.
 const authoritativeProjectRoot = worktreeAttachment && !worktreeAttachment.degraded && !worktreeAttachment.legacy
  ? worktreeAttachment.worktreeRoot ?? undefined
  : undefined;

 const worktreeMetadata = useDetectedWorktreeMetadata(currentDirectory, storeWorktreeMetadata, status?.current ?? undefined);
 const branches = useGitBranches(gitDirectory ?? null);
 const log = useGitLog(gitDirectory ?? null);

 const isLoading = useGitLoadingStatus(gitDirectory ?? null);
 const {
  setActiveDirectory,
  ensureAll,
  fetchStatus,
  fetchBranches,
  fetchLog,
  clearDiffCache,
  setDiff,
  bumpIndexRevision,
  ensureNestedRepos,
  selectNestedRepo,
 } = useGitStore(useShallow((state) => ({
  setActiveDirectory: state.setActiveDirectory,
  ensureAll: state.ensureAll,
  fetchStatus: state.fetchStatus,
  fetchBranches: state.fetchBranches,
  fetchLog: state.fetchLog,
  clearDiffCache: state.clearDiffCache,
  setDiff: state.setDiff,
  bumpIndexRevision: state.bumpIndexRevision,
  ensureNestedRepos: state.ensureNestedRepos,
  selectNestedRepo: state.selectNestedRepo,
 })));

 // The binding route answers 422 for anything that is not a repository, so it is
 // asked only once the directory Git operates on proved to be one. `null` is
 // still probing, not a yes.
 const binding = useRepositoryBinding(gitDirectory, sourceControl, isActive && isGitRepo === true);

 React.useEffect(() => {
  if (!isActive) return;
  if (!currentDirectory) {
   setWorktreeBootstrapSnapshot(null);
   return;
  }

  const bootstrapDirectory = normalizePath(currentDirectory) ?? currentDirectory;
  setWorktreeBootstrapSnapshot({ directory: bootstrapDirectory, status: null });

  let cancelled = false;
  let timeoutId: number | null = null;

  const poll = async () => {
   try {
    const next = await getGitWorktreeBootstrapStatus(currentDirectory);
    if (cancelled) {
     return;
    }
    setWorktreeBootstrapSnapshot({ directory: bootstrapDirectory, status: next.status });
    if (next.status === 'pending') {
     timeoutId = window.setTimeout(() => {
      void poll();
     }, 500);
    }
   } catch {
    if (!cancelled) {
     setWorktreeBootstrapSnapshot({ directory: bootstrapDirectory, status: null });
    }
   }
  };

  void poll();

  return () => {
   cancelled = true;
   if (timeoutId !== null) {
    window.clearTimeout(timeoutId);
   }
  };
 }, [isActive, currentDirectory]);

 const normalizedDraftBootstrapPendingDirectory = normalizePath(newSessionDraft?.bootstrapPendingDirectory ?? null);
 const isDraftBootstrapPendingForCurrentDirectory = Boolean(
  currentDirectory && normalizedDraftBootstrapPendingDirectory && normalizedDraftBootstrapPendingDirectory === normalizePath(currentDirectory)
 );
 const sharedWorktreeBootstrapPending = useWorktreeBootstrapPending(currentDirectory ?? null);
 const normalizedCurrentBootstrapDirectory = normalizePath(currentDirectory);
 const observedWorktreeBootstrapStatus = worktreeBootstrapSnapshot?.directory === normalizedCurrentBootstrapDirectory
  ? worktreeBootstrapSnapshot.status
  : null;
 const isPendingWorktreeSetup = Boolean(
  currentDirectory
  && (
   sharedWorktreeBootstrapPending
   || observedWorktreeBootstrapStatus === 'pending'
   || (isDraftBootstrapPendingForCurrentDirectory && newSessionDraft?.pendingWorktreeRequestId)
  )
 );
 const isPostBootstrapRefreshForCurrentDirectory = Boolean(
  normalizedCurrentBootstrapDirectory
  && postBootstrapRefresh?.directory === normalizedCurrentBootstrapDirectory
 );

 React.useEffect(() => {
  if (!normalizedCurrentBootstrapDirectory) return;

  if (observedWorktreeBootstrapStatus === 'failed') {
   setDraftBootstrapPendingDirectory(null);
   setPostBootstrapRefresh((current) => (
    current?.directory === normalizedCurrentBootstrapDirectory ? null : current
   ));
   return;
  }

  if (isPendingWorktreeSetup) {
   setPostBootstrapRefresh((current) => (
    current?.directory === normalizedCurrentBootstrapDirectory && current.status === 'refreshing'
     ? current
     : { directory: normalizedCurrentBootstrapDirectory, status: 'refreshing' }
   ));
   return;
  }

  if (
   postBootstrapRefresh?.directory !== normalizedCurrentBootstrapDirectory
   || postBootstrapRefresh.status !== 'refreshing'
   || !gitDirectory
   || !git
  ) {
   return;
  }

  let cancelled = false;
  void fetchStatus(gitDirectory, git, {
   force: true,
   silent: true,
   throwOnError: true,
  }).then(() => {
   if (cancelled) return;
   setPostBootstrapRefresh((current) => (
    current?.directory === normalizedCurrentBootstrapDirectory ? null : current
   ));
  }).catch(() => {
   if (cancelled) return;
   setPostBootstrapRefresh((current) => (
    current?.directory === normalizedCurrentBootstrapDirectory
     ? { ...current, status: 'failed' }
     : current
   ));
  });

  return () => {
   cancelled = true;
  };
 }, [fetchStatus, git, gitDirectory, isPendingWorktreeSetup, normalizedCurrentBootstrapDirectory, observedWorktreeBootstrapStatus, postBootstrapRefresh, setDraftBootstrapPendingDirectory]);

 const shouldHideGitState = isPendingWorktreeSetup || isPostBootstrapRefreshForCurrentDirectory;
 const postBootstrapRefreshFailed = isPostBootstrapRefreshForCurrentDirectory
  && postBootstrapRefresh?.status === 'failed';

 const logMaxCountLocal = 25;

 React.useEffect(() => {
  if (!isActive) return;
  if (currentDirectory && gitDirectory) {
   setActiveDirectory(currentDirectory);
   void ensureAll(gitDirectory, git);
  }
 }, [isActive, currentDirectory, gitDirectory, setActiveDirectory, ensureAll, git]);

 const { workingTreeRevision: hintedWorkingRevision, fileRefreshNonce } = useWorkingDiffFreshness({
  visible: isActive,
  directory: gitDirectory,
  git,
  clearDiffCache,
  fetchStatus,
 });

 const refreshLog = React.useCallback(async () => {
  if (!gitDirectory) return;
  await fetchLog(gitDirectory, git, logMaxCountLocal);
 }, [gitDirectory, git, fetchLog, logMaxCountLocal]);

 const repository = useGitRepositoryRefresh({
  directory: gitDirectory, visible: isActive, readRemotes: isGitRepo === true, refreshLog,
 });

 const conflicts = useGitConflictActions({ repository, status, sessionId: currentSessionId });

 const refreshHistory = React.useCallback(() => {
  if (gitDirectory) {
   fetchStatus(gitDirectory, git);
   fetchBranches(gitDirectory, git);
   fetchLog(gitDirectory, git, logMaxCountLocal);
  }
 }, [gitDirectory, fetchStatus, fetchBranches, fetchLog, logMaxCountLocal, git]);

 const retryBootstrapRefresh = () => {
  if (normalizedCurrentBootstrapDirectory) {
   setPostBootstrapRefresh({ directory: normalizedCurrentBootstrapDirectory, status: 'refreshing' });
  }
 };

 return {
  currentDirectory, currentSessionId, panelDirectory, rootIsGitRepo, gitDirectory, nestedRepos, repositoryOptions,
  status, branches, log, isGitRepo, isLoading, binding, repository, conflicts, worktreeAttachment, repairActions,
  worktreeMetadata, authoritativeProjectRoot, shouldHideGitState, postBootstrapRefreshFailed, retryBootstrapRefresh,
  ensureNestedRepos, selectNestedRepo, setDiff, bumpIndexRevision, refreshLog, refreshHistory, logMaxCountLocal,
  hintedWorkingRevision, fileRefreshNonce,
 };
}

export type GitViewRepository = ReturnType<typeof useGitViewRepository>;
