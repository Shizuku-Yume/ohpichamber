import React, { act } from 'react';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { Session } from '@openchamber/agent-contract';

// The header's own chrome is not under test; the stores are real.
mock.module('@/components/icon/Icon', () => ({ Icon: () => null }));
mock.module('@/lib/multirun/useMultiRuns', () => ({ useMultiRunTitle: () => null }));
mock.module('@/stores/useGitStore', () => ({ useGitStore: () => false, useIsGitRepo: () => false }));
mock.module('./MobileSessionMetadata', () => ({ MobileSessionMetadataButton: () => null }));
mock.module('./MobileSessionSwitcher', () => ({ MobileSessionSwitcher: () => null }));

import { I18nProvider } from '@/lib/i18n';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { ChildStoreManager } from '@/sync/child-store';
import { SessionMessageLoader } from '@/sync/session-message-loader';
import { SyncRuntimeContext, type SyncRuntime } from '@/sync/sync-runtime-context';
import { nativeClient } from '@/sync/session-message-loader-test-fixtures';
import { MobileHeader } from './MobileHeader';

const DIR = '/workspace';
const ID = 'ses_selected';

const session = (title: string | undefined, id = ID, directory = DIR): Session => {
  const base: Session = {
    sessionId: id,
    projectId: 'proj_1',
    workspaceId: directory,
    displayPath: directory,
    rootSessionId: id,
    createdAt: 1,
    updatedAt: 1,
    epoch: 'epoch_1',
    headSequence: '1',
    runtimeStatus: 'idle',
    activeRunId: null,
    mode: { kind: 'main' },
    metadata: null,
    metadataRevision: '0',
    archiveRevision: '1',
  };
  if (title !== undefined) base.title = title;
  return base;
};

let dom: Window;
let root: Root;
let host: HTMLElement;
let runtime: SyncRuntime;
let restoreGlobals: () => void;

const renderHeader = async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <SyncRuntimeContext.Provider value={runtime}>
          <MobileHeader onOpenSessions={() => { }} onOpenWorkspace={() => { }} />
        </SyncRuntimeContext.Provider>
      </I18nProvider>,
    );
  });
};

const seedLive = (records: Session[], directory = DIR) => {
  const store = runtime.childStores.ensureChild(directory, { bootstrap: false });
  store.setState({ session: records });
};

/** The title the header's session button shows. */
const visibleTitle = () => {
  const button = host.querySelector<HTMLButtonElement>('header button[aria-haspopup="dialog"]');
  return button?.textContent?.trim() ?? null;
};

beforeEach(() => {
  dom = new Window();
  const globals = {
    window: dom, document: dom.document, HTMLElement: dom.HTMLElement, Element: dom.Element,
    Event: dom.Event, CustomEvent: dom.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
  };
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  restoreGlobals = () => {
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
  const childStores = new ChildStoreManager();
  const client = nativeClient();
  runtime = {
    childStores,
    runtimeKey: 'mobile-header-title-test',
    client,
    messageLoader: new SessionMessageLoader(childStores, { client, runtimeKey: 'mobile-header-title-test' }),
    currentDirectory: { get: () => DIR, subscribe: () => () => { } },
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useSessionUIStore.setState({ currentSessionId: ID, currentSessionDirectory: DIR });
  useDirectoryStore.setState({ currentDirectory: DIR });
  useGlobalSessionsStore.getState().resetForRuntimeSwitch();
});

afterEach(async () => {
  await act(async () => root.unmount());
  runtime.messageLoader.dispose();
  runtime.childStores.disposeAll();
  host.remove();
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
  useGlobalSessionsStore.getState().resetForRuntimeSwitch();
  restoreGlobals();
  await dom.happyDOM.abort();
});

test('uses the global title while the directory record is missing, then the live record wins', async () => {
  await renderHeader();
  // No records anywhere: untitled.
  expect(visibleTitle()).toBe('Untitled session');
  // The global entity arrives first (the switcher already reads it): the
  // header shows it instead of flickering to the fallback.
  await act(async () => useGlobalSessionsStore.getState().upsertSession(session('  Global title  ')));
  expect(visibleTitle()).toBe('Global title');
  // Once the directory's live record exists, it owns the title.
  await act(async () => seedLive([session('Live rename')]));
  expect(visibleTitle()).toBe('Live rename');
});

test('a blank live title drops the cached global copy instead of showing a stale name', async () => {
  useGlobalSessionsStore.getState().upsertSession(session('Stale title'));
  await renderHeader();
  expect(visibleTitle()).toBe('Stale title');
  await act(async () => seedLive([session('   ')]));
  expect(visibleTitle()).toBe('Untitled session');
  await act(async () => seedLive([session(undefined)]));
  expect(visibleTitle()).toBe('Untitled session');
});

test('a removed live record falls back to the global title again', async () => {
  useGlobalSessionsStore.getState().upsertSession(session('Global title'));
  await act(async () => seedLive([session('Live title')]));
  await renderHeader();
  expect(visibleTitle()).toBe('Live title');
  await act(async () => seedLive([]));
  expect(visibleTitle()).toBe('Global title');
});

test('the runtime-switch reset removes the fallback', async () => {
  useGlobalSessionsStore.getState().upsertSession(session('Cached title'));
  await renderHeader();
  expect(visibleTitle()).toBe('Cached title');
  await act(async () => useGlobalSessionsStore.getState().resetForRuntimeSwitch());
  expect(visibleTitle()).toBe('Untitled session');
});

test('a different selection follows its own global title', async () => {
  useGlobalSessionsStore.getState().upsertSession(session('First title'));
  await renderHeader();
  expect(visibleTitle()).toBe('First title');
  await act(async () => {
    useGlobalSessionsStore.getState().upsertSession(session('Second title', 'ses_other'));
    useSessionUIStore.setState({ currentSessionId: 'ses_other' });
  });
  expect(visibleTitle()).toBe('Second title');
});

test('leaving the session for a new-session draft shows the draft label', async () => {
  useGlobalSessionsStore.getState().upsertSession(session('Global title'));
  await renderHeader();
  expect(visibleTitle()).toBe('Global title');
  await act(async () => useSessionUIStore.setState((state) => ({
    currentSessionId: null,
    newSessionDraft: { ...state.newSessionDraft, open: true },
  })));
  expect(visibleTitle()).toBe('New session');
});
