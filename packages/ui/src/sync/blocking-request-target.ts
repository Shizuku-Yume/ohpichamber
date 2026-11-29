import { normalizePath } from '@/lib/pathNormalization';
import { useGlobalBlockingRequestsStore } from './global-blocking-requests';
import { revealRequest } from './request-reveal';
import { getDirectoryState } from './sync-refs';
import type { State } from './types';

export type BlockingRequestKind = 'permission' | 'form';

type BlockingRequestTarget = {
  sessionID: string;
  directory: string;
  reveal: { kind: 'request'; requestID: string };
};

type RequestState = Pick<State, 'permission' | 'form' | 'status'>;

const storeAnswers = (state: RequestState | undefined): boolean => state?.status === 'complete';

const firstPendingPermission = (state: RequestState | undefined, sessionID: string) => {
  const own = state?.permission[sessionID]?.find((request) => request.status === 'pending');
  if (own) return own;
  if (storeAnswers(state)) return undefined;
  return useGlobalBlockingRequestsStore.getState().bySession.get(sessionID)?.permissions[0];
};

const firstPendingForm = (state: RequestState | undefined, sessionID: string) => {
  const own = state?.form[sessionID]?.find((request) => request.status === 'pending');
  if (own) return own;
  if (storeAnswers(state)) return undefined;
  return useGlobalBlockingRequestsStore.getState().bySession.get(sessionID)?.forms[0];
};

export const findBlockingRequestTarget = (
  sessions: readonly { sessionID: string; directory: string }[],
  kind: BlockingRequestKind,
): BlockingRequestTarget | null => {
  for (const { sessionID, directory: rawDirectory } of sessions) {
    const directory = normalizePath(rawDirectory) ?? rawDirectory;
    const state = getDirectoryState(directory);
    if (kind === 'permission') {
      const permission = firstPendingPermission(state, sessionID);
      if (permission) return { sessionID, directory, reveal: { kind: 'request', requestID: permission.approvalId } };
      continue;
    }
    const form = firstPendingForm(state, sessionID);
    if (form) return { sessionID, directory, reveal: { kind: 'request', requestID: form.questionId } };
  }
  return null;
};

export const openBlockingRequestTarget = (
  target: BlockingRequestTarget,
  openSession: (sessionID: string, directory: string) => void,
): void => {
  openSession(target.sessionID, target.directory);
  revealRequest(target.reveal.requestID);
};
