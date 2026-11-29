import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useWorkflowRunsStore } from '@/lib/workflows/store';
import { seedGlobalSessionStatusFromHost } from './host-session-status-seed';
import { applyWaitingPageEvent } from './global-blocking-requests';
import { shareAnswerToastFor, showShareAnswerToast } from './share-answer-toast';
import { handleUiNotificationEvent } from './surface-notifications';

export const subscribeControlStreamSync = (
  runtimeKey: string,
): (() => void) => subscribeOpenchamberEvents((event) => {
  if (runtimeKey !== getRuntimeKey()) return;
  if (event.type === 'notification') {
    const shareAnswer = shareAnswerToastFor(event.payload);
    if (shareAnswer) showShareAnswerToast(shareAnswer);
    handleUiNotificationEvent(event.payload);
  } else if (event.type === 'event-stream-ready') {
    useWorkflowRunsStore.getState().reloadLoaded();
    void seedGlobalSessionStatusFromHost().catch(() => undefined);
  } else if (event.type === 'page-waiting') {
    applyWaitingPageEvent({ type: 'waiting', sessionId: event.sessionId, pageId: event.page.id, title: event.page.title });
  } else if (event.type === 'page-settled') {
    applyWaitingPageEvent({ type: 'settled', sessionId: event.sessionId, pageId: event.pageId });
  } else if (event.type === 'workflow-run') {
    useWorkflowRunsStore.getState().apply(event.run);
  } else if (event.type === 'workflow-run-removed') {
    useWorkflowRunsStore.getState().remove(event.parentSessionId, event.runId);
  }
});
