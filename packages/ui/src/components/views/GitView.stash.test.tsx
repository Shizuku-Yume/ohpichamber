import { act } from 'react';
import { expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { GitStashEntry } from '@/lib/api/types';

const own = 'a'.repeat(40);
const peer = 'b'.repeat(40);
const old = 'c'.repeat(40);
const sha256 = 'd'.repeat(64);

async function retry(scenario: string, operation: 'Merge' | 'Rebase' = 'Merge') {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement, Node: dom.Node,
    customElements: dom.customElements, CSSStyleSheet: dom.CSSStyleSheet,
    Event: dom.Event, CustomEvent: dom.CustomEvent, KeyboardEvent: dom.KeyboardEvent, MouseEvent: dom.MouseEvent,
    PointerEvent: dom.PointerEvent, MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname === '/api/fs/git-dirs') return Response.json({ repositories: [] });
    if (url.pathname === '/api/git/branch-base') return Response.json({ base: 'main' });
    return new Promise<Response>(() => {});
  }, originalFetch);
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { CanonicalClient } = await import('@/api/canonicalClient');
  const { SyncProvider } = await import('@/sync/sync-context');
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  const { useGitStore } = await import('@/stores/useGitStore');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../web/src/api/index');
  const { GitView } = await import('./GitView');
  const { toast } = await import('@/components/ui');
  const apis = createWebAPIs();
  const git = apis.git;
  const directory = '/project-' + scenario;
  const previous = useDirectoryStore.getState().currentDirectory;
  const originalGit = useGitStore.getState();
  const info = spyOn(toast, 'info');
  const error = spyOn(toast, 'error');
  const popped: string[] = [];
  const calls: string[] = [];
  const stashes: GitStashEntry[] = [{ hash: old, ref: 'stash@{0}', message: 'On feature: previous', relativeTime: 'now' }];
  git.checkIsGitRepository = async () => true;
  git.getGitStatus = async () => ({
    current: 'feature', tracking: null, unborn: false, aheadBase: null, ahead: 0, behind: 0, isClean: true, files: [],
  });
  git.getGitBranches = async () => ({ all: ['main', 'feature'], branches: {}, current: 'feature' });
  git.getBranchBase = async () => ({ base: 'main' });
  git.getGitLog = async () => ({ all: [], latest: null, total: 0 });
  git.getRemotes = async () => [];
  git.getCurrentGitIdentity = async () => null;
  apis.sourceControl.repositoryBinding = async () => ({
    status: 'missing', revision: 0, binding: null,
    repository: { repositoryId: 'repo', configRevision: 'rev', bare: false, remotes: [] },
  });
  git.listGitStashes = async () => {
    calls.push('list');
    if (scenario === 'preflight' || (scenario === 'lost-list' && calls.includes('push'))) throw new Error('Could not list');
    return { stashes: [...stashes] };
  };
  git.stashGitChanges = async (_, options) => {
    calls.push('push');
    const message = options?.message ?? '';
    const created = scenario !== 'no-change';
    const hash = new Map([['malformed', 'stash@{0}'], ['old-oid', old], ['sha256', sha256]]).get(scenario) ?? own;
    if (created) stashes.unshift({ hash, ref: 'stash@{1}', message: 'On feature: ' + message, relativeTime: 'now' });
    const competing = scenario === 'ambiguous' ? message : message.replace(/\[.*\]$/, '[unrelated]');
    stashes.unshift({ hash: peer, ref: 'stash@{0}', message: 'On peer: ' + competing, relativeTime: 'now' });
    if (scenario === 'lost-push') throw new Error('Bad Gateway');
    return { success: true, created, message, output: '' };
  };
  git.popGitStash = async (_, { ref }) => {
    popped.push(ref);
    if (scenario === 'lost-pop') throw new Error('Bad Gateway');
    return { success: true, ref };
  };
  let attempts = 0;
  const integrate = async (kind: string) => {
    if (kind !== operation) throw new Error('Wrong integration operation');
    if (++attempts === 1) throw new Error('Your local changes would be overwritten');
    calls.push('retry');
    if (scenario === 'failed') throw new Error('Bad Gateway');
    return { success: scenario !== 'conflict' && scenario !== 'unsuccessful', conflict: scenario === 'conflict' };
  };
  git.merge = () => integrate('Merge');
  git.rebase = () => integrate('Rebase');
  useDirectoryStore.setState({ currentDirectory: directory });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const click = async (find: () => HTMLElement | null | undefined) => {
    const target = find();
    if (!target || target.hasAttribute('disabled')) throw new Error('Missing or disabled target: ' + find);
    await act(async () => { target.click(); });
  };
  const button = (name: string) => [...document.querySelectorAll('button')].reverse().find((node) => node.textContent?.trim() === name);
  try {
    await act(async () => {
      root.render(<SyncProvider client={new CanonicalClient()} directory={directory}><I18nProvider><RuntimeAPIContext.Provider value={apis}>
        <GitView isActive />
      </RuntimeAPIContext.Provider></I18nProvider></SyncProvider>);
    });
    await click(() => document.querySelector('[aria-label="Repository views"]'));
    await click(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) => node.textContent?.trim() === 'Update branch'));
    if (operation === 'Rebase') await click(() => [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('Rebase')));
    await click(() => button(operation));
    if (scenario === 'unchecked') await click(() => document.querySelector('[aria-label="Restore stashed changes after operation"]'));
    await click(() => button(operation));
    return { popped, calls, manual: info.mock.calls.length, errors: error.mock.calls.length };
  } finally {
    await act(async () => root.unmount());
    info.mockRestore();
    error.mockRestore();
    useGitStore.setState(originalGit);
    useDirectoryStore.setState({ currentDirectory: previous });
    globalThis.fetch = originalFetch;
    await dom.happyDOM.abort();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

test('Update branch restores by its own OID when a peer stashes against the same branch', async () => {
  expect(await retry('peer')).toEqual({ popped: [own], calls: ['list', 'push', 'list', 'retry'], manual: 0, errors: 0 });
}, 30_000);

test('a successful rebase supports a SHA-256 stash OID', async () => {
  expect(await retry('sha256', 'Rebase')).toEqual({ popped: [sha256], calls: ['list', 'push', 'list', 'retry'], manual: 0, errors: 0 });
}, 30_000);

for (const scenario of ['failed', 'unsuccessful']) {
  test(`rebase leaves the stash alone without confirmed success: ${scenario}`, async () => {
    expect(await retry(scenario, 'Rebase')).toEqual({ popped: [], calls: ['list', 'push', 'list', 'retry'], manual: 1, errors: 1 });
  }, 30_000);
}

for (const scenario of ['conflict', 'ambiguous', 'malformed', 'lost-list', 'old-oid']) {
  test(`stash recovery is manual for ${scenario}`, async () => {
    expect(await retry(scenario)).toEqual({ popped: [], calls: ['list', 'push', 'list', 'retry'], manual: 1, errors: 0 });
  }, 30_000);
}

for (const scenario of ['no-change', 'unchecked']) {
  test(`no pop or recovery prompt for ${scenario}`, async () => {
    expect(await retry(scenario)).toEqual({ popped: [], calls: ['list', 'push', 'retry'], manual: 0, errors: 0 });
  }, 30_000);
}

test('an unreadable initial stash list stops before any mutation', async () => {
  expect(await retry('preflight')).toEqual({ popped: [], calls: ['list'], manual: 0, errors: 1 });
}, 30_000);

test('a lost push response warns about the new stash and does not retry the merge', async () => {
  expect(await retry('lost-push')).toEqual({ popped: [], calls: ['list', 'push', 'list'], manual: 1, errors: 1 });
}, 30_000);

test('a failed pop is never repeated', async () => {
  expect(await retry('lost-pop')).toEqual({ popped: [own], calls: ['list', 'push', 'list', 'retry'], manual: 1, errors: 1 });
}, 30_000);
