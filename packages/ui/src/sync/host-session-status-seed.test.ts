import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { Session, SessionRuntimeStatus, SessionSnapshot } from '@ohpichamber/agent-contract';
import { canonicalClient, type SessionList } from '@/api/canonicalClient';
import * as transport from '@/lib/runtime-fetch';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from '@/stores/globalSessions';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { applyGlobalSessionStatusEvent, replaceGlobalSessionStatusById, useGlobalSessionStatusStore } from './global-session-status';
import { resetGlobalBlockingRequests, useGlobalBlockingRequestsStore } from './global-blocking-requests';
import { buildHostStatusSeedSnapshots, seedGlobalSessionStatusFromHost } from './host-session-status-seed';
import { deferred, nativeApproval, nativeQuestion, nativeSnapshot } from './session-message-loader-test-fixtures';
import { resetSessionOrdering } from './session-ordering';
import { resetSessionActivityTiming } from './session-activity-timing';
import { installHookTestDom } from '../components/session/sidebar/test-utils/testDom';

const NOW = 1_700_000_000_000;
const originalRuntime = getRuntimeKey();
const originalBase = getRuntimeApiBaseUrl();
let restoreDom: (() => void) | undefined;
const session = (sessionId: string, runtimeStatus: SessionRuntimeStatus = 'running', extra: Partial<Session> = {}): Session => ({
  sessionId, workspaceId: 'workspace-a', projectId: 'project-a', displayPath: 'display-only', rootSessionId: sessionId,
  createdAt: NOW - 1_000, updatedAt: NOW, epoch: 'epoch-a', headSequence: '4', runtimeStatus,
  activeRunId: runtimeStatus === 'idle' || runtimeStatus === 'unavailable' ? null : 'run-a',
  mode: { kind: 'main' as const },
  metadata: null, metadataRevision: '0', archiveRevision: '0', ...extra,
});
const liveStatus = (sessionId: string, runtimeStatus: SessionRuntimeStatus) => applyGlobalSessionStatusEvent('/repo', {
  type: 'session.status', sessionId, epoch: 'epoch-a', sequence: '5', timestamp: NOW, runtimeStatus,
  activeRunId: runtimeStatus === 'idle' || runtimeStatus === 'unavailable' ? null : 'run-a',
});

beforeEach(() => {
  restoreDom = installHookTestDom().restore;
  switchRuntimeEndpoint({ apiBaseUrl: 'https://seed-a.test', runtimeKey: 'seed-a' });
  resetWorkspaceDirectories();
  registerWorkspaceDirectory('workspace-a', '/repo');
  replaceGlobalSessionStatusById(new Map());
  resetGlobalBlockingRequests();
  useGlobalSessionsStore.getState().applySnapshot([], [], 'ready');
  resetSessionOrdering();
  resetSessionActivityTiming();
  spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  mock.restore();
  replaceGlobalSessionStatusById(new Map());
  resetGlobalBlockingRequests();
  resetWorkspaceDirectories();
  switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime });
  restoreDom?.();
});

describe('native host status seed projection', () => {
  test('keeps distinct native live statuses and groups by admitted workspace, never display path', () => {
    const running = session('running');
    const approval = session('approval', 'awaiting_approval', { workspaceId: 'workspace-b' });
    const input = session('input', 'awaiting_input');
    const result = buildHostStatusSeedSnapshots({ items: [running, approval, input, session('idle', 'idle'), session('offline', 'unavailable')], errors: {} }, {
      isKnown: () => false, resolveDirectory: (id) => id === 'workspace-b' ? '/other' : '/repo',
    });
    expect(result.get('/repo')).toEqual([running, input]);
    expect(result.get('/other')).toEqual([approval]);
  });

  test('preserves readable siblings but excludes errors, observed, archived and unresolved sessions', () => {
    // No client-clock age window: `updatedAt` is the native file mtime, so an
    // old-looking record is not evidence that the native run stopped.
    const fresh = session('fresh', 'running', { updatedAt: NOW - 30 * 60_000 });
    const result = buildHostStatusSeedSnapshots({
      items: [
        fresh, session('known'),
        session('failed'), session('scope-failed', 'running', { workspaceId: 'failed-workspace' }),
        session('unplaced', 'running', { workspaceId: 'unknown' }), session('archived', 'running', { archivedAt: 0 }),
      ], errors: { failed: 'SESSION_UNAVAILABLE', 'failed-workspace': 'WORKSPACE_UNAVAILABLE' }
    }, {
      isKnown: (id) => id === 'known', resolveDirectory: (id) => id === 'unknown' ? null : '/repo',
    });
    expect(result.get('/repo')).toEqual([fresh]);
  });
});

