import React, { act } from 'react';
import { afterEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { GitAPI, GitStatus } from '@/lib/api/types';

const directory = '/repo/nested';
const status: GitStatus = {
  current: 'feature', tracking: null, unborn: false, aheadBase: null, ahead: 0, behind: 0, isClean: false,
  files: [
    { path: 'z.ts', index: 'M', working_dir: 'M' },
    { path: 'a.ts', index: 'A', working_dir: ' ' },
    { path: 'draft.ts', index: '?', working_dir: '?' },
  ],
  mergeInProgress: { head: 'abc1234', message: 'Merge feature' },
};
const commit = { success: true, branch: 'feature', commit: 'abc', summary: { changes: 2, insertions: 2, deletions: 0 } };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function mount(surface: 'desktop' | 'mobile') {
  const dom = new Window({ url: 'http://localhost/' });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname === '/api/fs/home') return Response.json({ home: '/test' });
    if (url.pathname === '/api/config/settings') return Response.json({});
    throw new Error(`Unexpected host request: ${url.pathname}`);
  }, originalFetch);
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, localStorage: dom.localStorage, location: dom.location,
    Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  cleanups.push(async () => {
    globalThis.fetch = originalFetch;
    await dom.happyDOM.abort();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { I18nProvider } = await import('@/lib/i18n');
  const { useGitStore, useGitStatus } = await import('@/stores/useGitStore');
  const { useGitRepositoryRefresh } = await import('./useGitRepositoryRefresh');
  const { useGitWorkingChanges } = await import('./useGitWorkingChanges');
  const { useGitConflictActions } = await import('./useGitConflictActions');
  const { useGitCommitAndSync } = await import('./useGitCommitAndSync');
  const apis = createWebAPIs();
  const reads: string[] = [];
  apis.git.checkIsGitRepository = async () => true;
  apis.git.getGitStatus = async () => { reads.push('status'); return status; };
  apis.git.getGitBranches = async () => { reads.push('branches'); return { all: [], branches: {}, current: 'feature' }; };
  apis.git.getRemotes = async () => { reads.push('remotes'); return []; };
  apis.sourceControl.repositoryBinding = async () => ({
    status: 'missing', revision: 0, binding: null,
    repository: { repositoryId: 'repo', configRevision: 'rev', bare: false, remotes: [] },
  });
  const original = useGitStore.getState();
  useGitStore.getState().setActiveDirectory(directory);
  useGitStore.getState().restoreStatus(directory, status);
  const revision = () => useGitStore.getState().getDirectoryState(directory)?.indexRevision ?? 0;
  const refreshLog = async () => { reads.push('log'); };
  type MountedActions = {
    actions: ReturnType<typeof useGitCommitAndSync>;
    conflicts: ReturnType<typeof useGitConflictActions>;
    working: ReturnType<typeof useGitWorkingChanges>;
    message: string;
    highlights: string[];
  };
  let latest: MountedActions;
  const Probe = ({ directory }: { directory: string }) => {
    const currentStatus = useGitStatus(directory);
    const [message, setMessage] = React.useState('  save changes  ');
    const [highlights, setHighlights] = React.useState(['changes']);
    const desktop = surface === 'desktop';
    const repository = useGitRepositoryRefresh({ directory, visible: false, readRemotes: true, refreshLog: desktop ? refreshLog : undefined });
    const working = useGitWorkingChanges({
      repository, surface, status: currentStatus, visible: false, onViewDiff: () => {},
    });
    const conflicts = useGitConflictActions({
      repository, status: currentStatus, sessionId: desktop ? 'test' : undefined,
    });
    const actions = useGitCommitAndSync({
      repository, status: currentStatus, stagedChangeEntries: working.stagedChangeEntries, isIndexBusy: working.isIndexBusy,
      commitMessage: message, setCommitMessage: setMessage, setGeneratedHighlights: setHighlights,
      openConflictDialog: conflicts.openConflictDialog,
      desktop: desktop ? {
        changeId: true, notes: false, onPublished: () => reads.push('published'), onCommitRefresh: () => reads.push('settled'),
      } : undefined,
    });
    latest = { actions, conflicts, working, message, highlights };
    return null;
  };
  const root = createRoot(document.createElement('div'));
  cleanups.push(async () => {
    await act(async () => root.unmount());
    useGitStore.setState(original);
  });
  const select = (next: string) => act(async () => {
    root.render(<I18nProvider><RuntimeAPIContext.Provider value={apis}><Probe directory={next} /></RuntimeAPIContext.Provider></I18nProvider>);
  });
  await select(directory);
  return { git: apis.git, state: () => latest, reads, revision, select };
}

for (const surface of ['desktop', 'mobile'] as const) {
  test(`${surface} discards only working changes unless Revert All was requested`, async () => {
    const { git, state, revision } = await mount(surface);
    const calls: Parameters<GitAPI['revertGitFile']>[] = [];
    git.revertGitFile = async (...args) => { calls.push(args); };
    const before = revision();
    await act(async () => {
      state().working.changeGroups.find((group) => group.id === 'unstaged')?.onRevertFile('z.ts');
    });
    await act(async () => state().working.handleRevertDirectory(['draft.ts', 'z.ts']));
    expect(calls).toEqual([
      [directory, 'z.ts', { scope: 'working' }],
      [directory, 'draft.ts', { scope: 'working' }],
      [directory, 'z.ts', { scope: 'working' }],
    ]);
    expect(revision()).toBe(before);
    await act(async () => state().working.handleRevertAll(['z.ts', 'a.ts']));
    expect(calls.slice(3)).toEqual([
      [directory, 'z.ts', { scope: 'all' }],
      [directory, 'a.ts', { scope: 'all' }],
    ]);
    expect(revision()).toBe(before + 1);
  });

  test(`${surface} commits a double submit once, with only the staged files, then refreshes`, async () => {
    const { git, state, reads, revision } = await mount(surface);
    const calls: Parameters<GitAPI['createGitCommit']>[] = [];
    git.createGitCommit = async (...args) => { calls.push(args); return commit; };
    const before = revision();
    await act(async () => {
      await Promise.all([state().actions.handleCommit(), state().actions.handleCommit({ pushAfter: true })]);
    });
    const files = ['a.ts', 'z.ts'];
    expect(calls).toEqual([[directory, 'save changes', surface === 'desktop'
      ? { files, stageFiles: [], changeId: true, notes: false } : { files }]]);
    expect(revision()).toBe(before + 1);
    expect(state().message).toBe('');
    expect(state().highlights).toEqual([]);
    expect(state().actions.commitAction).toBeNull();
    expect(reads.sort()).toEqual(surface === 'desktop' ? ['branches', 'log', 'settled', 'status'] : ['branches', 'remotes', 'status']);
  });

  test(`${surface} preserves the draft on failure and permits an explicit retry`, async () => {
    const { git, state } = await mount(surface);
    let attempts = 0;
    git.createGitCommit = async () => {
      if (++attempts === 1) throw new Error('unmerged files');
      return commit;
    };
    await act(async () => state().actions.handleCommit());
    expect(state().message).toBe('  save changes  ');
    expect(state().actions.commitAction).toBeNull();
    await act(async () => state().actions.handleCommit());
    expect(attempts).toBe(2);
    expect(state().message).toBe('');
  });

  test(`${surface} refuses checkout after a partial revert and releases all pending paths`, async () => {
    const { git, state } = await mount(surface);
    const paths: string[] = [];
    const events: string[] = [];
    git.revertGitFile = async (_repo, path) => {
      paths.push(path);
      if (path === 'draft.ts') throw new Error('locked');
    };
    await act(async () => state().working.handleRevertAndSwitch(
      'main', () => events.push('close'), async (branch) => { events.push(branch); },
    ));
    expect(paths.sort()).toEqual(['a.ts', 'draft.ts', 'z.ts']);
    expect(events).toEqual([]);
    expect(state().working.revertingPaths.size).toBe(0);
    expect(state().working.isRevertingAll).toBe(false);
  });

  test(`${surface} can retry a conflicted merge without aborting it or starting a rebase`, async () => {
    const { git, state } = await mount(surface);
    const calls: string[] = [];
    git.continueMerge = async (repo) => {
      calls.push(repo);
      return calls.length === 1
        ? { success: false, conflict: true, conflictFiles: ['z.ts'] }
        : { success: true, conflict: false };
    };
    await act(async () => state().conflicts.banner.onContinue());
    expect(state().conflicts.dialog).toMatchObject({ open: true, operation: 'merge', conflictFiles: ['z.ts'] });
    const key = 'ohpichamber.conflict:test';
    expect(Boolean(localStorage.getItem(key))).toBe(surface === 'desktop');
    await act(async () => state().conflicts.dialog.onOpenChange(false));
    await act(async () => state().conflicts.banner.onContinue());
    expect(calls).toEqual([directory, directory]);
    expect(state().conflicts.dialog.open).toBe(false);
    expect(localStorage.getItem(key)).toBeNull();
  });
}

test('an optimistic stage failure rolls back, releases the queue and permits a retry', async () => {
  const { git, state } = await mount('desktop');
  const attempts: string[][] = [];
  const first = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  git.stageGitFiles = async (_repo, paths) => {
    attempts.push(paths);
    if (attempts.length === 1) {
      first.resolve();
      throw new Error('index locked');
    }
    retry.resolve();
  };
  const stage = () => state().working.changeGroups.find((group) => group.id === 'unstaged')?.onActionFile('draft.ts');
  const staged = () => state().working.stagedChangeEntries.map((file) => file.path);
  await act(async () => {
    stage();
    expect(state().working.isIndexBusy()).toBe(true);
    await first.promise;
  });
  expect(staged()).toEqual(['a.ts', 'z.ts']);
  expect(state().working.hasPendingIndexMutation).toBe(false);
  await act(async () => { stage(); await retry.promise; });
  expect(attempts).toEqual([['draft.ts'], ['draft.ts']]);
  expect(staged()).toEqual(['a.ts', 'draft.ts', 'z.ts']);
});

test('a completed commit with missing extras clears the draft without attempting publication', async () => {
  const { GitCommitExtrasError } = await import('@/lib/gitApiHttp');
  const { git, state, reads, revision } = await mount('desktop');
  const before = revision();
  git.createGitCommit = async () => {
    throw new GitCommitExtrasError({
      error: 'Missing Change-Id', code: 'COMMIT_EXTRAS_FAILED', commit: 'abc', branch: 'feature',
      extras: { changeId: null, notes: false, failed: [{ extra: 'changeId', code: 'FAILED', message: 'missing' }] },
    });
  };
  await act(async () => state().actions.handleCommit({ pushAfter: true }));
  expect(state().message).toBe('');
  expect(state().highlights).toEqual([]);
  expect(revision()).toBe(before + 1);
  expect(reads.sort()).toEqual(['branches', 'log', 'status']);
});

test('a late commit does not clear the next repository draft or start a push there', async () => {
  const { git, state, reads, select } = await mount('mobile');
  const gate = Promise.withResolvers<void>();
  git.createGitCommit = async () => { await gate.promise; return commit; };
  let pending: Promise<void> | undefined;
  await act(async () => { pending = state().actions.handleCommit({ pushAfter: true }); });
  expect(state().actions.commitAction).toBe('commitAndPush');
  await select('/other');
  await act(async () => { gate.resolve(); await pending; });
  expect(state().actions.commitAction).toBeNull();
  expect(state().message).toBe('  save changes  ');
  expect(reads).toEqual([]);
});
