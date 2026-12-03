import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useSessionDraftsStore } from '@/stores/useSessionDraftsStore';

export const subscribeSessionDraftsSync = (runtimeKey: string): (() => void) => {
  void useSessionDraftsStore.getState().load();
  return subscribeOhpichamberEvents((event) => {
    if (runtimeKey !== getRuntimeKey()) return;
    if (event.type === 'session-drafts-changed' || event.type === 'event-stream-ready') void useSessionDraftsStore.getState().load();
  });
};
