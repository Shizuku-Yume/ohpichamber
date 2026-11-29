import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { CanonicalEvent, Session, SessionMetadataState, SessionSnapshot } from '@openchamber/agent-contract';
import type { CanonicalClient } from '@/api/canonicalClient';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useConfigStore } from '@/stores/useConfigStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { ChildStoreManager } from '../child-store';
import { installSessionMetadata } from '../event-reducer';
import { deferred, nativeClient, nativeHostSession, nativeSnapshot } from '../session-message-loader-test-fixtures';
import { handleEvents } from '../sync-context';
import { refreshSessionRecord, useSessionRecordDemand, useSessionRecordRefresh } from '../use-sync';

const DIRECTORY = '/repo';
const SESSION_ID = 'ses_record';

type RecordCall = { sessionID: string; directory?: string };
type Refresh = (sessionID: string, directory?: string) => Promise<void>;

const DOM_GLOBAL_NAMES = [
  'window',
  'document',
  'navigator',
  'Node',
  'Element',
  'HTMLElement',
  'Event',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

const installDom = () => {
  const win = new Window({ url: 'http://localhost' });
  const previous = DOM_GLOBAL_NAMES.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  const values = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of DOM_GLOBAL_NAMES) {
    Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true });
  }
  return {
    win,
    restore: () => {
      for (const [name, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
};

describe('useSessionRecordRefresh', () => {
  let dom: Window;
  let restoreDom: () => void;
  let root: Root;
  let calls: RecordCall[];
  const originalConnected = useConfigStore.getState().isConnected;

  const refresh: Refresh = async (sessionID, directory) => {
    calls.push({ sessionID, directory });
  };

  type View = {
    sessionID?: string | null;
    contextSourcesShown?: boolean;
    ownsContextSources?: boolean;
    hasSnapshot?: boolean;
  };

  const Harness = ({
    sessionID = SESSION_ID,
    contextSourcesShown = true,
    ownsContextSources = true,
    hasSnapshot = true,
  }: View) => {
    useSessionRecordDemand(sessionID, contextSourcesShown);
    useSessionRecordRefresh(
      { sessionID, directory: DIRECTORY, ownsContextSources, hasRenderableSnapshot: hasSnapshot },
      refresh,
    );
    return null;
  };

  const render = async (view: View = {}) => {
    await act(async () => {
      root.render(<Harness {...view} />);
    });
  };

  const read = { sessionID: SESSION_ID, directory: DIRECTORY };

  beforeEach(() => {
    calls = [];
    useConfigStore.setState({ isConnected: true });
    const installed = installDom();
    dom = installed.win;
    restoreDom = installed.restore;
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useConfigStore.setState({ isConnected: originalConnected });
    restoreDom();
    await dom.happyDOM.close();
  });

  test('reads a warm session once when its Context sources are shown', async () => {
    await render();
    await render();

    expect(calls).toEqual([read]);
  });

  test('does not read while Context sources are hidden, and reads once they are shown', async () => {
    await render({ contextSourcesShown: false });
    expect(calls).toEqual([]);

    await render();
    expect(calls).toEqual([read]);
  });

  test('a column that does not show Work Status, or is inactive, does not read', async () => {
    await render({ ownsContextSources: false });

    expect(calls).toEqual([]);
  });

  test('a cold open leaves the record to the session load, also once the snapshot becomes renderable', async () => {
    await render({ hasSnapshot: false });
    await render();

    expect(calls).toEqual([]);
  });

  test('leaving for a draft and coming back reads the session again', async () => {
    await render();
    await render({ sessionID: null });
    await render();

    expect(calls).toEqual([read, read]);
  });

  test('hiding Context sources ends the visit, so showing them again reads again', async () => {
    await render();
    await render({ contextSourcesShown: false });
    await render();

    expect(calls).toEqual([read, read]);
  });

  test('re-reads when network or connection reconnects while Context sources remain open', async () => {
    await render();
    expect(calls).toEqual([read]);

    await act(async () => {
      useConfigStore.setState({ isConnected: false });
      await Promise.resolve();
    });
    await act(async () => {
      useConfigStore.setState({ isConnected: true });
      await Promise.resolve();
    });
    expect(calls).toEqual([read, read]);

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    expect(calls).toEqual([read, read, read]);
  });
});

describe('refreshSessionRecord', () => {
  const cleanups: Array<() => void> = [];
  let run = 0;

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    useGlobalSessionsStore.getState().resetForRuntimeSwitch();
  });

  const links = (ids: number[]) => ({
    openchamber: {
      linked_issues: ids.map((n) => ({
        id: `issue-${n}`,
        kind: 'issue' as const,
        number: n,
        title: `Issue #${n}`,
        url: `https://github.com/org/repo/issues/${n}`,
        linkedAt: 1,
      })),
    },
  });

  const makeSnapshot = (title = 'Linked', headSequence = '4'): SessionSnapshot => {
    const snap = nativeSnapshot(SESSION_ID);
    snap.session = { ...snap.session, title, headSequence };
    return snap;
  };

  const makeSession = (ids: number[], metadataRevision = '1', title = 'Linked', archivedAt?: number): Session => {
    const base = nativeHostSession(makeSnapshot(title));
    const session: Session = {
      ...base,
      title,
      metadata: links(ids),
      metadataRevision,
      archiveRevision: '1',
    };
    if (archivedAt !== undefined) session.archivedAt = archivedAt;
    else delete session.archivedAt;
    return session;
  };

  const setup = (
    ids: number[],
    overrides: Partial<Pick<CanonicalClient, 'getSession' | 'getSessionMetadata'>> = {},
  ) => {
    run += 1;
    const directory = `/record-refresh-${run}`;
    const childStores = new ChildStoreManager();
    const store = childStores.ensureChild(directory, { bootstrap: false });
    const initial = makeSession(ids);
    store.setState({
      session: [initial],
      sessionTotal: 1,
      snapshot: { [SESSION_ID]: makeSnapshot() },
    });
    useGlobalSessionsStore.getState().upsertSession(initial);
    const client = Object.assign(nativeClient(), {
      getSession: async () => makeSnapshot(),
      getSessionMetadata: async () => ({ sessionId: SESSION_ID, revision: '1', metadata: links(ids) }),
      ...overrides,
    });
    cleanups.push(() => {
      childStores.disposeAll();
    });
    const receive = (event: CanonicalEvent) => handleEvents({ directory, sessionId: SESSION_ID }, [event], childStores);
    const start = () => refreshSessionRecord({
      childStores,
      sessionID: SESSION_ID,
      directory,
      runtimeKey: getRuntimeKey(),
      client,
    });
    return { directory, store, receive, start };
  };
  test('replaces a stale record and metadata with the server copy', async () => {
    const fetchedMeta: SessionMetadataState = {
      sessionId: SESSION_ID,
      revision: '3',
      metadata: links([1, 2]),
    };
    const { store, start } = setup([1], {
      getSession: async () => makeSnapshot('Fresh Title', '6'),
      getSessionMetadata: async () => fetchedMeta,
    });

    await start();

    const updated = store.getState().session[0];
    expect(updated?.title).toBe('Fresh Title');
    expect(updated?.metadata).toEqual(links([1, 2]));
    expect(updated?.metadataRevision).toBe('3');
    expect(useGlobalSessionsStore.getState().entityById.get(SESSION_ID)?.metadata).toEqual(links([1, 2]));
  });

  test('keeps a newer metadata update applied while the read was in flight', async () => {
    const gate = deferred<SessionMetadataState>();
    let reads = 0;
    const { store, start } = setup([1], {
      getSession: async () => makeSnapshot('Linked', '4'),
      getSessionMetadata: () => {
        reads += 1;
        return gate.promise;
      },
    });

    const done = start();
    for (let tick = 0; tick < 20 && reads === 0; tick += 1) await Promise.resolve();
    expect(reads).toBe(1);

    store.setState((state) => installSessionMetadata(state, {
      sessionId: SESSION_ID,
      revision: '5',
      metadata: links([1, 3]),
    }));
    gate.resolve({ sessionId: SESSION_ID, revision: '2', metadata: links([1]) });
    await done;

    expect(store.getState().session[0]?.metadata).toEqual(links([1, 3]));
    expect(store.getState().session[0]?.metadataRevision).toBe('5');
  });

  test('takes the fetched metadata when only title changed via live event while the read was in flight', async () => {
    const metaGate = deferred<SessionMetadataState>();
    let metaReads = 0;
    const { store, receive, start } = setup([1], {
      getSession: async () => makeSnapshot('Linked', '4'),
      getSessionMetadata: () => {
        metaReads += 1;
        return metaGate.promise;
      },
    });

    const done = start();
    for (let tick = 0; tick < 20 && metaReads === 0; tick += 1) await Promise.resolve();
    receive({
      type: 'session.updated',
      sessionId: SESSION_ID,
      epoch: 'epoch-a',
      sequence: '5',
      timestamp: 9,
      title: 'Live Title',
    });
    metaGate.resolve({ sessionId: SESSION_ID, revision: '3', metadata: links([1, 2]) });
    await done;

    const shown = store.getState().session[0];
    expect(shown?.metadata).toEqual(links([1, 2]));
    expect(shown?.title).toBe('Live Title');
  });

  test('keeps a local unlink written without bumping metadataRevision while the read was in flight', async () => {
    const metaGate = deferred<SessionMetadataState>();
    let metaReads = 0;
    const { store, start } = setup([1, 2], {
      getSession: async () => makeSnapshot('Linked', '4'),
      getSessionMetadata: () => {
        metaReads += 1;
        return metaGate.promise;
      },
    });

    const done = start();
    for (let tick = 0; tick < 20 && metaReads === 0; tick += 1) await Promise.resolve();
    store.setState({ session: [makeSession([1], '1')] });
    metaGate.resolve({ sessionId: SESSION_ID, revision: '2', metadata: links([1, 2]) });
    await done;

    expect(store.getState().session[0]?.metadata).toEqual(links([1]));
  });

  test('does not update a session marked archived while the read was in flight', async () => {
    const metaGate = deferred<SessionMetadataState>();
    const { store, start } = setup([1], {
      getSession: async () => makeSnapshot('Fresh', '5'),
      getSessionMetadata: () => metaGate.promise,
    });
    const before = store.getState().session;

    const done = start();
    useGlobalSessionsStore.getState().upsertSession(makeSession([1], '1', 'Linked', 99));
    metaGate.resolve({ sessionId: SESSION_ID, revision: '3', metadata: links([1, 2]) });
    await done;

    expect(store.getState().session).toBe(before);
  });

  test('does not read a session the store holds no record for, such as one still being created', async () => {
    const getSession = spyOn(nativeClient(), 'getSession');
    const getSessionMetadata = spyOn(nativeClient(), 'getSessionMetadata');
    const { store, start } = setup([1], { getSession, getSessionMetadata });
    store.setState({ session: [], sessionTotal: 0 });
    useGlobalSessionsStore.getState().resetForRuntimeSwitch();
    await start();

    expect(getSession).not.toHaveBeenCalled();
    expect(getSessionMetadata).not.toHaveBeenCalled();
  });

  test('a failed read leaves the shown record alone', async () => {
    const { store, start } = setup([1], {
      getSession: async () => { throw new Error('not found'); },
      getSessionMetadata: async () => { throw new Error('not found'); },
    });
    const before = store.getState().session;

    await start();

    expect(store.getState().session).toBe(before);
  });
});
