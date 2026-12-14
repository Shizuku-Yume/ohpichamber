import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { FilesAPI } from '@/lib/api/types';

const dom = new Window({ url: 'http://localhost' });
const globals = {
  window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage, Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node, Event: dom.Event,
  CustomEvent: dom.CustomEvent, requestAnimationFrame: (callback: (time: number) => void) => { queueMicrotask(() => callback(0)); return 0; },
  cancelAnimationFrame: () => undefined, IS_REACT_ACT_ENVIRONMENT: true,
  fetch: () => new Promise<Response>(() => undefined),
};
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries(globals)) {
  originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

// The stores and React DOM capture the browser globals on import.
const { createRoot } = await import('react-dom/client');
const { createWebAPIs } = await import('../../../../../../web/src/api/index');
const { useFilesViewTabsStore } = await import('@/stores/useFilesViewTabsStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { toast } = await import('@/components/ui');
const { useFileTabs } = await import('./useFileTabs');
const { useFileDocument } = await import('./useFileDocument');
const { useFileDraft, useFileSaving, hasFileDraft } = await import('./useFileSaving');
const { useFileDiagram, useFileViewModes } = await import('./useFilePreviewModes');
const { useFileCloseState } = await import('./useFileClosing');
const { useFileOpening } = await import('./useFileOpening');
const { useFileFreshness } = await import('./useFileFreshness');

const ROOT = '/repo';
const A = '/repo/notes/a.txt';
const B = '/repo/notes/b.txt';
const disk = new Map<string, string>();
const reads: string[] = [];
const writes: string[] = [];
const web = createWebAPIs();
let holdStat = false;
let releaseStat: () => void;
const files: FilesAPI = {
  ...web.files,
  readFile: async (path, options) => {
    if (hasFileDraft(options?.directory ?? '', path)) expect(options?.fresh).toBe(true);
    reads.push(path);
    return { path, content: disk.get(path) ?? '' };
  },
  statFile: async (path) => {
    const stat = { path, size: disk.get(path)?.length ?? 0, isFile: true, mtimeMs: writes.length };
    if (holdStat) {
      holdStat = false;
      await new Promise<void>((resolve) => { releaseStat = resolve; });
    }
    return stat;
  },
  writeFile: async (path, content, options) => {
    expect(options).toEqual({ directory: ROOT, mustExist: true });
    writes.push(path);
    disk.set(path, content);
    return { success: true, path };
  },
};
const noop = () => undefined;
const t = (key: string) => key;
type Editor = {
  draft: ReturnType<typeof useFileDraft>;
  document: ReturnType<typeof useFileDocument>;
  saving: ReturnType<typeof useFileSaving>;
  opening: ReturnType<typeof useFileOpening>;
};
let editor: Editor;
function Probe({ root }: { root: string }) {
  const scope = { root, fileScopeRef: React.useRef(root), treeActive: false };
  const tabs = useFileTabs({ scope });
  const fileDocument = useFileDocument({ scope });
  const draft = useFileDraft();
  const diagram = useFileDiagram();
  const viewModes = useFileViewModes();
  const closeState = useFileCloseState();
  const fileSaving = useFileSaving({ diagram, draft, fileDocument, scope, tabs, files, t });
  const opening = useFileOpening({
    closeState, diagram, draft,
    fileDirectory: { loadDirectory: async () => undefined, loadedDirsRef: React.useRef(new Set<string>()) },
    fileDocument, fileSaving, layout: { setShowMobilePageContent: noop }, scope,
    search: { searchQuery: '', setSearchQuery: noop }, tabs, viewModes, isMobile: false, runtime: web.runtime, t, visible: true,
  });
  useFileFreshness({ diagram, draft, fileDocument, fileSaving, scope, tabs, t, visible: true });
  editor = { draft, document: fileDocument, saving: fileSaving, opening };
  return null;
}

let mount: ReturnType<typeof createRoot>;
const show = async (path: string, root = ROOT, endpoint = 'http://localhost:1111') => {
  await act(async () => {
    Object.assign(window, { __OHPICHAMBER_API_BASE_URL__: endpoint });
    useFilesViewTabsStore.getState().addOpenPath(root, path);
    useFilesViewTabsStore.getState().setSelectedPath(root, path);
    mount.render(<Probe key={endpoint + root} root={root} />);
  });
  expect(editor.document.loadedFilePath).toBe(path);
};
const type = async (text: string) => { await act(async () => editor.draft.setDraftContent(text)); };
const poll = async () => {
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
};

beforeEach(async () => {
  disk.set(A, 'alpha\r\n');
  disk.set(B, 'bravo\n');
  reads.length = 0;
  writes.length = 0;
  holdStat = false;
  useFilesViewTabsStore.setState({ byRoot: {} });
  useUIStore.setState({ autoSaveEnabled: false });
  mount = createRoot(document.createElement('div'));
  await show(A);
});

afterEach(async () => {
  await act(async () => mount.unmount());
});

afterAll(() => {
  for (const [name, value] of originals) {
    if (value) Object.defineProperty(globalThis, name, value);
    else Reflect.deleteProperty(globalThis, name);
  }
  dom.close();
});

test('reselecting the same file does not turn a navigation reset into an empty edit', async () => {
  await act(async () => editor.opening.handleSelectFile({ type: 'file', path: A, name: 'a.txt' }));
  expect(editor.document.loadedFilePath).toBe(A);
  expect(editor.draft.draftContent).toBe('alpha\n');
  expect(hasFileDraft(ROOT, A)).toBe(false);
});

test('keeps even empty edits across tabs and remounts, but isolates endpoints and roots', async () => {
  await type('');
  await show(B);
  expect(editor.draft.draftContent).toBe('bravo\n');
  await show(A, '/repo/notes');
  expect(editor.draft.draftContent).toBe('alpha\n');
  await show(A, ROOT, 'http://localhost:2222');
  expect(editor.draft.draftContent).toBe('alpha\n');
  await show(A);
  expect(editor.draft.draftContent).toBe('');
  expect(editor.saving.isDirty).toBe(true);
  await type(editor.document.fileContent);
  await show(B);
  await show(A);
  expect(editor.draft.draftContent).toBe('alpha\n');
  expect(writes).toEqual([]);
});

test('warns on a conflicting disk change and refuses to autosave over it', async () => {
  const warning = spyOn(toast, 'warning').mockImplementation(() => 'warn');
  try {
    await type('mine');
    await show(B);
    disk.set(A, 'theirs');
    await show(A);
    expect(editor.draft.draftContent).toBe('mine');
    expect(editor.document.fileContent).toBe('theirs');
    expect(warning).toHaveBeenCalledWith(expect.stringContaining(A));
    expect(await editor.saving.saveDraft('auto')).toBe(false);
    expect(writes).toEqual([]);
    await type('theirs');
    expect(hasFileDraft(ROOT, A)).toBe(false);
  } finally {
    warning.mockRestore();
  }
});

test('a large autosave stays mounted when its watcher wins the race against the post-write stat', async () => {
  const large = 'x'.repeat(250_000);
  disk.set(B, large);
  await show(B);
  const before = reads.length;
  await type(large + ' changed');
  holdStat = true;
  let saving: Promise<boolean> = Promise.resolve(false);
  await act(async () => { saving = editor.saving.saveDraft('auto'); });
  expect(editor.saving.isDirty).toBe(true);
  expect(disk.get(B)).toBe(large + ' changed');
  await poll();
  await act(async () => { releaseStat(); await saving; });
  await poll();
  expect(editor.document.loadedFilePath).toBe(B);
  expect(editor.saving.isDirty).toBe(false);
  expect(reads.length).toBe(before);
});

test('late metadata cannot replace a new tab or erase text typed during a save', async () => {
  await type('first\n');
  holdStat = true;
  let saving: Promise<boolean> = Promise.resolve(false);
  await act(async () => { saving = editor.saving.saveDraft(); });
  expect(disk.get(A)).toBe('first\r\n');
  await type('second\n');
  await show(B);
  await act(async () => { releaseStat(); await saving; });
  expect(editor.document.lastLoadedFileStatRef.current?.path).toBe(B);
  expect(editor.draft.draftContent).toBe('bravo\n');
  await show(A);
  expect(editor.draft.draftContent).toBe('second\n');
  expect(editor.saving.isDirty).toBe(true);
  await act(async () => { expect(await editor.saving.saveDraft('auto')).toBe(true); });
  expect(disk.get(A)).toBe('second\r\n');
});

test('switching files flushes a pending autosave only for its original file', async () => {
  await act(async () => useUIStore.setState({ autoSaveEnabled: true }));
  await type('flush on change\n');
  await show(B);
  expect(writes).toEqual([A]);
  expect(disk.get(A)).toBe('flush on change\r\n');
  expect(editor.draft.draftContent).toBe('bravo\n');
  await show(A);
  expect(editor.saving.isDirty).toBe(false);
});

test('an old watcher stat arriving after autosave cannot evict a large document', async () => {
  const large = 'z'.repeat(250_000);
  disk.set(B, large);
  await show(B);
  const before = reads.length;
  holdStat = true;
  await poll();
  await type(large + ' after');
  await act(async () => { expect(await editor.saving.saveDraft('auto')).toBe(true); });
  await act(async () => releaseStat());
  expect(editor.document.loadedFilePath).toBe(B);
  expect(editor.document.lastLoadedFileStatRef.current?.size).toBe(large.length + 6);
  expect(reads.length).toBe(before);
});
