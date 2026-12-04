import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { CanonicalEvent, Message, Session, SessionSnapshot, Subagent } from '@ohpichamber/agent-contract';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSubagentsStore } from '@/stores/useSubagentsStore';
import { ChildStoreManager } from './child-store';
import { createLiveChildTranscriptSync } from './event-pipeline';
import { SessionMessageLoader } from './session-message-loader';
import { handleEvents } from './sync-context';
import { createSyncActionDeps, installSyncActionDepsForTests } from './sync-runtime-registry';
import { getRuntimeKey } from '@/lib/runtime-switch';

let releaseSyncDeps: (() => void) | null = null;
const installRefs = (childStores: ChildStoreManager, directory: string): void => {
  releaseSyncDeps?.();
  const deps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores, messageLoader: null, getDirectory: () => directory });
  deps.defaultDirectory = directory;
  releaseSyncDeps = installSyncActionDepsForTests(deps);
};

const rootRecord = (sessionId: string): Session => ({
  sessionId,
  projectId: 'project',
  workspaceId: 'workspace',
  displayPath: sessionId,
  rootSessionId: sessionId,
  createdAt: 1,
  updatedAt: 1,
  epoch: '1',
  headSequence: '0',
  runtimeStatus: 'running',
  activeRunId: 'run-1',
  mode: { kind: 'main' },
  metadata: null,
  metadataRevision: '0',
  archiveRevision: '0',
});

const snapshotFor = (record: Session): SessionSnapshot => {
  const { metadata: _metadata, metadataRevision: _metadataRevision, archiveRevision: _archiveRevision, ...runtimeSession } = record;
  return {
    session: runtimeSession,
    cursor: `${record.epoch}:${record.headSequence}`,
    activeRun: { runId: 'run-1', sessionId: record.sessionId, origin: 'host', status: 'running', createdAt: 1 },
    branch: { branchId: 'branch-1', branchVersion: '1', leafMessageId: null },
    window: { firstTurnId: null, lastTurnId: null, firstMessageId: null, lastMessageId: null, hasEarlier: false },
    turns: [],
    messages: [],
    approvals: [],
    questions: [],
    requestRecovery: { pendingSet: 'replace', priorEpochs: 'expired' },
  };
};

const subagentEvent = (sessionId: string, sequence: string, subagent: Subagent): CanonicalEvent => ({
  sessionId,
  epoch: '1',
  sequence,
  timestamp: 10,
  type: 'subagent.updated',
  subagent,
});

let cleanups: Array<() => void> = [];

beforeEach(() => {
  cleanups = [];
  useGlobalSessionsStore.setState({ activeSessions: [], archivedSessions: [], entityById: new Map(), hasLoaded: true });
  useSubagentsStore.setState({ byParent: {}, hydratedByParent: {}, failedByParent: {} });
});

afterEach(() => {
  releaseSyncDeps?.();
  releaseSyncDeps = null;
  for (const cleanup of cleanups) cleanup();
});

const mountRoot = (directory: string, record: Session) => {
  const childStores = new ChildStoreManager();
  const store = childStores.ensureChild(directory, { bootstrap: false });
  store.setState({
    session: [record],
    snapshot: { [record.sessionId]: snapshotFor(record) },
    message: { [record.sessionId]: [] },
  });
  installRefs(childStores, directory);
  cleanups.push(() => childStores.disposeAll());
  return { childStores, store };
};

