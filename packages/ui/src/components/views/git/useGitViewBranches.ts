import React from 'react';
import { copyTextToClipboard } from '@/lib/clipboard';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { CommitConflictResult } from './useCommitActions';
import { useIntegrateConflicts } from '@/hooks/useIntegrateConflicts';
import { createRemoteBranchIntegrationTargets, type BranchIntegrationRemoteBranch } from './branchIntegration';
import { deriveBaseBranch } from './baseBranch';
import { useBranchPullRequestBase } from '@/hooks/useBranchComparisonBase';
import { useBranchPullRequestRequest } from '@/hooks/useBranchPullRequestRequest';
import { getRootBranch } from '@/lib/worktrees/worktreeStatus';
import { useI18n } from '@/lib/i18n';
import type { GitViewRepository } from './useGitViewRepository';

type HistoryBranchDivider = {
 firstBaseHash: string;
 branchName: string;
 baseName: string;
 direction: 'up' | 'down';
} | null;

export function useGitViewBranches(view: GitViewRepository, isActive: boolean) {
 const {
  gitDirectory, status, branches, log, binding, repository: { remotes }, isGitRepo, worktreeMetadata,
  authoritativeProjectRoot, logMaxCountLocal, conflicts: { openConflictDialog }, refreshHistory,
 } = view;
 const { git } = useRuntimeAPIs();
 const { t } = useI18n();

 const [rootBranchHint, setRootBranchHint] = React.useState<string | null>(null);

 React.useEffect(() => {
  const projectRoot = authoritativeProjectRoot || worktreeMetadata?.projectDirectory;
  if (!projectRoot) {
   setRootBranchHint(null);
   return;
  }

  let cancelled = false;
  void getRootBranch(projectRoot)
   .then((branch) => {
    if (cancelled) return;
    const normalized = branch.trim();
    setRootBranchHint(normalized && normalized !== 'HEAD' ? normalized : null);
   })
   .catch(() => {
    if (!cancelled) {
     setRootBranchHint(null);
    }
   });

  return () => {
   cancelled = true;
  };
 }, [authoritativeProjectRoot, worktreeMetadata?.projectDirectory]);

 const [integrateRefreshKey, setIntegrateRefreshKey] = React.useState(0);

 const repoRootForIntegrate = authoritativeProjectRoot || worktreeMetadata?.projectDirectory || null;
 const sourceBranchForIntegrate = status?.current || null;
 const shouldShowIntegrateCommits = React.useMemo(() => {
  // For PR worktrees from forks we set upstream to a non-origin remote (e.g. pr-<owner>-<repo>).
  // Re-integrate commits is intended for local scratch branches -> base branch, not fork PR branches.
  const tracking = status?.tracking;
  if (!tracking) return true;
  return tracking.startsWith('origin/');
 }, [status?.tracking]);
 const [historyBranchDivider, setHistoryBranchDivider] = React.useState<HistoryBranchDivider>(null);

 const [isUpdateBranchDialogOpen, setIsUpdateBranchDialogOpen] = React.useState(false);
 const [isIntegrateCommitsDialogOpen, setIsIntegrateCommitsDialogOpen] = React.useState(false);

 const handleCopyCommitHash = React.useCallback((hash: string) => {
  void copyTextToClipboard(hash).then((result) => {
   if (result.ok) {
    toast.success(t('gitView.toast.commitHashCopied'));
    return;
   }
   toast.error(t('gitView.toast.copyFailed'));
  });
 }, [t]);

 const localBranches = React.useMemo(() => {
  if (!branches?.all) return [];
  return branches.all
   .filter((branchName: string) => !branchName.startsWith('remotes/'))
   .sort();
 }, [branches]);

 const remoteBranches = React.useMemo(() => {
  if (!branches?.all) return [];
  return branches.all
   .filter((branchName: string) => branchName.startsWith('remotes/'))
   .map((branchName: string) => branchName.replace(/^remotes\//, ''))
   .sort();
 }, [branches]);

 const branchIntegrationRemoteBranches = React.useMemo<BranchIntegrationRemoteBranch[]>(() => {
  return createRemoteBranchIntegrationTargets(remotes.map((remote) => remote.name), remoteBranches);
 }, [remotes, remoteBranches]);

 const currentBranch = status?.current ?? null;

 // The repository's own default branch, so a repo whose default is neither
 // main, master nor develop stops being compared against a branch that does
 // not exist.
 const defaultBranch = React.useMemo(() => {
  const primaryRemote = binding.contexts[0]?.primaryRemote;
  return primaryRemote ? branches?.defaultBranches?.[primaryRemote] : undefined;
 }, [binding.contexts, branches]);

 const derivedBaseBranch = React.useMemo(() => deriveBaseBranch({
  remoteNames: new Set(binding.contexts[0]?.primaryRemote ? [binding.contexts[0].primaryRemote] : []),
  knownRemoteNames: new Set(binding.read?.repository.remotes.map((remote) => remote.name) ?? []),
  localBranches,
  worktreeCreatedFromBranch: worktreeMetadata?.createdFromBranch,
  rootBranchHint,
  defaultBranch,
  headBranch: currentBranch,
  fallbackToConventional: false,
 }), [
  currentBranch,
  defaultBranch,
  binding.contexts,
  localBranches,
  binding.read,
  rootBranchHint,
  worktreeMetadata?.createdFromBranch,
 ]);
 // The branch's own parent (a chosen base, its pull request's target, the
 // layer below it in a stack) wins over the worktree's guess.
 const baseBranch = useBranchPullRequestBase(gitDirectory ?? null, currentBranch, isActive, binding, branches, derivedBaseBranch);
 const defaultTargetBranch = baseBranch || currentBranch || 'HEAD';
 // The header's pull request chip and the base above read the branch's pull
 // request status; ask for it while shown, or a branch nothing else asked
 // about (a project's own checkout has no sidebar worktree row) shows none.
 useBranchPullRequestRequest(isActive ? gitDirectory ?? null : null, isActive ? currentBranch : null, binding);

 const updateTargetBranch = React.useMemo(() => {
  const primaryRemote = binding.contexts[0]?.primaryRemote;
  const remoteCandidate = primaryRemote ? `${primaryRemote}/${baseBranch}` : null;
  return remoteCandidate && remoteBranches.includes(remoteCandidate) ? remoteCandidate : baseBranch;
 }, [baseBranch, binding.contexts, remoteBranches]);

 const canShowIntegrateCommitsSection = Boolean(
  worktreeMetadata && repoRootForIntegrate && sourceBranchForIntegrate && shouldShowIntegrateCommits
 );
 const canShowBranchWorkflows = Boolean(currentBranch);
 const integrateConflicts = useIntegrateConflicts(gitDirectory, isGitRepo === true);
 const integrateCommitsProps =
  canShowIntegrateCommitsSection && repoRootForIntegrate && sourceBranchForIntegrate && worktreeMetadata
   ? {
    repoRoot: repoRootForIntegrate,
    sourceBranch: sourceBranchForIntegrate,
    worktreeMetadata,
   }
   : null;

 React.useEffect(() => {
  if (!gitDirectory || !git || !log?.all?.length || !currentBranch || !baseBranch || currentBranch === baseBranch) {
   setHistoryBranchDivider(null);
   return;
  }

  let cancelled = false;

  const resolveBranchDivider = async () => {
   try {
    const branchOnlyLog = await git.getGitLog(gitDirectory, {
     from: baseBranch,
     to: 'HEAD',
     maxCount: logMaxCountLocal,
    });

    if (cancelled) {
     return;
    }

    const branchHashes = new Set(
     (branchOnlyLog?.all ?? [])
      .map((entry) => entry.hash)
      .filter((hash) => hash.length > 0)
    );

    if (branchHashes.size === 0) {
     setHistoryBranchDivider(null);
     return;
    }

    const firstBase = log.all.find((entry) => !branchHashes.has(entry.hash));
    if (!firstBase) {
     setHistoryBranchDivider(null);
     return;
    }

    setHistoryBranchDivider({
     firstBaseHash: firstBase.hash,
     branchName: currentBranch,
     baseName: baseBranch,
     direction: 'up',
    });
   } catch {
    if (!cancelled) {
     setHistoryBranchDivider(null);
    }
   }
  };

  void resolveBranchDivider();

  return () => {
   cancelled = true;
  };
 }, [baseBranch, currentBranch, gitDirectory, git, log, logMaxCountLocal]);

 const handleCommitConflict = React.useCallback((result: CommitConflictResult) => {
  if (!result.conflict) return;

  if (result.operation === 'cherry-pick' || result.operation === 'revert') {
   // Cherry-pick and revert conflicts are not supported by the shared ConflictDialog
   // Show a toast with manual resolution instructions
   toast.error(t('gitView.history.actions.conflictToastTitle'), {
    description: t('gitView.history.actions.conflictToastDescription', {
     files: result.conflictFiles?.join(', ') ?? 'unknown files',
    }),
   });
   refreshHistory();
   return;
  }

  openConflictDialog(result.conflictFiles ?? [], result.operation);
 }, [t, openConflictDialog, refreshHistory]);

 return {
  localBranches, remoteBranches, branchIntegrationRemoteBranches, defaultTargetBranch, updateTargetBranch,
  canShowBranchWorkflows, integrateCommitsProps, integrateConflicts, historyBranchDivider, handleCommitConflict,
  handleCopyCommitHash, isUpdateBranchDialogOpen, setIsUpdateBranchDialogOpen, isIntegrateCommitsDialogOpen,
  setIsIntegrateCommitsDialogOpen, integrateRefreshKey, setIntegrateRefreshKey,
 };
}

export type GitViewBranches = ReturnType<typeof useGitViewBranches>;
