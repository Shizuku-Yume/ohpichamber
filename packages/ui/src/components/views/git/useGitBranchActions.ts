import React from 'react';
import type { GitCommitExtrasFailure } from '@/lib/api/types';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { getMutationBlockingReasons } from '@/sync/session-worktree-contract';
import type { DirtyBranchSwitchDialog } from './DirtyBranchSwitchDialog';
import type { GitRemote } from '@/lib/gitApi';
import { generateCommitMessage as generateSessionCommitMessage } from '@/lib/gitApi';
import { commitExtrasFailureKey, readCommitExtrasFailure } from '@/lib/gitCommitSettings';
import { useI18n } from '@/lib/i18n';
import { BoundGitNetworkOperationError, runContributorAwarePush } from '@/lib/boundGitNetworkOperation';
import type { useGitCommitAndSync } from './useGitCommitAndSync';
import type { useGitWorkingChanges } from './useGitWorkingChanges';
import { dirtySwitchPushTarget } from './dirtySwitchPushTarget';
import { problemMessage } from '@/lib/problemMessage';
import type { GitViewRepository } from './useGitViewRepository';
import type { GitCommitDraft } from './useGitCommitDraft';

interface BranchActionsOptions {
 view: GitViewRepository;
 draft: GitCommitDraft;
 contributorDestination: ReturnType<typeof useGitCommitAndSync>['contributorDestination'];
 handleRevertAndSwitch: ReturnType<typeof useGitWorkingChanges>['handleRevertAndSwitch'];
}

