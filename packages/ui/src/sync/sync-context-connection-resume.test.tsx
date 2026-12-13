import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { CanonicalClient } from '@/api/canonicalClient';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { resetWorkspaceDirectories } from '@/stores/globalSessions';
import { useConfigStore } from '@/stores/useConfigStore';
import { canonicalClient, CanonicalApiError } from '@/api/canonicalClient';
import type { CanonicalEvent, SessionSnapshot, Subagent } from '@ohpichamber/agent-contract';
import { useSubagentsStore } from '@/stores/useSubagentsStore';
import { nativeApproval, nativeMessage, nativeQuestion, nativeSnapshot } from './session-message-loader-test-fixtures';
import { useGlobalBlockingRequestsStore } from './global-blocking-requests';
import { setActiveSession } from './stream-lifecycle';
import { useSessionUIStore } from './session-ui-store';
import { ChildStoreManager } from './child-store';
import type { SessionMessageLoader } from './session-message-loader';
import { SyncProvider, useChildStoreManager, useSessionMessageLoader } from './sync-context';
import { installHookTestDom } from '../components/session/sidebar/test-utils/testDom';

const originalRuntime = getRuntimeKey();
const originalBase = getRuntimeApiBaseUrl();
const originalConnected = useConfigStore.getState().isConnected;
const cleanups: Array<() => void | Promise<void>> = [];
let sequence = 0;

const nativeClient = (): CanonicalClient => Object.assign(new CanonicalClient(), {
  listProjects: async () => ({ items: [], errors: {} }),
  listWorkspaces: async () => ({ items: [], errors: {} }),
  resolveWorkspace: async () => ({ workspaceId: 'workspace-ready', projectId: 'project-ready', name: 'Workspace' }),
  listSessions: async () => ({ items: [], errors: {} }),
  getModels: async (workspaceId: string) => ({ workspaceId, revision: '0', models: [], defaults: { model: null, thinkingLevel: null }, imageModels: [], planRoleAvailable: false }),
  getProviders: async (workspaceId: string) => ({ workspaceId, revision: '0', providers: [] }),
  getAgents: async (workspaceId: string) => ({ workspaceId, revision: '0', agents: [] }),
  getShellSnapshot: async () => ({ scope: { kind: 'workspace', workspaceId: 'workspace-ready' }, epoch: 'shell-epoch', revision: '0', running: [], ended: [], recovery: { priorEpochs: 'invalidated' } }),
});

beforeEach(() => {
  spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
  const source = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');
  Object.defineProperty(globalThis, 'EventSource', { configurable: true, value: undefined });
  cleanups.push(() => {
    if (source) Object.defineProperty(globalThis, 'EventSource', source);
    else Reflect.deleteProperty(globalThis, 'EventSource');
  });
  sequence += 1;
  switchRuntimeEndpoint({ apiBaseUrl: `https://connection-resume-${sequence}.test`, runtimeKey: `connection-resume-${sequence}` });
  useConfigStore.setState({ isConnected: originalConnected });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  resetWorkspaceDirectories();
  useConfigStore.setState({ isConnected: originalConnected });
  switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime });
  mock.restore();
});

type ResumeCounts = { retries: number; restarts: number };

const countsOf = new Map<ChildStoreManager, ResumeCounts>();

function observe(manager: ChildStoreManager, counts: ResumeCounts) {
  const retry = manager.retryFailedBootstraps.bind(manager);
  spyOn(manager, 'retryFailedBootstraps').mockImplementation(() => { counts.retries += 1; return retry(); });
  const restart = manager.refreshAfterStreamRestart.bind(manager);
  spyOn(manager, 'refreshAfterStreamRestart').mockImplementation((directory) => { counts.restarts += 1; return restart(directory); });
}

