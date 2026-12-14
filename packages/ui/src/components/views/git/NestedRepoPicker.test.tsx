import { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { GitStatus } from '@/lib/api/types';

test('nested rows retain owner and side, hide project checkouts, and retry a partial search', async () => {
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
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { useGitStore, useNestedRepos } = await import('@/stores/useGitStore');
  const { useSessionWorktreeStore } = await import('@/sync/session-worktree-store');
  const { useChangesRepositories, failedNestedDiscovery } = await import('@/stores/gitStoreNestedRepos');
  const { RepositoryChanges } = await import('./NestedRepoPicker');
  const project = '/project';
  const first = '/project/first';
  const second = '/project/second';
  const linked = '/project/.worktrees/child';
  const status: GitStatus = {
    current: 'main', tracking: null, ahead: 0, behind: 0, aheadBase: null, unborn: false, isClean: false,
    files: [{ path: 'common.ts', index: 'M', working_dir: 'M' }],
  };
  const reads: string[] = [];
  const apis = createWebAPIs();
  apis.git.checkIsGitRepository = async () => true;
  apis.git.getGitStatus = async (path) => {
    reads.push(path);
    return status;
  };
  useSessionWorktreeStore.setState({ availableWorktrees: [
    { projectDirectory: project, path: linked, branch: 'child', label: 'child' },
    { projectDirectory: '/foreign', path: second, branch: 'other', label: 'other' },
  ] });
  const selected: unknown[] = [];
  let complete = false;
  const paths = [first, first, second, linked, linked + '/child'];
  const scan = () => useGitStore.getState().ensureNestedRepos(project, { force: true });
  globalThis.fetch = Object.assign(async () => Response.json({
    complete,
    repositories: (complete ? paths : [...paths, '/external', '/project/../oops']).map((path) => ({ path })),
  }), originalFetch);
  function Probe() {
    const listing = useNestedRepos(project);
    const repositories = useChangesRepositories(project, Array.isArray(listing) ? [project, ...listing] : null);
    return <RepositoryChanges root={project} repositories={repositories} selected={project} visible
      failed={failedNestedDiscovery(listing)} onRetry={scan} onSelect={(...args) => selected.push(args)} />;
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const row = (path: string) => container.querySelector<HTMLElement>(`[data-repository="${path}"]`);
  try {
    await scan();
    await useGitStore.getState().fetchStatus(project, apis.git);
    await act(async () => {
      root.render(<I18nProvider><RuntimeAPIContext.Provider value={apis}><Probe /></RuntimeAPIContext.Provider></I18nProvider>);
    });
    expect(reads.sort()).toEqual([project, first, second]);
    expect(row(linked)).toBeNull();
    expect(row(linked + '/child')).toBeNull();
    expect(container.querySelectorAll('[data-repository]')).toHaveLength(3);
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    for (const directory of [first, second]) {
      await act(async () => row(directory)?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click());
      const files = Array.from(row(directory)?.querySelectorAll('button') ?? []).filter((button) => button.textContent === 'common.ts');
      expect(files).toHaveLength(2);
      await act(async () => files[directory === first ? 0 : 1].click());
    }
    expect(selected).toEqual([[first, { path: 'common.ts', staged: true }], [second, { path: 'common.ts', staged: false }]]);
    complete = true;
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[role="status"] button')?.click();
      await scan();
    });
    expect(container.querySelector('[role="status"]')).toBeNull();
    globalThis.fetch = Object.assign(async () => Response.json({ repositories: [], complete: false }), originalFetch);
    await act(scan);
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(row(first)).not.toBeNull();
    expect(row(second)).not.toBeNull();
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