describe('seedGlobalSessionStatusFromHost', () => {
  test('seeds unopened native sessions without overriding a live idle observed during discovery', async () => {
    const response = deferred<SessionList>();
    spyOn(canonicalClient, 'listSessions').mockReturnValue(response.promise);
    const snapshots = spyOn(canonicalClient, 'getSnapshot');
    const seed = seedGlobalSessionStatusFromHost();
    liveStatus('settled', 'idle');
    response.resolve({ items: [session('unopened'), session('settled')], errors: {} });
    await seed;
    expect(useGlobalSessionStatusStore.getState().statusById.get('unopened')).toEqual({ status: 'running', directory: '/repo' });
    expect(useGlobalSessionStatusStore.getState().statusById.has('settled')).toBe(false);
    expect(snapshots).not.toHaveBeenCalled();
  });

  test('failure, empty discovery, scoped errors and missing bindings never clear activity', async () => {
    liveStatus('existing', 'running');
    const list = spyOn(canonicalClient, 'listSessions').mockRejectedValue(new Error('offline'));
    await seedGlobalSessionStatusFromHost();
    list.mockResolvedValue({ items: [], errors: {} });
    await seedGlobalSessionStatusFromHost();
    list.mockResolvedValue({ items: [session('failed'), session('healthy'), session('unplaced', 'running', { workspaceId: 'unknown' })], errors: { failed: 'SESSION_UNAVAILABLE' } });
    await seedGlobalSessionStatusFromHost();
    expect([...useGlobalSessionStatusStore.getState().activeSessionIds].sort()).toEqual(['existing', 'healthy']);
  });

  test('coalesces overlapping requests but retries after their completion', async () => {
    const response = deferred<SessionList>();
    const list = spyOn(canonicalClient, 'listSessions').mockReturnValue(response.promise);
    const first = seedGlobalSessionStatusFromHost();
    expect(seedGlobalSessionStatusFromHost()).toBe(first);
    response.resolve({ items: [], errors: {} });
    await first;
    await seedGlobalSessionStatusFromHost();
    expect(list).toHaveBeenCalledTimes(2);
  });

  test('rejects a prior runtime generation even after switching back and does not coalesce new ownership', async () => {
    const old = deferred<SessionList>();
    const current = deferred<SessionList>();
    const list = spyOn(canonicalClient, 'listSessions').mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const stale = seedGlobalSessionStatusFromHost();
    switchRuntimeEndpoint({ apiBaseUrl: 'https://seed-b.test', runtimeKey: 'seed-b' });
    switchRuntimeEndpoint({ apiBaseUrl: 'https://seed-a.test', runtimeKey: 'seed-a' });
    registerWorkspaceDirectory('workspace-a', '/repo');
    const fresh = seedGlobalSessionStatusFromHost();
    old.resolve({ items: [session('obsolete')], errors: {} });
    await stale;
    expect(seedGlobalSessionStatusFromHost()).toBe(fresh);
    current.resolve({ items: [session('current')], errors: {} });
    await fresh;
    expect([...useGlobalSessionStatusStore.getState().activeSessionIds]).toEqual(['current']);
    expect(list).toHaveBeenCalledTimes(2);
  });

  test('loads real native pending DTOs only for blocking activity and filters prior epochs and terminal requests', async () => {
    spyOn(canonicalClient, 'listSessions').mockResolvedValue({ items: [session('blocked', 'awaiting_approval')], errors: {} });
    const snapshot = nativeSnapshot('blocked', []);
    snapshot.approvals = [nativeApproval('blocked'), { ...nativeApproval('blocked', 'old-epoch'), approvalId: 'old' }, { ...nativeApproval('blocked'), approvalId: 'terminal', status: 'expired' }];
    snapshot.questions = [nativeQuestion('blocked')];
    spyOn(canonicalClient, 'getSnapshot').mockResolvedValue(snapshot);
    await seedGlobalSessionStatusFromHost();
    const requests = useGlobalBlockingRequestsStore.getState().bySession.get('blocked');
    expect(requests?.permissions.map((item) => item.approvalId)).toEqual(['approval-a']);
    expect(requests?.forms.map((item) => item.questionId)).toEqual(['question-a']);
  });

  test('failed, stale-runtime and mismatched snapshots cannot seed pending requests', async () => {
    const list = spyOn(canonicalClient, 'listSessions').mockResolvedValue({ items: [session('blocked', 'awaiting_input')], errors: {} });
    const read = spyOn(canonicalClient, 'getSnapshot').mockRejectedValue(new Error('snapshot offline'));
    await seedGlobalSessionStatusFromHost();
    expect(useGlobalBlockingRequestsStore.getState().bySession.size).toBe(0);
    replaceGlobalSessionStatusById(new Map());
    read.mockResolvedValue(nativeSnapshot('other', []));
    await seedGlobalSessionStatusFromHost();
    expect(useGlobalBlockingRequestsStore.getState().bySession.size).toBe(0);
    replaceGlobalSessionStatusById(new Map());
    const response = deferred<SessionSnapshot>();
    read.mockReturnValue(response.promise);
    const seed = seedGlobalSessionStatusFromHost();
    await Promise.resolve();
    switchRuntimeEndpoint({ apiBaseUrl: 'https://seed-b.test', runtimeKey: 'seed-b' });
    const snapshot = nativeSnapshot('blocked', []);
    snapshot.questions = [nativeQuestion('blocked')];
    response.resolve(snapshot);
    await seed;
    expect(useGlobalBlockingRequestsStore.getState().bySession.size).toBe(0);
    expect(list).toHaveBeenCalledTimes(3);
  });
  test('a snapshot completing after the session stopped waiting never seeds its stale pending requests', async () => {
    spyOn(canonicalClient, 'listSessions').mockResolvedValue({ items: [session('answered', 'awaiting_approval')], errors: {} });
    const response = deferred<SessionSnapshot>();
    spyOn(canonicalClient, 'getSnapshot').mockReturnValue(response.promise);
    const seed = seedGlobalSessionStatusFromHost();
    // The user answers from another client while the snapshot read is in
    // flight: the next list generation applies the non-waiting status first.
    await Promise.resolve();
    liveStatus('answered', 'running');
    const snapshot = nativeSnapshot('answered', []);
    snapshot.approvals = [nativeApproval('answered')];
    response.resolve(snapshot);
    await seed;
    expect(useGlobalBlockingRequestsStore.getState().bySession.has('answered')).toBe(false);
  });

  test('a snapshot completing while the session still waits seeds its pending requests', async () => {
    spyOn(canonicalClient, 'listSessions').mockResolvedValue({ items: [session('blocked', 'awaiting_input')], errors: {} });
    const response = deferred<SessionSnapshot>();
    spyOn(canonicalClient, 'getSnapshot').mockReturnValue(response.promise);
    const seed = seedGlobalSessionStatusFromHost();
    await Promise.resolve();
    const snapshot = nativeSnapshot('blocked', []);
    snapshot.questions = [nativeQuestion('blocked')];
    response.resolve(snapshot);
    await seed;
    expect(useGlobalBlockingRequestsStore.getState().bySession.get('blocked')?.forms.map((item) => item.questionId)).toEqual(['question-a']);
  });

});

