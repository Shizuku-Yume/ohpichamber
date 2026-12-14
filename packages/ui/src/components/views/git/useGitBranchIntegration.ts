import React from 'react';
import { generateUuid } from '@/lib/uuid';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { type OperationLogEntry } from './BranchIntegrationSection';
import { resolveBranchIntegrationRef, type BranchIntegrationTarget } from './branchIntegration';
import { useI18n } from '@/lib/i18n';
import { BoundGitNetworkOperationError, runBoundGitNetworkOperation } from '@/lib/boundGitNetworkOperation';
import type { useGitCommitAndSync } from './useGitCommitAndSync';
import type { GitViewRepository } from './useGitViewRepository';

type BranchOperation = 'merge' | 'rebase' | null;

interface BranchIntegrationOptions {
 view: GitViewRepository;
 operationRecovery: ReturnType<typeof useGitCommitAndSync>['operationRecovery'];
 stagedCount: number;
}

export function useGitBranchIntegration({ view, operationRecovery, stagedCount }: BranchIntegrationOptions) {
 const { gitDirectory, status, repository, refreshLog, conflicts, bumpIndexRevision } = view;
 const { refreshStatusAndBranches, isCurrent } = repository;
 const { openConflictDialog, clearConflictState } = conflicts;
 const { git, sourceControl } = useRuntimeAPIs();
 const { t } = useI18n();

 const [branchOperation, setBranchOperation] = React.useState<BranchOperation>(null);
 const [operationLogs, setOperationLogs] = React.useState<OperationLogEntry[]>([]);

 const [stashRetry, setStashRetry] = React.useState<{
  operation: NonNullable<BranchOperation>; branch: string; label: string; isCurrent: () => boolean;
 } | null>(null);

 const isUncommittedChangesError = React.useCallback((error: Error): boolean => {
  const message = error.message.toLowerCase();
  return (
   message.includes('uncommitted changes') ||
   message.includes('local changes') ||
   message.includes('your local changes would be overwritten') ||
   message.includes('please commit your changes or stash them') ||
   message.includes('cannot rebase: you have unstaged changes') ||
   message.includes('error: cannot pull with rebase')
  );
 }, []);

 // Helper to add/update operation logs
 const addOperationLog = React.useCallback((message: string, status: OperationLogEntry['status']) => {
  setOperationLogs(prev => [...prev, { message, status, timestamp: Date.now() }]);
 }, []);

 const updateLastLog = React.useCallback((status: OperationLogEntry['status'], message?: string) => {
  setOperationLogs(prev => {
   if (prev.length === 0) return prev;
   const updated = [...prev];
   const last = updated[updated.length - 1];
   updated[updated.length - 1] = { ...last, status, message: message || last.message };
   return updated;
  });
 }, []);

 // Called at start of operation to reset logs
 const resetOperationLogs = React.useCallback(() => {
  setOperationLogs([]);
 }, []);

 // Called when dialog is closed to fully reset state
 const handleOperationComplete = React.useCallback(() => {
  setOperationLogs([]);
  setBranchOperation(null);
 }, []);

 const handleBranchIntegration = React.useCallback(
  async (operation: Exclude<BranchOperation, null>, target: BranchIntegrationTarget) => {
   if (!gitDirectory) return;
   const recovery = target.kind === 'remote' ? operationRecovery.start() : null;
   if (target.kind === 'remote' && !recovery) return;
   setBranchOperation(operation);
   resetOperationLogs();

   const currentBranch = status?.current;
   let integrationRef = target.branch;

   try {
    integrationRef = await resolveBranchIntegrationRef({
     directory: gitDirectory,
     git,
     target,
     runPlannedFetch: async (remoteTarget) => {
      addOperationLog(`Fetching ${remoteTarget.label}...`, 'running');
      if (!status || !recovery) throw new BoundGitNetworkOperationError('branch-required');
      await runBoundGitNetworkOperation({
       action: 'fetch',
       directory: gitDirectory,
       fetchTarget: {
        remoteName: remoteTarget.remote,
        sourceRef: remoteTarget.sourceRef,
        destinationRef: remoteTarget.destinationRef,
       },
       remoteName: remoteTarget.remote,
       status,
       sourceControl,
       git,
       onOperation: recovery.onOperation,
      });
      if (!recovery.isCurrent()) throw new BoundGitNetworkOperationError('stale-runtime');
      updateLastLog('done', `Fetched ${remoteTarget.label}`);
     },
    });
    if (recovery && !recovery.isCurrent()) throw new BoundGitNetworkOperationError('stale-runtime');

    if (operation === 'merge') {
     addOperationLog(`Merging ${target.label} into ${currentBranch}...`, 'running');
     const result = await git.merge(gitDirectory, { branch: integrationRef });

     if (result.conflict) {
      updateLastLog('error', 'Merge conflicts detected');
      openConflictDialog(result.conflictFiles ?? [], 'merge');
     } else {
      updateLastLog('done', `Merged ${target.label} into ${currentBranch}`);
      clearConflictState();
      addOperationLog('Refreshing repository status...', 'running');
      await refreshStatusAndBranches();
      await refreshLog();
      updateLastLog('done', 'Repository status updated');
     }
    } else {
     addOperationLog(`Rebasing ${currentBranch} onto ${target.label}...`, 'running');
     const result = await git.rebase(gitDirectory, { onto: integrationRef });

     if (result.conflict) {
      updateLastLog('error', 'Rebase conflicts detected');
      openConflictDialog(result.conflictFiles ?? [], 'rebase');
     } else {
      updateLastLog('done', `Rebased ${currentBranch} onto ${target.label}`);
      clearConflictState();
      addOperationLog('Refreshing repository status...', 'running');
      await refreshStatusAndBranches();
      await refreshLog();
      updateLastLog('done', 'Repository status updated');
     }
    }
   } catch (err) {
    if (err instanceof Error && isUncommittedChangesError(err)) {
     updateLastLog('error', 'Uncommitted changes detected');
     if (isCurrent()) setStashRetry({ operation, branch: integrationRef, label: target.label || integrationRef, isCurrent });
    } else {
     const message = err instanceof BoundGitNetworkOperationError
      ? t('gitView.toast.syncActionFailed', { action: t('gitView.sync.fetch') })
      : err instanceof Error
       ? err.message
       : operation === 'merge'
        ? `Failed to merge ${target.label}`
        : `Failed to rebase onto ${target.label}`;
     updateLastLog('error', message);
    }
   } finally {
    recovery?.finish();
   }
  },
  [gitDirectory, git, sourceControl, status, operationRecovery, refreshStatusAndBranches, refreshLog, isCurrent, isUncommittedChangesError, openConflictDialog, clearConflictState, addOperationLog, updateLastLog, resetOperationLogs, t]
 );

 const handleMerge = React.useCallback(
  (target: BranchIntegrationTarget) => {
   void handleBranchIntegration('merge', target);
  },
  [handleBranchIntegration]
 );

 const handleRebase = React.useCallback(
  (target: BranchIntegrationTarget) => {
   void handleBranchIntegration('rebase', target);
  },
  [handleBranchIntegration]
 );

 const handleStashAndRetry = React.useCallback(
  async (restoreAfter: boolean) => {
   if (!gitDirectory || !stashRetry?.isCurrent()) return;
   const { operation, branch, label: branchLabel } = stashRetry;
   const currentBranch = status?.current || '';
   // Worktrees share a stash stack. Only a new OID bearing this retry's unique message belongs to us.
   const message = `Auto-stash before ${operation} with ${branchLabel} [${generateUuid()}]`;
   let before: Set<string> | undefined;
   const findNewStashes = async () => {
    const after = await git.listGitStashes(gitDirectory).catch(() => null);
    return after?.stashes.filter((entry) => !before?.has(entry.hash) && entry.message.endsWith(`: ${message}`));
   };
   const manual = () => toast.info(t('gitView.toast.restoreStashManually'));
   let restore: boolean;
   try {
    before = new Set((await git.listGitStashes(gitDirectory)).stashes.map((entry) => entry.hash));
    if (!isCurrent()) return;
    const pushed = await git.stashGitChanges(gitDirectory, { message });
    if (!pushed.success) throw new Error(t('gitView.stashes.toast.createFailed'));
    restore = restoreAfter && pushed.created;
    if (pushed.created && stagedCount > 0 && isCurrent()) bumpIndexRevision(gitDirectory);
   } catch (error) {
    toast.error(error instanceof Error ? error.message : t('gitView.stashes.toast.createFailed'));
    // A lost push response can leave the changes in a stash even though the request failed.
    if (before && (!isCurrent() || (await findNewStashes())?.length !== 0)) manual();
    return;
   }

   const matches = restore && isCurrent() ? await findNewStashes() : undefined;
   const hash = matches?.length === 1 ? matches[0].hash : undefined;
   if (!isCurrent()) {
    if (restore) manual();
    return;
   }
   let result;
   try {
    result = operation === 'merge'
     ? await git.merge(gitDirectory, { branch })
     : await git.rebase(gitDirectory, { onto: branch });
    if (!result.success && !result.conflict) {
     const action = operation === 'merge' ? t('gitView.operation.merge') : t('gitView.operation.rebase');
     throw new Error(t('gitView.toast.syncActionFailed', { action }));
    }
   } catch (error) {
    // A lost integration response does not establish a clean working tree.
    if (restore) manual();
    throw error;
   }
   if (!isCurrent()) {
    if (restore) manual();
    return;
   }
   if (result.conflict) {
    openConflictDialog(result.conflictFiles ?? [], operation, false);
   } else {
    toast.success(operation === 'merge'
     ? t('gitView.toast.mergedIntoBranch', { branch: branchLabel, currentBranch })
     : t('gitView.toast.rebasedOntoBranch', { currentBranch, branch: branchLabel }));
   }

   if (restore && result.success && !result.conflict && hash && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) {
    try {
     const popped = await git.popGitStash(gitDirectory, { ref: hash });
     if (!popped.success) throw new Error(t('gitView.toast.restoreStashFailed'));
     if (isCurrent()) {
      bumpIndexRevision(gitDirectory);
      toast.success(t('gitView.toast.stashedRestored'));
     }
    } catch (error) {
     toast.error(error instanceof Error ? error.message : t('gitView.toast.restoreStashFailed'));
     manual();
    }
   } else if (restore) {
    manual();
   }
   await refreshStatusAndBranches();
   if (isCurrent()) await refreshLog();
  },
  [bumpIndexRevision, gitDirectory, git, status, stagedCount, openConflictDialog, stashRetry, isCurrent, refreshStatusAndBranches, refreshLog, t]
 );

 return {
  branchOperation, operationLogs, handleOperationComplete, handleMerge, handleRebase,
  stashRetry, setStashRetry, handleStashAndRetry,
 };
}
