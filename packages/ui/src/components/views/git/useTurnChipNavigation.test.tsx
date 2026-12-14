import { afterEach, beforeEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { FilesAPI, GitStatus } from '@/lib/api/types';
import { useGitStore } from '@/stores/useGitStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useTurnChipNavigation } from './useTurnChipNavigation';

type Options = Parameters<typeof useTurnChipNavigation>[0];
const browser = new Window({ url: 'http://localhost/' });
const globals = {
  window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
  Node: browser.Node, Element: browser.Element, Event: browser.Event, IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map<string, PropertyDescriptor | undefined>();
const root = '/work';
const repo = '/work/app';
const chip = (file: string) => ({ file, sessionId: 'session', panelSessionId: 'session' });
const clean: GitStatus = { current: 'main', tracking: null, unborn: false, aheadBase: null, ahead: 0, behind: 0, files: [], isClean: true };
const reads: string[] = [];
const requests: unknown[] = [];
const revealed: string[] = [];
const files: FilesAPI = {
  listDirectory: async () => ({ directory: root, entries: [] }),
  search: async () => [],
  createDirectory: async path => ({ success: true, path }),
  statFile: async path => ({ path, isFile: true, size: 1 }),
  readFile: async path => { reads.push(path); return { content: 'x', path }; },
};
const options: Options = {
  visible: true, isTurnScope: true, currentSessionId: 'session', turnDiffSettled: true,
  rootDirectory: root, effectiveDirectory: root, rootIsGitRepo: true, nestedRepos: [repo], repositoryOptions: [root, repo],
  files, git: { getGitStatus: async (...args) => { requests.push(args); return clean; } },
  lastTurnDiffs: [], reveal: file => { revealed.push(file); },
};
const Probe = (props: Options) => { useTurnChipNavigation(props); return null; };
let view: Root;
const render = async (props: Partial<Options> = {}) => {
  await act(async () => { view.render(<Probe {...options} {...props} />); });
};

beforeEach(() => {
  for (const [key, value] of Object.entries(globals)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  view = createRoot(document.createElement('div'));
  reads.length = requests.length = revealed.length = 0;
  useSessionUIStore.setState({ currentSessionId: 'session' });
  useUIStore.setState({ pendingTurnDiffFile: chip('app/src/file.ts'), pendingDiffFile: null, contextPanelByDirectory: {} });
});

afterEach(async () => {
  await act(async () => { view.unmount(); });
  useGitStore.setState({ nestedRepoSelection: new Map() });
  useUIStore.setState({ pendingTurnDiffFile: null, pendingDiffFile: null, pendingDiffScope: null, contextPanelByDirectory: {} });
  useSessionUIStore.setState({ currentSessionId: null });
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('a turn row wins; a committed file instead opens after fresh status on the deepest repository', async () => {
  await render({ lastTurnDiffs: [{ file: 'app/src/file.ts' }] });
  expect(revealed).toEqual(['app/src/file.ts']);
  expect(requests).toEqual([]);
  await act(async () => { useUIStore.getState().setPendingTurnDiffFile(chip('app/src/committed.ts')); });
  expect(requests).toEqual([[repo, { mode: 'light', fresh: true }]]);
  expect(reads).toEqual(['/work/app/src/committed.ts']);
  expect(useUIStore.getState().contextPanelByDirectory[root]?.tabs.some(tab => tab.targetPath === reads[0])).toBe(true);
  expect(useUIStore.getState().pendingTurnDiffFile).toBeNull();
  expect(useUIStore.getState().pendingDiffFile).toBeNull();
});

test('a rename follows the destination in working changes, not the obsolete source', async () => {
  await render({ git: { getGitStatus: async () => ({
    ...clean, files: [{ path: 'src/moved.ts', previousPath: 'src/file.ts', index: 'R', working_dir: ' ' }],
  }) } });
  expect(useGitStore.getState().nestedRepoSelection.get(root)).toBe(repo);
  expect(useUIStore.getState().pendingDiffFile).toBe('/work/app/src/moved.ts');
  expect(useUIStore.getState().pendingDiffScope).toBe('working');
  expect(reads).toEqual([]);
});

for (const path of ['src/file.ts', 'src/']) {
  test('keeps working status for a listed file or untracked parent: ' + path, async () => {
    await render({ git: { getGitStatus: async () => ({ ...clean, files: [{ path, index: '?', working_dir: '?' }] }) } });
    expect(useUIStore.getState().pendingDiffFile).toBe('/work/app/src/file.ts');
    expect(reads).toEqual([]);
  });
}

test('a failed status is not proof of a clean file', async () => {
  await render({ git: { getGitStatus: async () => { throw new Error('unavailable'); } } });
  expect(useUIStore.getState().pendingDiffFile).toBe('/work/app/src/file.ts');
  expect(reads).toEqual([]);
});

test('waits for nested discovery and refuses a path outside the root', async () => {
  await render({ nestedRepos: undefined });
  expect(requests).toEqual([]);
  await render();
  expect(reads).toEqual(['/work/app/src/file.ts']);
  await act(async () => { useUIStore.getState().setPendingTurnDiffFile(chip('/work/app/../../other/file.ts')); });
  expect(requests).toHaveLength(1);
  expect(reads).toHaveLength(1);
});

test('a stale status cannot consume a later click or open the previous file', async () => {
  const stale = Promise.withResolvers<GitStatus>();
  let first = true;
  await render({ git: { getGitStatus: async () => {
    if (first) { first = false; return stale.promise; }
    return clean;
  } } });
  await act(async () => { useUIStore.getState().setPendingTurnDiffFile(chip('app/new.ts')); });
  await act(async () => { stale.resolve(clean); });
  expect(reads).toEqual(['/work/app/new.ts']);
  expect(useUIStore.getState().pendingTurnDiffFile).toBeNull();
});

test('a changed session invalidates pending status before any file is read', async () => {
  const stale = Promise.withResolvers<GitStatus>();
  await render({ git: { getGitStatus: async () => stale.promise } });
  useSessionUIStore.setState({ currentSessionId: 'another' });
  await act(async () => { stale.resolve(clean); });
  expect(reads).toEqual([]);
  expect(useUIStore.getState().pendingDiffFile).toBeNull();
});
