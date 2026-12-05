import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { readHostProblem } from '@/lib/hostProblem';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { seedGlobalSessionStatusFromHost } from './host-session-status-seed';
import { createHydrateRetrier } from './hydrate-retry';
import {
  applyPrWatches,
  applyPrWatchSnapshot,
  prWatchSnapshotSchema,
  restorePrWatches,
  setPrWatchStatus,
  takePrWatches,
} from './pr-watch';

const fetchPrWatchSnapshot = async (): Promise<void> => {
  const isCurrent = captureRuntimeInstance();
  const response = await runtimeFetch('/api/pr-watch', { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error((await readHostProblem(response))?.detail ?? `Pull request watches failed to load (${response.status})`);
  const parsed = prWatchSnapshotSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error('Invalid pull request watch response');
  if (!isCurrent()) return;
  applyPrWatchSnapshot(parsed.data);
  if (parsed.data.watches.length > 0) void seedGlobalSessionStatusFromHost().catch(() => undefined);
};

const retrier = createHydrateRetrier(fetchPrWatchSnapshot, setPrWatchStatus);

export const subscribePrWatchSync = (runtimeKey: string): (() => void) => {
  const isCurrent = captureRuntimeInstance();
  retrier.runEpisode(isCurrent);
  const unsubscribeEvents = subscribeOhpichamberEvents((event) => {
    if (runtimeKey !== getRuntimeKey() || !isCurrent()) return;
    if (event.type === 'event-stream-ready') retrier.runEpisode(isCurrent);
    else if (event.type === 'ohpichamber:pr-watch.updated') {
      const { revision, sessionID, watch, watches } = event.properties;
      applyPrWatches(revision, sessionID, watches ?? (watch ? [watch] : []));
    }
  });
  return () => {
    unsubscribeEvents();
    retrier.endEpisodes();
  };
};

export const stopPrWatch = async (sessionID: string, url?: string): Promise<void> => {
  const isCurrent = captureRuntimeInstance();
  const previous = takePrWatches(sessionID, url);
  const response = await runtimeFetch(`/api/pr-watch/sessions/${encodeURIComponent(sessionID)}`, {
    method: 'DELETE',
    query: url === undefined ? undefined : { url },
  }).catch(() => null);
  if (response?.ok) return;
  if (previous) restorePrWatches(previous);
  retrier.runEpisode(isCurrent);
  const detail = response ? (await readHostProblem(response))?.detail : undefined;
  throw new Error(detail ?? `Stopping the pull request watch failed (${response?.status ?? 'network'})`);
};
