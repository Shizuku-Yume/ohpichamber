import { toast } from '@/components/ui';
import { getDescendantIds } from '@/components/session/sidebar/list/sessionCollection';
import { collectSessionSubtreeIds, runSessionSubtreeAction, type SessionSubtreeAction } from '@/components/session/sidebar/sessions/sessionSubtreeActions';
import { toastSessionWorkFailure } from '@/components/session/sidebar/sessions/sessionWorkFailure';
import type { I18nKey, I18nParams } from '@/lib/i18n';
import type { Session } from '@ohpichamber/agent-contract';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { toggleSessionPin } from '@/sync/session-pins';
import { useUIStore } from '@/stores/useUIStore';
import { SessionDirectoryMissingError, deleteSession, deleteSessions } from '@/sync/session-lifecycle';
import { archiveSession, archiveSessions } from '@/sync/session-archive';
import { setSessionWorkState, updateSessionTitle } from '@/sync/session-metadata-actions';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { getSessionDirectory } from '../mobileSessionFields';
import { problemMessage } from '@/lib/problemMessage';

type Translate = (key: I18nKey, params?: I18nParams) => string;

const childrenOfActiveSessions = (): Map<string, Session[]> => {
 const children = new Map<string, Session[]>();
 for (const session of useGlobalSessionsStore.getState().activeSessions) {
  const parentId = session.parentSessionId;
  if (!parentId) continue;
  children.set(parentId, [...(children.get(parentId) ?? []), session]);
 }
 return children;
};

export const selectMobileSession = (session: Session, projectId: string | null, close: () => void): void => {
 // Selecting a session always leaves a full-page surface, as on the desktop.
 useUIStore.getState().closeMainSurfaces();
 if (projectId) useProjectsStore.getState().setActiveProjectIdOnly(projectId);
 void useSessionUIStore.getState().setCurrentSession(session.sessionId, getSessionDirectory(session) || null);
 close();
};

export const runMobileSubtreeAction = (action: SessionSubtreeAction, session: Session, t: Translate): ReturnType<typeof runSessionSubtreeAction> => {
 return runSessionSubtreeAction(
  action,
  session,
  collectSessionSubtreeIds(session.sessionId, getDescendantIds(childrenOfActiveSessions(), session.sessionId), action === 'delete'),
  { archiveSession, archiveSessions, deleteSession, deleteSessions },
  t,
 );
};

export const toggleMobileSessionWork = async (session: Session, sessionsInWork: readonly Session[], t: Translate): Promise<void> => {
 try {
  if (sessionsInWork.length === 0) {
   await setSessionWorkState(session.sessionId, getSessionDirectory(session) || null, 'open');
   return;
  }
  for (const entry of sessionsInWork) {
   await setSessionWorkState(entry.sessionId, getSessionDirectory(entry) || getSessionDirectory(session) || null, 'done');
  }
 } catch (error) {
  toastSessionWorkFailure(error instanceof SessionDirectoryMissingError, () => { void runMobileSubtreeAction('archive', session, t); }, t);
 }
};

export const toggleMobileSessionPin = (session: Session, pinned: boolean, t: Translate): void => {
 const directory = getSessionDirectory(session);
 if (!directory) return;
 const failedKey = pinned ? 'sessions.sidebar.session.pin.unpinFailed' : 'sessions.sidebar.session.pin.pinFailed';
 toggleSessionPin({ directory, sessionId: session.sessionId }).catch((error) => toast.error(problemMessage(error, t(failedKey))));
};

export const renameMobileSession = async (sessionId: string, title: string, t: Translate): Promise<void> => {
 try {
  await updateSessionTitle(sessionId, title);
 } catch (error) {
  toast.error(problemMessage(error, t('mobile.sessions.renameError')));
 }
};
