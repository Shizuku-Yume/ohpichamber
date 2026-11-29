import React, { act } from 'react';
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { FilesAPI } from '@/lib/api/types';

import { toast } from '@/components/ui';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import type { RuntimeAPIs } from '@/lib/api/types';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { DedicatedMobileAppProvider, type MobileAppActions } from '@/apps/mobileAppContext';
import { useMobileChangedFileOpen } from './useMobileChangedFileOpen';
import type { TurnFileRequestState } from './useTurnFileRequestRouting';

const ROOT = '/repo';
const CHIP = `${ROOT}/notes/idea.md`;

const createFiles = (overrides: Partial<FilesAPI>): FilesAPI => ({
  listDirectory: async () => ({ directory: ROOT, entries: [] }),
  search: async () => [],
  createDirectory: async (path) => ({ success: true, path }),
  ...overrides,
});

const presentFile = (content: string) => createFiles({
  statFile: async (path) => ({ path, isFile: true, size: content.length }),
  readFile: async (path) => ({ content, path }),
});

type HarnessOptions = {
  files: FilesAPI;
  request: (TurnFileRequestState & { missed?: boolean }) | null;
  visible?: boolean;
};

let dom: Window;
let restoreGlobals: () => void;
let root: Root | null = null;
let host: HTMLElement;
let toastError: ReturnType<typeof spyOn>;
let filesOpened: number;
let cleared: number;
let workingListShown: number;
let actions: MobileAppActions;

const missedRequest = (overrides: Partial<TurnFileRequestState> = {}): TurnFileRequestState & { missed: boolean } => ({
  file: 'notes/idea.md',
  sessionId: 'ses_turn',
  directory: ROOT,
  panelSessionId: 'ses_turn',
  turnId: 'turn_1',
  missed: true,
  ...overrides,
});

const Probe: React.FC<{ request: HarnessOptions['request']; visible: boolean }> = ({ request, visible }) => {
  useMobileChangedFileOpen({
    request,
    rootDirectory: ROOT,
    visible,
    clearRequest: () => { cleared += 1; },
    showWorkingList: () => { workingListShown += 1; },
  });
  return null;
};

const renderProbe = async (request: HarnessOptions['request'], visible = true) => {
  await act(async () => {
    root?.render(
      // SAFETY: the probe only reads the files API; no other runtime method is reachable from this surface.
      <RuntimeAPIContext.Provider value={{ files: filesForTest } as RuntimeAPIs}>
        <DedicatedMobileAppProvider actions={actions}>
          <Probe request={request} visible={visible} />
        </DedicatedMobileAppProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
};

let filesForTest: FilesAPI = presentFile('note\n');
const openTabs = () => (useUIStore.getState().contextPanelByDirectory[ROOT]?.tabs ?? [])
  .filter((tab) => tab.mode === 'file')
  .map((tab) => tab.targetPath);

beforeEach(() => {
  dom = new Window({ url: 'http://localhost/' });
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
  useUIStore.setState({ contextPanelByDirectory: {} });
  useSessionUIStore.setState({ currentSessionId: 'ses_turn' });
  toastError = spyOn(toast, 'error').mockImplementation(() => 'toast');
  filesOpened = 0;
  cleared = 0;
  workingListShown = 0;
  actions = {
    openChanges: () => { },
    openFiles: () => { filesOpened += 1; },
    openSourceBoard: () => { },
    openPlan: () => { },
    openReceivedPage: () => { },
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
  root = null;
  toastError.mockRestore();
  restoreGlobals();
  await dom.happyDOM.abort();
});

test('a missed chip inside the session folder opens the file and brings Files forward', async () => {
  filesForTest = presentFile('note\n');
  await renderProbe(missedRequest());
  await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  expect(openTabs()).toEqual([CHIP]);
  expect(filesOpened).toBe(1);
  expect(cleared).toBe(1);
  expect(workingListShown).toBe(0);
  expect(toastError).not.toHaveBeenCalled();
});

test('a file the open refuses ends on the working list without Files', async () => {
  filesForTest = createFiles({
    statFile: async () => { throw new Error('File not found'); },
    readFile: async (path) => ({ content: '', path }),
  });
  await renderProbe(missedRequest());
  await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  expect(openTabs()).toEqual([]);
  expect(filesOpened).toBe(0);
  expect(cleared).toBe(0);
  expect(workingListShown).toBe(1);
  expect(toastError).toHaveBeenCalledTimes(1);
});

test('a file outside the session folder ends on the working list without a read', async () => {
  filesForTest = presentFile('note\n');
  await renderProbe(missedRequest({ file: '../../outside/idea.md' }));
  await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  expect(openTabs()).toEqual([]);
  expect(filesOpened).toBe(0);
  expect(workingListShown).toBe(1);
  expect(toastError).not.toHaveBeenCalled();
});

test('a read ending after the surface hid opens nothing', async () => {
  const { promise, resolve: resolveRead } = Promise.withResolvers<{ content: string; path: string }>();
  filesForTest = createFiles({
    statFile: async (path) => ({ path, isFile: true, size: 4 }),
    readFile: () => promise,
  });
  await renderProbe(missedRequest());
  // The drawer closes while the read is in flight.
  await renderProbe(missedRequest(), false);
  await act(async () => { resolveRead({ content: 'note\n', path: CHIP }); });
  await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  expect(openTabs()).toEqual([]);
  expect(filesOpened).toBe(0);
  expect(toastError).not.toHaveBeenCalled();
});

test('a request the lists still own (not missed) opens nothing', async () => {
  filesForTest = presentFile('note\n');
  const unmissed = { ...missedRequest(), missed: undefined };
  await renderProbe(unmissed);
  await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  expect(openTabs()).toEqual([]);
  expect(filesOpened).toBe(0);
});