async function mount(client: CanonicalClient = nativeClient(), visibility?: EventTarget) {
  const dom = installHookTestDom();
  if (visibility) Object.assign(document, {
    visibilityState: 'visible',
    addEventListener: visibility.addEventListener.bind(visibility),
    removeEventListener: visibility.removeEventListener.bind(visibility),
  });
  const root = createRoot(dom.container);
  let manager: ChildStoreManager | undefined;
  let loader: SessionMessageLoader | undefined;
  let unmounted = false;
  const Probe = () => {
    const owner = useChildStoreManager();
    loader = useSessionMessageLoader();
    if (!countsOf.has(owner)) {
      const counts = { retries: 0, restarts: 0 };
      countsOf.set(owner, counts);
      observe(owner, counts);
    }
    manager = owner;
    return null;
  };
  const unmount = async () => {
    if (unmounted) return;
    unmounted = true;
    await act(async () => root.unmount());
    dom.restore();
  };
  cleanups.push(unmount);
  await act(async () => root.render(React.createElement(SyncProvider, { directory: '/repo', client, children: React.createElement(Probe) })));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  return {
    unmount,
    getManager: () => manager,
    getLoader: () => loader,
    counts: (owner: ChildStoreManager | undefined = manager): ResumeCounts => owner ? { ...countsOf.get(owner)! } : { retries: 0, restarts: 0 },
  };
}

async function setConnected(isConnected: boolean) {
  await act(async () => { useConfigStore.setState({ isConnected }); await Promise.resolve(); });
}