describe('live child transcript events', () => {
  test('running and terminal subagent updates both notify the child transcript sync', async () => {
    const root = rootRecord('root-live');
    useGlobalSessionsStore.getState().upsertSession(root);
    const { childStores } = mountRoot('/project', root);
    const notified: Array<[string, string]> = [];
    const sync = {
      noteProgress: (parentSessionId: string, childSessionId: string) => { notified.push([parentSessionId, childSessionId]); },
      clear: () => undefined,
    };

    handleEvents(
      { directory: '/project', sessionId: 'root-live' },
      [subagentEvent('root-live', '1', {
        subagentId: 'sub-1', parentSessionId: 'root-live', childSessionId: 'child-live', role: 'scout', status: 'running',
      })],
      childStores,
      sync,
    );
    expect(notified).toEqual([['root-live', 'child-live']]);

    // The terminal update notifies once more: steps after the last running
    // read would otherwise never reach the opened page.
    handleEvents(
      { directory: '/project', sessionId: 'root-live' },
      [subagentEvent('root-live', '2', {
        subagentId: 'sub-1', parentSessionId: 'root-live', childSessionId: 'child-live', role: 'scout', status: 'completed',
      })],
      childStores,
      sync,
    );
    expect(notified).toEqual([['root-live', 'child-live'], ['root-live', 'child-live']]);
  });

  test("the maintainer scenario end to end: an opened child transcript advances while its parent streams progress", async () => {
    const root = rootRecord('root-e2e');
    useGlobalSessionsStore.getState().upsertSession(root);
    const { childStores } = mountRoot('/project', root);
    // The child transcript was opened: the loader holds its first history page
    // in the directory store, exactly what the detail conversation reads.
    const child = {
      ...rootRecord('child-e2e'),
      parentSessionId: 'root-e2e',
      rootSessionId: 'root-e2e',
    };
    useGlobalSessionsStore.getState().upsertSession(child);
    const firstPage: Message[] = [
      { messageId: 'u-1', sessionId: 'child-e2e', turnId: 'turn-1', role: 'user' as const, createdAt: 1, parts: [{ type: 'text' as const, partId: 'u-1:0', content: 'scan the repo' }] },
    ];
    const secondPage: Message[] = [
      ...firstPage,
      { messageId: 'a-1', sessionId: 'child-e2e', turnId: 'turn-1', role: 'assistant' as const, createdAt: 2, parts: [{ type: 'text' as const, partId: 'a-1:0', content: 'scanning' }] },
    ];
    let pages = firstPage;
    const historyReads: number[] = [];
    const loader = new SessionMessageLoader(childStores, {
      runtimeKey: 'runtime-a',
      client: {
        getHistory: async () => {
          historyReads.push(1);
          return {
            sessionId: 'child-e2e',
            branch: { branchId: 'branch-1', branchVersion: '1', leafMessageId: null },
            messages: pages,
            turns: [],
            nextCursor: null,
          };
        },
      } as never,
    });
    cleanups.push(() => loader.dispose());
    await loader.ensure({ directory: '/project', sessionId: 'child-e2e' });
    const store = childStores.getChild('/project')!;
    expect(store.getState().message['child-e2e']?.map((message) => message.messageId)).toEqual(['u-1']);
    expect(loader.coversHistory({ directory: '/project', sessionId: 'child-e2e' })).toBe(true);

    // The production wiring: progress on the parent stream re-reads the opened
    // child transcript through the coalescer.
    const sync = createLiveChildTranscriptSync((childSessionId) => {
      const directory = childSessionId === 'child-e2e' ? '/project' : null;
      if (!directory) return Promise.resolve();
      const target = { directory, sessionId: childSessionId };
      if (!loader.coversHistory(target)) return Promise.resolve();
      return loader.refresh(target).catch(() => undefined);
    });
    cleanups.push(() => sync.clear());

    pages = secondPage;
    const readsBefore = historyReads.length;
    handleEvents(
      { directory: '/project', sessionId: 'root-e2e' },
      [subagentEvent('root-e2e', '1', {
        subagentId: 'sub-e2e', parentSessionId: 'root-e2e', childSessionId: 'child-e2e', role: 'scout', status: 'running',
      })],
      childStores,
      sync,
    );
    // The refresh starts synchronously; awaiting the loader's own settlement
    // (microtasks only) is the signal the history read committed — before the
    // fix nothing re-read it at all.
    for (let round = 0; round < 20; round += 1) await Promise.resolve();
    expect(historyReads.length).toBe(readsBefore + 1);
    expect(store.getState().message['child-e2e']?.map((message) => message.messageId)).toEqual(['u-1', 'a-1']);
  });

  test('progress events without the sync wiring never throw and never refresh', () => {
    const root = rootRecord('root-plain');
    useGlobalSessionsStore.getState().upsertSession(root);
    const { childStores } = mountRoot('/project', root);
    // The optional coalescer is absent for callers outside the live pipeline
    // (tests, cost bookkeeping): the batch must still apply the update.
    const contiguous = handleEvents(
      { directory: '/project', sessionId: 'root-plain' },
      [subagentEvent('root-plain', '1', {
        subagentId: 'sub-1', parentSessionId: 'root-plain', childSessionId: 'child-plain', role: 'scout', status: 'running',
      })],
      childStores,
    );
    expect(contiguous).toBe(true);
    expect(useSubagentsStore.getState().byParent['root-plain']?.[0]?.status).toBe('running');
  });
});
