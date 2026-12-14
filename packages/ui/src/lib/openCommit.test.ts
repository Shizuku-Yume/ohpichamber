import { afterEach, describe, expect, test } from 'bun:test';

import type { GitAPI, GitLogEntry, GitLogOptions } from '@/lib/api/types';
import { connectMobileWorkspaceOpener } from '@/lib/mobileWorkspaceTabs';
import { commitSelectionKey, useCommitSelectionStore } from '@/stores/useCommitSelectionStore';
import { useGitStore } from '@/stores/useGitStore';
import { useUIStore } from '@/stores/useUIStore';
import { openCommit } from './openCommit';

const commit: GitLogEntry = {
  hash: 'abcdef1234567890abcdef1234567890abcdef12', date: '2026-09-24T10:00:00Z', message: 'Fix the graph', refs: '', body: '',
  author_name: 'Ada', author_email: 'ada@example.com', filesChanged: 1, insertions: 2, deletions: 1, parents: [],
};

const fakeGit = (entries: GitLogEntry[], seen: GitLogOptions[] = []): Pick<GitAPI, 'getGitLog'> => ({
  getGitLog: async (_directory: string, options?: GitLogOptions) => {
    if (options) seen.push(options);
    return { all: entries, latest: entries[0] ?? null, total: entries.length };
  },
});
const noBranch = async () => null;

