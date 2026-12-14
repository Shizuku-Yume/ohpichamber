import React from 'react';
import type { Session } from '@ohpichamber/agent-contract';

import { Button } from '@/components/ui/button';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { normalizePath as normalizePathImpl } from '@/lib/pathNormalization';
import { canDeleteWorktreeBranch, useWorktreeDeletionCheck } from '@/lib/worktrees/worktreeStatus';
import { captureRuntimeInstance, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { getWorktreeDisplayName, removeProjectWorktree, type ProjectRef } from '@/lib/worktrees/worktreeManager';
import { archiveSessionsThenRemoveWorktree, deleteWithoutTeardownToast } from '@/lib/worktrees/worktreeRemovalFlow';
import { describeWorktreeKeepError, moveWorktreeSessionsThenRemove } from '@/lib/worktrees/sessionWorktreeMove';
import { checkoutHoldsDirectory } from '@/lib/worktrees/worktreePaths';
import { clearWorktreeRemoval, markWorktreeRemoving } from '@/lib/worktrees/worktreeRemovalState';
import { readSessionsInWorktree, withSessionsNowInWorktree } from '@/lib/worktrees/worktreeUse';
import { BoundGitNetworkOperationError, GitOperationResultError } from '@/lib/boundGitNetworkOperation';
import { PendingGitOperationError } from '@/lib/source-control/git-operation-recovery';
import { useGlobalSessionsStore, resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { archiveSessions, unarchiveSessions } from '@/sync/session-archive';
import { useAllLiveSessions, useSyncRuntime } from '@/sync/sync-context';
import type { WorktreeMetadata } from '@/types/worktree';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';

type MobileDeleteWorktreeDialogProps = {
  open: boolean;
  project: ProjectRef;
  worktree: WorktreeMetadata | null;
  onClose: () => void;
  onDeleted?: () => void;
};

const normalizePath = (value: string | null | undefined): string => normalizePathImpl(value) ?? '';

const getSessionDirectory = (session: Session): string => normalizePath(resolveGlobalSessionDirectory(session));

export const MobileDeleteWorktreeDialog: React.FC<MobileDeleteWorktreeDialogProps> = ({
  open,
  project,
  worktree,
  onClose,
  onDeleted,
}) => {
  const { t } = useI18n();
  const liveSessions = useAllLiveSessions();
  const { childStores } = useSyncRuntime();
  const globalActiveSessions = useGlobalSessionsStore((state) => state.activeSessions);
  const { git, sourceControl } = useRuntimeAPIs();

  const [deleteLocalBranch, setDeleteLocalBranch] = React.useState(false);
  const [deleteRemoteBranch, setDeleteRemoteBranch] = React.useState(false);
  const [keepSessions, setKeepSessions] = React.useState(false);
  const [isProcessing, setIsProcessing] = React.useState(false);

  const worktreePath = normalizePath(worktree?.path);
  const [canDeleteBranch, setCanDeleteBranch] = React.useState(false);
  const worktreeBranch = worktree?.branch ?? '';
  const paths = React.useMemo(() => open && worktreePath ? [worktreePath] : [], [open, worktreePath]);
  const check = useWorktreeDeletionCheck(paths);
  const remoteName = check?.statusByPath.get(worktreePath)?.upstream?.split('/')[0]?.trim();
  React.useEffect(() => open ? subscribeRuntimeEndpointChanged(onClose) : undefined, [open, onClose]);
  React.useEffect(() => {
    setCanDeleteBranch(false);
    if (!open || !worktreePath) return;
    let cancelled = false;
    void canDeleteWorktreeBranch(project.path, { path: worktreePath, branch: worktreeBranch }).then((allowed) => {
      if (!cancelled) setCanDeleteBranch(allowed);
    });
    return () => {
      cancelled = true;
    };
  }, [open, project.path, worktreeBranch, worktreePath]);

  const linkedSessions = React.useMemo(() => {
    if (!worktreePath) return [] as Session[];
    const merged = new Map<string, Session>();
    for (const session of [...globalActiveSessions, ...liveSessions]) {
      const directory = getSessionDirectory(session);
      if (directory && checkoutHoldsDirectory(worktreePath, directory)) merged.set(session.sessionId, session);
    }
    return Array.from(merged.values());
  }, [globalActiveSessions, liveSessions, worktreePath]);

  const readSessionsNowInWorktree = React.useCallback((path: string): Session[] => readSessionsInWorktree(childStores, path), [childStores]);

  React.useEffect(() => {
    setDeleteLocalBranch(false);
    setDeleteRemoteBranch(false);
    setKeepSessions(false);
    setIsProcessing(false);
  }, [open, worktreePath]);

  const removeWorktree = React.useCallback(async (target: WorktreeMetadata, skipTeardown: boolean): Promise<boolean> => {
    await removeProjectWorktree(project, target, {
      deleteRemoteBranch: canDeleteBranch && Boolean(remoteName) && deleteRemoteBranch,
      deleteLocalBranch: canDeleteBranch && deleteLocalBranch,
      remoteName: remoteName ?? undefined,
      network: {
        git,
        sourceControl,
      },
      skipTeardown,
    });

    return true;
  }, [deleteLocalBranch, deleteRemoteBranch, git, canDeleteBranch, project, remoteName, sourceControl]);
  const removeWorktreeInBackground = React.useCallback((target: WorktreeMetadata, sessionIds: string[], keepInProject: boolean) => {
    const name = getWorktreeDisplayName(target);
    const isCurrent = captureRuntimeInstance();
    const run = async (skipTeardown: boolean, attemptSessionIds: string[]): Promise<void> => {
      if (!isCurrent()) return;
      const toastId = toast.loading(t('sessions.sidebar.sessionDialogs.worktree.removingTitle', { name }));
      markWorktreeRemoving(target.path);
      try {
        if (keepInProject) {
          const kept = await moveWorktreeSessionsThenRemove({
            worktreePath: target.path,
            projectDirectory: project.path,
            readSessions: () => readSessionsNowInWorktree(target.path),
            removeWorktree: () => isCurrent() ? removeWorktree(target, skipTeardown) : Promise.resolve(false),
          });
          if (!isCurrent() || !kept.removed) {
            toast.dismiss(toastId);
            return;
          }
          toast.success(canDeleteBranch && deleteRemoteBranch
            ? t('sessions.sidebar.sessionDialogs.worktree.removedWithRemote')
            : t('sessions.sidebar.sessionDialogs.worktree.removed'), { id: toastId, description: name });
          onDeleted?.();
          return;
        }
        const result = await archiveSessionsThenRemoveWorktree({
          sessionIds: attemptSessionIds,
          removeWorktree: () => isCurrent() ? removeWorktree(target, skipTeardown) : Promise.resolve(false),
          archiveSessions,
          restoreSessions: (ids) => isCurrent() ? unarchiveSessions(ids, { undo: true }) : Promise.resolve({ failedIds: [] }),
        });
        if (!isCurrent() || !result.removed) {
          toast.dismiss(toastId);
          return;
        }
        const { failedIds } = result.archive;
        if (failedIds.length > 0) {
          toast.error(
            failedIds.length === 1
              ? t('sessions.sidebar.bulkActions.failedArchiveSingle', { count: failedIds.length })
              : t('sessions.sidebar.bulkActions.failedArchivePlural', { count: failedIds.length }),
            { id: toastId, description: t('sessions.sidebar.dialogs.deleteResult.tryAgain') },
          );
          return;
        }

        toast.success(canDeleteBranch && deleteRemoteBranch
          ? t('sessions.sidebar.sessionDialogs.worktree.removedWithRemote')
          : t('sessions.sidebar.sessionDialogs.worktree.removed'), { id: toastId, description: name });
        onDeleted?.();
      } catch (error) {
        if (!isCurrent()) return;
        const description = (error instanceof Error ? describeWorktreeKeepError(error, t) : null) ?? (error instanceof GitOperationResultError
          ? error.message || t('sessions.sidebar.dialogs.deleteResult.tryAgain')
          : error instanceof PendingGitOperationError || (error instanceof BoundGitNetworkOperationError && !error.message.includes(' '))
            ? t('gitView.publish.remoteNotGranted')
            : error instanceof Error ? error.message : t('sessions.sidebar.dialogs.deleteResult.tryAgain'));
        toast.error(t('sessions.sidebar.sessionDialogs.worktree.errorRemoveTitle'), {
          id: toastId,
          description,
          ...(error instanceof Error
            ? deleteWithoutTeardownToast(error, t('sessions.sidebar.sessionDialogs.worktree.deleteWithoutTeardown'), () => {
              if (isCurrent()) void run(true, withSessionsNowInWorktree(attemptSessionIds, target.path));
            })
            : undefined),
        });
      } finally {
        if (isCurrent()) clearWorktreeRemoval(target.path);
        else toast.dismiss(toastId);
      }
    };
    void run(false, sessionIds);
  }, [canDeleteBranch, deleteRemoteBranch, onDeleted, project.path, readSessionsNowInWorktree, removeWorktree, t]);

  const handleConfirm = () => {
    if (!worktree || isProcessing || !check?.isCurrent()) return;
    removeWorktreeInBackground(worktree, linkedSessions.map((session) => session.sessionId), keepSessions && linkedSessions.length > 0);
    onClose();
  };

  if (!worktree) return null;

  const worktreeName = worktree.branch || worktree.label || worktree.path;

  const toggle = (checked: boolean, onChange: (value: boolean) => void, label: string, disabled?: boolean) => (
    <label className={cn('oc-tile flex min-h-11 items-center justify-between gap-3 rounded-lg px-3', disabled && 'opacity-50')}>
      <span className="typography-meta font-medium text-foreground">{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  );

  return (
    <MobileOverlayPanel
      open={open}
      onClose={onClose}
      title={t('mobile.projectEdit.deleteWorktreeTitle')}
      footer={
        <div className="flex gap-2">
          <Button variant="ghost" className="flex-1" onClick={onClose} disabled={isProcessing}>
            {t('projectEditDialog.actions.cancel')}
          </Button>
          <Button
            variant="destructive"
            className="flex-1"
            onClick={() => void handleConfirm()}
            disabled={isProcessing || !check}
          >
            {t('mobile.projectEdit.deleteWorktreeConfirmButton')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4 px-1 py-1">
        <p className="text-foreground">
          {t('mobile.projectEdit.deleteWorktreeConfirm', { name: worktreeName })}
        </p>

        {check?.outcome === 'dirty' || check?.outcome === 'failed' ? (
          <p className="rounded-lg bg-[var(--status-warning-background)] px-3 py-2.5 typography-meta text-foreground">
            {check.outcome === 'failed' ? (
              <>{t('diffView.nestedRepository.loadFailed')} {t('sessions.sidebar.sessionDialogs.worktree.uncommittedWarning')}</>
            ) : t('mobile.projectEdit.deleteWorktreeDirty')}
          </p>
        ) : null}

        {linkedSessions.length > 0 ? (
          <p className="typography-meta text-muted-foreground">
            {keepSessions
              ? t('mobile.projectEdit.deleteWorktreeKeepNote', { count: linkedSessions.length })
              : t('mobile.projectEdit.deleteWorktreeArchiveNote', { count: linkedSessions.length })}
          </p>
        ) : null}

        {linkedSessions.length > 0 || canDeleteBranch ? (
          <div className="flex flex-col gap-2">
            {linkedSessions.length > 0 ? toggle(keepSessions, setKeepSessions, t('sessions.sidebar.sessionDialogs.actions.keepSessions'), isProcessing) : null}
            {canDeleteBranch ? toggle(deleteLocalBranch, setDeleteLocalBranch, t('mobile.projectEdit.deleteLocalBranch'), isProcessing) : null}
            {canDeleteBranch ? toggle(deleteRemoteBranch, setDeleteRemoteBranch, t('mobile.projectEdit.deleteRemoteBranch'), isProcessing || !remoteName) : null}
          </div>
        ) : null}
      </div>
    </MobileOverlayPanel>
  );
};
