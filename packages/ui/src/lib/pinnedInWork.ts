import type { Session, SessionMetadata } from '@openchamber/agent-contract';
import { invalidateSettingsCache, loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { withSessionPinned } from '@/lib/sessionPins';
import { isSessionInWork, withSessionWorkState, type SessionWork } from '@/lib/sessionWorkMetadata';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';

export const keepsPinnedOutOfWork = async (): Promise<boolean> => {
  const isCurrentRuntime = captureRuntimeInstance();
  invalidateSettingsCache();
  const settings = await loadDesktopSettings();
  if (!settings || !isCurrentRuntime()) return false;
  const pinnedInWork = settings.sessionWorkIncludesPinned === true;
  if (useSessionDisplayStore.getState().pinnedInWork !== pinnedInWork) useSessionDisplayStore.setState({ pinnedInWork });
  return !pinnedInWork;
};

export const setPinnedInWork = async (pinnedInWork: boolean): Promise<void> => {
  const isCurrentRuntime = captureRuntimeInstance();
  if (pinnedInWork) useSessionDisplayStore.setState({ pinnedInWork });
  const { ok } = await updateDesktopSettings({ sessionWorkIncludesPinned: pinnedInWork });
  if (isCurrentRuntime()) useSessionDisplayStore.setState({ pinnedInWork: ok ? pinnedInWork : !pinnedInWork });
};

export const closesWorkOnPin = async (session: Session | null | undefined): Promise<boolean> => (
  isSessionInWork(session) && await keepsPinnedOutOfWork()
);

export const withSessionPinChange = (
  metadata: SessionMetadata,
  { pinned, list, closesWork, now }: { pinned: boolean; list: string | null; closesWork: boolean; now: number },
): SessionMetadata => {
  const next = withSessionPinned(metadata, pinned, now, list);
  return closesWork ? withSessionWorkState(next, 'done', now) : next;
};

const isPinnedMetadataRecord = (metadata: SessionMetadata): boolean => (
  Boolean(metadata.isPinned || metadata.openchamber?.pinned)
);

export const withUserWorkState = (metadata: SessionMetadata, state: SessionWork['state'], now: number): SessionMetadata => (
  state === 'open' && !useSessionDisplayStore.getState().pinnedInWork && isPinnedMetadataRecord(metadata)
    ? metadata
    : withSessionWorkState(metadata, state, now)
);
