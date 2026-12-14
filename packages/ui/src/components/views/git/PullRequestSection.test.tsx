import { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';

test('PR drafts follow the branch, keep edits on a late base, and cannot submit without a binding', async () => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement, Node: dom.Node,
    customElements: dom.customElements, CSSStyleSheet: dom.CSSStyleSheet,
    Event: dom.Event, CustomEvent: dom.CustomEvent, KeyboardEvent: dom.KeyboardEvent, MouseEvent: dom.MouseEvent,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const originalFetch = globalThis.fetch;
  const writes: string[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname === '/api/fs/home') return Response.json({ home: '/fixture' });
    if (url.pathname === '/api/config/settings') return Response.json({});
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method !== 'GET') writes.push(url.pathname);
    if (url.pathname === '/api/git/log') return Response.json({ all: [], latest: null, total: 0 });
    return Response.json({}, { status: 404 });
  }, originalFetch);
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { PullRequestSection } = await import('./PullRequestSection');
  const apis = createWebAPIs();
  apis.git.checkIsGitRepository = async () => true;
  apis.git.getGitStatus = async () => ({
    current: 'edit-draft', tracking: null, unborn: false, aheadBase: null, ahead: 0, behind: 0, isClean: true, files: [],
  });
  apis.sourceControl.repositoryBinding = async () => ({
    status: 'missing', revision: 0, binding: null,
    repository: { repositoryId: 'repo', configRevision: 'rev', bare: false, remotes: [] },
  });

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = async (branch: string, baseBranch: string) => {
    await act(async () => {
      root.render(<I18nProvider><RuntimeAPIContext.Provider value={apis}>
        <PullRequestSection directory="/repo" branch={branch} baseBranch={baseBranch} trackingBranch={'origin/' + branch} />
      </RuntimeAPIContext.Provider></I18nProvider>);
    });
  };
  const title = () => container.querySelector<HTMLInputElement>('input[placeholder="Pull request title"]');
  try {
    await render('main', 'main');
    expect(title()).toBeNull();
    await render('edit-draft', 'main');
    const input = title();
    if (!input) throw new Error('Missing title field');
    expect(input.value).toBe('Edit Draft');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Edited locally');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await render('edit-draft', 'trunk');
    expect(title()?.value).toBe('Edited locally');
    expect(container.querySelector('[aria-label="Base branch"]')?.textContent).toContain('trunk');
    const create = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Create PR');
    expect(create?.disabled).toBe(true);
    await act(async () => { create?.click(); });
    expect(writes).toEqual([]);
    await render('other-branch', 'trunk');
    expect(title()?.value).toBe('Other Branch');
    await render('edit-draft', 'trunk');
    expect(title()?.value).toBe('Edited locally');
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    await dom.happyDOM.abort();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}, 30_000);
