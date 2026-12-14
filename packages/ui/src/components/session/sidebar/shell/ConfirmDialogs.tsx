import { Button } from '@/components/ui/button';
import React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Icon } from "@/components/icon/Icon";
import type { Session } from '@ohpichamber/agent-contract';
import { useI18n } from '@/lib/i18n';

export type DeleteSessionConfirmState = {
  session: Session;
  descendantIds: string[];
  archivedBucket: boolean;
} | null;

export function SessionDeleteConfirmDialog(props: {
  value: DeleteSessionConfirmState;
  setValue: (next: DeleteSessionConfirmState) => void;
  showDeletionDialog: boolean;
  setShowDeletionDialog: (next: boolean) => void;
  onConfirm: () => Promise<void> | void;
}): React.ReactNode {
  const { t } = useI18n();
  const { value, setValue, showDeletionDialog, setShowDeletionDialog, onConfirm } = props;
  const untitledSession = t('sessions.sidebar.session.untitled');
  const descendantCount = value?.descendantIds.length ?? 0;

  return (
    <Dialog open={Boolean(value)} onOpenChange={(open) => { if (!open) setValue(null); }}>
      <DialogContent showCloseButton={false} className="max-w-sm gap-5">
        <DialogHeader>
          <DialogTitle>{value?.archivedBucket
            ? t('sessions.sidebar.dialogs.deleteSession.title')
            : t('sessions.sidebar.dialogs.archiveSession.title')}</DialogTitle>
          <DialogDescription>
            {value && descendantCount > 0
              ? value.archivedBucket
                ? descendantCount === 1
                  ? t('sessions.sidebar.dialogs.deleteSession.withOneSubtask', {
                    sessionTitle: value.session.title || untitledSession,
                    count: descendantCount,
                  })
                  : t('sessions.sidebar.dialogs.deleteSession.withManySubtasks', {
                    sessionTitle: value.session.title || untitledSession,
                    count: descendantCount,
                  })
                : descendantCount === 1
                  ? t('sessions.sidebar.dialogs.archiveSession.withOneSubtask', {
                    sessionTitle: value.session.title || untitledSession,
                    count: descendantCount,
                  })
                  : t('sessions.sidebar.dialogs.archiveSession.withManySubtasks', {
                    sessionTitle: value.session.title || untitledSession,
                    count: descendantCount,
                  })
              : value?.archivedBucket
                ? t('sessions.sidebar.dialogs.deleteSession.single', {
                  sessionTitle: value?.session.title || untitledSession,
                })
                : t('sessions.sidebar.dialogs.archiveSession.single', {
                  sessionTitle: value?.session.title || untitledSession,
                })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="w-full sm:items-center sm:justify-between">
          <Button variant="ghost" size="sm"
            onClick={() => setShowDeletionDialog(!showDeletionDialog)}
            className="text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            aria-pressed={!showDeletionDialog}
          >
            {!showDeletionDialog ? <Icon name="checkbox" className="size-4 text-primary" /> : <Icon name="checkbox-blank" className="size-4" />}
            {t('sessions.sidebar.dialogs.neverAsk')}
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="default"
              onClick={() => setValue(null)}
              className="focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('sessions.sidebar.dialogs.cancel')}
            </Button>
            <Button variant="destructive" size="default"
              onClick={() => void onConfirm()}
              className="focus-visible:ring-2 focus-visible:ring-ring"
            >
              {value?.archivedBucket ? t('sessions.sidebar.bulkActions.delete') : t('sessions.sidebar.bulkActions.archive')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type BulkDeleteSessionsConfirmState = {
  sessionIds: string[];
  sessionCount: number;
  archivedBucket: boolean;
} | null;

export function BulkSessionDeleteConfirmDialog(props: {
  value: BulkDeleteSessionsConfirmState;
  setValue: (next: BulkDeleteSessionsConfirmState) => void;
  showDeletionDialog: boolean;
  setShowDeletionDialog: (next: boolean) => void;
  onConfirm: () => Promise<void> | void;
}): React.ReactNode {
  const { t } = useI18n();
  const { value, setValue, showDeletionDialog, setShowDeletionDialog, onConfirm } = props;
  const archived = value?.archivedBucket === true;
  const n = value?.sessionCount ?? 0;
  const title = archived
    ? (n === 1
      ? t('sessions.sidebar.dialogs.deleteSession.title')
      : t('sessions.sidebar.dialogs.deleteSessions.title'))
    : (n === 1
      ? t('sessions.sidebar.dialogs.archiveSession.title')
      : t('sessions.sidebar.dialogs.archiveSessions.title'));
  const description = archived
    ? (n === 1
      ? t('sessions.sidebar.dialogs.deleteSessions.singleDescription', { count: n })
      : t('sessions.sidebar.dialogs.deleteSessions.pluralDescription', { count: n }))
    : (n === 1
      ? t('sessions.sidebar.dialogs.archiveSessions.singleDescription', { count: n })
      : t('sessions.sidebar.dialogs.archiveSessions.pluralDescription', { count: n }));

  return (
    <Dialog open={Boolean(value)} onOpenChange={(open) => { if (!open) setValue(null); }}>
      <DialogContent showCloseButton={false} className="max-w-sm gap-5">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="w-full sm:items-center sm:justify-between">
          <Button variant="ghost" size="sm"
            onClick={() => setShowDeletionDialog(!showDeletionDialog)}
            className="text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            aria-pressed={!showDeletionDialog}
          >
            {!showDeletionDialog ? <Icon name="checkbox" className="size-4 text-primary" /> : <Icon name="checkbox-blank" className="size-4" />}
            {t('sessions.sidebar.dialogs.neverAsk')}
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="default"
              onClick={() => setValue(null)}
              className="focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('sessions.sidebar.dialogs.cancel')}
            </Button>
            <Button variant="destructive" size="default"
              onClick={() => void onConfirm()}
              className="focus-visible:ring-2 focus-visible:ring-ring"
            >
              {archived ? t('sessions.sidebar.bulkActions.delete') : t('sessions.sidebar.bulkActions.archive')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type DeleteFolderConfirmState = {
  scopeKey: string;
  folderId: string;
  folderName: string;
  subFolderCount: number;
  sessionCount: number;
} | null;

export function FolderDeleteConfirmDialog(props: {
  value: DeleteFolderConfirmState;
  setValue: (next: DeleteFolderConfirmState) => void;
  onConfirm: () => void;
}): React.ReactNode {
  const { t } = useI18n();
  const { value, setValue, onConfirm } = props;

  return (
    <Dialog open={Boolean(value)} onOpenChange={(open) => { if (!open) setValue(null); }}>
      <DialogContent showCloseButton={false} className="max-w-sm gap-5">
        <DialogHeader>
          <DialogTitle>{t('sessions.sidebar.dialogs.deleteFolder.title')}</DialogTitle>
          <DialogDescription>
            {value && (value.subFolderCount > 0 || value.sessionCount > 0)
              ? value.subFolderCount > 0
                ? value.subFolderCount === 1
                  ? t('sessions.sidebar.dialogs.deleteFolder.withOneSubfolder', {
                    folderName: value.folderName,
                    count: value.subFolderCount,
                  })
                  : t('sessions.sidebar.dialogs.deleteFolder.withManySubfolders', {
                    folderName: value.folderName,
                    count: value.subFolderCount,
                  })
                : t('sessions.sidebar.dialogs.deleteFolder.withContentsNoSubfolders', {
                  folderName: value.folderName,
                })
              : t('sessions.sidebar.dialogs.deleteFolder.single', {
                folderName: value?.folderName ?? '',
              })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="default"
            onClick={() => setValue(null)}
            className="focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('sessions.sidebar.dialogs.cancel')}
          </Button>
          <Button variant="destructive" size="default"
            onClick={onConfirm}
            className="focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('sessions.sidebar.bulkActions.delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
