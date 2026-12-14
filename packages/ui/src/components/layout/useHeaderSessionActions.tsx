import React from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { archiveSessions } from '@/sync/session-archive';
import { deleteSessions } from '@/sync/session-lifecycle';
import { updateSessionTitle } from '@/sync/session-metadata-actions';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { archiveUndoToastOptions, collectSessionSubtreeIds } from '@/components/session/sidebar/sessions/sessionSubtreeActions';
import { cn } from '@/lib/utils';
import { useKeybinds } from '@/hooks/useKeybind';
import type { SessionTabMenuArgs } from './SessionTabsStrip';
import { SessionMenuItemHint } from '@/components/session/SessionMenuItemHint';
import { MoveSessionDialog } from '@/components/session/MoveSessionDialog';
import { HeaderSessionActionsMenuItems } from './HeaderSessionActionsMenuItems';
import { dropdownSessionMenuSlots } from '@/components/session/sidebar/sessions/sessionMenuSlots';
import { useSessionMarkdownExport } from '@/components/session/sidebar/sessions/useSessionMarkdownExport';
import { Icon } from "@/components/icon/Icon";
import type { useI18n } from '@/lib/i18n';
import { toast } from '@/components/ui';
import { handleSessionRenameKeyDown } from '@/components/session/sessionRenameKeyboard';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { dropdownTriggerVariants } from '@/components/ui/dropdown-trigger';
import type { useHeaderSession } from './useHeaderSession';

export const HEADER_ACTION_CLASS = 'app-region-no-drag text-muted-foreground data-[popup-open]:text-foreground';

interface HeaderSessionActionsOptions {
  session: ReturnType<typeof useHeaderSession>;
  isMobile: boolean;
  sessionTabsEnabled: boolean;
  t: ReturnType<typeof useI18n>['t'];
}

