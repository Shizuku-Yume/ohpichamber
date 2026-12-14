import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Session } from '@ohpichamber/agent-contract';
import { registerWorkspaceDirectory } from '@/stores/globalSessions';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { resetSessionOrdering } from '@/sync/session-ordering';
import { SyncProvider, useDirectoryStore } from '@/sync/sync-context';
import { installHookTestDom } from '../test-utils/testDom';
import { useSessionProjectCollection } from './sessionCollection';
import { useSidebarRemovalPending, withSidebarEdit } from '../sessions/pendingSidebarEdits';
import { isSessionInWork } from '@/lib/sessionWorkMetadata';

const DIRECTORY = '/project';
const KNOWN_DIRECTORIES = new Set([DIRECTORY]);
const ARCHIVED_ID = 'ses_archived';
const ACTIVE_ID = 'ses_active';
const UNKNOWN_ID = 'ses_unknown';

/** Each fixture directory is its own workspace, so a session in a deleted worktree stays out. */
const session = (id: string, updated: number, archived = false, directory = DIRECTORY): Session => {
  const workspaceId = `workspace:${directory}`;
  registerWorkspaceDirectory(workspaceId, directory);
  return {
    sessionId: id,
    projectId: 'project',
    workspaceId,
  displayPath: directory,
  rootSessionId: id,
  createdAt: 1,
  updatedAt: updated,
  archivedAt: archived ? updated : undefined,
  epoch: 'epoch-1',
  headSequence: '0',
  runtimeStatus: 'idle',
  activeRunId: null,
  mode: { kind: 'main' },
  title: id,
  metadata: null,
  metadataRevision: '0',
  archiveRevision: '0',
  };
};

type Collection = ReturnType<typeof useSessionProjectCollection>;

let directoryStore: ReturnType<typeof useDirectoryStore> | null = null;
let collection: Collection | null = null;
let removalPending = false;

const gate = () => {
  let release: () => void = () => {};
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
};

const Probe = () => {
  directoryStore = useDirectoryStore(DIRECTORY, { bootstrap: false });
  removalPending = useSidebarRemovalPending();
  collection = useSessionProjectCollection({ knownDirectories: KNOWN_DIRECTORIES, isVisible: false, searchActive: false, projectSortOrder: 'manual' });
  return null;
};

const collectionIds = (key: 'sessions' | 'rootSessions' | 'orderedSessions'): string[] => (
  collection?.[key].map((entry) => entry.sessionId) ?? []
);

