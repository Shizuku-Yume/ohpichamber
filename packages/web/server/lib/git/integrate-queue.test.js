import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commit } from './commit.js';
import { computeIntegratePlan, integrateWorktreeCommits } from './integrate-service.js';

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
  await waitForIndexLock(repo, publish);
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

  it('neither the publish ref update nor a concurrent queued commit dies when the target branch is not checked out anywhere', async () => {
    const { repo, commitError, outcome } = await runPublishOverlapScenario(root, { detachTarget: true });

    expect(commitError).toBeNull();
    expect(outcome.kind).not.toBe('conflict');
    expect(outcome.error).toBeUndefined();
    expect(fs.existsSync(path.join(repo, '.git', 'index.lock'))).toBe(false);
    expect(git(repo, 'log', '--format=%s', '-3', 'main')).toContain('change all');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  }, 30000);
});