describe('connection-triggered recovery resume', () => {
  test('foreground repairs a silent attached stream once when only the authoritative head advanced', async () => {
    const sessionId = 'session-silent';
    const frame = (headSequence: string) => {
      const snapshot = nativeSnapshot(sessionId, [nativeMessage(sessionId, 'message-' + headSequence)]);
      Object.assign(snapshot.session, {
        projectId: 'project-ready', workspaceId: 'workspace-ready', headSequence,
        runtimeStatus: 'awaiting_approval', activeRunId: 'run-1',
      });
      snapshot.cursor = 'opaque-' + headSequence;
      snapshot.activeRun = { sessionId, runId: 'run-1', origin: 'host', status: 'running', createdAt: 1 };
      snapshot.approvals = [{ ...nativeApproval(sessionId), approvalId: 'approval-' + headSequence }];
      snapshot.questions = [{ ...nativeQuestion(sessionId), questionId: 'question-' + headSequence }];
      return snapshot;
    };
    let live = frame('4');
    let errors: Awaited<ReturnType<CanonicalClient['listSessions']>>['errors'] = {};
    let reads = 0;
    let lists = 0;
    let closed = 0;
    const started = Promise.withResolvers<void>();
    const recovered = Promise.withResolvers<SessionSnapshot>();
    const attached = Promise.withResolvers<void>();
    const retried = Promise.withResolvers<void>();
    const streams: Array<{ cursor: string; emit: (event: CanonicalEvent) => void; fail: (error: Error) => void }> = [];
    const client = nativeClient();
    client.listSessions = async () => {
      lists += 1;
      return { items: [{ ...live.session, metadata: null, metadataRevision: '0', archiveRevision: '0' }], errors };
    };
    client.getSnapshot = async () => {
      reads += 1;
      if (reads !== 2) return live;
      started.resolve();
      return recovered.promise;
    };
    client.getQueue = async () => ({ sessionId, revision: '0', items: [] });
    client.getSessionMetadata = async () => ({ sessionId, revision: '0', metadata: null });
    client.subscribeSessionEvents = (_id, cursor, emit, _invalidate, fail) => {
      streams.push({ cursor, emit, fail });
      if (streams.length === 2) attached.resolve();
      if (streams.length === 3) retried.resolve();
      return () => { closed += 1; };
    };
    const approve = spyOn(client, 'respondApproval').mockRejectedValue(new Error('Unexpected approval reply'));
    const visibility = new EventTarget();
    const foreground = async () => act(async () => { visibility.dispatchEvent(new Event('visibilitychange')); });
    setActiveSession('/repo', sessionId);
    cleanups.push(() => setActiveSession('', ''));
    const view = await mount(client, visibility);
    const relist = async () => act(async () => {
      view.getManager()?.requestBootstrap({ directory: '/repo', priority: 'selected', reason: 'server-connected', force: true });
    });
    const store = view.getManager()?.getChild('/repo');
    if (!store) throw new Error('No session store');
    expect(streams.map(stream => stream.cursor)).toEqual(['opaque-4']);
    const initialLists = lists;
    await foreground();
    expect(lists).toBe(initialLists + 1);
    expect(reads).toBe(1);
    expect(closed).toBe(0);

    live = frame('7');
    await relist();
    expect(lists).toBe(initialLists + 2);
    expect(closed).toBe(0);
    expect(reads).toBe(1);
    await foreground();
    expect(closed).toBe(1);
    await started.promise;
    await foreground();
    expect(reads).toBe(2);
    await act(async () => { recovered.resolve(live); await attached.promise; });
    expect(streams.map(stream => stream.cursor)).toEqual(['opaque-4', 'opaque-7']);
    expect(store.getState().permission[sessionId]).toEqual(live.approvals);
    expect(store.getState().form[sessionId]).toEqual(live.questions);
    expect(store.getState().message[sessionId]).toEqual(live.messages);
    expect(useGlobalBlockingRequestsStore.getState().bySession.get(sessionId)?.permissions).toEqual(live.approvals);
    streams[0].emit({ sessionId, epoch: 'epoch-a', sequence: '8', timestamp: 8, type: 'session.status', runtimeStatus: 'idle', activeRunId: null });
    streams[0].fail(new Error('Stale stream'));

    live = frame('6');
    await foreground();
    expect(store.getState().snapshot[sessionId].session.headSequence).toBe('7');
    expect(store.getState().session_status[sessionId]).toBe('awaiting_approval');
    expect(closed).toBe(1);
    expect(reads).toBe(2);
    live = frame('9');
    errors = { [sessionId]: 'METADATA_READ_FAILED' };
    await foreground();
    expect(closed).toBe(1);
    expect(reads).toBe(2);
    errors = {};
    await relist();
    expect(closed).toBe(2);
    await retried.promise;
    expect(reads).toBe(3);
    expect(store.getState().snapshot[sessionId].session.headSequence).toBe('9');
    expect(approve).not.toHaveBeenCalled();
  });

  test('a false-to-true connection transition resumes failed-bootstrap retry and stream restart once', async () => {
    const view = await mount();
    await setConnected(false);
    const before = view.counts();

    await setConnected(true);
    expect(view.counts()).toEqual({ retries: before.retries + 1, restarts: before.restarts + 1 });

    // Reasserting an already-true connection is not a resume signal.
    await setConnected(true);
    expect(view.counts()).toEqual({ retries: before.retries + 1, restarts: before.restarts + 1 });
  });

  test('a true-to-false transition does not resume recovery', async () => {
    const view = await mount();
    await setConnected(true);
    const before = view.counts();

    await setConnected(false);
    expect(view.counts()).toEqual(before);
  });

  test('unmount removes the connection subscription and no later transition resumes the old owner', async () => {
    const view = await mount();
    expect(view.getManager()).toBeDefined();
    await view.unmount();
    const owner = view.getManager();
    const before = view.counts();

    await setConnected(false);
    await setConnected(true);
    expect(view.counts(owner)).toEqual(before);
  });

  test('runtime replacement resumes only the new owner', async () => {
    const view = await mount();
    const previous = view.getManager();
    if (!previous) throw new Error('Native provider was not mounted');
    const previousCounts = view.counts(previous);

    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: `https://connection-resume-${sequence}-next.test`, runtimeKey: `connection-resume-${sequence}-next` }));
    const next = view.getManager();
    expect(next).not.toBe(previous);
    if (!next) throw new Error('Replacement native provider was not mounted');
    const nextBefore = view.counts(next);

    await setConnected(false);
    await setConnected(true);
    expect(view.counts(next)).toEqual({ retries: nextBefore.retries + 1, restarts: nextBefore.restarts + 1 });
    expect(view.counts(previous)).toEqual(previousCounts);
  });
});

