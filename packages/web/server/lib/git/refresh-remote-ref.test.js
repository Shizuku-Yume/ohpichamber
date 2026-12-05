import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRemoteRefRefresher } from './refresh-remote-ref.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';

const tempDirs = [];
const createTempDir = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-refresh-remote-ref-')));
  tempDirs.push(dir);
  return dir;
};

const runGit = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

const createRepositoryWithRemote = () => {
  const remote = createTempDir();
  const repo = path.join(createTempDir(), 'repo');
  fs.mkdirSync(repo);
  runGit(remote, ['init', '--bare', '--initial-branch=main']);
  runGit(repo, ['init', '-q', '-b', 'main']);
  runGit(repo, ['config', 'user.email', 'test@example.com']);
  runGit(repo, ['config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(repo, 'file.txt'), 'base\n');
  runGit(repo, ['add', 'file.txt']);
  runGit(repo, ['commit', '-qm', 'base']);
  runGit(repo, ['remote', 'add', 'origin', remote]);
  runGit(repo, ['push', '-q', 'origin', 'HEAD:main']);
  runGit(repo, ['fetch', '-q', 'origin']);
  return { remote, repo };
};

describe('refreshRemoteRef', () => {
  it('rejects when the remote list cannot be read instead of reporting nothing to refresh', async () => {
    const readFailure = new Error('fatal: unable to read config');
    let fetches = 0;
    const refreshRemoteRef = createRemoteRefRefresher({
      createRepositoryGitContext: async () => ({
        git: { getRemotes: () => Promise.reject(readFailure) },
        repoRoot: '/repo',
      }),
      runGitCommand: async () => {
        fetches += 1;
        return { success: true };
      },
      withMutationQueue: async (_directory, task) => task(),
    });

    await expect(refreshRemoteRef('/repo', 'origin/main')).rejects.toBe(readFailure);
    expect(fetches).toBe(0);
  });

  it('serializes the default fetch behind an in-flight mutation on the same repository', async () => {
    const { repo } = createRepositoryWithRemote();

    let releaseBarrier = () => { };
    let markBarrierEntered = () => { };
    const barrierEntered = new Promise((resolve) => { markBarrierEntered = resolve; });
    const barrier = new Promise((resolve) => { releaseBarrier = resolve; });
    const barrierHeld = withGitRepositoryMutationQueue(repo, () => {
      markBarrierEntered();
      return barrier;
    });
    await barrierEntered;

    let fetches = 0;
    const git = await (await import('./git-exec.js')).createGit(repo);
    const refresh = createRemoteRefRefresher({
      createRepositoryGitContext: async () => ({ git, repoRoot: repo }),
      runGitCommand: async (cwd, args) => {
        if (args[0] === 'fetch') {
          fetches += 1;
          runGit(cwd, args);
          return { success: true };
        }
        return { success: true };
      },
      withMutationQueue: withGitRepositoryMutationQueue,
    });

    const refreshPromise = refresh(repo, 'origin/main').then(
      (value) => ({ status: 'fulfilled', value }),
      (error) => ({ status: 'rejected', error }),
    );

    // The refresh launched while the barrier observably held the repository
    // mutation queue. A serialized fetch cannot run until the barrier
    // releases; the bounded poll only gives an unqueued fetch a window in
    // which its overlap would surface.
    const overlappedWhileHeld = await expect
      .poll(() => fetches, { interval: 5, timeout: 400 })
      .toBe(1)
      .then(() => true, () => false);
    expect(overlappedWhileHeld).toBe(false);

    releaseBarrier();
    await barrierHeld.catch(() => { });
    const outcome = await refreshPromise;
    expect(outcome.status).toBe('fulfilled');
    expect(fetches).toBe(1);
  }, 30_000);

  it('serializes a caller-supplied fetchBranch behind an in-flight mutation on the same repository', async () => {
    const { repo } = createRepositoryWithRemote();

    let releaseBarrier = () => { };
    let markBarrierEntered = () => { };
    const barrierEntered = new Promise((resolve) => { markBarrierEntered = resolve; });
    const barrier = new Promise((resolve) => { releaseBarrier = resolve; });
    const barrierHeld = withGitRepositoryMutationQueue(repo, () => {
      markBarrierEntered();
      return barrier;
    });
    await barrierEntered;

    let fetcherRuns = 0;
    const git = await (await import('./git-exec.js')).createGit(repo);
    const refresh = createRemoteRefRefresher({
      createRepositoryGitContext: async () => ({ git, repoRoot: repo }),
      runGitCommand: async () => ({ success: true }),
      withMutationQueue: withGitRepositoryMutationQueue,
    });
    const fetchBranch = async () => {
      fetcherRuns += 1;
      return true;
    };

    const refreshPromise = refresh(repo, 'origin/main', { fetchBranch }).then(
      (value) => ({ status: 'fulfilled', value }),
      (error) => ({ status: 'rejected', error }),
    );

    const overlappedWhileHeld = await expect
      .poll(() => fetcherRuns, { interval: 5, timeout: 400 })
      .toBe(1)
      .then(() => true, () => false);
    expect(overlappedWhileHeld).toBe(false);

    releaseBarrier();
    await barrierHeld.catch(() => { });
    const outcome = await refreshPromise;
    expect(outcome.status).toBe('fulfilled');
    expect(fetcherRuns).toBe(1);
  }, 30_000);
});
