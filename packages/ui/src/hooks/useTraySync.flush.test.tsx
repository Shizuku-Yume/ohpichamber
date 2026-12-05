import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { Session } from '@ohpichamber/agent-contract';
import { useTraySync } from './useTraySync';
import { ChildStoreManager } from '@/sync/child-store';
import { createSyncActionDeps, installSyncActionDepsForTests } from '@/sync/sync-runtime-registry';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { initializeRuntimeEndpoint, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useUIStore } from '@/stores/useUIStore';

// The tray mirrors live child-store state into the desktop shell. A session
// going busy in a directory store must reach the tray because the store said
// so, not because a five-second rebind happened to fire: the interval is gone,
// and the flush has to arrive when the debounce the change scheduled elapses.

const session = (sessionId: string): Session => ({
  sessionId, rootSessionId: sessionId, projectId: 'project', workspaceId: 'workspace', displayPath: '/project',
  createdAt: 1, updatedAt: 1, epoch: 'epoch', headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' },
  metadata: null, metadataRevision: '0', archiveRevision: '0',
});

type TrayUpdatePayload = { sessions: { id: string; status: string }[] };

const Harness = () => {
  useTraySync();
  return null;
};

describe('tray flush follows child store changes without a rebind interval', () => {
  let dom: Window;
  let root: Root;
  let childStores: ChildStoreManager;
  let releaseActionDeps: (() => void) | undefined;
  let intervalCount: number;
  let fetchSpy: Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;
  const updates: TrayUpdatePayload[] = [];
  const pendingTimeouts = new Map<number, () => void>();
  let nextTimeoutId = 0;

  const invoke = async (command: string, args?: TrayUpdatePayload) => {
    if (command === 'desktop_tray_update' && args) updates.push(args);
    return null;
  };
  const listen = async () => () => undefined;
  const intervals = () => { intervalCount += 1; return 1; };
  const timeouts = (callback: () => void) => {
    nextTimeoutId += 1;
    pendingTimeouts.set(nextTimeoutId, callback);
    return nextTimeoutId;
  };
  const clearTimeouts = (id: number) => {
    pendingTimeouts.delete(id);
  };

  const fireTimeouts = async () => {
    await act(async () => {
      const pending = [...pendingTimeouts.values()];
      pendingTimeouts.clear();
      for (const callback of pending) callback();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    dom = new Window({ url: 'http://localhost/' });
    Object.assign(dom, {
      __OHPICHAMBER_PLATFORM__: 'darwin',
      __OHPICHAMBER_ELECTRON__: { runtime: 'electron', trayEnabled: true },
      __OHPICHAMBER_DESKTOP__: { invoke, listen },
      setInterval: intervals,
      setTimeout: timeouts,
      clearTimeout: clearTimeouts,
    });
    Object.assign(globalThis, {
      window: dom, document: dom.document, navigator: dom.navigator,
      IS_REACT_ACT_ENVIRONMENT: true,
      CustomEvent: dom.CustomEvent, Event: dom.Event,
    });
    initializeRuntimeEndpoint({ apiBaseUrl: 'http://localhost:3000', runtimeKey: 'local' });
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('unexpected request', { status: 500 }));
    childStores = new ChildStoreManager();
    releaseActionDeps = installSyncActionDepsForTests(createSyncActionDeps({
      runtimeKey: getRuntimeKey(),
      childStores,
      messageLoader: null,
      getDirectory: () => '/project',
    }));
    useGlobalSessionsStore.setState({ activeSessions: [], entityById: new Map() });
    useUIStore.setState({ dockBadgeEnabled: false, notifyOnSubtasks: false });
    updates.length = 0;
    pendingTimeouts.clear();
    nextTimeoutId = 0;
    intervalCount = 0;
    root = createRoot(document.createElement('div'));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    releaseActionDeps?.();
    releaseActionDeps = undefined;
    childStores.disposeAll();
    fetchSpy.mockRestore();
    await dom.happyDOM.close();
  });

  test('a child store session status change flushes the tray without any interval', async () => {
    const rootSession = session('root');
    useGlobalSessionsStore.setState({
      activeSessions: [rootSession],
      entityById: new Map([[rootSession.sessionId, rootSession]]),
    });
    const store = childStores.ensureChild('/project', { bootstrap: false });
    store.setState({ session: [rootSession], session_status: { root: 'idle' } });

    await act(async () => root.render(<Harness />));
    expect(intervalCount).toBe(0);
    const rendered = updates.length;
    expect(rendered).toBeGreaterThan(0);
    expect(updates[updates.length - 1]?.sessions.find((row) => row.id === 'root')?.status).toBe('idle');

    // The relevant change: the session starts a run. The tray must mirror it
    // through the flush the subscription scheduled, driven by the store alone.
    await act(async () => {
      store.setState({ session_status: { root: 'running' } });
    });
    await fireTimeouts();

    expect(updates.length).toBeGreaterThan(rendered);
    expect(updates[updates.length - 1]?.sessions.find((row) => row.id === 'root')?.status).toBe('busy');
    expect(intervalCount).toBe(0);
  });

  test('a child store registered after the tray mounted flushes without any interval', async () => {
    await act(async () => root.render(<Harness />));
    expect(intervalCount).toBe(0);
    const rendered = updates.length;

    // The directory store appears only once the sync layer discovers the
    // project. The registry signal, not a rebind poll, is what binds it.
    const rootSession = session('late');
    useGlobalSessionsStore.setState({
      activeSessions: [rootSession],
      entityById: new Map([[rootSession.sessionId, rootSession]]),
    });
    await act(async () => {
      childStores.ensureChild('/project', { bootstrap: false }).setState({
        session: [rootSession],
        session_status: { late: 'running' },
      });
    });
    await fireTimeouts();

    expect(updates.length).toBeGreaterThan(rendered);
    expect(updates[updates.length - 1]?.sessions.find((row) => row.id === 'late')?.status).toBe('busy');
    expect(intervalCount).toBe(0);
  });

  test('an unrelated child store field change does not flush the tray', async () => {
    const rootSession = session('root');
    useGlobalSessionsStore.setState({
      activeSessions: [rootSession],
      entityById: new Map([[rootSession.sessionId, rootSession]]),
    });
    const store = childStores.ensureChild('/project', { bootstrap: false });
    store.setState({ session: [rootSession], session_status: { root: 'idle' } });

    await act(async () => root.render(<Harness />));
    await fireTimeouts();
    const rendered = updates.length;

    // Streaming message traffic is the high-frequency write the old broad
    // subscription mirrored into tray work; none of it reaches the snapshot.
    await act(async () => {
      store.setState({ message: { root: [] } });
    });
    await fireTimeouts();

    expect(updates.length).toBe(rendered);
  });

  test('a runtime switch whose first global writes are reference-equal rebinds the tray to the new child stores', async () => {
    const rootSession = session('root');
    useGlobalSessionsStore.setState({
      activeSessions: [rootSession],
      entityById: new Map([[rootSession.sessionId, rootSession]]),
    });
    const firstStore = childStores.ensureChild('/project', { bootstrap: false });
    firstStore.setState({ session: [rootSession], session_status: { root: 'idle' } });

    await act(async () => root.render(<Harness />));
    await fireTimeouts();
    expect(updates.length).toBeGreaterThan(0);
    const baseline = updates.length;

    // The runtime switch replaces the ChildStoreManager wholesale (the keyed
    // SyncProvider remounts on the new endpoint) while the tray effect outlives
    // it. In the reference-equal case the switch's reset/discovery writes change
    // no state the wide-store subscriptions compare on, so nothing schedules the
    // flush that would re-resolve the child-store binding.
    let nextStores: ChildStoreManager | undefined;
    await act(async () => {
      switchRuntimeEndpoint({ apiBaseUrl: 'http://localhost:3001', runtimeKey: 'remote' });
      releaseActionDeps?.();
      nextStores = new ChildStoreManager();
      releaseActionDeps = installSyncActionDepsForTests(createSyncActionDeps({
        runtimeKey: getRuntimeKey(),
        childStores: nextStores,
        messageLoader: null,
        getDirectory: () => '/project',
      }));
    });
    await fireTimeouts();

    // Reference-equal writes: the stores re-publish the exact same references
    // the tray subscriptions already compare against, firing no subscription.
    const currentGlobal = useGlobalSessionsStore.getState();
    useGlobalSessionsStore.setState({
      activeSessions: currentGlobal.activeSessions,
      entityById: currentGlobal.entityById,
    });
    await fireTimeouts();
    expect(updates.length).toBe(baseline);

    // The run starting in the NEW runtime's directory store is what must reach
    // the tray. Without a rebind on the endpoint-changed signal the tray is
    // still subscribed to the disposed manager and never sees it.
    const storeB = nextStores!.ensureChild('/project', { bootstrap: false });
    await act(async () => {
      storeB.setState({ session: [rootSession], session_status: { root: 'running' } });
    });
    await fireTimeouts();

    expect(updates.length).toBeGreaterThan(baseline);
    expect(updates[updates.length - 1]?.sessions.find((row) => row.id === 'root')?.status).toBe('busy');
  });
});
