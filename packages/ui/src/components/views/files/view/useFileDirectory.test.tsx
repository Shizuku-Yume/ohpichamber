import { expect, test } from 'bun:test';
import React, { act } from 'react';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement, Event: browser.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const { createRoot } = await import('react-dom/client');
const { useFileDirectory } = await import('./useFileDirectory');

test('only reachable expanded folders are listed, refreshed and resumed while the phone tree is shown', async () => {
  const reads: string[] = [];
  const files = {
    listDirectory: async (path: string) => {
      reads.push(path);
      return { directory: path, entries: [] };
    },
    search: async () => [],
    createDirectory: async (path: string) => ({ success: true, path }),
  };
  const noop = () => {};
  const paths = ['/repo/src/a', '/repo/src', ...Array.from({ length: 1000 }, (_, i) => '/repo/closed/' + i)];
  const FolderTree = ({ covered, expanded = paths }: { covered: boolean; expanded?: string[] }) => {
    const treeScopeRef = React.useRef('scope');
    const activeFileLoadIdRef = React.useRef(0);
    const loadingFilePathRef = React.useRef<string | null>(null);
    const { refreshRoot } = useFileDirectory({
      fileDocument: { activeFileLoadIdRef, loadingFilePathRef, setFileError: noop, setFileContent: noop, setLoadedFilePath: noop, setDesktopImageSrc: noop },
      layout: { showMobilePageContent: covered, setShowMobilePageContent: noop },
      scope: { root: '/repo', treeActive: true, showHidden: false, showGitignored: false, fileScope: 'repo', treeScope: 'scope', treeScopeRef },
      tabs: { expandedPaths: expanded, removeExpandedPathsByPrefix: noop },
      files,
    });
    return <button type="button" onClick={() => void refreshRoot()} />;
  };
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = async (covered: boolean, expanded = paths) => {
    await act(async () => root.render(<FolderTree covered={covered} expanded={expanded} />));
  };
  try {
    await render(false);
    const expected = ['/repo', '/repo/src', '/repo/src/a'];
    expect(reads.length).toBe(expected.length);
    expect(reads.splice(0)).toEqual(expected);
    await act(async () => { host.querySelector('button')?.click(); });
    expect(reads.splice(0)).toEqual(expected);
    await render(true);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(reads).toEqual([]);
    await render(false);
    expect(reads.splice(0)).toEqual(expected);
    await render(false, ['/repo/src/a', '/repo/src', '/repo/next/child']);
    expect(reads).toEqual([]);
    await render(false, ['/repo/src/a', '/repo/src', '/repo/next/child', '/repo/next']);
    expect(reads).toEqual(['/repo/next', '/repo/next/child']);
  } finally {
    await act(async () => root.unmount());
  }
});
