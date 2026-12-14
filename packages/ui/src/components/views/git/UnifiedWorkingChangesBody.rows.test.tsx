import { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { GitStatus } from '@/lib/api/types';
import type { WorkingChangesGroupConfig } from './UnifiedWorkingChangesBody';

const DIRECTORY = '/repo-working-rows';
const FILES: GitStatus['files'] = [
  { path: 'src/first.ts', index: ' ', working_dir: 'M' },
  { path: 'src/second.ts', index: ' ', working_dir: 'M' },
  ...Array.from({ length: 100 }, (_, i) => ({ path: `file${i}.ts`, index: ' ', working_dir: 'M' })),
];
const statsOf = (first: number): GitStatus['diffStats'] => ({
  staged: {},
  working: { 'src/first.ts': { insertions: first, deletions: 1 }, 'src/second.ts': { insertions: 2, deletions: 2 } },
});

test('narrow rows show fresh line counts and call the latest handlers after the body re-renders', async () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage, getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const domClasses = Object.fromEntries(Object.getOwnPropertyNames(dom)
    .filter((name) => /^(?:HTML\w*|SVG\w*)Element$|^\w*Event$|^(?:Element|Node|Text|Document|DocumentFragment|ShadowRoot|DOMRect|MutationObserver|ResizeObserver|IntersectionObserver|CSSStyleSheet|customElements)$/.test(name))
    .map((name) => [name, Object.getOwnPropertyDescriptor(dom, name)?.value]));
  for (const [name, value] of Object.entries({ ...domClasses, ...globals })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(() => new Promise<Response>(() => {}), originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { canonicalClient } = await import('@/api/canonicalClient');
  const { SyncProvider } = await import('@/sync/sync-context');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { UnifiedWorkingChangesBody } = await import('./UnifiedWorkingChangesBody');

  const staged: string[] = [];
  const expanded: string[] = [];
  const selected: string[] = [];
  const groupWith = (label: string): WorkingChangesGroupConfig => ({
    id: 'unstaged', title: 'Changes', entries: FILES, statsScope: 'working', actionSymbol: '+',
    actionAllLabel: 'Stage all', getActionLabel: (path) => `Stage ${path}`,
    onActionFile: (path) => staged.push(`${label}:${path}`), onActionAll: () => {}, onViewDiff: () => {}, onRevertFile: () => {},
  });
  const noop = () => {};
  const apis = createWebAPIs();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (group: WorkingChangesGroupConfig, diffStats: GitStatus['diffStats'], label: string) => act(async () => {
    root.render(<SyncProvider client={canonicalClient} directory={DIRECTORY}><I18nProvider><RuntimeAPIContext.Provider value={apis}>
      <UnifiedWorkingChangesBody
        directory={DIRECTORY} visible isWide={false} groups={[group]} diffStats={diffStats}
        revertingPaths={new Set()} isRevertingAll={false} hasPendingIndexMutation={false}
        onRevertAll={noop} onRevertDirectory={noop} getLayoutForFile={() => 'inline'}
        diffWrapLines={false} diffHideWhitespace={false} workingTreeRevision={0} fileRefreshNonce={new Map()}
        focusRequest={null} expandedKeys={new Set()}
        onToggleExpandedKey={(key, next) => { if (next) expanded.push(`${label}:${key}`); }}
        selectedEntry={null} onSelectEntry={(entry) => selected.push(`${label}:${entry.path}`)}
        openingEditorFilePath={null} onOpenInEditor={noop} commitSlot={null}
      />
    </RuntimeAPIContext.Provider></I18nProvider></SyncProvider>);
  });
  const row = (path: string) => container.querySelector<HTMLElement>(`[data-working-path="${path}"]`);

  try {
    await render(groupWith('old'), statsOf(5), 'old');
    expect(row('src/first.ts')?.textContent).toContain('+5');
    expect(container.querySelectorAll('[data-working-path]')).toHaveLength(102);
    expect(container.querySelectorAll('[data-working-path] button[aria-label^="Stage "]')).toHaveLength(40);

    // A status refresh: new group and stats objects, one count changed.
    await render(groupWith('new'), statsOf(9), 'new');
    expect(row('src/first.ts')?.textContent).toContain('+9');
    expect(row('src/second.ts')?.textContent).toContain('+2');

    await act(async () => row('src/second.ts')?.querySelector<HTMLButtonElement>('button[aria-label="Stage src/second.ts"]')?.click());
    expect(staged).toEqual(['new:src/second.ts']);

    await act(async () => row('src/first.ts')?.querySelector<HTMLElement>('[role="button"][aria-expanded]')?.click());
    expect(expanded).toEqual(['new:unstaged:src/first.ts']);
    expect(selected).toEqual(['new:src/first.ts']);
    const distant = row('file99.ts');
    expect(distant?.querySelector('button')).toBeNull();
    await act(async () => distant?.querySelector<HTMLElement>('[role="button"]')?.click());
    expect(expanded.at(-1)).toBe('new:unstaged:file99.ts');
    expect(selected.at(-1)).toBe('new:file99.ts');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    await dom.happyDOM.abort();
    for (const [name, value] of originals) {
      if (value) Object.defineProperty(globalThis, name, value);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}, 30_000);
