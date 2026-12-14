import { Button } from '@/components/ui/button';
import React from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Icon } from "@/components/icon/Icon";
import type { SessionFolder } from '@/stores/useSessionFoldersStore';
import { useI18n } from '@/lib/i18n';

type Props = {
  selectedCount: number;
  scopeKey: string | null;
  scopeFolders: SessionFolder[];
  archivedBucket: boolean;
  onMoveToFolder: (folderId: string) => void;
  onCreateFolderAndMove: () => void;
  onRemoveFromFolder: () => void;
  canFileSelection: boolean;
  canRemoveFromFolder: boolean;
  onRestore: () => void;
  showMarkDone: boolean;
  canMarkDone: boolean;
  onMarkDone: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onDone: () => void;
};

export const BulkActionBar: React.FC<Props> = ({
  selectedCount,
  scopeKey,
  scopeFolders,
  archivedBucket,
  onMoveToFolder,
  onCreateFolderAndMove,
  onRemoveFromFolder,
  canFileSelection,
  canRemoveFromFolder,
  onRestore,
  showMarkDone,
  canMarkDone,
  onMarkDone,
  onArchive,
  onDelete,
  onDone,
}) => {
  const { t } = useI18n();
  const hasSelection = selectedCount > 0;
  const canMoveToFolder = hasSelection && Boolean(scopeKey) && !archivedBucket && canFileSelection;
  const iconButtonClass = 'size-7 text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring';

  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border px-2.5 py-1.5">
      <span className="typography-ui-label text-muted-foreground whitespace-nowrap">
        {t('sessions.sidebar.bulkActions.selectedCount', { count: selectedCount })}
      </span>

      <div className="ml-auto flex items-center gap-0.5">
        {canMoveToFolder ? (
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon"
                    className={iconButtonClass}
                    aria-label={t('sessions.sidebar.bulkActions.moveToFolder')}
                  >
                    <Icon name="folder" className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.bulkActions.moveToFolder')}</p></TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-[180px]">
              {scopeFolders.length === 0 ? (
                <DropdownMenuItem disabled className="text-muted-foreground">
                  {t('sessions.sidebar.folders.none')}
                </DropdownMenuItem>
              ) : (
                scopeFolders.map((folder) => (
                  <DropdownMenuItem key={folder.id} onClick={() => onMoveToFolder(folder.id)}>
                    <span dir="auto" className="oc-ui-start-align flex-1 truncate">{folder.name}</span>
                  </DropdownMenuItem>
                ))
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onCreateFolderAndMove}>
                <Icon name="add" className="mr-1 h-4 w-4" />
                {t('sessions.sidebar.folders.newFolderEllipsis')}
              </DropdownMenuItem>
              {canRemoveFromFolder ? (
                <DropdownMenuItem
                  onClick={onRemoveFromFolder}
                  className="text-destructive focus:text-destructive"
                >
                  <Icon name="close" className="mr-1 h-4 w-4" />
                  {t('sessions.sidebar.folders.removeFromFolder')}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        {archivedBucket ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon"
                onClick={onRestore}
                disabled={!hasSelection}
                className={iconButtonClass}
                aria-label={t('sessions.sidebar.bulkActions.restore')}
              >
                <Icon name="inbox-unarchive" className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.bulkActions.restore')}</p></TooltipContent>
          </Tooltip>
        ) : null}

        {showMarkDone ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon"
                onClick={onMarkDone}
                disabled={!canMarkDone}
                className={iconButtonClass}
                aria-label={t('sessions.sidebar.session.work.markDone')}
              >
                <Icon name="check" className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.session.work.markDone')}</p></TooltipContent>
          </Tooltip>
        ) : null}

        {!archivedBucket ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon"
                onClick={onArchive}
                disabled={!hasSelection}
                className={iconButtonClass}
                aria-label={t('sessions.sidebar.bulkActions.archive')}
              >
                <Icon name="archive" className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.bulkActions.archive')}</p></TooltipContent>
          </Tooltip>
        ) : null}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="destructive" size="icon"
              onClick={onDelete}
              disabled={!hasSelection}
              className="size-7 focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t('sessions.sidebar.bulkActions.delete')}
            >
              <Icon name="delete-bin" className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.bulkActions.delete')}</p></TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon"
              onClick={onDone}
              className={iconButtonClass}
              aria-label={t('sessions.sidebar.header.actions.exitSelection')}
            >
              <Icon name="close" className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.header.actions.exitSelection')}</p></TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
};
