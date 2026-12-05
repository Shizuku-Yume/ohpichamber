import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commit } from './commit.js';
import { computeIntegratePlan, integrateWorktreeCommits } from './integrate-service.js';
import { createIntegratePublisher } from './integrate-publish.js';
import { runGitCommand } from './git-exec.js';
import { directoryExists } from './reachable-disk.js';
import { listWorktreeEntries } from './worktree-registry-server.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (cwd, file, text) => fs.writeFileSync(path.join(cwd, file), text);

// The publish ff-merge only overlaps a concurrent commit when the merge's
// index.lock window is wide enough for the commit to start inside it.
// 1200 changed files widen that window to a few hundred milliseconds on this
// class of hardware, so the overlap is deterministic rather than lucky.
const SEED_FILES = 1200;

const seedRepository = (root) => {
  const repo = path.join(root, 'repo');
  const source = path.join(root, 'task');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  for (let i = 0; i < SEED_FILES; i += 1) write(repo, `f${i}.txt`, `base ${i}\n`);
  write(repo, 'shared.txt', 'base\n');
  write(repo, 'other.txt', 'base\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
  git(repo, 'worktree', 'add', '-q', '-b', 'task', source);
  for (let i = 0; i < SEED_FILES; i += 1) write(source, `f${i}.txt`, `changed ${i}\n`);
  write(source, 'shared.txt', 'task\n');
  git(source, 'add', '-A');
  git(source, 'commit', '-qm', 'change all');
  return { repo, source };
};

const waitForIndexLock = async (repo, whilePending) => {
  const target = path.join(repo, '.git', 'index.lock');
  let settled = false;
  void whilePending.then(() => { settled = true; }, () => { settled = true; });
  while (!settled) {
    if (fs.existsSync(target)) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
};

const runPublishOverlapScenario = async (root, { detachTarget = false } = {}) => {
  const { repo } = seedRepository(root);
  if (detachTarget) git(repo, 'checkout', '-q', '--detach');

  const plan = await computeIntegratePlan({ repoRoot: repo, sourceBranch: 'task', targetBranch: 'main' });
  expect(plan.commits.length).toBeGreaterThan(0);

  const publish = integrateWorktreeCommits(plan);
  if (!detachTarget) await waitForIndexLock(repo, publish);
  write(repo, 'other.txt', 'queued commit content\n');
  let commitError = null;
  try {
    await commit(repo, 'queued commit overlapping publish', { files: ['other.txt'] });
  } catch (error) {
    commitError = error;
  }

  const outcome = await publish.catch((error) => ({ kind: 'error', error }));
  return { repo, commitError, outcome };
};

const pollCondition = (check, { timeout = 10000 } = {}) => {
  const deadline = Date.now() + timeout;
  return new Promise((resolve) => {
    const probe = () => {
      if (check()) {
        resolve(true);
      } else if (Date.now() >= deadline) {
        resolve(false);
      } else {
        setImmediate(probe);
      }
    };
    probe();
  });
};

// The integration's own cherry-picks ride the same queue, so a holder queued
// ahead of an end-to-end publish would block the integration itself and the
// test could never tell a queued publish from an unqueued one. Exercising the
// publish stage directly against a holder that is already inside the queue
// is what isolates the invariant: the ref may only move after the holder
// releases the queue. The publisher is wired with the same dependencies
// integrate-service uses.
const runPublishQueueSerializationScenario = async (root) => {
  const { repo } = seedRepository(root);
  git(repo, 'checkout', '-q', '--detach');

  const targetSha = git(repo, 'rev-parse', 'refs/heads/main');
  const dataTmp = path.join(root, 'integrate-tmp');
  fs.mkdirSync(dataTmp, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(dataTmp, 'oc-integrate-'));
  git(repo, 'worktree', 'add', '-q', '--detach', tmpDir, targetSha);
  write(tmpDir, 'shared.txt', 'task\n');
  write(tmpDir, 'integrated.txt', 'integrated\n');
  git(tmpDir, 'add', '-A');
  git(tmpDir, 'commit', '-qm', 'change all');
  const resultSha = git(tmpDir, 'rev-parse', 'HEAD');

  const publisher = createIntegratePublisher({
    runGit: (cwd, args) => runGitCommand(cwd, args),
    listWorktrees: (repoRoot) => listWorktreeEntries(repoRoot),
    pathExists: directoryExists,
    withMutationQueue: withGitRepositoryMutationQueue,
  });

  const sentinel = path.join(root, 'queue-holder-released');
  const holderEntered = path.join(root, 'queue-holder-entered');
  const beforeSha = git(repo, 'rev-parse', 'refs/heads/main');
  const scratchSha = git(repo, 'rev-parse', 'refs/heads/task');
  const holder = withGitRepositoryMutationQueue(repo, async () => {
    fs.writeFileSync(holderEntered, 'in\n');
    execFileSync('git', ['update-ref', 'refs/heads/queue-probe', scratchSha], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
    await pollCondition(() => fs.existsSync(sentinel));
    execFileSync('git', ['update-ref', '-d', 'refs/heads/queue-probe'], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  });
  expect(await pollCondition(() => fs.existsSync(holderEntered))).toBe(true);

  const publish = publisher.publish({ repoRoot: repo, targetBranch: 'main', targetSha, tmpDir, result: resultSha }).then(
    () => ({ kind: 'success' }),
    (error) => ({ kind: 'error', error }),
  );
  const sawRefWriteWhileHeld = await pollCondition(() => git(repo, 'rev-parse', 'refs/heads/main') !== beforeSha, { timeout: 4000 });
  fs.writeFileSync(sentinel, 'release\n');
  const outcome = await publish;
  await holder;
  git(repo, 'worktree', 'remove', '--force', tmpDir);
  return { repo, outcome, sawRefWriteWhileHeld, resultSha };
};

let root;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-integrate-queue-')));
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'));
  write(root, 'gitconfig', '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('integrate publish on the repository mutation queue', () => {
  it('neither the publish ff-merge nor a concurrent queued commit in the target checkout dies with index.lock', async () => {
    const { repo, commitError, outcome } = await runPublishOverlapScenario(root);

    expect(commitError).toBeNull();
    expect(outcome.kind).not.toBe('conflict');
    expect(outcome.error).toBeUndefined();
    expect(fs.existsSync(path.join(repo, '.git', 'index.lock'))).toBe(false);
    expect(git(repo, 'log', '--format=%s', '-3', 'main')).toContain('change all');
  }, 30000);

  it('publish ref update stays behind a queued mutation when the target branch is not checked out anywhere', async () => {
    const { repo, outcome, sawRefWriteWhileHeld, resultSha } = await runPublishQueueSerializationScenario(root);

    expect(sawRefWriteWhileHeld).toBe(false);
    expect(outcome.kind, outcome.error ? String(outcome.error.message || outcome.error) : '').toBe('success');
    expect(fs.existsSync(path.join(repo, '.git', 'refs', 'heads', 'main.lock'))).toBe(false);
    expect(git(repo, 'rev-parse', 'refs/heads/main')).toBe(resultSha);
    expect(git(repo, 'log', '--format=%s', '-1', 'main')).toContain('change all');
  }, 30000);
});
