import { beforeEach, describe, expect, mock, spyOn, test, afterEach } from 'bun:test';
import type { Session, SessionMetadata } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { getPinnedSessionKey, isSessionPinned } from '@/lib/sessionPins';
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from '@/stores/globalSessions';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { readPinnedSessionIds, useSessionPinnedStore } from '@/stores/useSessionPinnedStore';
import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { migrateLegacyPins, resetLegacyPinMigrationForRuntimeSwitch, toggleSessionPin } from './session-pins';

const session = (id: string, metadataRevision: string, pinned: boolean): Session => ({
  sessionId: id,
  projectId: 'project',
  workspaceId: 'workspace',
  displayPath: id,
  rootSessionId: id,
  createdAt: 1,
  updatedAt: 1,
  epoch: '1',
  headSequence: '1',
  runtimeStatus: 'idle',
  activeRunId: null,
  mode: { kind: 'main' as const },
  metadataRevision,
  archiveRevision: '0',
  metadata: pinned ? { isPinned: true, ohpichamber: { pinned: { at: 1 } } } : null,
});

const pinned = (id: string) => isSessionPinned(readPinnedSessionIds(), '/repo', id);

describe('pins follow the newest session record copy', () => {
  beforeEach(() => {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://pin-live.test', runtimeKey: 'pin-live' });
    resetWorkspaceDirectories();
    useGlobalSessionsStore.getState().resetForRuntimeSwitch();
    resetLegacyPinMigrationForRuntimeSwitch();
    useGlobalSessionsStore.getState().applySnapshot([], [], 'ready');
    useSessionPinnedStore.setState({ pendingPins: new Map() });
    registerWorkspaceDirectory('workspace', '/repo');
  });

  afterEach(() => {
    mock.restore();
  });

  test('a stale list row cannot regress a pin written at a newer revision', () => {
    useGlobalSessionsStore.getState().applySnapshot([session('a', '2', true)], [], 'ready');
    expect(pinned('a')).toBe(true);

    useGlobalSessionsStore.getState().upsertSession(session('a', '1', false));

    const record = useGlobalSessionsStore.getState().entityById.get('a');
    expect(record?.metadataRevision).toBe('2');
    expect(pinned('a')).toBe(true);
  });

  test('a pin write then a page reload keeps the pin', async () => {
    useGlobalSessionsStore.getState().applySnapshot([session('a', '1', false)], [], 'ready');
    const metadata: SessionMetadata = { isPinned: true, ohpichamber: { pinned: { at: Date.now() } } };
    spyOn(canonicalClient, 'getSessionMetadata').mockResolvedValue({ sessionId: 'a', revision: '1', metadata: null });
    spyOn(canonicalClient, 'patchSessionMetadata').mockImplementation(async (id) => ({
      sessionId: id,
      revision: '2',
      metadata,
    }));

    await toggleSessionPin({ directory: '/repo', sessionId: 'a' });
    expect(pinned('a')).toBe(true);

    useSessionPinnedStore.setState({ pendingPins: new Map() });
    expect(pinned('a')).toBe(true);
  });

  test('legacy migration runs once per runtime boot', async () => {
    useGlobalSessionsStore.getState().applySnapshot([session('a', '1', false)], [], 'ready');
    useGlobalSessionsStore.setState({ hasLoaded: true, status: 'ready' });
    const storage = getDeferredSafeStorage();
    const key = getPinnedSessionKey(getRuntimeKey(), '/repo', 'a');
    if (!key) throw new Error('missing key');
    storage.setItem('oc.sessions.pinned.v2', JSON.stringify({ version: 2, sessions: { [key]: 1 } }));

    const metadata: SessionMetadata = { isPinned: true, ohpichamber: { pinned: { at: Date.now() } } };
    const patch = spyOn(canonicalClient, 'patchSessionMetadata').mockImplementation(async (id) => ({
      sessionId: id,
      revision: '2',
      metadata,
    }));
    spyOn(canonicalClient, 'getSessionMetadata').mockResolvedValue({ sessionId: 'a', revision: '1', metadata: null });

    await migrateLegacyPins();
    expect(patch).toHaveBeenCalledTimes(1);

    await migrateLegacyPins();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(storage.getItem('oc.sessions.pinned.v2')).toBeNull();
  });
});
