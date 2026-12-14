import React from 'react';
import { withSidebarEdit } from './pendingSidebarEdits';
import type { Session } from '@ohpichamber/agent-contract';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { streamPerfMark } from '@/stores/utils/streamDebug';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { unarchiveSession } from '@/sync/session-archive';
import { updateSessionTitle } from '@/sync/session-metadata-actions';
import type { DeleteSessionConfirmState } from '../shell/ConfirmDialogs';
import { collectSessionSubtreeIds, runSessionSubtreeAction, sessionSubtreeActions, type SessionSubtreeStore } from './sessionSubtreeActions';
import { describeSessionActionError } from './sessionActionError';

type DeleteSessionSource = {
  archivedBucket?: boolean;
  hardDelete?: boolean;
  skipConfirm?: boolean;
};

type Args = {
  mobileVariant: boolean;
  allowReselect: boolean;
  onSessionSelected?: (sessionId: string) => void;
  descendantIds: readonly string[];
  showDeletionDialog: boolean;
  setDeleteSessionConfirm: (value: DeleteSessionConfirmState) => void;
  deleteSessionConfirm: DeleteSessionConfirmState;
  setEditingId: (id: string | null) => void;
  setEditingRowKey: (key: string | null) => void;
  editingSessionId: string;
  editingOccurrenceKey: string;
  setEditTitle: (value: string) => void;
  editingId: string | null;
  editTitle: string;
  subtreeStore?: SessionSubtreeStore;
};

export const useSessionActions = (args: Args) => {
  const { t } = useI18n();
  const editingIdRef = React.useRef(args.editingId);
  const editTitleRef = React.useRef(args.editTitle);
  const deleteSessionConfirmRef = React.useRef(args.deleteSessionConfirm);
  editingIdRef.current = args.editingId;
  editTitleRef.current = args.editTitle;
  deleteSessionConfirmRef.current = args.deleteSessionConfirm;

  const setSessionSwitcherOpen = useUIStore((state) => state.setSessionSwitcherOpen);
  const setCurrentSession = useSessionUIStore((state) => state.setCurrentSession);
  const {
    mobileVariant,
    allowReselect,
    onSessionSelected,
    descendantIds,
    showDeletionDialog,
    setDeleteSessionConfirm,
    setEditingId,
    setEditingRowKey,
    editingSessionId,
    editingOccurrenceKey,
    setEditTitle,
    subtreeStore = sessionSubtreeActions,
  } = args;

  const handleSessionSelect = React.useCallback(
    (sessionId: string, sessionDirectory?: string | null) => {
      streamPerfMark('navigation.session_select');
      useUIStore.getState().closeMainSurfaces();
      if (mobileVariant) {
        setSessionSwitcherOpen(false);
      }

      if (sessionId === useSessionUIStore.getState().currentSessionId) {
        if (allowReselect) {
          onSessionSelected?.(sessionId);
        }
        return;
      }
      streamPerfMark('navigation.session_state_set');
      setCurrentSession(sessionId, sessionDirectory ?? null);
      onSessionSelected?.(sessionId);
    },
    [allowReselect, mobileVariant, onSessionSelected, setCurrentSession, setSessionSwitcherOpen],
  );

  const handleSessionDoubleClick = React.useCallback((sessionId: string, sessionTitle: string) => {
    setEditingId(sessionId);
    setEditingRowKey(editingOccurrenceKey);
    setEditTitle(sessionTitle);
  }, [editingOccurrenceKey, setEditTitle, setEditingId, setEditingRowKey]);

  const handleSaveEdit = React.useCallback(async (titleOverride?: string) => {
    const editingId = editingIdRef.current;
    if (!editingId) return;
    const trimmed = (titleOverride ?? editTitleRef.current).trim();
    editingIdRef.current = null;
    setEditingId(null);
    setEditingRowKey(null);
    setEditTitle('');
    if (!trimmed) return;
    try {
      await withSidebarEdit([editingSessionId], { kind: 'rename', title: trimmed }, () => updateSessionTitle(editingSessionId, trimmed));
    } catch (error) {
      console.error('[useSessionActions] rename failed', error);
      toast.error(t('sessions.sidebar.session.rename.error', {
        detail: describeSessionActionError(error instanceof Error ? error : new Error(String(error)), t),
      }));
    }
  }, [editingSessionId, setEditTitle, setEditingId, setEditingRowKey, t]);

  const handleCancelEdit = React.useCallback(() => {
    setEditingId(null);
    setEditingRowKey(null);
    setEditTitle('');
  }, [setEditTitle, setEditingId, setEditingRowKey]);

  const executeDeleteSession = React.useCallback(
    async (
      session: Session,
      source?: DeleteSessionSource,
      precomputed?: { descendantIds: string[] },
    ) => {
      const shouldHardDelete = source?.archivedBucket === true || source?.hardDelete === true;
      const effectiveDescendantIds = precomputed?.descendantIds
        ?? descendantIds;
      await runSessionSubtreeAction(
        shouldHardDelete ? 'delete' : 'archive',
        session,
        effectiveDescendantIds,
        subtreeStore,
        t,
      );
    },
    [descendantIds, subtreeStore, t],
  );

  const handleDeleteSession = React.useCallback(
    (session: Session, source?: DeleteSessionSource) => {
      const shouldHardDelete = source?.archivedBucket === true || source?.hardDelete === true;
      const effectiveDescendantIds = collectSessionSubtreeIds(session.sessionId, descendantIds, shouldHardDelete);
      if (!showDeletionDialog || source?.skipConfirm === true) {
        void executeDeleteSession(session, source, { descendantIds: effectiveDescendantIds });
        return;
      }
      setDeleteSessionConfirm({
        session,
        descendantIds: effectiveDescendantIds,
        archivedBucket: shouldHardDelete,
      });
    },
    [descendantIds, executeDeleteSession, setDeleteSessionConfirm, showDeletionDialog],
  );

  const confirmDeleteSession = React.useCallback(async () => {
    const deleteSessionConfirm = deleteSessionConfirmRef.current;
    if (!deleteSessionConfirm) return;
    const { session, archivedBucket, descendantIds } = deleteSessionConfirm;
    setDeleteSessionConfirm(null);
    await executeDeleteSession(session, { archivedBucket }, { descendantIds });
  }, [executeDeleteSession, setDeleteSessionConfirm]);

  const handleRestoreSession = React.useCallback(
    async (session: Session) => {
      const success = await unarchiveSession(session.sessionId);
      if (success) {
        toast.success(t('sessions.sidebar.session.restore.success'));
      } else {
        toast.error(t('sessions.sidebar.session.restore.error'));
      }
    },
    [t],
  );

  return React.useMemo(() => ({
    handleSessionSelect,
    handleSessionDoubleClick,
    handleSaveEdit,
    handleCancelEdit,
    handleDeleteSession,
    handleRestoreSession,
    confirmDeleteSession,
  }), [handleCancelEdit, handleDeleteSession,
    handleRestoreSession, handleSaveEdit, handleSessionDoubleClick, handleSessionSelect,
    confirmDeleteSession]);
};