export const useHeaderSessionActions = ({ session, isMobile, sessionTabsEnabled, t }: HeaderSessionActionsOptions) => {
  const { currentSessionId, currentSession, currentSessionTitle, isNewSessionDraftOpen } = session;
  const [isRenamingHeaderSession, setIsRenamingHeaderSession] = React.useState(false);
  const [isHeaderSessionMenuOpen, setIsHeaderSessionMenuOpen] = React.useState(false);
  const pendingHeaderRenameRef = React.useRef<string | null>(null);
  const [headerSessionTitleDraft, setHeaderSessionTitleDraft] = React.useState('');
  const [moveSessionTarget, setMoveSessionTarget] = React.useState<{ sessionId: string; directory: string } | null>(null);
  const sessionExport = useSessionMarkdownExport();
  const [pendingDeleteSessionId, setPendingDeleteSessionId] = React.useState<string | null>(null);
  const pendingDeleteSessionTitle = useGlobalSessionsStore((state) => (pendingDeleteSessionId
    ? state.entityById.get(pendingDeleteSessionId)?.title?.trim() || null
    : null)) ?? t('sessions.sidebar.session.untitled');
  const headerRenameFormRef = React.useRef<HTMLFormElement | null>(null);
  const headerRenameOpenRef = React.useRef(false);
  headerRenameOpenRef.current = isRenamingHeaderSession;

  const beginHeaderSessionRename = React.useCallback(() => {
    if (!currentSessionId) return;
    headerRenameOpenRef.current = true;
    setHeaderSessionTitleDraft(currentSession?.title?.trim() || currentSessionTitle);
    setIsRenamingHeaderSession(true);
  }, [currentSession?.title, currentSessionId, currentSessionTitle]);

  const beginHeaderSessionRenameRef = React.useRef(beginHeaderSessionRename);
  beginHeaderSessionRenameRef.current = beginHeaderSessionRename;

  const focusHeaderRenameInput = React.useCallback((node: HTMLInputElement | null) => {
    if (!node) return;
    node.focus();
    node.select();
  }, []);

  React.useEffect(() => {
    setIsHeaderSessionMenuOpen(false);
    setPendingDeleteSessionId(null);
    if (currentSessionId && pendingHeaderRenameRef.current === currentSessionId) {
      pendingHeaderRenameRef.current = null;
      beginHeaderSessionRenameRef.current();
      return;
    }
    setIsRenamingHeaderSession(false);
    setHeaderSessionTitleDraft('');
  }, [currentSessionId]);

  const saveHeaderSessionRename = React.useCallback(async () => {
    if (!currentSessionId) return;
    const title = headerSessionTitleDraft.trim();
    if (title && title !== currentSession?.title?.trim()) {
      await updateSessionTitle(currentSessionId, title);
    }
    setIsRenamingHeaderSession(false);
  }, [currentSession?.title, currentSessionId, headerSessionTitleDraft]);

  React.useEffect(() => {
    if (!isRenamingHeaderSession) return;
    const handleDocumentMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target || !headerRenameFormRef.current?.contains(target)) {
        void saveHeaderSessionRename();
      }
    };
    document.addEventListener('mousedown', handleDocumentMouseDown);
    return () => document.removeEventListener('mousedown', handleDocumentMouseDown);
  }, [isRenamingHeaderSession, saveHeaderSessionRename]);

  const runHeaderRetentionAction = React.useCallback(async (action: 'archive' | 'delete', sessionId: string) => {
    const ids = [sessionId, ...collectSessionSubtreeIds(sessionId, [], action === 'delete')];
    const reopenId = useSessionUIStore.getState().currentSessionId === sessionId ? sessionId : null;
    if (action === 'delete') {
      const { failedIds } = await deleteSessions(ids);
      if (failedIds.length > 0) toast.error(t('sessions.sidebar.session.delete.error'));
      else toast.success(t('sessions.sidebar.session.delete.success'));
      return;
    }
    const { archivedIds, failedIds } = await archiveSessions(ids);
    if (failedIds.length > 0) {
      toast.error(t('sessions.sidebar.session.archive.error'));
      return;
    }
    toast.success(t('sessions.sidebar.session.archive.success'), archiveUndoToastOptions(archivedIds, reopenId, t));
  }, [t]);

  const confirmHeaderDelete = React.useCallback(async () => {
    if (!pendingDeleteSessionId) return;
    setPendingDeleteSessionId(null);
    await runHeaderRetentionAction('delete', pendingDeleteSessionId);
  }, [pendingDeleteSessionId, runHeaderRetentionAction]);

  useKeybinds({
    rename_current_session: () => {
      if (!currentSessionId || isMobile) return false;
      beginHeaderSessionRename();
    },
    archive_current_session: () => {
      if (!currentSessionId || isMobile) return false;
      if (useGlobalSessionsStore.getState().entityById.get(currentSessionId)?.archivedAt !== undefined) return false;
      void runHeaderRetentionAction('archive', currentSessionId);
    },
  });

  const requestSessionMove = React.useCallback((sessionId: string, directory: string) => {
    setMoveSessionTarget({ sessionId, directory });
  }, []);
  const exportSession = sessionExport.requestExport;

  const renderSessionTabMenu = React.useCallback(({ session, open, isActive, select, closeOtherTabs, components }: SessionTabMenuArgs) => {
    const { Item, Separator } = components;
    return (
      <>
        <SessionMenuItemHint hint={t('sessions.sidebar.session.menuHint.closeOtherTabs')}>
          <Item onClick={closeOtherTabs} className="[&>svg]:me-1">
            <Icon name="close-circle" className="me-1 h-4 w-4" />{t('header.sessionTabs.closeOtherTabs')}
          </Item>
        </SessionMenuItemHint>
        <Separator />
        <HeaderSessionActionsMenuItems
          sessionId={session.sessionId}
          open={open}
          slots={components}
          onRename={() => { if (!isActive) select(); pendingHeaderRenameRef.current = session.sessionId; }}
          onExport={exportSession}
          onMoveSession={requestSessionMove}
          onArchive={() => void runHeaderRetentionAction('archive', session.sessionId)}
          onDelete={() => setPendingDeleteSessionId(session.sessionId)}
        />
      </>
    );
  }, [exportSession, requestSessionMove, runHeaderRetentionAction, t]);

  const headerRenameForm = isRenamingHeaderSession ? (
    <form
      ref={headerRenameFormRef}
      data-session-rename-form="header"
      className="flex w-full min-w-0 items-center gap-2 leading-tight"
      onPointerDown={(event) => event.stopPropagation()}
      onSubmit={(event) => {
        event.preventDefault();
        void saveHeaderSessionRename();
      }}
    >
      <input
        ref={focusHeaderRenameInput}
        value={headerSessionTitleDraft}
        onChange={(event) => setHeaderSessionTitleDraft(event.target.value)}
        onKeyDown={(event) => handleSessionRenameKeyDown(event, () => setIsRenamingHeaderSession(false))}
        placeholder={t('sessions.sidebar.session.menu.rename')}
        className={cn(
          'min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground',
          sessionTabsEnabled ? 'text-[0.8125rem] font-medium leading-4' : 'typography-ui-label text-[0.875rem] font-normal leading-tight',
        )}
      />
      <Button
        variant="ghost"
        size="xs"
        type="submit"
        aria-label={t('sessions.sidebar.session.rename.save')}
        title={t('sessions.sidebar.session.rename.save')}
        className={HEADER_ACTION_CLASS}
      >
        <Icon name="check" className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="xs"
        type="button"
        onClick={() => setIsRenamingHeaderSession(false)}
        aria-label={t('sessions.sidebar.session.rename.cancel')}
        title={t('sessions.sidebar.session.rename.cancel')}
        className={HEADER_ACTION_CLASS}
      >
        <Icon name="close" className="size-4" />
      </Button>
    </form>
  ) : null;

  const onMenuOpenChangeComplete = (open: boolean) => {
    if (!open && pendingHeaderRenameRef.current && pendingHeaderRenameRef.current === currentSessionId) {
      pendingHeaderRenameRef.current = null;
      beginHeaderSessionRename();
    }
  };

  const renderHeaderSessionMenu = () => currentSessionId && !isNewSessionDraftOpen && !isRenamingHeaderSession ? (
    <DropdownMenu
      open={isHeaderSessionMenuOpen}
      onOpenChange={setIsHeaderSessionMenuOpen}
      onOpenChangeComplete={onMenuOpenChangeComplete}
    >
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className={dropdownTriggerVariants()} aria-label={t('header.sessionActions.openAria')}>
          <Icon name="more" className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[190px]">
        <HeaderSessionActionsMenuItems
          sessionId={currentSessionId}
          open={isHeaderSessionMenuOpen}
          slots={dropdownSessionMenuSlots}
          onRename={() => { pendingHeaderRenameRef.current = currentSessionId; }}
          onExport={exportSession}
          onMoveSession={requestSessionMove}
          onArchive={() => void runHeaderRetentionAction('archive', currentSessionId)}
          onDelete={() => setPendingDeleteSessionId(currentSessionId)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  const moveDialog = moveSessionTarget ? (
    <MoveSessionDialog
      open
      onOpenChange={(open) => { if (!open) setMoveSessionTarget(null); }}
      sessionId={moveSessionTarget.sessionId}
      sourceDirectory={moveSessionTarget.directory}
    />
  ) : null;
  const deleteDialog = (
    <Dialog open={pendingDeleteSessionId !== null} onOpenChange={(open) => { if (!open) setPendingDeleteSessionId(null); }}>
      <DialogContent showCloseButton={false} className="max-w-sm gap-5">
        <DialogHeader>
          <DialogTitle>{t('sessions.sidebar.dialogs.deleteSession.title')}</DialogTitle>
          <DialogDescription>{t('sessions.sidebar.dialogs.deleteSession.single', { sessionTitle: pendingDeleteSessionTitle })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => setPendingDeleteSessionId(null)}>
            {t('sessions.sidebar.dialogs.cancel')}
          </Button>
          <Button variant="destructive" size="sm" onClick={() => void confirmHeaderDelete()}>
            {t('sessions.sidebar.bulkActions.delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return {
    headerRenameForm,
    renderHeaderSessionMenu,
    isRenamingHeaderSession,
    menuReturnsFocus: () => !headerRenameOpenRef.current,
    onMenuOpenChangeComplete,
    renderSessionTabMenu,
    moveDialog,
    exportDialog: sessionExport.dialog,
    deleteDialog,
  };
};
