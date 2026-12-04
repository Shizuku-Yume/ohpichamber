import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { CanonicalEvent, Message, Session, SessionSnapshot, Subagent } from '@ohpichamber/agent-contract';
import { toast } from '@/components/ui';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionCostSettingsStore } from '@/stores/useSessionCostSettingsStore';
import { useSubagentsStore } from '@/stores/useSubagentsStore';
import { computeRollup } from '@/components/chat/work-status/useSubagentCostRollup';
import { sessionCostLevel } from '@/components/chat/work-status/sessionCostLevel';
import { ChildStoreManager } from './child-store';
import { countSessionCostMembershipBuilds, readSessionCostTree } from './session-cost-tree';
import { announcedSessionCostCountForTests, resetAnnouncedSessionCostsForTests } from './session-cost-alerts';
import { handleEvents } from './sync-context';
import { getSyncMessageSlices, getSyncSessionSlices } from './sync-refs';
import { createSyncActionDeps, installSyncActionDepsForTests } from './sync-runtime-registry';

const session = (sessionId: string, parentSessionId?: string): Session => {
  const record: Session = {
    sessionId,
    projectId: 'project',
    workspaceId: 'workspace',
    displayPath: sessionId,
    rootSessionId: parentSessionId ?? sessionId,
    createdAt: 1,
    updatedAt: 1,
    epoch: '1',
    headSequence: '0',
    runtimeStatus: 'running',
    activeRunId: 'run-1',
    mode: { kind: 'main' },
    archivedAt: undefined,
    metadata: null,
    metadataRevision: '0',
    archiveRevision: '0',
  };
  if (parentSessionId) record.parentSessionId = parentSessionId;
  return record;
};

const snapshotFor = (record: Session, messages: Message[] = []): SessionSnapshot => {
  const { metadata: _metadata, metadataRevision: _metadataRevision, archiveRevision: _archiveRevision, ...runtimeSession } = record;
  return {
    session: runtimeSession,
    cursor: `${record.epoch}:${record.headSequence}`,
    activeRun: record.activeRunId
      ? { runId: record.activeRunId, sessionId: record.sessionId, origin: 'host', status: 'running', createdAt: 1 }
      : null,
    branch: { branchId: 'branch-1', branchVersion: '1', leafMessageId: messages[messages.length - 1]?.messageId ?? null },
    window: {
      firstTurnId: null,
      lastTurnId: null,
      firstMessageId: messages[0]?.messageId ?? null,
      lastMessageId: messages[messages.length - 1]?.messageId ?? null,
      hasEarlier: false,
    },
    turns: [{ turnId: 'turn-1', runId: 'run-1', sessionId: record.sessionId, status: 'running', userMessageId: 'u-1', assistantMessageIds: messages.map((m) => m.messageId), startedAt: 1 }],
    messages,
    approvals: [],
    questions: [],
    requestRecovery: { pendingSet: 'replace', priorEpochs: 'expired' },
  };
};

const assistantMessage = (sessionId: string, messageId: string, costTotal: number): Message => ({
  messageId,
  sessionId,
  turnId: 'turn-1',
  role: 'assistant',
  createdAt: 1,
  parts: [],
  usage: {
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 150,
    cost: { input: 0, output: costTotal, cacheRead: 0, cacheWrite: 0, total: costTotal },
  },
});

const messageSpendEvent = (sessionId: string, sequence: string, messageId: string, costTotal: number): CanonicalEvent => ({
  sessionId,
  epoch: '1',
  sequence,
  timestamp: 10,
  type: 'message.updated',
  messageId,
  usage: {
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 150,
    cost: { input: 0, output: costTotal, cacheRead: 0, cacheWrite: 0, total: costTotal },
  },
});

const subagentEvent = (sessionId: string, sequence: string, subagent: Subagent): CanonicalEvent => ({
  sessionId,
  epoch: '1',
  sequence,
  timestamp: 10,
  type: 'subagent.updated',
  subagent,
});

let releaseSyncDeps: (() => void) | null = null;
const installRefs = (childStores: ChildStoreManager, directory: string): void => {
  releaseSyncDeps?.();
  const deps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores, messageLoader: null, getDirectory: () => directory });
  deps.defaultDirectory = directory;
  releaseSyncDeps = installSyncActionDepsForTests(deps);
};

type Shown = { level: 'warn' | 'critical'; title: string; id: unknown; description: unknown };
let shown: Shown[] = [];
let restore: Array<() => void> = [];

