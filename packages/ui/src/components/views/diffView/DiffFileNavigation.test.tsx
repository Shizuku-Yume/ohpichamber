import { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { FileEntry } from './types';

const withView = async (run: (container: HTMLDivElement, root: import('react-dom/client').Root) => Promise<void>) => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node, customElements: dom.customElements,
    CSSStyleSheet: dom.CSSStyleSheet, Event: dom.Event, CustomEvent: dom.CustomEvent, MouseEvent: dom.MouseEvent,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
    fetch: Object.assign(() => new Promise<Response>(() => {}), globalThis.fetch),
  };
  for (const [name, value] of Object.entries(globals)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const { createRoot } = await import('react-dom/client');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await run(container, root);
  } finally {
    await act(async () => root.unmount());
    await dom.happyDOM.abort();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
};

test('tree toggles stay put, header advances past marked files, revisions invalidate and reveals respect scroll', () =>
  withView(async (container, root) => {
    const { I18nProvider } = await import('@/lib/i18n');
    const { FileTree } = await import('./DiffFileNavigation');
    const { FileReviewToggle } = await import('./FileReviewToggle');
    const { useDiffReview } = await import('./useDiffReview');
    const entries: FileEntry[] = ['a.ts', 'b.ts', 'c.ts'].map((path) => ({
      path, index: ' ', working_dir: 'M', insertions: 1, deletions: 0, isNew: false,
    }));
    const selected: string[] = [];
    const select = (path: string) => { selected.push(path); };
    const View = ({ path, revision }: { path: string; revision: number }) => {
      const review = useDiffReview(entries, (file) => file.path === 'b.ts' ? String(revision) : '1', select);
      return <I18nProvider>
        <FileTree changedFiles={[...entries]} selectedFile={path} onSelectFile={select} review={review} />
        <header><FileReviewToggle path={path} reviewed={review.reviewed.has(path)} toggle={review.toggle} advance /></header>
      </I18nProvider>;
    };
    const render = (path: string, revision = 1) => act(async () => root.render(<View path={path} revision={revision} />));
    await render('a.ts');
    const treeButtons = container.querySelectorAll<HTMLButtonElement>('li button[aria-pressed]');
    expect(treeButtons).toHaveLength(3);
    const header = container.querySelector<HTMLButtonElement>('header button');
    const scroller = container.querySelector<HTMLElement>('.overlay-scrollbar-target');
    const last = container.querySelector<HTMLButtonElement>('button[title="c.ts"]');
    if (!scroller || !last || !header) throw new Error('expected a diff header and scrollable tree');
    scroller.getBoundingClientRect = () => new window.DOMRect(0, 10, 120, 100);
    last.getBoundingClientRect = () => new window.DOMRect(0, 210, 120, 20);
    await act(async () => treeButtons[1].click());
    expect(selected).toEqual([]);
    expect(treeButtons[1].getAttribute('aria-pressed')).toBe('true');
    await act(async () => header.click());
    expect(selected).toEqual(['c.ts']);
    expect(treeButtons[0].getAttribute('aria-pressed')).toBe('true');
    await render('c.ts');
    expect(scroller.scrollTop).toBe(160);
    scroller.scrollTop = 20;
    await render('c.ts', 2);
    expect(scroller.scrollTop).toBe(20);
    expect(treeButtons[0].getAttribute('aria-pressed')).toBe('true');
    expect(treeButtons[1].getAttribute('aria-pressed')).toBe('false');
    await act(async () => header.click());
    await act(async () => header.click());
    expect(selected).toEqual(['c.ts']);
    expect(treeButtons[2].getAttribute('aria-pressed')).toBe('false');
  }));

test('editor reads the clicked side, falls back to active side and never stores staged content as working', () =>
  withView(async (container, root) => {
    const { createWebAPIs } = await import('../../../../../web/src/api/index');
    const { useDiffViewEditor } = await import('./useDiffViewEditor');
    const base = createWebAPIs();
    const reads: string[] = [];
    const opened: string[] = [];
    const cache: string[] = [];
    const Editor = () => {
      const { handleOpenInEditor } = useDiffViewEditor({
        setDiffLayoutForAllFiles: () => {}, rootDirectory: '/repo', effectiveDirectory: '/repo',
        activeDiffStaged: true, setComparisonRetryRevision: () => {},
        setDiff: (_, path) => { cache.push(path); },
        openContextFileAtLine: (_, path, line) => { opened.push(path + ':' + line); },
        files: {
          ...base.files,
          statFile: async (path) => ({ path, isFile: true, size: 3 }),
          readFile: async (path) => ({ path, content: 'new' }),
        },
        git: {
          ...base.git,
          getGitDiff: async (_, options) => {
            reads.push('patch:' + options.staged);
            return { diff: options.staged ? '@@ -10 +10 @@\n-old\n+new\n' : '@@ -20 +20 @@\n-old\n+new\n', submodule: null };
          },
          getGitFileDiff: async (_, options) => {
            reads.push('full:' + options.staged);
            return { path: options.path, original: 'old', modified: 'new', submodule: null };
          },
        },
      });
      return <>
        <button type="button" onClick={() => handleOpenInEditor('a.ts', null)} />
        <button type="button" onClick={() => handleOpenInEditor('b.ts', null, false)} />
      </>;
    };
    await act(async () => root.render(<Editor />));
    for (const button of container.querySelectorAll('button')) await act(async () => button.click());
    expect(reads).toEqual(['patch:true', 'full:true', 'patch:false', 'full:false']);
    expect(cache).toEqual(['b.ts']);
    expect(opened).toEqual(['/repo/a.ts:10', '/repo/b.ts:20']);
  }));
