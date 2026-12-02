import React, { act } from 'react';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { TurnDiffSchema, type TurnDiff } from '@ohpichamber/agent-contract';

import { useTurnFileMissedDetection } from './useMobileChangedFileOpen';
import type { TurnFileRequestState } from './useTurnFileRequestRouting';

const ROOT = '/repo';
const NESTED = '/repo/packages/nested';

let dom: Window;
let restoreGlobals: () => void;
let root: Root | null = null;
let host: HTMLElement;

const readyTurnDiff: TurnDiff = TurnDiffSchema.parse({
  sessionId: 'session_1',
  turnId: 'turn_1',
  state: 'ready',
  files: [{
    path: 'src/unrelated.ts',
    status: 'modified',
    additions: 1,
    deletions: 0,
    provenance: [{ tool: 'edit', agent: 'session', at: 1000 }],
    truncated: false,
    incomplete: false,
  }],
});

type ProbeState = {
  request: TurnFileRequestState | null;
  mode: string;
  currentDirectory: string | undefined;
  changeEntries: readonly { path: string }[];
  statusReady: boolean;
};

let state: ProbeState;
let selected: string[];
let workingDiffs: string[];
let requests: (TurnFileRequestState | null)[];

const Probe: React.FC = () => {
  useTurnFileMissedDetection({
    request: state.request,
    visible: true,
    mode: state.mode,
    routeType: 'list',
    navigationOwnerKey: 'owner',
    ownerKey: 'owner',
    turnDiffSettled: true,
    turnDiff: readyTurnDiff,
    turnFiles: [],
    rootDirectory: ROOT,
    turnDirectory: ROOT,
    statusReady: state.statusReady,
    currentDirectory: state.currentDirectory,
    changeEntries: state.changeEntries,
    repositoryOptions: [ROOT, NESTED],
    setRequest: (next) => { state.request = next; requests.push(next); },
    openWorkingDiff: (path) => { workingDiffs.push(path); },
    selectRepository: (repository) => { selected.push(repository); },
  });
  return null;
};

const render = async () => {
  await act(async () => { root!.render(<Probe />); });
};

beforeEach(() => {
  dom = new Window({ url: 'http://localhost/' });
  const globals = {
    window: dom, document: dom.document, HTMLElement: dom.HTMLElement, Element: dom.Element,
    Event: dom.Event, IS_REACT_ACT_ENVIRONMENT: true,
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
  state = {
    request: { file: 'packages/nested/src/changed.ts', sessionId: 'ses', directory: ROOT, panelSessionId: 'ses', turnId: 'turn_1' },
    mode: 'turn',
    currentDirectory: ROOT,
    changeEntries: [],
    statusReady: true,
  };
  selected = [];
  workingDiffs = [];
  requests = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
  root = null;
  restoreGlobals();
  await dom.happyDOM.abort();
});

test('a chip file a nested repository holds selects that repository instead of opening the raw file', async () => {
  await render();
  expect(selected).toEqual([NESTED]);
  expect(state.request?.repicked).toBe(true);
  expect(state.request?.missed).toBeUndefined();
  expect(workingDiffs).toEqual([]);

  // The surface re-reads the working list under the nested repository: the
  // file is there now and routes to its working diff.
  state.mode = 'working';
  state.currentDirectory = NESTED;
  state.changeEntries = [{ path: 'src/changed.ts' }];
  await render();
  expect(workingDiffs).toEqual(['src/changed.ts']);
  expect(state.request).toBeNull();
});

test('a repicked file the nested working list misses is marked missed once, never re-picked', async () => {
  await render();
  expect(selected).toEqual([NESTED]);
  state.mode = 'working';
  state.currentDirectory = NESTED;
  state.changeEntries = [];
  await render();
  expect(selected).toEqual([NESTED]);
  expect(state.request?.missed).toBe(true);
});

test('a file the selected repository itself holds routes to its working diff without a repick', async () => {
  state.request = { file: 'src/local.ts', sessionId: 'ses', directory: ROOT, panelSessionId: 'ses', turnId: 'turn_1' };
  state.changeEntries = [{ path: 'src/local.ts' }];
  await render();
  expect(selected).toEqual([]);
  expect(workingDiffs).toEqual(['src/local.ts']);
  expect(state.request).toBeNull();
});

test('a file no repository holds is marked missed without a selection change', async () => {
  state.request = { file: 'outside/none.ts', sessionId: 'ses', directory: ROOT, panelSessionId: 'ses', turnId: 'turn_1' };
  await render();
  expect(selected).toEqual([]);
  expect(state.request?.missed).toBe(true);
});
