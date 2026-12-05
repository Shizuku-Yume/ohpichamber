import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { Session } from '@ohpichamber/agent-contract';
import { buildSessionRetentionCandidates, currentRetentionAbsences, isSessionKeptByUser, recordRetentionRun, resetRetentionClock, runSessionRetentionCleanup, useSessionRetentionRunStore } from './session-retention';
import { getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { getPinnedSessionKey } from '@/stores/useSessionPinnedStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { getSafeStorage } from '@/stores/utils/safeStorage';
import { registerWorkspaceDirectory } from '@/stores/globalSessions';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from './session-ui-store';
import { replaceGlobalSessionStatusById } from './global-session-status';
import * as archiveActions from './session-archive';
import * as lifecycleActions from './session-lifecycle';

const day = 86_400_000;
const now = Date.now();
const CLOCK_KEY = 'ohpichamber.sessionRetention.clock';
const storedClock = () => JSON.parse(getSafeStorage().getItem(CLOCK_KEY) ?? 'null');
const session = (sessionId: string, patch: Partial<Session> = {}): Session => ({
  sessionId, projectId: 'project', workspaceId: 'workspace', displayPath: 'repo', rootSessionId: sessionId,
  createdAt: now - 60 * day, updatedAt: now - 40 * day, epoch: 'epoch', headSequence: '0',
  runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' as const }, metadata: null, metadataRevision: '0', archiveRevision: '0',
  ...patch,
});
const recent = Array.from({ length: 5 }, (_, index) => session(`recent-${index}`, { createdAt: now - day, updatedAt: now - day }));
const candidates = (sessions: Session[], action: 'archive' | 'delete' = 'delete') => buildSessionRetentionCandidates({
  sessions: [...recent, ...sessions], cutoffDays: 30, currentSessionId: null, action, activeSessionIds: new Set(), now,
});

describe('native retention eligibility', () => {
  test('retains recent, current, archived, and running sessions', () => {
    const archived = session('archived', { archivedAt: 3 });
    expect(buildSessionRetentionCandidates({
      sessions: [...recent, session('old'), session('current'), archived, session('busy')],
      cutoffDays: 30, currentSessionId: 'current', action: 'delete', activeSessionIds: new Set(['busy']), now,
    })).toEqual(['old']);
  });
  test('keeps pinned and open-work sessions when a directory resolver is supplied', () => {
    const pinned = session('pinned');
    const inWork = session('in-work', { metadata: { ohpichamber: { work: { state: 'open' } } }, metadataRevision: '1' });
    const old = session('old');
    const pinnedIds = new Set([getPinnedSessionKey(getRuntimeKey(), 'repo', 'pinned')!]);
    const isKept = (entry: Session) => isSessionKeptByUser(entry, pinnedIds, 'repo');
    expect(buildSessionRetentionCandidates({
      sessions: [...recent, pinned, inWork, old], cutoffDays: 30, currentSessionId: null,
      action: 'archive', activeSessionIds: new Set(), isKept, now,
    })).toEqual(['old']);
  });
  test('protects native running sessions and Host pins without directory knowledge', () => {
    const running = session('running', { runtimeStatus: 'running', activeRunId: 'run_1' });
    const pinned = session('host-pinned', { metadata: { isPinned: true }, metadataRevision: '1' });
    expect(buildSessionRetentionCandidates({ sessions: [...recent, running, pinned, session('old')], cutoffDays: 30, currentSessionId: null, action: 'delete', activeSessionIds: new Set(), isKept: (entry) => isSessionKeptByUser(entry, new Set(), null), now })).toEqual(['old']);
  });
  test('protects every ancestor of a retained child from cascade deletion', () => {
    expect(candidates([
      session('root'), session('middle', { parentSessionId: 'root' }),
      { ...recent[0], sessionId: 'child', parentSessionId: 'middle' }, session('unrelated'),
    ])).toEqual(['unrelated']);
  });
  test('archives old parents independently because archive does not cascade', () => {
    expect(candidates([session('root'), { ...recent[0], sessionId: 'child', parentSessionId: 'root' }], 'archive')).toEqual(['root']);
  });
  test('orders descendants before ancestors', () => {
    expect(candidates([session('root'), session('child', { parentSessionId: 'root' }), session('leaf', { parentSessionId: 'child' })]))
      .toEqual(['leaf', 'child', 'root']);
  });
  test('uses archive time for archived-only retention', () => {
    const old = session('old', { archivedAt: now - 40 * day, updatedAt: now });
    const recentArchived = session('recent-archived', { archivedAt: now - day, updatedAt: 1 });
    expect(buildSessionRetentionCandidates({
      sessions: [...recent.map((entry) => ({ ...entry, archivedAt: now - day })), old, recentArchived], cutoffDays: 30, currentSessionId: null,
      action: 'delete', onlyArchived: true, activeSessionIds: new Set(), now,
    })).toEqual(['old']);
  });
  test('rejects invalid periods and cyclic hierarchies', () => {
    for (const cutoffDays of [0, -1, NaN, Infinity]) {
      expect(buildSessionRetentionCandidates({ sessions: [session('old')], cutoffDays, currentSessionId: null, action: 'delete', activeSessionIds: new Set(), now })).toEqual([]);
    }
    expect(candidates([session('a', { parentSessionId: 'b' }), session('b', { parentSessionId: 'a' })])).toEqual([]);
  });
});

describe('native retention execution', () => {
  const store = useGlobalSessionsStore;
  const seed = (items: Session[]) => store.getState().applySnapshot(
    [...recent, ...items.filter((item) => item.archivedAt === undefined)],
    items.filter((item) => item.archivedAt !== undefined),
  );
  beforeEach(() => {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://retention.test', runtimeKey: 'retention-test' });
    getSafeStorage().removeItem(CLOCK_KEY);
    store.getState().resetForRuntimeSwitch();
    registerWorkspaceDirectory('workspace', '/retention-project');
    useSessionUIStore.setState({ currentSessionId: null, isLoading: false });
    useSessionRetentionRunStore.setState({ isRunning: false });
    replaceGlobalSessionStatusById(new Map());
    useUIStore.setState({ autoDeleteEnabled: true, autoDeleteAfterDays: 30, sessionRetentionAction: 'delete', sessionRetentionOnlyArchived: false, autoDeleteLastRunAt: 0 });
    spyOn(store.getState(), 'loadSessions').mockImplementation(async () => ({ activeSessions: store.getState().activeSessions, archivedSessions: store.getState().archivedSessions }));
    spyOn(lifecycleActions, 'deleteSession').mockImplementation(async (sessionId) => { store.getState().removeSessions([sessionId]); return true; });
    spyOn(archiveActions, 'archiveSession').mockImplementation(async (sessionId) => { store.getState().archiveSessions([sessionId], now); return true; });
  });
  afterEach(() => { mock.restore(); });

  test('claims the shared lock before loading and releases after failure', async () => {
    seed([session('old')]);
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    spyOn(store.getState(), 'loadSessions').mockImplementation(async () => { await gate; throw new Error('offline'); });
    const first = runSessionRetentionCleanup({ force: true });
    expect(useSessionRetentionRunStore.getState().isRunning).toBe(true);
    expect((await runSessionRetentionCleanup({ force: true })).skippedReason).toBe('running');
    finish();
    await expect(first).rejects.toThrow('offline');
    expect(useSessionRetentionRunStore.getState().isRunning).toBe(false);
  });
  test('refuses incomplete global authority while preserving fallback', async () => {
    seed([session('old')]);
    store.setState({ status: 'error' });
    await expect(runSessionRetentionCleanup({ force: true })).rejects.toThrow('complete session list');
    expect(lifecycleActions.deleteSession).not.toHaveBeenCalled();
    expect(store.getState().entityById.has('old')).toBe(true);
  });
  test('reloads fresh authority before selecting candidates', async () => {
    seed([session('old')]);
    spyOn(store.getState(), 'loadSessions').mockImplementation(async () => {
      seed([session('old', { updatedAt: now })]);
      return { activeSessions: store.getState().activeSessions, archivedSessions: [] };
    });
    expect((await runSessionRetentionCleanup({ force: true })).skippedReason).toBe('no-candidates');
    expect(lifecycleActions.deleteSession).not.toHaveBeenCalled();
  });
  test('protects failed descendants without blocking unrelated successes', async () => {
    seed([session('root'), session('child', { parentSessionId: 'root' }), session('leaf', { parentSessionId: 'child' }), session('other')]);
    const remove = spyOn(lifecycleActions, 'deleteSession').mockImplementation(async (sessionId) => {
      if (sessionId === 'leaf') return false;
      store.getState().removeSessions([sessionId]);
      return true;
    });
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toEqual(['other']);
    expect(result.failedIds).toEqual(['leaf', 'child', 'root']);
    expect(remove.mock.calls.map(([sessionId]) => sessionId)).toEqual(['leaf', 'other']);
  });
  test('rechecks selection, recency, and new descendants between actions', async () => {
    seed([session('first'), session('selected'), session('updated'), session('parent')]);
    const remove = spyOn(lifecycleActions, 'deleteSession').mockImplementation(async (sessionId) => {
      store.getState().removeSessions([sessionId]);
      useSessionUIStore.setState({ currentSessionId: 'selected' });
      store.getState().upsertSessions([session('updated', { updatedAt: now }), session('new-child', { parentSessionId: 'parent', updatedAt: now })]);
      return true;
    });
    expect((await runSessionRetentionCleanup({ force: true })).completedIds).toEqual(['first']);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(store.getState().entityById.has('parent')).toBe(true);
  });
  test('stops on runtime change without changing destination cooldown', async () => {
    seed([session('first'), session('second')]);
    const remove = spyOn(lifecycleActions, 'deleteSession').mockImplementation(async () => {
      switchRuntimeEndpoint({ apiBaseUrl: 'https://retention-other.test', runtimeKey: 'retention-other' });
      useUIStore.setState({ autoDeleteLastRunAt: 123 });
      return false;
    });
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.failedIds).toEqual(['first', 'second']);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(useUIStore.getState().autoDeleteLastRunAt).toBe(123);
  });
  test('delegates archive to its action owner with captured runtime', async () => {
    seed([session('old')]);
    useUIStore.setState({ sessionRetentionAction: 'archive' });
    expect((await runSessionRetentionCleanup({ force: true })).completedIds).toEqual(['old']);
    expect(archiveActions.archiveSession).toHaveBeenCalledWith('old', getRuntimeKey());
    expect(lifecycleActions.deleteSession).not.toHaveBeenCalled();
  });
  test('processes 850 hierarchical sessions once each', async () => {
    seed(Array.from({ length: 850 }, (_, index) => session(`old-${index}`, index % 10 ? { parentSessionId: `old-${index - index % 10}` } : {})));
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toHaveLength(850);
    expect(result.failedIds).toEqual([]);
    expect(lifecycleActions.deleteSession).toHaveBeenCalledTimes(850);
    expect(store.getState().activeSessions).toHaveLength(5);
  });
  test('forces deletion for archived-only retention', async () => {
    seed([
      ...recent.map((entry) => ({ ...entry, sessionId: `archived-${entry.sessionId}`, archivedAt: now - day })),
      session('parent', { archivedAt: now - 40 * day }), session('child', { parentSessionId: 'parent', archivedAt: now - 40 * day }),
    ]);
    useUIStore.setState({ sessionRetentionOnlyArchived: true, sessionRetentionAction: 'archive' });
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.action).toBe('delete');
    expect(result.completedIds).toEqual(['child', 'parent']);
    expect(archiveActions.archiveSession).not.toHaveBeenCalled();
  });
});