export function useGitBranchActions({ view, draft, contributorDestination, handleRevertAndSwitch }: BranchActionsOptions) {
 const { gitDirectory, status, worktreeAttachment, binding, repository, refreshLog, bumpIndexRevision } = view;
 const { remotes, refreshRemotes, refreshStatusAndBranches } = repository;
 const { commitSettings, decorateSubject } = draft;
 const { git, sourceControl } = useRuntimeAPIs();
 const { t } = useI18n();

 const [removingRemoteName, setRemovingRemoteName] = React.useState<string | null>(null);

 // Branch a dirty-tree switch is waiting on; null when no switch is blocked.
 const [pendingDirtySwitchBranch, setPendingDirtySwitchBranch] = React.useState<string | null>(null);

 const handleRemoveRemote = React.useCallback(async (remote: GitRemote) => {
  if (!gitDirectory) return;

  const remoteName = remote.name.trim();
  if (!remoteName) {
   toast.error(t('gitView.toast.remoteNameRequired'));
   return;
  }
  if (remoteName === 'origin') {
   toast.error(t('gitView.toast.cannotRemoveOriginRemote'));
   return;
  }

  setRemovingRemoteName(remoteName);
  try {
   await git.removeRemote(gitDirectory, { remote: remoteName });
   toast.success(t('gitView.toast.removedRemote', { name: remoteName }));
   await Promise.all([
    refreshStatusAndBranches(false),
    refreshRemotes(),
   ]);
  } catch (error) {
   const message = error instanceof Error ? error.message : `Failed to remove ${remoteName}`;
   toast.error(message);
  } finally {
   setRemovingRemoteName(null);
  }
 }, [gitDirectory, git, refreshRemotes, refreshStatusAndBranches, t]);

 const formatBlockingReason = (reason: ReturnType<typeof getMutationBlockingReasons>[number]): string => {
  if (reason.reason === 'attention') {
   return `${reason.attentionReason} in progress`;
  }
  if (reason.reason === 'missing') {
   return 'worktree is missing';
  }
  return 'worktree is invalid';
 };

 // Creating a branch does not publish it: pushing is an explicit planned
 // operation the user starts from the publish action.
 const handleCreateBranch = async (branchName: string) => {
  if (!gitDirectory || !status) return;

  const blockingReasons = getMutationBlockingReasons(worktreeAttachment);
  if (blockingReasons.length > 0) {
   toast.error(t('gitView.toast.cannotCreateBranch', { reason: formatBlockingReason(blockingReasons[0]) }));
   return;
  }

  const checkoutBase = status.current ?? null;

  try {
   await git.createBranch(gitDirectory, branchName, checkoutBase ?? 'HEAD');
   toast.success(t('gitView.toast.createdBranch', { name: branchName }));

   // Checkout the new branch and stay on it
   await git.checkoutBranch(gitDirectory, branchName);

   await refreshStatusAndBranches();
   await refreshLog();
  } catch (err) {
   if (err instanceof BoundGitNetworkOperationError && err.code === 'stale-runtime') return;
   const message = err instanceof Error ? err.message : t('gitView.toast.createBranchFailed');
   toast.error(message);
   throw err;
  }
 };

 const handleRenameBranch = async (oldName: string, newName: string) => {
  if (!gitDirectory) return;

  const blockingReasons = getMutationBlockingReasons(worktreeAttachment);
  if (blockingReasons.length > 0) {
   toast.error(t('gitView.toast.cannotRenameBranch', { reason: formatBlockingReason(blockingReasons[0]) }));
   return;
  }

  try {
   await git.renameBranch(gitDirectory, oldName, newName);
   toast.success(t('gitView.toast.renamedBranch', { oldName, newName }));
   await refreshStatusAndBranches();
   await refreshLog();
  } catch (err) {
   const message =
    err instanceof Error ? err.message : t('gitView.toast.renameBranchFailed', { oldName, newName });
   toast.error(message);
  }
 };

 const handleCheckoutBranch = async (branch: string) => {
  if (!gitDirectory) return;

  // Block mutation if worktree is in an attention-required state
  const blockingReasons = getMutationBlockingReasons(worktreeAttachment);
  if (blockingReasons.length > 0) {
   toast.error(t('gitView.toast.cannotCheckout', { reason: formatBlockingReason(blockingReasons[0]) }));
   return;
  }

  const normalized = branch.replace(/^remotes\//, '');

  if (status?.current === normalized) {
   return;
  }

  // A checkout over uncommitted changes can carry them onto the target
  // branch, conflict, or silently rewrite what the user was editing. The
  // switch is blocked until the working tree is resolved: commit, or
  // explicitly revert (DirtyBranchSwitchDialog).
  if ((status?.files?.length ?? 0) > 0) {
   setPendingDirtySwitchBranch(normalized);
   return;
  }

  await performCheckout(normalized);
 };

 const performCheckout = async (branch: string) => {
  if (!gitDirectory) return;
  const normalized = branch;
  try {
   // Picking a remote-tracking branch checks out the local branch that
   // tracks it, so report the branch the repository actually landed on.
   const result = await git.checkoutBranch(gitDirectory, normalized);
   toast.success(t('gitView.toast.checkedOut', { name: result?.branch || normalized }));
   await refreshStatusAndBranches();
   await refreshLog();
  } catch (err) {
   const message =
    err instanceof Error ? err.message : t('gitView.toast.checkoutFailed', { name: normalized });
   toast.error(message);
  }
 };

 const dirtySwitch = {
  open: pendingDirtySwitchBranch !== null,
  onOpenChange: (open) => { if (!open) setPendingDirtySwitchBranch(null); },
  targetBranch: pendingDirtySwitchBranch ?? '',
  changedFileCount: status?.files?.length ?? 0,
  onCommitAndSwitch: async (message, pushAfter) => {
   const branch = pendingDirtySwitchBranch;
   if (!branch || !gitDirectory) return;
   const sourceBranch = status?.current ?? null;
   let extrasFailure: GitCommitExtrasFailure | null = null;
   try {
    await git.createGitCommit(gitDirectory, message, {
     addAll: true,
     changeId: commitSettings.commitMessageChangeId,
     notes: commitSettings.commitMessageNotes,
    });
   } catch (commitError) {
    extrasFailure = readCommitExtrasFailure(commitError);
    if (!extrasFailure) throw commitError;
   }
   bumpIndexRevision(gitDirectory);
   if (extrasFailure) toast.warning(t(commitExtrasFailureKey(extrasFailure)));
   let pushedRemoteName: string | null = null;
   if (pushAfter) {
    const knownRemoteNames = binding.read?.repository.remotes.map((entry) => entry.name)
     ?? remotes.map((entry) => entry.name);
    const target = sourceBranch
     ? dirtySwitchPushTarget(sourceBranch, status?.tracking, knownRemoteNames, binding.contexts[0]?.primaryRemote ?? knownRemoteNames[0] ?? null)
     : null;
    try {
     if (!target || !sourceBranch) throw new Error(t('mobile.changes.noRemote'));
     await runContributorAwarePush({
      directory: gitDirectory,
      branch: sourceBranch,
      remoteName: target.remoteName,
      sourceControl,
      git,
      choose: contributorDestination.choose,
      destinationRef: target.destinationRef,
     });
     pushedRemoteName = target.remoteName;
    } catch (error) {
     // The commit stands, so nothing is lost — but the switch is
     // cancelled: the user must see the failed push on the branch it
     // belongs to instead of discovering it later from elsewhere.
     console.error('Push after commit failed:', error);
     toast.error(problemMessage(error, t('gitView.dirtySwitch.pushFailed')));
     await refreshStatusAndBranches();
     await refreshLog();
     setPendingDirtySwitchBranch(null);
     return;
    }
   }
   // Without a push the commit stays local on the branch being left;
   // after the switch nothing on screen would say so, so the toast must.
   toast.success(pushedRemoteName
    ? t('gitView.toast.pushedToUpstream', { name: pushedRemoteName })
    : sourceBranch
     ? t('gitView.dirtySwitch.committedNotPushed', { branch: sourceBranch })
     : t('gitView.toast.commitCreated'));
   await refreshStatusAndBranches();
   await refreshLog();
   setPendingDirtySwitchBranch(null);
   await performCheckout(branch);
  },
  onGenerateMessage: async () => {
   if (!gitDirectory || !commitSettings.generateCommitMessages) return '';
   const paths = (status?.files ?? []).map((file) => file.path).sort();
   const { message } = await generateSessionCommitMessage(gitDirectory, paths, {
    reasoning: commitSettings.commitMessageReasoning,
   });
   return decorateSubject(message.subject?.trim() ?? '');
  },
  onRevertAndSwitch: () => handleRevertAndSwitch(
   pendingDirtySwitchBranch, () => setPendingDirtySwitchBranch(null), performCheckout,
  ),
 } satisfies React.ComponentProps<typeof DirtyBranchSwitchDialog>;

 return { dirtySwitch, handleCheckoutBranch, handleCreateBranch, handleRenameBranch, handleRemoveRemote, removingRemoteName };
}