describe('snapshot recovery subagent re-hydration', () => {
  test('SSE 410 Gone snapshot recovery force-rehydrates already-hydrated subagents and leaves non-subagent sessions untouched', async () => {
    useSubagentsStore.getState().resetForRuntimeSwitch();
    const baseSnapshot = (cursor: string, headSequence: string): SessionSnapshot => ({
      session: {
        sessionId: 'session-recover', projectId: 'project-ready', workspaceId: 'workspace-ready', displayPath: '.',
        rootSessionId: 'session-recover', createdAt: 1, updatedAt: 2, epoch: 'epoch-1', headSequence,
        runtimeStatus: 'running', activeRunId: 'run-1', mode: { kind: 'main' },
      },
      cursor, activeRun: { runId: 'run-1', sessionId: 'session-recover', status: 'running', origin: 'host', createdAt: 1 },
      branch: { branchId: 'branch-1', branchVersion: '0', leafMessageId: null },
      window: { firstTurnId: null, lastTurnId: null, firstMessageId: null, lastMessageId: null, hasEarlier: false },
      turns: [], messages: [], approvals: [], questions: [],
      requestRecovery: { pendingSet: 'replace', priorEpochs: 'expired' },
    });

    let snapshotCalls = 0;
    let emitStreamError: ((error: unknown) => void) | undefined;
    const client = Object.assign(nativeClient(), {
      getSnapshot: async (sessionId: string) => {
        if (sessionId === 'session-no-subagents') {
          return { ...baseSnapshot('other:1', '1'), session: { ...baseSnapshot('other:1', '1').session, sessionId: 'session-no-subagents', rootSessionId: 'session-no-subagents' } };
        }
        snapshotCalls += 1;
        return snapshotCalls === 1 ? baseSnapshot('epoch-1:0', '0') : baseSnapshot('epoch-1:2', '2');
      },
      getHistory: async (sessionId: string) => ({ sessionId, items: [], hasEarlier: false, hasLater: false, firstTurnId: null, lastTurnId: null }),
      getQueue: async (sessionId: string) => ({ sessionId, revision: '0', items: [] }),
      getSessionMetadata: async (sessionId: string) => ({ sessionId, revision: '0', metadata: {} }),
      subscribeSessionEvents: (_sessionId: string, _cursor: string, _onEvent: unknown, _onInvalidated: unknown, onError?: (error: unknown) => void) => {
        emitStreamError = onError;
        return () => { };
      },
    });

    let listCalls = 0;
    const spawnedDuringGap: Subagent = {
      subagentId: 'GammaBlocker',
      parentSessionId: 'session-recover',
      childSessionId: 'child-gamma',
      toolCallId: 'call-gamma',
      name: 'GammaBlocker',
      role: 'task',
      status: 'running',
    };
    const listSpy = spyOn(client, 'listSubagents');
    const rehydrated = Promise.withResolvers<void>();
    const canonicalListSpy = spyOn(canonicalClient, 'listSubagents').mockImplementation(async () => {
      listCalls += 1;
      if (listCalls >= 2) rehydrated.resolve();
      return listCalls === 1 ? [] : [spawnedDuringGap];
    });

    const prevSession = useSessionUIStore.getState();
    useSessionUIStore.setState({ currentSessionId: 'session-recover', currentSessionDirectory: '/repo' });
    try {
      const view = await mount(client);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      await act(async () => {
        await useSubagentsStore.getState().hydrateParent('session-recover');
      });
      expect(listCalls).toBe(1);
      expect(useSubagentsStore.getState().byParent['session-recover']).toEqual([]);
      expect(useSubagentsStore.getState().hydratedByParent['session-recover']).toBe(getRuntimeKey());

      await act(async () => {
        await view.getLoader()?.ensure({ directory: '/repo', sessionId: 'session-recover' });
      });
      expect(emitStreamError).toBeDefined();

      await act(async () => {
        emitStreamError?.(new CanonicalApiError({
          type: 'urn:test:gone', title: 'Gone', status: 410, detail: 'Cursor expired', code: 'RESYNC_REQUIRED', retryable: true,
        }));
        await rehydrated.promise;
        await Promise.resolve();
      });

      expect(snapshotCalls).toBeGreaterThanOrEqual(2);
      expect(listCalls).toBe(2);
      expect(useSubagentsStore.getState().byParent['session-recover']).toEqual([spawnedDuringGap]);
      expect(listSpy).not.toHaveBeenCalled();

      // Recovering a session with no subagent state does not trigger extra listSubagents fetches.
      const priorCalls = listCalls;
      await act(async () => {
        await view.getLoader()?.refresh({ directory: '/repo', sessionId: 'session-no-subagents' }, undefined, { recovered: true });
      });
      expect(listCalls).toBe(priorCalls);
    } finally {
      canonicalListSpy.mockRestore();
      useSubagentsStore.getState().resetForRuntimeSwitch();
      useSessionUIStore.setState(prevSession);
    }
  });
});
