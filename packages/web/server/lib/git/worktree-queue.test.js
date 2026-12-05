import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorktree } from './worktree-create.js';
import { populateWorktreeWithLockRecovery } from './worktree-populate.js';
import { removeWorktree } from './worktree-removal.js';
import { getWorktreeBootstrapStatus } from './worktree-bootstrap-status.js';
import { commit } from './commit.js';

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let root;

const tempDirs = [];
const createTempDir = (prefix = 'ohpichamber-worktree-queue-') => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
};

const waitForCondition = async (probe, timeout = 10_000) => {
  try {
    await expect.poll(probe, { interval: 5, timeout }).toBe(true);
    return true;
  } catch {
    return false;
  }
};

beforeEach(() => {
  root = createTempDir();
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'));
  fs.writeFileSync(path.join(root, 'gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n');
  vi.stubEnv('OHPICHAMBER_DATA_DIR', path.join(root, 'data'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

const createSeedRepository = () => {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(repo, 'file.txt'), 'base\n');
  git(repo, ['add', 'file.txt']);
  git(repo, ['commit', '-qm', 'base']);
  return repo;
};

// A wrapper git binary holds the first `commit` invocation open inside its
// own process behind `commit-hold` (which the test alone controls), making
// the overlapping-mutation window deterministic: while the sentinel exists
// the queued commit is provably inside its critical section. The worktree
// operation's own git mutation stalls behind `write-hold`, whose `write-entered`
// sentinel is the observable proof that the operation's git work started.
// Output emitted while waiting keeps simple-git's stall timeout from killing
// the process. Arguments are scanned for the first subcommand token because
// git invocations may carry `-C`/`-c` options before the subcommand.
const useCommitAndWriteStallingGit = (writeCommand, writeToken) => {
  const bin = createTempDir('ohpichamber-worktree-queue-bin-');
  const commitStall = path.join(bin, 'commit-hold');
  const commitEntered = path.join(bin, 'commit-entered');
  const writeSentinel = path.join(bin, 'write-hold');
  const writeArmed = path.join(bin, 'write-entered');
  const wrapper = path.join(bin, 'stalling-git');
  const dirForSh = process.platform === 'win32' ? bin.replace(/\\/g, '/') : bin;
  fs.writeFileSync(commitStall, 'wait\n');
  fs.writeFileSync(writeSentinel, 'wait\n');
  fs.writeFileSync(wrapper, [
    '#!/bin/sh',
    'command=""',
    'prev=""',
    'for arg in "$@"; do',
    '  if [ -n "$command" ]; then break; fi',
    '  case "$prev" in',
    '    -C|-c|--git-dir|--work-tree) prev="$arg"; continue;;',
    '  esac',
    '  case "$arg" in',
    '    -*) prev="$arg"; continue;;',
    '    *) command="$arg";;',
    '  esac',
    'done',
    `if [ "$command" = "commit" ] && [ -f "${dirForSh}/commit-hold" ]; then`,
    `  touch "${commitEntered}"`,
    `  while [ -f "${dirForSh}/commit-hold" ]; do echo waiting; sleep 0.01; done`,
    'fi',
    `if [ "$command" = "${writeCommand}" ] && [ -f "${dirForSh}/write-hold" ]; then`,
    `  case " $* " in`,
    `    *" ${writeToken} "*)`,
    `      touch "${writeArmed}"`,
    `      while [ -f "${dirForSh}/write-hold" ]; do echo waiting; sleep 0.01; done`,
    '      ;;',
    '  esac',
    'fi',
    'exec git "$@"',
    '',
  ].join('\n'), { mode: 0o755 });
  vi.stubEnv('GIT_BINARY', wrapper);
  return {
    commitEntered,
    writeArmed,
    releaseCommit() {
      fs.rmSync(commitStall, { force: true });
    },
    releaseWrite() {
      fs.rmSync(writeSentinel, { force: true });
    },
    releaseAll() {
      fs.rmSync(commitStall, { force: true });
      fs.rmSync(writeSentinel, { force: true });
    },
  };
};

// The write launched while the queued commit observably sat inside its
// critical section. A serialized write cannot arm while the commit is still
// inside the mutation queue, so `writeArmed` observed before the commit is
// released is categorically absent on fixed code. On unfixed code the write
// overlapped the commit and armed while it was still open — the exact defect
// these tests pin. `write-hold` then keeps the write's git process open so
// the write cannot settle before the test inspects final state ordering.
const expectSerializedBehindCommit = async (commitPromise, writePromise, order, gates) => {
  // The positive barrier is observed while the commit is still held open,
  // not after it settles and not a fixed empty poll. The write launched while
  // the commit observably sat inside its critical section, so an unqueued
  // write overlaps it and arms within milliseconds — the short poll only
  // bounds how long that overlap takes to surface and never gates the
  // passing path. At this point the commit is still inside the mutation
  // queue, so a serialized write cannot have armed: `writeArmed` is
  // categorically absent. Capturing the state here — before any release — is
  // what makes it a categorical barrier rather than a timing margin: how fast
  // the write starts once the commit settles cannot affect a state observed
  // while the commit was still open. The commit is then released and its
  // settlement awaited, which is itself positive proof the queue drained in
  // order before the write completed.
  const overlappedWhileCommitHeld = await waitForCondition(() => fs.existsSync(gates.writeArmed), 300);
  const armedWhileCommitHeld = fs.existsSync(gates.writeArmed);
  gates.releaseCommit();
  const committed = await commitPromise;
  expect(committed.status).toBe('fulfilled');
  expect(armedWhileCommitHeld).toBe(false);
  expect(overlappedWhileCommitHeld).toBe(false);
  gates.releaseWrite();
  const outcome = await writePromise;
  expect(order).toEqual(['commit', 'write']);
  return outcome;
};

const launchQueuedCommit = (repo, order) => {
  fs.writeFileSync(path.join(repo, 'queued.txt'), 'queued commit content\n');
  return commit(repo, 'queued commit overlapping worktree mutation', { files: ['queued.txt'] }).then(
    (value) => { order.push('commit'); return { status: 'fulfilled', value }; },
    (error) => { order.push('commit'); return { status: 'rejected', error }; },
  );
};

const noOpHydration = async () => ({ status: 'not-needed', submodules: [], lfs: [] });
const serverOptions = { hydrateCheckout: noOpHydration };

describe('worktree lifecycle mutations on the repository mutation queue', () => {
  it('serializes the worktree-add mutation of worktree creation behind a queued commit', async () => {
    const repo = createSeedRepository();
    const gates = useCommitAndWriteStallingGit('worktree', 'add');
    try {
      const order = [];
      const commitPromise = launchQueuedCommit(repo, order);
      const commitEntered = await waitForCondition(() => fs.existsSync(gates.commitEntered));
      expect(commitEntered).toBe(true);

      const writePromise = createWorktree(repo, { mode: 'new', branchName: 'feature/queued-add', worktreeName: 'queued-add' }, serverOptions)
        .then(
          (value) => { order.push('write'); return { status: 'fulfilled', value }; },
          (error) => { order.push('write'); return { status: 'rejected', error }; },
        );

      const outcome = await expectSerializedBehindCommit(commitPromise, writePromise, order, gates);
      expect(outcome.status).toBe('fulfilled');
      const created = outcome.value;
      await expect.poll(async () => (await getWorktreeBootstrapStatus(created.path)).status, { timeout: 20_000 }).not.toBe('pending');
      expect(await getWorktreeBootstrapStatus(created.path)).toMatchObject({ status: 'ready' });
      expect(fs.existsSync(path.join(created.path, 'file.txt'))).toBe(true);
      expect(fs.existsSync(path.join(created.path, 'queued.txt'))).toBe(true);
      expect(fs.existsSync(path.join(repo, '.git', 'index.lock'))).toBe(false);
      await removeWorktree(repo, { directory: created.path });
    } finally {
      gates.releaseAll();
    }
  }, 30_000);

  it('serializes the populate reset behind a queued commit in the same repository', async () => {
    const repo = createSeedRepository();
    const linkedPath = path.join(root, 'populated');
    git(repo, ['worktree', 'add', '--no-checkout', '-b', 'feature/populated', linkedPath, 'HEAD']);

    const gates = useCommitAndWriteStallingGit('reset', '--hard');
    try {
      const order = [];
      const commitPromise = launchQueuedCommit(repo, order);
      const commitEntered = await waitForCondition(() => fs.existsSync(gates.commitEntered));
      expect(commitEntered).toBe(true);

      const writePromise = populateWorktreeWithLockRecovery(linkedPath)
        .then(
          (value) => { order.push('write'); return { status: 'fulfilled', value }; },
          (error) => { order.push('write'); return { status: 'rejected', error }; },
        );

      const outcome = await expectSerializedBehindCommit(commitPromise, writePromise, order, gates);
      expect(outcome.status).toBe('fulfilled');
      expect(fs.readFileSync(path.join(linkedPath, 'file.txt'), 'utf8')).toBe('base\n');
      const gitdirLine = fs.readFileSync(path.join(linkedPath, '.git'), 'utf8');
      const linkedGitDir = path.resolve(linkedPath, gitdirLine.trim().replace(/^gitdir: /, ''));
      expect(fs.existsSync(path.join(linkedGitDir, 'index.lock'))).toBe(false);
      expect(git(linkedPath, ['status', '--porcelain'])).toBe('');
    } finally {
      gates.releaseAll();
      try { git(repo, ['worktree', 'remove', '--force', linkedPath]); } catch { void 0; }
    }
  }, 30_000);

  it('serializes the worktree-remove mutation behind a queued commit in the same repository', async () => {
    const repo = createSeedRepository();
    const target = path.join(root, 'remove-me');
    git(repo, ['worktree', 'add', '-q', '-b', 'feature/remove-me', target]);

    const gates = useCommitAndWriteStallingGit('worktree', 'remove');
    try {
      const order = [];
      const commitPromise = launchQueuedCommit(repo, order);
      const commitEntered = await waitForCondition(() => fs.existsSync(gates.commitEntered));
      expect(commitEntered).toBe(true);

      const writePromise = removeWorktree(repo, { directory: target })
        .then(
          (value) => { order.push('write'); return { status: 'fulfilled', value }; },
          (error) => { order.push('write'); return { status: 'rejected', error }; },
        );

      const outcome = await expectSerializedBehindCommit(commitPromise, writePromise, order, gates);
      expect(outcome.status).toBe('fulfilled');
      expect(fs.existsSync(target)).toBe(false);
      expect(git(repo, ['worktree', 'list', '--porcelain'])).not.toContain('remove-me');
    } finally {
      gates.releaseAll();
      try { git(repo, ['worktree', 'remove', '--force', target]); } catch { void 0; }
    }
  }, 30_000);

  it('serializes the removal-time branch deletion behind a queued commit in the same repository', async () => {
    const repo = createSeedRepository();
    const target = path.join(root, 'branch-delete-me');
    git(repo, ['worktree', 'add', '-q', '-b', 'feature/branch-delete-me', target]);

    const gates = useCommitAndWriteStallingGit('branch', '-D');
    try {
      const order = [];
      const commitPromise = launchQueuedCommit(repo, order);
      const commitEntered = await waitForCondition(() => fs.existsSync(gates.commitEntered));
      expect(commitEntered).toBe(true);

      const writePromise = removeWorktree(repo, { directory: target, deleteLocalBranch: true })
        .then(
          (value) => { order.push('write'); return { status: 'fulfilled', value }; },
          (error) => { order.push('write'); return { status: 'rejected', error }; },
        );

      const outcome = await expectSerializedBehindCommit(commitPromise, writePromise, order, gates);
      expect(outcome.status).toBe('fulfilled');
      expect(fs.existsSync(target)).toBe(false);
      const branchSurvives = (() => {
        try {
          git(repo, ['show-ref', '--verify', '--quiet', 'refs/heads/feature/branch-delete-me']);
          return true;
        } catch {
          return false;
        }
      })();
      expect(branchSurvives).toBe(false);
      expect(git(repo, ['log', '--format=%s', '-1'])).toBe('queued commit overlapping worktree mutation');
    } finally {
      gates.releaseAll();
      try { git(repo, ['worktree', 'remove', '--force', target]); } catch { void 0; }
    }
  }, 30_000);
});