describe('useSessionProjectCollection archive coverage', () => {
  let dom: ReturnType<typeof installHookTestDom>;
  let root: Root;
  let restoreSpies: Array<() => void>;
  let restoreWarmingRefresh: () => void;
  let initialGlobalState: ReturnType<typeof useGlobalSessionsStore.getState>;
  let previousSurface: typeof window.__OHPICHAMBER_SURFACE__;

  const render = async () => {
    await act(async () => root.render(
      <SyncProvider directory="">
        <Probe />
      </SyncProvider>,
    ));
  };

  const seedDirectory = async (sessions: Session[]) => {
    await act(async () => directoryStore!.setState({ session: sessions }));
  };

  const seedGlobal = async (activeSessions: Session[], archivedSessions: Session[]) => {
    await act(async () => useGlobalSessionsStore.getState().applySnapshot(activeSessions, archivedSessions));
  };

  beforeEach(() => {
    dom = installHookTestDom();
    previousSurface = window.__OHPICHAMBER_SURFACE__;
    window.__OHPICHAMBER_SURFACE__ = 'desktop';
    initialGlobalState = useGlobalSessionsStore.getState();
    resetSessionOrdering();
    restoreSpies = [];
    restoreWarmingRefresh = () => { };
    root = createRoot(dom.container);
    directoryStore = null;
    collection = null;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useGlobalSessionsStore.setState(initialGlobalState, true);
    resetSessionOrdering();
    restoreSpies.forEach((restore) => restore());
    restoreWarmingRefresh();
    window.__OHPICHAMBER_SURFACE__ = previousSurface;
    dom.restore();
  });

  test('pending removals cover active, archived and live-only rows without authorizing cleanup', async () => {
    await render();
    await seedGlobal([session(ACTIVE_ID, 20)], [session(ARCHIVED_ID, 30, true)]);
    await seedDirectory([session(ARCHIVED_ID, 30), session(UNKNOWN_ID, 40)]);
    const first = gate();
    const second = gate();
    let archive: Promise<void>;
    let deletion: Promise<void>;
    await act(async () => {
      archive = withSidebarEdit([ACTIVE_ID, UNKNOWN_ID], { kind: 'remove' }, () => first.wait);
      deletion = withSidebarEdit([ARCHIVED_ID, UNKNOWN_ID], { kind: 'remove' }, () => second.wait);
    });
    expect(collectionIds('sessions')).toEqual([]);
    expect(collection?.archivedSessions).toEqual([]);
    expect(collection?.hasAuthoritativeGlobalSessions).toBe(false);
    expect(removalPending).toBe(true);
    expect(useGlobalSessionsStore.getState().entityById.has(ACTIVE_ID)).toBe(true);
    await act(async () => { first.release(); await archive; });
    expect(collectionIds('sessions')).toEqual([ACTIVE_ID]);
    expect(removalPending).toBe(true);
    await act(async () => { second.release(); await deletion; });
    expect(removalPending).toBe(false);
    expect(collection?.archivedSessions.map((row) => row.sessionId)).toEqual([ARCHIVED_ID]);
    expect(collectionIds('sessions').sort()).toEqual([ACTIVE_ID, UNKNOWN_ID].sort());
  });

  test('settling edits reveals the latest host data and never clears a newer click', async () => {
    await render();
    const original = session(ACTIVE_ID, 20);
    await seedGlobal([original], []);
    const first = gate();
    const second = gate();
    const work = gate();
    let oldRename: Promise<void>;
    let newRename: Promise<void>;
    let track: Promise<void>;
    const row = () => collection?.sessionById.get(ACTIVE_ID);
    await act(async () => {
      oldRename = withSidebarEdit([ACTIVE_ID], { kind: 'rename', title: 'first' }, () => first.wait);
      newRename = withSidebarEdit([ACTIVE_ID], { kind: 'rename', title: 'second' }, () => second.wait);
      track = withSidebarEdit([ACTIVE_ID], { kind: 'work', state: 'open', at: 30 }, async () => {
        await work.wait;
        throw new Error('refused');
      });
    });
    expect(row()?.title).toBe('second');
    expect(isSessionInWork(row())).toBe(true);
    expect(useGlobalSessionsStore.getState().entityById.get(ACTIVE_ID)?.title).toBe(ACTIVE_ID);
    await act(async () => { first.release(); await oldRename; });
    expect(row()?.title).toBe('second');
    await seedGlobal([{ ...original, updatedAt: 40, title: 'host title' }], []);
    await act(async () => { second.release(); await newRename; });
    expect(row()?.title).toBe('host title');
    expect(isSessionInWork(row())).toBe(true);
    await act(async () => { work.release(); await expect(track).rejects.toThrow('refused'); });
    expect(isSessionInWork(row())).toBe(false);
    expect(row()?.title).toBe('host title');
  });

  test('omits an archived global session when a directory store retains its active copy', async () => {
    await render();
    await seedGlobal([session(ACTIVE_ID, 20)], [session(ARCHIVED_ID, 30, true)]);
    await seedDirectory([session(ARCHIVED_ID, 30), session(UNKNOWN_ID, 40)]);

    for (const key of ['sessions', 'rootSessions', 'orderedSessions'] as const) {
      expect(collectionIds(key)).not.toContain(ARCHIVED_ID);
      expect(collectionIds(key)).toContain(ACTIVE_ID);
      expect(collectionIds(key)).toContain(UNKNOWN_ID);
      expect(collectionIds(key)).toHaveLength(2);
    }
  });

  test('uses raw archive membership when the archived display excludes a deleted worktree', async () => {
    await render();
    await seedGlobal(
      [session(ACTIVE_ID, 20)],
      [session(ARCHIVED_ID, 30, true, '/fixture/deleted-worktree')],
    );
    await seedDirectory([session(ARCHIVED_ID, 30), session(UNKNOWN_ID, 40)]);

    expect(useGlobalSessionsStore.getState().archivedSessions.map((entry) => entry.sessionId)).toContain(ARCHIVED_ID);
    expect(collection?.archivedSessions).toEqual([]);
    for (const key of ['sessions', 'rootSessions', 'orderedSessions'] as const) {
      expect(collectionIds(key)).not.toContain(ARCHIVED_ID);
      expect(collectionIds(key)).toContain(UNKNOWN_ID);
    }
  });

  test('updates the live gap when archive membership arrives and restores one authoritative row', async () => {
    await render();
    await seedGlobal([session(ACTIVE_ID, 20)], []);
    await seedDirectory([session(ARCHIVED_ID, 30), session(UNKNOWN_ID, 40)]);
    expect(collectionIds('sessions')).toContain(ARCHIVED_ID);

    await seedGlobal([session(ACTIVE_ID, 20)], [session(ARCHIVED_ID, 30, true)]);
    expect(collectionIds('sessions')).not.toContain(ARCHIVED_ID);

    await seedGlobal([session(ACTIVE_ID, 20), session(ARCHIVED_ID, 50)], []);
    expect(collectionIds('sessions').filter((id) => id === ARCHIVED_ID)).toHaveLength(1);
  });

  test('keeps the collection stable for time-only updates to a globally covered directory record', async () => {
    await render();
    await seedGlobal([session(ACTIVE_ID, 20)], []);
    await seedDirectory([session(ACTIVE_ID, 20), session(UNKNOWN_ID, 40)]);
    const sessions = collection?.sessions;
    const rootSessions = collection?.rootSessions;
    const orderedSessions = collection?.orderedSessions;

    await seedDirectory([session(ACTIVE_ID, 21), session(UNKNOWN_ID, 40)]);

    expect(collection?.sessions).toBe(sessions);
    expect(collection?.rootSessions).toBe(rootSessions);
    expect(collection?.orderedSessions).toBe(orderedSessions);
  });
});