describe('host pending pages seeding', () => {
  type PendingFixture = Record<string, { approvals: readonly unknown[]; questions: readonly unknown[]; pages: ReadonlyArray<{ id: string; sessionId: string; title: string }> }>;
  const pendingStatus = (pending: PendingFixture) => Response.json({ sessions: {}, pending, context: {}, serverTime: NOW });
  const page = (sessionId: string, id: string, title = 'Pick a layout') => ({ id, sessionId, title });

  test('the host pending snapshot seeds a page wait for a session that blocked before this client connected', async () => {
    const blocked = session('blocked', 'awaiting_input');
    useGlobalSessionsStore.getState().applySnapshot([blocked], [], 'ready');
    spyOn(canonicalClient, 'listSessions').mockResolvedValue({ items: [blocked], errors: {} });
    spyOn(canonicalClient, 'getSnapshot').mockResolvedValue(nativeSnapshot('blocked', []));
    spyOn(transport, 'runtimeFetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/sessions/status')) return pendingStatus({ blocked: { approvals: [], questions: [], pages: [page('blocked', 'call-1')] } });
      throw new Error(`unexpected fetch ${String(input)}`);
    });
    await seedGlobalSessionStatusFromHost();
    const requests = useGlobalBlockingRequestsStore.getState().bySession.get('blocked');
    expect(requests?.pages).toEqual([{ id: 'call-1', sessionId: 'blocked', title: 'Pick a layout' }]);
    expect(requests?.directory).toBe('/repo');
  });

  test('an authoritative snapshot that lacks the session clears its stale pages while keeping canonical blockers', async () => {
    const blocked = session('blocked', 'awaiting_input');
    useGlobalSessionsStore.getState().applySnapshot([blocked], [], 'ready');
    spyOn(canonicalClient, 'listSessions').mockResolvedValue({ items: [blocked], errors: {} });
    const snapshot = nativeSnapshot('blocked', []);
    snapshot.questions = [nativeQuestion('blocked')];
    spyOn(canonicalClient, 'getSnapshot').mockResolvedValue(snapshot);
    const fetcher = spyOn(transport, 'runtimeFetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/sessions/status')) return pendingStatus({ blocked: { approvals: [], questions: [], pages: [page('blocked', 'call-1')] } });
      throw new Error(`unexpected fetch ${String(input)}`);
    });
    await seedGlobalSessionStatusFromHost();
    expect(useGlobalBlockingRequestsStore.getState().bySession.get('blocked')?.pages).toHaveLength(1);
    // The host answered again and the wait is gone: the stale page clears, the pending question stays.
    fetcher.mockImplementation(async (input) => {
      if (String(input).includes('/api/sessions/status')) return pendingStatus({});
      throw new Error(`unexpected fetch ${String(input)}`);
    });
    await seedGlobalSessionStatusFromHost();
    const requests = useGlobalBlockingRequestsStore.getState().bySession.get('blocked');
    expect(requests?.pages).toEqual([]);
    expect(requests?.forms.map((item) => item.questionId)).toEqual(['question-a']);
  });

  test('a failed status fetch is not an empty snapshot: prior pages survive', async () => {
    const blocked = session('blocked', 'awaiting_input');
    useGlobalSessionsStore.getState().applySnapshot([blocked], [], 'ready');
    spyOn(canonicalClient, 'listSessions').mockResolvedValue({ items: [blocked], errors: {} });
    spyOn(canonicalClient, 'getSnapshot').mockResolvedValue(nativeSnapshot('blocked', []));
    const fetcher = spyOn(transport, 'runtimeFetch').mockImplementation(async (input) => {
      if (String(input).includes('/api/sessions/status')) return pendingStatus({ blocked: { approvals: [], questions: [], pages: [page('blocked', 'call-1')] } });
      throw new Error(`unexpected fetch ${String(input)}`);
    });
    await seedGlobalSessionStatusFromHost();
    expect(useGlobalBlockingRequestsStore.getState().bySession.get('blocked')?.pages).toHaveLength(1);
    fetcher.mockRejectedValue(new Error('offline'));
    await seedGlobalSessionStatusFromHost();
    expect(useGlobalBlockingRequestsStore.getState().bySession.get('blocked')?.pages).toHaveLength(1);
    fetcher.mockImplementation(async () => new Response('broken', { status: 502 }));
    await seedGlobalSessionStatusFromHost();
    expect(useGlobalBlockingRequestsStore.getState().bySession.get('blocked')?.pages).toHaveLength(1);
  });
});
