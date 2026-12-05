import { afterEach, describe, expect, test } from 'bun:test';
import {
  archiveGitWorktree,
  createGitWorktree,
  deleteGitWorktree,
  deleteGitWorktreeArchive,
  listGitWorktreeArchives,
  listGitWorktrees,
  previewGitWorktree,
  readProjectOverview,
  restoreGitWorktreeArchive,
  setGitWorktreePinned,
  setGitWorktreeTitle,
  snapshotGitWorktree,
  teardownGitWorktree,
  validateGitWorktree,
} from './git-worktrees';
import { readGitRepositoryCache } from '../git-status/repository-cache';

const previousFetch = globalThis.fetch;
const previousWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

const installWindowMock = () => {
  const events = new EventTarget();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: { origin: 'http://localhost:3000' },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
    },
  });
};

afterEach(() => {
  globalThis.fetch = previousFetch;
  if (previousWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', previousWindowDescriptor);
  } else {
    // SAFETY: globalThis is the test's own realm object; the widening only adds the optional window key so `delete` type-checks.
    const realm: { window?: Window } = globalThis;
    delete realm.window;
  }
});

describe('project overview repository cache', () => {
  test('importing git-worktrees alone seeds the repository cache from project reads', async () => {
    installWindowMock();
    const directory = '/wired/import-alone';
    const calls: string[] = [];
    // SAFETY: this is a fetch test double; the cast restores the `fetch` signature the test assigns.
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/api/git/project-worktrees')) {
        // SAFETY: the request body is this test's own JSON.stringify payload, so it parses to the { directories } shape the adapter sent.
        const body = JSON.parse(String(init?.body ?? '{}')) as { directories?: string[] };
        return Response.json({
          projects: (body.directories ?? []).map((entry) => ({ directory: entry, isGitRepository: true, worktrees: [] })),
        });
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    await listGitWorktrees(directory);

    let reads = 0;
    const cached = await readGitRepositoryCache(directory, async () => {
      reads += 1;
      return false;
    });
    expect(cached).toBe(true);
    expect(reads).toBe(0);
    expect(calls.filter((url) => url.includes('/api/git/projects'))).toHaveLength(0);
  });

  test('a repo-field overview read is visible through the repository cache', async () => {
    installWindowMock();
    const directory = '/wired/repo-field';
    // SAFETY: this is a fetch test double; the cast restores the `fetch` signature the test assigns.
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      if (url.includes('/api/git/projects')) {
        // SAFETY: the request body is this test's own JSON.stringify payload, so it parses to the { directories } shape the adapter sent.
        const body = JSON.parse(String(init?.body ?? '{}')) as { directories?: string[] };
        return Response.json({
          projects: (body.directories ?? []).map((entry) => ({ directory: entry, isGitRepository: false })),
        });
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    const overview = await readProjectOverview(directory, 'repo');
    expect(overview.isGitRepository).toBe(false);

    let reads = 0;
    const cached = await readGitRepositoryCache(directory, async () => {
      reads += 1;
      return true;
    });
    expect(cached).toBe(false);
    expect(reads).toBe(0);
  });
});

// Every mutation/read endpoint below used to cross the wire through a bare
// `response.json()` or a local loose schema; the shared Host git contract now
// owns each shape. A malformed success payload must surface as a parse error
// at the boundary, never as a partly-typed object reaching the caller.
describe('worktree mutation response validation', () => {
  const installPayloadFetch = (payload: unknown): void => {
    installWindowMock();
    // SAFETY: this is a fetch test double; the cast restores the `fetch` signature the test assigns.
    globalThis.fetch = (async () => Response.json(payload)) as typeof fetch;
  };

  const worktreeBootstrapStatus = {
    status: 'ready' as const,
    error: null,
    updatedAt: 1700000000000,
  };

  const validCreateResult = {
    head: 'a'.repeat(40),
    name: 'worktree-one',
    branch: 'feature',
    path: '/repo/worktree-one',
    directoryCreated: true as const,
    bootstrapStatus: worktreeBootstrapStatus,
  };

  test('createGitWorktree rejects a malformed success payload', async () => {
    installPayloadFetch({ head: 'a'.repeat(40), name: 'worktree-one', branch: 'feature' });
    await expect(createGitWorktree('/repo', { worktreeName: 'worktree-one' })).rejects.toThrow();
  });

  test('createGitWorktree returns the validated creation result', async () => {
    installPayloadFetch(validCreateResult);
    const result = await createGitWorktree('/repo', { worktreeName: 'worktree-one' });
    expect(result.branch).toBe('feature');
    expect(result.directoryCreated).toBe(true);
  });

  test('previewGitWorktree rejects a malformed success payload', async () => {
    installPayloadFetch({ name: 'worktree-one', branch: 'feature' });
    await expect(previewGitWorktree('/repo', { worktreeName: 'worktree-one' })).rejects.toThrow();
  });

  test('previewGitWorktree returns only the preview shape', async () => {
    installPayloadFetch({ name: 'worktree-one', branch: 'feature', path: '/repo/worktree-one' });
    const result = await previewGitWorktree('/repo', { worktreeName: 'worktree-one' });
    expect(result).toEqual({ name: 'worktree-one', branch: 'feature', path: '/repo/worktree-one' });
  });

  test('validateGitWorktree rejects a malformed success payload', async () => {
    installPayloadFetch({ ok: true });
    await expect(validateGitWorktree('/repo', { worktreeName: 'worktree-one' })).rejects.toThrow();
  });

  test('validateGitWorktree returns the validated validation result', async () => {
    installPayloadFetch({ ok: true, errors: [], resolved: { mode: 'new', localBranch: null } });
    const result = await validateGitWorktree('/repo', { worktreeName: 'worktree-one' });
    expect(result.ok).toBe(true);
  });

  test('deleteGitWorktree rejects a malformed success payload', async () => {
    installPayloadFetch({});
    await expect(deleteGitWorktree('/repo', { directory: '/repo/worktree-one' })).rejects.toThrow();
  });

  test('teardownGitWorktree rejects a malformed success payload', async () => {
    installPayloadFetch({});
    await expect(teardownGitWorktree('/repo', { directory: '/repo/worktree-one', teardownCommand: 'make clean' })).rejects.toThrow();
  });

  test('setGitWorktreeTitle rejects a malformed success payload', async () => {
    installPayloadFetch({ title: 'My task', branch: 'feature' });
    await expect(setGitWorktreeTitle('/repo', 'My task')).rejects.toThrow();
  });

  test('setGitWorktreeTitle returns the wider applied/by wire shape', async () => {
    installPayloadFetch({ applied: true, title: 'My task', branch: 'feature', by: 'user' });
    const result = await setGitWorktreeTitle('/repo', 'My task');
    expect(result).toEqual({ applied: true, title: 'My task', branch: 'feature', by: 'user' });
  });

  test('setGitWorktreePinned rejects a malformed success payload', async () => {
    installPayloadFetch({ pinned: true });
    await expect(setGitWorktreePinned('/repo', true)).rejects.toThrow();
  });

  test('setGitWorktreePinned returns the validated pin result', async () => {
    installPayloadFetch({ pinned: true, branch: 'feature' });
    expect(await setGitWorktreePinned('/repo', true)).toEqual({ pinned: true, branch: 'feature' });
  });

  const validArchive = {
    id: 'archive-one',
    ref: 'refs/ohpichamber/archive/archive-one',
    commit: 'b'.repeat(40),
    head: 'c'.repeat(40),
    path: '/repo/worktree-one',
    branch: 'feature',
    branchExists: true,
    title: 'My task',
    archivedAt: 1700000000000,
    sessionIds: ['session-one'],
    sessionBinding: { status: 'bound' as const },
  };

  test('archiveGitWorktree rejects an archive missing its session binding', async () => {
    const { sessionBinding: _sessionBinding, ...withoutBinding } = validArchive;
    installPayloadFetch(withoutBinding);
    await expect(archiveGitWorktree('/repo', { directory: '/repo/worktree-one', id: 'archive-one' })).rejects.toThrow();
  });

  test('archiveGitWorktree returns the validated archive', async () => {
    installPayloadFetch(validArchive);
    expect(await archiveGitWorktree('/repo', { directory: '/repo/worktree-one', id: 'archive-one' })).toEqual(validArchive);
  });

  test('listGitWorktreeArchives rejects a malformed archive entry', async () => {
    installPayloadFetch({ archives: [{ id: 'archive-one' }] });
    await expect(listGitWorktreeArchives('/repo')).rejects.toThrow();
  });

  test('listGitWorktreeArchives returns validated archives', async () => {
    installPayloadFetch({ archives: [validArchive] });
    expect(await listGitWorktreeArchives('/repo')).toEqual([validArchive]);
  });

  test('restoreGitWorktreeArchive rejects a malformed success payload', async () => {
    installPayloadFetch({ id: 'archive-one', conflicts: false });
    await expect(restoreGitWorktreeArchive('/repo', 'archive-one')).rejects.toThrow();
  });

  test('restoreGitWorktreeArchive returns the validated restore result', async () => {
    installPayloadFetch({ id: 'archive-one', conflicts: false, sessionBinding: { status: 'unbound' } });
    expect(await restoreGitWorktreeArchive('/repo', 'archive-one'))
      .toEqual({ id: 'archive-one', conflicts: false, sessionBinding: { status: 'unbound' } });
  });

  test('deleteGitWorktreeArchive rejects a malformed success payload', async () => {
    installPayloadFetch({ id: 'archive-one', branchDeleted: true });
    await expect(deleteGitWorktreeArchive('/repo', { id: 'archive-one' })).rejects.toThrow();
  });

  test('deleteGitWorktreeArchive returns the validated delete result', async () => {
    installPayloadFetch({ id: 'archive-one', branchDeleted: true, sessionBinding: { status: 'bound' } });
    expect(await deleteGitWorktreeArchive('/repo', { id: 'archive-one' }))
      .toEqual({ id: 'archive-one', branchDeleted: true, sessionBinding: { status: 'bound' } });
  });

  test('snapshotGitWorktree rejects a malformed success payload', async () => {
    installPayloadFetch({ ref: 'refs/ohpichamber/snapshot/one', commit: '' });
    await expect(snapshotGitWorktree('/repo', { ref: 'refs/ohpichamber/snapshot/one' })).rejects.toThrow();
  });

  test('snapshotGitWorktree returns the validated snapshot result', async () => {
    installPayloadFetch({ ref: 'refs/ohpichamber/snapshot/one', commit: 'd'.repeat(40), head: 'e'.repeat(40) });
    expect(await snapshotGitWorktree('/repo', { ref: 'refs/ohpichamber/snapshot/one' }))
      .toEqual({ ref: 'refs/ohpichamber/snapshot/one', commit: 'd'.repeat(40), head: 'e'.repeat(40) });
  });
});
