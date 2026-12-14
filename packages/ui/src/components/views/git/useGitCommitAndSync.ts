import React from 'react';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { GitStatus } from '@/lib/api/types';
import {
  BoundGitNetworkOperationError,
  GitOperationResultError,
  describeGitSyncOutcome,
  runBoundGitNetworkOperation,
  type GitSyncOutcome,
} from '@/lib/boundGitNetworkOperation';
import type { GitRemote } from '@/lib/gitApi';
import { commitExtrasFailureKey, readCommitExtrasFailure } from '@/lib/gitCommitSettings';
import { useI18n } from '@/lib/i18n';
import type { GitActionRepository } from './useGitRepositoryRefresh';
import { PendingGitOperationError } from '@/lib/source-control/git-operation-recovery';
import { useGitStore } from '@/stores/useGitStore';
import { isConflictedStatusFile } from './changeStatus';
import { useContributorDestinationChooser } from './contributorDestination';
import { useGitOperationRecovery } from './useGitOperationRecovery';
import { useGitPublishChooser } from './useGitPublishChooser';

type SyncAction = 'fetch' | 'pull' | 'sync' | 'publish';
type CommitAction = 'commit' | 'commitAndPush';
type Translate = ReturnType<typeof useI18n>['t'];

interface CommitAndSyncOptions {
  repository: GitActionRepository;
  status: GitStatus | null;
  stagedChangeEntries: GitStatus['files'];
  isIndexBusy: () => boolean;
  commitMessage: string;
  setCommitMessage: React.Dispatch<React.SetStateAction<string>>;
  setGeneratedHighlights: React.Dispatch<React.SetStateAction<string[]>>;
  openConflictDialog: (paths: string[], operation: 'merge') => void;
  desktop?: {
    changeId: boolean;
    notes: boolean;
    onPublished: () => void;
    onCommitRefresh: () => void;
  };
}

const syncSuccess = (outcome: GitSyncOutcome, t: Translate) => {
  switch (outcome.kind) {
    case 'up-to-date': return t('gitView.toast.alreadyUpToDate');
    case 'pulled': return t('gitView.toast.pulledFromRemote', { name: outcome.remoteName });
    case 'pushed': return t('gitView.toast.pushedToUpstream', { name: outcome.remoteName });
    case 'synced': return t('gitView.toast.syncedChanges');
  }
};