describe('openCommit', () => {
  afterEach(() => {
    useCommitSelectionStore.setState({ selections: new Map() });
    useGitStore.setState({ nestedRepoSelection: new Map(), autoNestedRepoSelections: new Set() });
    useUIStore.setState({ contextPanelByDirectory: {} });
  });

  test('reads the commit itself, selects it, and opens the Git panel in commit scope', async () => {
    const seen: GitLogOptions[] = [];
    const result = await openCommit({ sha: 'abcdef1', directory: '/repo', git: fakeGit([commit], seen), supported: true, currentBranch: noBranch });
    expect(result).toEqual({ ok: true });
    expect(seen).toEqual([{ maxCount: 1, to: 'abcdef1' }]);
    const key = commitSelectionKey('/repo', null, useGitStore.getState().runtimeKey);
    expect(useCommitSelectionStore.getState().selections.get(key)?.hash).toBe(commit.hash);
    const tabs = useUIStore.getState().contextPanelByDirectory['/repo']?.tabs ?? [];
    expect(tabs.some((tab) => tab.mode === 'git' && tab.diffScope === 'commit')).toBe(true);
  });

  test('refuses before touching git when unsupported, malformed, or without a project', async () => {
    const seen: GitLogOptions[] = [];
    const git = fakeGit([commit], seen);
    expect(await openCommit({ sha: 'abcdef1', directory: '/repo', git, supported: false, currentBranch: noBranch })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(await openCommit({ sha: '--output=x', directory: '/repo', git, supported: true, currentBranch: noBranch })).toMatchObject({ ok: false, code: 'HOST_REJECTED' });
    expect(await openCommit({ sha: 'abcdef1', directory: null, git, supported: true, currentBranch: noBranch })).toMatchObject({ ok: false, code: 'NO_DIRECTORY' });
    expect(seen).toEqual([]);
  });

  test('a hash git resolves to a different commit is not found', async () => {
    expect(await openCommit({ sha: '1234567', directory: '/repo', git: fakeGit([commit]), supported: true, currentBranch: noBranch }))
      .toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await openCommit({ sha: '1234567', directory: '/repo', git: fakeGit([]), supported: true, currentBranch: noBranch }))
      .toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  const nested = {
    directory: '/work', sha: 'abcdef1', supported: true, currentBranch: noBranch,
    nestedRepositories: async () => ['/work/app', '/work/lib'],
  };

  const byRepository = (asked: string[], ...repositories: string[]): Pick<GitAPI, 'getGitLog'> => ({
    getGitLog: async (repository, options) => {
      asked.push(repository);
      if (!repositories.includes(repository)) throw new Error('No such commit');
      return fakeGit([commit]).getGitLog(repository, options);
    },
  });

  test('a project folder opens the verified nested SHA under its own branch with the panel anchored to the project', async () => {
    const asked: string[] = [];
    const result = await openCommit({
      ...nested, git: byRepository(asked, '/work/lib'),
      currentBranch: async repository => repository === '/work/lib' ? 'library' : null,
      repositoryPrefix: async () => '',
    });
    expect(result).toEqual({ ok: true });
    expect(asked).toEqual(['/work', '/work/app', '/work/lib']);
    expect(useGitStore.getState().nestedRepoSelection.get('/work')).toBe('/work/lib');
    expect(useGitStore.getState().autoNestedRepoSelections.has('/work')).toBe(false);
    const key = commitSelectionKey('/work/lib', 'library', useGitStore.getState().runtimeKey);
    expect(useCommitSelectionStore.getState().selections.get(key)?.hash).toBe(commit.hash);
    expect(useUIStore.getState().contextPanelByDirectory['/work']?.tabs.some(tab => tab.diffScope === 'commit')).toBe(true);
    expect(useUIStore.getState().contextPanelByDirectory['/work/lib']).toBeUndefined();
  });

  test('a manually selected nested repository wins over the root; a root hit clears the previous selection', async () => {
    useGitStore.getState().selectNestedRepo('/work', '/work/app');
    const asked: string[] = [];
    expect(await openCommit({ ...nested, git: byRepository(asked, '/work/app', '/work') })).toEqual({ ok: true });
    expect(asked).toEqual(['/work/app']);
    expect(useGitStore.getState().nestedRepoSelection.get('/work')).toBe('/work/app');
    expect(await openCommit({ ...nested, git: byRepository(asked, '/work') })).toEqual({ ok: true });
    expect(asked).toEqual(['/work/app', '/work/app', '/work']);
    expect(useGitStore.getState().nestedRepoSelection.has('/work')).toBe(false);
  });

  test('does not probe siblings or escaping paths, duplicate roots, or accept a stale child resolving into its parent', async () => {
    useGitStore.getState().selectNestedRepo('/work', '/work/app');
    const asked: string[] = [];
    const result = await openCommit({
      ...nested, git: byRepository(asked, '/work/app'),
      nestedRepositories: async () => ['/work2', '/work/../other', '/work/app', '/work', '/work/lib'],
      repositoryPrefix: async () => 'app',
    });
    expect(result).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(asked).toEqual(['/work/app', '/work', '/work/lib']);
    expect(useGitStore.getState().nestedRepoSelection.get('/work')).toBe('/work/app');
    expect(useCommitSelectionStore.getState().selections.size).toBe(0);
  });

  test('a later click or manual repository switch invalidates an in-flight lookup', async () => {
    let current = true;
    const result = await openCommit({
      ...nested, git: byRepository([], '/work/app'), isCurrent: () => current,
      nestedRepositories: async () => { current = false; return ['/work/app']; },
    });
    expect(result).toMatchObject({ ok: false, code: 'HOST_UNAVAILABLE' });
    expect(await openCommit({
      ...nested, git: byRepository([], '/work/lib'),
      currentBranch: async () => { useGitStore.getState().selectNestedRepo('/work', '/work/app'); return 'lib'; },
    })).toMatchObject({ ok: false, code: 'HOST_UNAVAILABLE' });
    expect(useGitStore.getState().nestedRepoSelection.get('/work')).toBe('/work/app');
    expect(useCommitSelectionStore.getState().selections.size).toBe(0);
    expect(useUIStore.getState().contextPanelByDirectory['/work']).toBeUndefined();
  });

  test('the mobile workspace receives the repository, not the enclosing project', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __OHPICHAMBER_SURFACE__: 'mobile' } });
    const requests: unknown[] = [];
    const disconnect = connectMobileWorkspaceOpener(request => { requests.push(request); });
    try {
      expect(await openCommit({ ...nested, git: byRepository([], '/work/lib') })).toEqual({ ok: true });
      expect(requests).toEqual([{ tab: 'changes', commit: { directory: '/work/lib' } }]);
    } finally {
      disconnect();
      if (previous) Object.defineProperty(globalThis, 'window', previous);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});
