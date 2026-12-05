import { readHostError } from '@/lib/hostProblem';
import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { seedGlobalSessionStatusFromHost } from './host-session-status-seed';
import { createHydrateRetrier } from './hydrate-retry';
import {
  applyExtensionWaits,
  applyExtensionWaitsSnapshot,
  extensionWaitsSnapshotSchema,
  restoreExtensionWaits,
  setExtensionWaitsStatus,
  takeExtensionWaits,
} from './extension-waits';

const fetchExtensionWaitsSnapshot = async (): Promise<void> => {
  const isCurrent = captureRuntimeInstance();
  const response = await runtimeFetch('/api/extension-waits', { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw await readHostError(response);
  const parsed = extensionWaitsSnapshotSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error('Invalid extension waits response');
  if (!isCurrent()) return;
  applyExtensionWaitsSnapshot(parsed.data);
  if (parsed.data.waits.length > 0) void seedGlobalSessionStatusFromHost().catch(() => undefined);
};

const retrier = createHydrateRetrier(fetchExtensionWaitsSnapshot, setExtensionWaitsStatus);

export const subscribeExtensionWaitsSync = (runtimeKey: string): (() => void) => {
  const isCurrent = captureRuntimeInstance();
  retrier.runEpisode(isCurrent);
  const unsubscribeEvents = subscribeOhpichamberEvents((event) => {
    if (runtimeKey !== getRuntimeKey() || !isCurrent()) return;
    if (event.type === 'event-stream-ready') retrier.runEpisode(isCurrent);
    else if (event.type === 'ohpichamber:extension-waits.updated') {
      const { revision, sessionID, waits } = event.properties;
      applyExtensionWaits(revision, sessionID, waits);
    }
  });
  return () => {
    unsubscribeEvents();
    retrier.endEpisodes();
  };
};

export const stopExtensionWaits = async (sessionID: string): Promise<void> => {
  const isCurrent = captureRuntimeInstance();
  const previous = takeExtensionWaits(sessionID);
  const response = await runtimeFetch(`/api/extension-waits/sessions/${encodeURIComponent(sessionID)}`, { method: 'DELETE' }).catch(() => null);
  if (response?.ok) return;
  if (previous) restoreExtensionWaits(previous);
  retrier.runEpisode(isCurrent);
  if (response) throw await readHostError(response);
  throw new Error('Stopping the extension waits failed (network)');
};
