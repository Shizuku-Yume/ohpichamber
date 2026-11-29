import React, { act } from 'react';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import { ChildStoreManager } from '@/sync/child-store';
import { SessionMessageLoader } from '@/sync/session-message-loader';
import { SyncRuntimeContext, type SyncRuntime } from '@/sync/sync-runtime-context';
import { nativeClient } from '@/sync/session-message-loader-test-fixtures';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { MobileHeader } from './MobileHeader';

const HeaderIcon = () => null;
const noRunTitle = () => null;
const neverGitRepo = () => false;
// SAFETY: the header's selector reads only `state.directories`; the fake hands it an empty map, so the unprovided rest of the git store state is never observed.
const noGitChanges: NonNullable<Parameters<typeof MobileHeader>[0]['useGitChanges']> = (selector) => selector({ directories: new Map() } as Parameters<typeof selector>[0]);
const NoMetadataButton = () => null;
const NoSessionSwitcher = () => null;

let root: Root;
let host: HTMLElement;
let restoreGlobals: () => void;
let runtime: SyncRuntime;

beforeEach(() => {
  const dom = new Window();
  const globals = { window: dom, document: dom.document, HTMLElement: dom.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  restoreGlobals = () => {
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
  useDirectoryStore.setState({ currentDirectory: '/workspace' });
  const childStores = new ChildStoreManager();
  const client = nativeClient();
  runtime = {
    childStores,
    runtimeKey: 'mobile-header-test',
    client,
    messageLoader: new SessionMessageLoader(childStores, { client, runtimeKey: 'mobile-header-test' }),
    currentDirectory: { get: () => '/workspace', subscribe: () => () => { } },
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  runtime.messageLoader.dispose();
  runtime.childStores.disposeAll();
  host.remove();
  restoreGlobals();
});

test.each(['Open sessions and projects', 'Open workspace panel'])(
  'a tap without browser button focus records the %s opener before opening', (label) => {
    let focusedWhenOpened: Element | null = null;
    const onOpen = () => { focusedWhenOpened = document.activeElement; };
    act(() => root.render(
      <I18nProvider>
        <SyncRuntimeContext.Provider value={runtime}>
        <MobileHeader
          onOpenSessions={onOpen}
          onOpenWorkspace={onOpen}
          IconComponent={HeaderIcon}
          useRunTitle={noRunTitle}
          useGitRepoStatus={neverGitRepo}
          useGitChanges={noGitChanges}
          MetadataButton={NoMetadataButton}
          SessionSwitcher={NoSessionSwitcher}
        />
        </SyncRuntimeContext.Provider>
      </I18nProvider>,
    ));
    const button = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    expect(document.activeElement).toBe(document.body);
    act(() => button.click());
    expect(focusedWhenOpened === button).toBe(true);
  },
);