export function useGitCommitAndSync({
  repository, status, stagedChangeEntries, isIndexBusy, commitMessage, setCommitMessage,
  setGeneratedHighlights, openConflictDialog, desktop,
}: CommitAndSyncOptions) {
  const { directory, refreshAfterGitAction, isCurrent: ownsRepository } = repository;
  const { git, sourceControl } = useRuntimeAPIs();
  const { t } = useI18n();
  const contributorDestination = useContributorDestinationChooser();
  const publishChooser = useGitPublishChooser({ directory, branch: status?.current, chooseContributor: contributorDestination.choose });
  const operationRecovery = useGitOperationRecovery(directory, git, sourceControl);
  const [syncAction, setSyncAction] = React.useState<SyncAction | null>(null);
  const [commitAction, setCommitAction] = React.useState<CommitAction | null>(null);
  const committing = React.useRef(false);
  React.useLayoutEffect(() => {
    committing.current = false;
    setCommitAction(null);
    setSyncAction(null);
  }, [ownsRepository]);

  const handleInsertHighlights = React.useCallback((highlights: string[]) => {
    const lines = highlights.map((text) => text.trim()).filter(Boolean);
    if (lines.length) {
      setCommitMessage((current) => [current.trim(), lines.join('\n')].filter(Boolean).join('\n\n'));
    }
    setGeneratedHighlights([]);
  }, [setCommitMessage, setGeneratedHighlights]);

  const reportFailure = async (
    error: Error | null,
    action: SyncAction | CommitAction,
    isCurrent: () => boolean,
  ) => {
    if (!directory || !ownsRepository() || !isCurrent()) return;
    const isCommit = action === 'commit' || action === 'commitAndPush';
    const label = t(action === 'fetch' ? 'gitView.sync.fetch'
      : action === 'pull' ? 'gitView.sync.pull'
        : action === 'publish' ? 'gitView.publish.title' : 'gitView.sync.syncChanges');
    const failure = t('gitView.toast.syncActionFailed', { action: label });
    if (error instanceof GitOperationResultError || error instanceof PendingGitOperationError) {
      const operation = error instanceof GitOperationResultError && error.read.availability === 'available'
        ? error.read.operation : null;
      if (desktop && operation) {
        toast.error(isCommit ? t('gitView.toast.pushFailed') : failure, { description: error.message || undefined });
      }
      await refreshAfterGitAction();
      if (!isCommit && ownsRepository() && isCurrent() && operation?.state === 'conflicted' && operation.error.code === 'CONFLICT') {
        const after = await git.getGitStatus(directory).catch(() => null);
        const paths = after?.files.filter(isConflictedStatusFile).map((file) => file.path);
        if (ownsRepository() && isCurrent() && paths?.length) openConflictDialog(paths, 'merge');
      }
      return;
    }
    if (error instanceof BoundGitNetworkOperationError) {
      if (error.code === 'stale-runtime') return;
      const notice = publishChooser.errorMessage(error);
      if (notice) {
        toast.info(notice);
        return;
      }
    }
    if (action !== 'commit') await refreshAfterGitAction();
    if (!ownsRepository() || !isCurrent()) return;
    if (error instanceof BoundGitNetworkOperationError) {
      toast.error(error.code === 'contributor-publish-cancelled-after-update'
        ? t('gitView.toast.contributorPublishCancelledAfterUpdate')
        : error.code === 'contributor-publish-cancelled'
          ? t('gitView.toast.contributorPublishCancelled') : failure);
    } else {
      toast.error(error?.message ?? (isCommit ? t('gitView.toast.createCommitFailed') : failure));
    }
  };

  const handleSyncAction = async (action: SyncAction, remote?: GitRemote, forceChoose = false) => {
    if (!directory || !ownsRepository()) return;
    const recovery = operationRecovery.start();
    if (!recovery) return;
    setSyncAction(action);
    try {
      let message: string;
      if (action === 'sync' || action === 'publish') {
        const execute = await publishChooser.prepare(action === 'publish' ? 'push' : 'sync', {
          forceChoose, onOperation: recovery.onOperation,
        });
        if (!ownsRepository() || !recovery.isCurrent()) return;
        const result = await execute();
        message = action === 'publish' ? t('gitView.publish.succeeded') : syncSuccess(describeGitSyncOutcome(result), t);
      } else {
        if (!remote || !status) throw new BoundGitNetworkOperationError('tracking-required');
        await runBoundGitNetworkOperation({
          action, directory, remoteName: remote.name, status, sourceControl, git, onOperation: recovery.onOperation,
        });
        message = t(action === 'fetch' ? 'gitView.toast.fetchedFromRemote' : 'gitView.toast.pulledFromRemote', { name: remote.name });
      }
      if (!ownsRepository() || !recovery.isCurrent()) return;
      toast.success(message);
      await refreshAfterGitAction();
    } catch (error) {
      await reportFailure(error instanceof Error ? error : null, action, recovery.isCurrent);
    } finally {
      recovery.finish();
      if (ownsRepository() && recovery.isCurrent()) setSyncAction(null);
    }
  };

  const handleCommit = async ({ pushAfter = false } = {}) => {
    if (!directory || !ownsRepository() || committing.current || isIndexBusy()) return;
    const message = commitMessage.trim();
    if (!message) {
      toast.error(t('gitView.toast.enterCommitMessage'));
      return;
    }
    const files = stagedChangeEntries.map((file) => file.path).sort();
    if (!files.length) {
      toast.error(t(desktop ? 'gitView.toast.stageFileToCommit' : 'gitView.toast.selectFileToCommit'));
      return;
    }

    committing.current = true;
    const action = pushAfter ? 'commitAndPush' : 'commit';
    setCommitAction(action);
    let recovery: ReturnType<typeof operationRecovery.start> = null;
    const isCurrent = () => ownsRepository() && (!recovery || recovery.isCurrent());
    let localOnly = false;
    try {
      let extras = null;
      try {
        await git.createGitCommit(directory, message, desktop
          ? { files, stageFiles: [], changeId: desktop.changeId, notes: desktop.notes }
          : { files });
      } catch (error) {
        extras = readCommitExtrasFailure(error);
        if (!extras) throw error;
      }
      if (!isCurrent()) return;
      useGitStore.getState().bumpIndexRevision(directory);
      setCommitMessage('');
      setGeneratedHighlights([]);
      if (extras) {
        toast.warning(t(commitExtrasFailureKey(extras)));
        await refreshAfterGitAction();
        return;
      }
      localOnly = true;
      toast.success(t('gitView.toast.commitCreated'));

      if (pushAfter) {
        recovery = operationRecovery.start();
        if (!recovery) {
          toast.warning(t('gitView.publish.commitKept'));
          await refreshAfterGitAction();
          return;
        }
        const execute = await publishChooser.prepare('push', { onOperation: recovery.onOperation });
        if (!isCurrent()) return;
        setSyncAction('publish');
        await execute();
        localOnly = false;
        if (!isCurrent()) return;
        toast.success(t('gitView.publish.succeeded'));
        desktop?.onPublished();
      }
      await refreshAfterGitAction(desktop?.onCommitRefresh);
    } catch (error) {
      if (pushAfter && localOnly && isCurrent()) toast.warning(t('gitView.publish.commitKept'));
      await reportFailure(error instanceof Error ? error : null, action, isCurrent);
    } finally {
      recovery?.finish();
      if (ownsRepository()) {
        committing.current = false;
        setCommitAction(null);
        if (recovery?.isCurrent()) setSyncAction(null);
      }
    }
  };

  return {
    syncAction, commitAction, contributorDestination, publishChooser, operationRecovery,
    handleSyncAction, handleCommit, handleInsertHighlights,
  };
}
