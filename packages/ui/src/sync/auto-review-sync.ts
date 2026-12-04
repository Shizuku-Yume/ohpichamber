import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { afterDelay } from '@/lib/timing/afterDelay';
import { HYDRATE_RETRY_DELAYS_MS } from './hydrate-retry';
import { applyAutoReviewUpdatedEvent, useAutoReviewStore } from '@/stores/useAutoReviewStore';

/**
 * Auto-review runs ride the control SSE stream: read once at mount, again after
 * every reconnect of that stream, and kept by its `ohpichamber:auto-review.updated`
 * broadcasts in between, so the strip shows progress and completion as they happen.
 */
export const subscribeAutoReviewSync = (runtimeKey: string): (() => void) => {
  let stopped = false;
  let episode = 0;
  let cancelRetry: (() => void) | null = null;

  const cancelPendingRetry = () => {
    cancelRetry?.();
    cancelRetry = null;
  };

  const hydrateEpisode = (generation: number, attempt: number): void => {
    if (stopped || generation !== episode || runtimeKey !== getRuntimeKey()) return;
    void useAutoReviewStore.getState().hydrate().then(
      () => undefined,
      () => {
        if (stopped || generation !== episode || runtimeKey !== getRuntimeKey()) return;
        if (attempt >= HYDRATE_RETRY_DELAYS_MS.length) return;
        cancelRetry = afterDelay(HYDRATE_RETRY_DELAYS_MS[attempt], () => {
          cancelRetry = null;
          hydrateEpisode(generation, attempt + 1);
        });
      },
    );
  };

  const startEpisode = () => {
    episode += 1;
    cancelPendingRetry();
    hydrateEpisode(episode, 0);
  };

  startEpisode();
  const unsubscribeEvents = subscribeOhpichamberEvents((event) => {
    if (runtimeKey !== getRuntimeKey()) return;
    if (event.type === 'event-stream-ready') {
      startEpisode();
    } else if (event.type === 'ohpichamber:auto-review.updated') {
      applyAutoReviewUpdatedEvent(event, runtimeKey);
    }
  });

  return () => {
    stopped = true;
    cancelPendingRetry();
    unsubscribeEvents();
  };
};
