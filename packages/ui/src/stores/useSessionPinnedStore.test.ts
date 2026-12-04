import { beforeEach, describe, expect, test } from 'bun:test';
import type { Session } from '@ohpichamber/agent-contract';
import { getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { getPinnedSessionKey, isSessionPinned } from '@/lib/sessionPins';
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from '@/stores/globalSessions';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import {
  clearPinnedSession,
  readPinnedSessionIds,
  resetSessionPinsForRuntimeSwitch,
  setPendingPin,
  useSessionPinnedStore,
} from './useSessionPinnedStore';

const session = (id: string, pinned = false): Session => ({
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
  metadataRevision: pinned ? '1' : '0',
  archiveRevision: '0',
  metadata: pinned ? { isPinned: true, ohpichamber: { pinned: { at: 1 } } } : null,
});

describe('useSessionPinnedStore', () => {
  beforeEach(() => {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://pinned-store.test', runtimeKey: 'pinned-store' });
    resetWorkspaceDirectories();
    useGlobalSessionsStore.getState().resetForRuntimeSwitch();
    useGlobalSessionsStore.getState().applySnapshot([], [], 'ready');
    resetSessionPinsForRuntimeSwitch();
  });

  test('isolates identical session IDs by directory', () => {
    registerWorkspaceDirectory('workspace', '/repo-a');
    useGlobalSessionsStore.getState().applySnapshot([session('session-1', true)], [], 'ready');

    expect(isSessionPinned(readPinnedSessionIds(), '/repo-a/', 'session-1')).toBe(true);
    expect(isSessionPinned(readPinnedSessionIds(), '/repo-b', 'session-1')).toBe(false);
  });

  test('derives pins from the global session records and tracks metadata updates', () => {
    registerWorkspaceDirectory('workspace', '/repo');
    useGlobalSessionsStore.getState().applySnapshot([session('a', true), session('b')], [], 'ready');

    expect(isSessionPinned(readPinnedSessionIds(), '/repo', 'a')).toBe(true);
    expect(isSessionPinned(readPinnedSessionIds(), '/repo', 'b')).toBe(false);

    useGlobalSessionsStore.getState().upsertSession(session('b', true));
    expect(isSessionPinned(readPinnedSessionIds(), '/repo', 'b')).toBe(true);

    useGlobalSessionsStore.getState().upsertSession({ ...session('a'), metadataRevision: '2' });
    expect(isSessionPinned(readPinnedSessionIds(), '/repo', 'a')).toBe(false);
  });

  test('derives pins for archived sessions too', () => {
    registerWorkspaceDirectory('workspace', '/repo');
    useGlobalSessionsStore.getState().applySnapshot([], [session('a', true)], 'ready');
    expect(isSessionPinned(readPinnedSessionIds(), '/repo', 'a')).toBe(true);
  });

  test('pending pins overlay the server state until the write settles', () => {
    registerWorkspaceDirectory('workspace', '/repo');
    useGlobalSessionsStore.getState().applySnapshot([session('a')], [], 'ready');
    const key = getPinnedSessionKey(getRuntimeKey(), '/repo', 'a');
    if (!key) throw new Error('missing pin key');

    setPendingPin(key, true);
    expect(readPinnedSessionIds().has(key)).toBe(true);

    setPendingPin(key, null);
    expect(readPinnedSessionIds().has(key)).toBe(false);
  });

  test('a pending unpin hides a server pin while the write is in flight', () => {
    registerWorkspaceDirectory('workspace', '/repo');
    useGlobalSessionsStore.getState().applySnapshot([session('a', true)], [], 'ready');
    const key = getPinnedSessionKey(getRuntimeKey(), '/repo', 'a');
    if (!key) throw new Error('missing pin key');

    setPendingPin(key, false);
    expect(readPinnedSessionIds().has(key)).toBe(false);

    setPendingPin(key, null);
    expect(readPinnedSessionIds().has(key)).toBe(true);
  });

  test('a runtime switch drops pending pins', () => {
    registerWorkspaceDirectory('workspace', '/repo');
    useGlobalSessionsStore.getState().applySnapshot([session('a')], [], 'ready');
    const key = getPinnedSessionKey(getRuntimeKey(), '/repo', 'a');
    if (!key) throw new Error('missing pin key');
    setPendingPin(key, true);
    expect(useSessionPinnedStore.getState().pendingPins.size).toBe(1);

    resetSessionPinsForRuntimeSwitch();
    expect(useSessionPinnedStore.getState().pendingPins.size).toBe(0);
  });

  test('clearPinnedSession removes the pending entry for the deleted session', () => {
    registerWorkspaceDirectory('workspace', '/repo');
    useGlobalSessionsStore.getState().applySnapshot([session('a')], [], 'ready');
    const key = getPinnedSessionKey(getRuntimeKey(), '/repo', 'a');
    if (!key) throw new Error('missing pin key');
    setPendingPin(key, true);
    expect(readPinnedSessionIds().has(key)).toBe(true);

    clearPinnedSession(getRuntimeKey(), '/repo/', 'a');
    expect(useSessionPinnedStore.getState().pendingPins.has(key)).toBe(false);
    expect(readPinnedSessionIds().has(key)).toBe(false);
  });

  test('a deleted session pin disappears with its record', () => {
    registerWorkspaceDirectory('workspace', '/repo');
    useGlobalSessionsStore.getState().applySnapshot([session('a', true)], [], 'ready');
    expect(isSessionPinned(readPinnedSessionIds(), '/repo', 'a')).toBe(true);

    useGlobalSessionsStore.getState().removeSessions(['a']);
    expect(isSessionPinned(readPinnedSessionIds(), '/repo', 'a')).toBe(false);
  });

  test('reads return a stable reference while pin content is unchanged', () => {
    registerWorkspaceDirectory('workspace', '/repo');
    useGlobalSessionsStore.getState().applySnapshot([session('a', true)], [], 'ready');
    const first = readPinnedSessionIds();

    useGlobalSessionsStore.getState().upsertSession({ ...session('a', true), updatedAt: 2 });
    expect(readPinnedSessionIds()).toBe(first);

    useGlobalSessionsStore.getState().upsertSession(session('b', true));
    expect(readPinnedSessionIds()).not.toBe(first);
  });
});