beforeEach(() => {
  shown = [];
  resetAnnouncedSessionCostsForTests();
  useGlobalSessionsStore.setState({ activeSessions: [], archivedSessions: [], entityById: new Map(), hasLoaded: true });
  useSubagentsStore.setState({ byParent: {}, hydratedByParent: {}, failedByParent: {} });
  useSessionCostSettingsStore.setState({
    sessionCostAlertsEnabled: true,
    sessionCostWarnThreshold: 5,
    sessionCostCriticalThreshold: 20,
    runtimeKey: getRuntimeKey(),
  });
  const warning = spyOn(toast, 'warning').mockImplementation((title, data) => {
    shown.push({ level: 'warn', title: String(title), id: data?.id, description: data?.description });
    return 1;
  });
  const error = spyOn(toast, 'error').mockImplementation((title, data) => {
    shown.push({ level: 'critical', title: String(title), id: data?.id, description: data?.description });
    return 1;
  });
  restore = [() => warning.mockRestore(), () => error.mockRestore()];
});

afterEach(() => {
  releaseSyncDeps?.();
  releaseSyncDeps = null;
  for (const undo of restore) undo();
});

const mountSession = (directory: string, record: Session, messages: Message[] = []) => {
  const childStores = new ChildStoreManager();
  const store = childStores.ensureChild(directory, { bootstrap: false });
  store.setState({
    session: [record],
    snapshot: { [record.sessionId]: snapshotFor(record, messages) },
    message: { [record.sessionId]: messages },
  });
  installRefs(childStores, directory);
  restore.push(() => childStores.disposeAll());
  return { childStores, store };
};

const cardTotal = (rootId: string) => {
  const global = useGlobalSessionsStore.getState();
  return computeRollup(
    readSessionCostTree({
      activeChildrenByParentId: global.structure.activeChildrenByParentId,
      isListed: (id) => global.entityById.has(id),
      sessionSlices: getSyncSessionSlices(),
      messageSlices: getSyncMessageSlices(),
      byParent: useSubagentsStore.getState().byParent,
    }),
    rootId,
  ).totalCost;
};