describe('time away from the app', () => {
  const store = useGlobalSessionsStore;
  const seed = (items: Session[]) => store.getState().applySnapshot(
    [...recent, ...items.filter((item) => item.archivedAt === undefined)],
    items.filter((item) => item.archivedAt !== undefined),
  );
  const week = 7 * day;
  const beforeLeaving = now - week - 60 * 60_000;
  const modes = [
    { name: 'delete', action: 'delete', onlyArchived: false },
    { name: 'archive', action: 'archive', onlyArchived: false },
    { name: 'archived-only delete', action: 'delete', onlyArchived: true },
  ] as const;
  const at = (timestamp: number, onlyArchived: boolean, id: string) => onlyArchived
    ? session(id, { createdAt: 1, updatedAt: 2, archivedAt: timestamp })
    : session(id, { createdAt: 1, updatedAt: timestamp });
  const runFor = (mode: (typeof modes)[number]) => {
    seed([
      ...recent.map((entry) => ({ ...entry, sessionId: `archived-${entry.sessionId}`, archivedAt: now - day })),
      ...['work-1', 'work-2'].map((id) => at(beforeLeaving, mode.onlyArchived, id)),
      at(now - 12 * day, mode.onlyArchived, 'stale'),
    ]);
    useUIStore.setState({
      autoDeleteEnabled: true,
      autoDeleteAfterDays: 3,
      autoDeleteLastRunAt: now - week,
      sessionRetentionAction: mode.action,
      sessionRetentionOnlyArchived: mode.onlyArchived,
    });
    spyOn(store.getState(), 'loadSessions').mockImplementation(async () => ({
      activeSessions: store.getState().activeSessions,
      archivedSessions: store.getState().archivedSessions,
    }));
    spyOn(lifecycleActions, 'deleteSession').mockImplementation(async (sessionId) => {
      store.getState().removeSessions([sessionId]);
      return true;
    });
    spyOn(archiveActions, 'archiveSession').mockImplementation(async (sessionId) => {
      store.getState().archiveSessions([sessionId], Date.now());
      return true;
    });
  };

  beforeEach(() => {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://retention.test', runtimeKey: 'retention-test' });
    getSafeStorage().removeItem(CLOCK_KEY);
    store.getState().resetForRuntimeSwitch();
    registerWorkspaceDirectory('workspace', '/retention-project');
    useSessionUIStore.setState({ currentSessionId: null, isLoading: false });
    useSessionRetentionRunStore.setState({ isRunning: false });
    replaceGlobalSessionStatusById(new Map());
  });

  afterEach(() => { mock.restore(); });

  for (const mode of modes) {
    test(`does not count the week away for ${mode.name}, and keeps not counting it on later days`, async () => {
      const clock = spyOn(Date, 'now').mockImplementation(() => now);
      runFor(mode);
      expect((await runSessionRetentionCleanup()).completedIds).toEqual(['stale']);

      clock.mockImplementation(() => now + day + 60_000);
      expect((await runSessionRetentionCleanup()).skippedReason).toBe('no-candidates');
      clock.mockImplementation(() => now + 2 * day + 2 * 60_000);
      expect((await runSessionRetentionCleanup()).completedIds.sort()).toEqual(['work-1', 'work-2']);
    });
  }

  test('a device without history starts the clock instead of cleaning, unless cleanup was just turned on here', async () => {
    spyOn(Date, 'now').mockImplementation(() => now);
    runFor(modes[0]);
    useUIStore.setState({ autoDeleteLastRunAt: null });
    expect((await runSessionRetentionCleanup()).skippedReason).toBe('no-history');
    expect(storedClock()).toEqual({ lastRunAt: now, absences: [] });
    expect(store.getState().entityById.has('work-1')).toBe(true);

    resetRetentionClock();
    useUIStore.setState({ autoDeleteLastRunAt: null });
    expect((await runSessionRetentionCleanup()).completedIds.sort()).toEqual(['stale', 'work-1', 'work-2']);
  });

  test('a manual run excludes the same time as the automatic one', async () => {
    runFor(modes[0]);
    expect((await runSessionRetentionCleanup({ force: true })).completedIds).toEqual(['stale']);
  });

  test('counts plain wall time while automatic cleanup is off, as the preview does', async () => {
    runFor(modes[0]);
    useUIStore.setState({ autoDeleteEnabled: false });
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds.sort()).toEqual(['stale', 'work-1', 'work-2']);
    expect(storedClock()).toEqual({ lastRunAt: null, absences: [] });
  });

  test('records nothing for a first run or a run within the interval', () => {
    expect(currentRetentionAbsences({ storedLastRunAt: null, cutoffDays: 3, now })).toEqual([]);
    expect(currentRetentionAbsences({ storedLastRunAt: now - day + 1, cutoffDays: 3, now })).toEqual([]);
    expect(currentRetentionAbsences({ storedLastRunAt: now - week, cutoffDays: 3, now })).toEqual([[now - 6 * day, now]]);
  });

  test('a tab with an older view adds to the stored history instead of replacing it', () => {
    recordRetentionRun({ ranAt: now - 2 * day, absences: [[now - 9 * day, now - 4 * day]], cutoffDays: 3 });
    recordRetentionRun({ ranAt: now - 3 * day, absences: [[now - 5 * day, now - 3.5 * day]], cutoffDays: 3 });
    expect(storedClock()).toEqual({ lastRunAt: now - 2 * day, absences: [[now - 9 * day, now - 3.5 * day]] });
    expect(currentRetentionAbsences({ storedLastRunAt: now - week, cutoffDays: 3, now }))
      .toEqual([[now - 9 * day, now - 3.5 * day], [now - day, now]]);
  });

  test('a tab with an older view neither reruns inside the cooldown nor trims a newer absence', async () => {
    spyOn(Date, 'now').mockImplementation(() => now);
    runFor(modes[0]);
    await runSessionRetentionCleanup();
    useUIStore.setState({ autoDeleteLastRunAt: now - week });
    expect((await runSessionRetentionCleanup()).skippedReason).toBe('cooldown');
    recordRetentionRun({ ranAt: now - day, absences: [], cutoffDays: 3 });
    expect(storedClock().absences).toEqual([[now - 6 * day, now]]);
  });

  test('ignores unreadable stored history and drops absences behind the cutoff', () => {
    getSafeStorage().setItem(CLOCK_KEY, JSON.stringify({ lastRunAt: 'junk', absences: [[null, '1e400']] }));
    expect(currentRetentionAbsences({ storedLastRunAt: now - 2 * day, cutoffDays: 3, now })).toEqual([[now - day, now]]);
    recordRetentionRun({ ranAt: now, absences: [[now - 40 * day, now - 39 * day], [now - 2 * day, now - day]], cutoffDays: 3 });
    expect(storedClock().absences).toEqual([[now - 2 * day, now - day]]);
  });
});