describe('session cost alerts (OMP canonical)', () => {
  test('warns once when a subagent pushes its parent over yellow, then once more at red', () => {
    const root = { ...session('root-a'), title: 'title root-a' };
    useGlobalSessionsStore.getState().upsertSession(root);
    const { childStores } = mountSession('/project', root, [assistantMessage('root-a', 'm-1', 4)]);

    handleEvents(
      { directory: '/project', sessionId: 'root-a' },
      [subagentEvent('root-a', '1', { subagentId: 'sub-a', parentSessionId: 'root-a', role: 'task', status: 'running', cost: 1.5 })],
      childStores,
    );
    expect(shown).toEqual([{ level: 'warn', title: 'Session cost passed $5', id: 'session-cost-root-a', description: 'title root-a' }]);
    expect(cardTotal('root-a')).toBe(5.5);

    handleEvents(
      { directory: '/project', sessionId: 'root-a' },
      [
        messageSpendEvent('root-a', '2', 'm-1', 6),
        subagentEvent('root-a', '3', { subagentId: 'sub-a', parentSessionId: 'root-a', role: 'task', status: 'running', cost: 3 }),
      ],
      childStores,
    );
    expect(shown).toHaveLength(1);

    handleEvents(
      { directory: '/project', sessionId: 'root-a' },
      [messageSpendEvent('root-a', '4', 'm-1', 18)],
      childStores,
    );
    expect(shown.map((entry) => [entry.level, entry.title])).toEqual([
      ['warn', 'Session cost passed $5'],
      ['critical', 'Session cost passed $20'],
    ]);
    expect(sessionCostLevel(cardTotal('root-a') ?? 0, { warn: 5, critical: 20 })).toBe('critical');
  });

  test('stays quiet for a session already over the threshold before live spend', () => {
    const root = session('root-b');
    useGlobalSessionsStore.getState().upsertSession(root);
    const { childStores } = mountSession('/project', root, [assistantMessage('root-b', 'm-1', 30)]);

    handleEvents(
      { directory: '/project', sessionId: 'root-b' },
      [messageSpendEvent('root-b', '1', 'm-1', 31)],
      childStores,
    );
    expect(shown).toEqual([]);
  });

  test('stays quiet while the setting is off', () => {
    useSessionCostSettingsStore.setState({ sessionCostAlertsEnabled: false });
    const root = session('root-c');
    useGlobalSessionsStore.getState().upsertSession(root);
    const { childStores } = mountSession('/project', root, [assistantMessage('root-c', 'm-1', 0)]);

    handleEvents(
      { directory: '/project', sessionId: 'root-c' },
      [messageSpendEvent('root-c', '1', 'm-1', 25)],
      childStores,
    );
    expect(shown).toEqual([]);
  });

  test('announces a raised threshold after an earlier alert at the old one', () => {
    const root = session('root-d');
    useGlobalSessionsStore.getState().upsertSession(root);
    const { childStores } = mountSession('/project', root, [assistantMessage('root-d', 'm-1', 0)]);

    handleEvents(
      { directory: '/project', sessionId: 'root-d' },
      [messageSpendEvent('root-d', '1', 'm-1', 6)],
      childStores,
    );
    useSessionCostSettingsStore.setState({ sessionCostWarnThreshold: 10 });
    handleEvents(
      { directory: '/project', sessionId: 'root-d' },
      [messageSpendEvent('root-d', '2', 'm-1', 11)],
      childStores,
    );
    expect(shown.map((entry) => entry.title)).toEqual(['Session cost passed $5', 'Session cost passed $10']);
  });

  test('reuses the folder session index when only message usage changes', () => {
    const root = session('root-m');
    const child = session('child-m', 'root-m');
    useGlobalSessionsStore.getState().upsertSession(root);
    const childStores = new ChildStoreManager();
    const store = childStores.ensureChild('/project', { bootstrap: false });
    store.setState({
      session: [root, child],
      message: { 'root-m': [assistantMessage('root-m', 'm-1', 1)], 'child-m': [assistantMessage('child-m', 'm-2', 1)] },
    });
    installRefs(childStores, '/project');
    restore.push(() => childStores.disposeAll());

    expect(cardTotal('root-m')).toBe(2);
    const builds = countSessionCostMembershipBuilds();

    store.setState({
      message: { 'root-m': [assistantMessage('root-m', 'm-1', 1)], 'child-m': [assistantMessage('child-m', 'm-2', 3)] },
    });
    expect(cardTotal('root-m')).toBe(4);
    expect(countSessionCostMembershipBuilds()).toBe(builds);

    store.setState({
      session: [root, child, session('child-m2', 'root-m')],
      message: { 'root-m': [assistantMessage('root-m', 'm-1', 1)], 'child-m': [assistantMessage('child-m', 'm-2', 3)], 'child-m2': [assistantMessage('child-m2', 'm-3', 1)] },
    });
    expect(cardTotal('root-m')).toBe(5);
    expect(countSessionCostMembershipBuilds()).toBe(builds + 1);
  });

  test('evicts announced entries for sessions that left the store', () => {
    const first = session('root-evicted');
    const second = session('root-next');
    useGlobalSessionsStore.getState().upsertSession(first);
    useGlobalSessionsStore.getState().upsertSession(second);
    const childStores = new ChildStoreManager();
    const store = childStores.ensureChild('/project', { bootstrap: false });
    store.setState({
      session: [first, second],
      snapshot: {
        'root-evicted': snapshotFor(first, [assistantMessage('root-evicted', 'm-1', 0)]),
        'root-next': snapshotFor(second, [assistantMessage('root-next', 'm-1', 0)]),
      },
      message: {
        'root-evicted': [assistantMessage('root-evicted', 'm-1', 0)],
        'root-next': [assistantMessage('root-next', 'm-1', 0)],
      },
    });
    installRefs(childStores, '/project');
    restore.push(() => childStores.disposeAll());

    handleEvents(
      { directory: '/project', sessionId: 'root-evicted' },
      [messageSpendEvent('root-evicted', '1', 'm-1', 6)],
      childStores,
    );
    expect(shown).toHaveLength(1);
    expect(announcedSessionCostCountForTests()).toBe(1);

    // The session leaves the store (deleted or dropped by a fresh snapshot):
    // its entry is evicted on the next announcement, so the map cannot grow
    // with dead roots.
    useGlobalSessionsStore.getState().removeSessions(['root-evicted']);
    handleEvents(
      { directory: '/project', sessionId: 'root-next' },
      [messageSpendEvent('root-next', '1', 'm-1', 6)],
      childStores,
    );
    expect(shown).toHaveLength(2);
    expect(announcedSessionCostCountForTests()).toBe(1);

    // The dead root's entry is gone for good: when it returns to the store and
    // crosses a higher level, it announces again instead of being suppressed by
    // a stale entry — and the map reflects only live roots.
    useGlobalSessionsStore.getState().upsertSession(first);
    handleEvents(
      { directory: '/project', sessionId: 'root-evicted' },
      [messageSpendEvent('root-evicted', '2', 'm-1', 25)],
      childStores,
    );
    expect(shown).toHaveLength(3);
    expect(announcedSessionCostCountForTests()).toBe(2);
  });
});
