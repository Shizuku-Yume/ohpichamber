import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commit } from './commit.js';
import { fetchRemoteBranchRef } from './diff-range.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';
import { startWorktreeBootstrap } from './worktree-bootstrap-run.js';
import { getWorktreeBootstrapStatus } from './worktree-bootstrap-status.js';
import { createWorktree } from './worktree-create.js';

const tempDirs = [];
const createTempDir = (prefix = 'ohpichamber-git-minors-') => {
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

let root;
let git;

// `GIT_BINARY` is a simple-git spelling the service itself honors: the
// fixtures and the service must resolve the same binary so a stalling
// wrapper controls both. `vanillaGit` keeps one unwrapped copy of the real
// binary for fixture setup that must never stall.
let vanillaGit;

beforeEach(() => {
  root = createTempDir('ohpichamber-git-minors-home-');
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'));
  fs.writeFileSync(path.join(root, 'gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n');
  vi.stubEnv('OHPICHAMBER_DATA_DIR', path.join(root, 'data'));
  vanillaGit = path.join(root, 'vanilla-git');
  fs.writeFileSync(vanillaGit, '#!/bin/sh\nexec git "$@"\n', { mode: 0o755 });
  vi.stubEnv('GIT_BINARY', vanillaGit);
  git = (cwd, args) => execFileSync(vanillaGit, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

// A repository on `main` whose bare `origin` remote publishes `main`, so
// remote-tracking refs exist locally.
const createRepositoryWithRemote = () => {
  const remote = createTempDir();
  const repo = path.join(createTempDir(), 'repo');
  fs.mkdirSync(repo);
  git(remote, ['init', '--bare', '--initial-branch=main']);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(repo, 'file.txt'), 'base\n');
  git(repo, ['add', 'file.txt']);
  git(repo, ['commit', '-qm', 'base']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  git(repo, ['fetch', '-q', 'origin']);
  return { remote, repo };
};

// A wrapper git binary stalls matching subcommand invocations behind a
// sentinel file the test alone controls, emitting output while it waits so
// simple-git's stall timeout never fires. The `entered` sentinel is the
// observable proof that the operation's git work started. With `token` null
// every invocation of the subcommand stalls; otherwise only invocations
// carrying the token.
const useStallingGit = (command, token) => {
  const bin = createTempDir('ohpichamber-git-minors-bin-');
  const hold = path.join(bin, 'hold');
  const entered = path.join(bin, 'entered');
  const wrapper = path.join(bin, 'stalling-git');
  const dirForSh = process.platform === 'win32' ? bin.replace(/\\/g, '/') : bin;
  fs.writeFileSync(hold, 'wait\n');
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
    `if [ "$command" = "${command}" ] && [ -f "${dirForSh}/hold" ]; then`,
    ...(token ? [
      `  case " $* " in`,
      `    *" ${token} "*)`,
    ] : []),
    `  touch "${entered}"`,
    `  while [ -f "${dirForSh}/hold" ]; do echo waiting; sleep 0.01; done`,
    ...(token ? [
      '      ;;',
      '  esac',
    ] : []),
    'fi',
    `exec "${vanillaGit}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });
  vi.stubEnv('GIT_BINARY', wrapper);
  return {
    entered,
    release() {
      fs.rmSync(hold, { force: true });
    },
  };
};

const noOpHydration = async () => ({ status: 'not-needed', submodules: [], lfs: [] });

const branchConfig = (repo, branch, key) => {
  try {
    return git(repo, ['config', '--get', `branch.${branch}.${key}`]);
  } catch {
    return '';
  }
};

describe('fetchRemoteBranchRef mutation queueing', () => {
  it('runs the fetch ref write behind a queued commit in the same repository', async () => {
    const { repo } = createRepositoryWithRemote();
    const commitGates = useStallingGit('commit', null);
    try {
      fs.writeFileSync(path.join(repo, 'queued.txt'), 'queued commit content\n');
      const commitPromise = commit(repo, 'queued commit overlapping fetch', { files: ['queued.txt'] }).then(
        (value) => ({ status: 'fulfilled', value }),
        (error) => ({ status: 'rejected', error }),
      );
      expect(await waitForCondition(() => fs.existsSync(commitGates.entered))).toBe(true);

      let fetchSettled = false;
      const fetchPromise = fetchRemoteBranchRef(repo, 'origin', 'main').then(
        (value) => { fetchSettled = true; return { status: 'fulfilled', value }; },
        (error) => { fetchSettled = true; return { status: 'rejected', error }; },
      );

      // The fetch launched while the queued commit observably sat inside its
      // critical section. A serialized fetch cannot run its own git work
      // until the commit leaves the mutation queue, so it cannot have
      // settled while the commit is still held — the state is captured
      // before any release, making it categorical rather than a timing
      // margin. The bounded poll only gives an unqueued fetch a window in
      // which its overlap would surface; it never gates the passing path.
      const settledWhileCommitHeld = await waitForCondition(() => fetchSettled, 400);
      expect(settledWhileCommitHeld).toBe(false);
      expect(fetchSettled).toBe(false);

      commitGates.release();
      const committed = await commitPromise;
      expect(committed.status).toBe('fulfilled');
      const fetched = await fetchPromise;
      expect(fetched.status).toBe('fulfilled');
    } finally {
      commitGates.release();
    }
  }, 30_000);

  it('serializes the fetch ref write itself behind a queued commit', async () => {
    const { repo } = createRepositoryWithRemote();
    const commitGates = useStallingGit('commit', null);
    try {
      fs.writeFileSync(path.join(repo, 'queued.txt'), 'queued commit content\n');
      const commitPromise = commit(repo, 'queued commit overlapping fetch', { files: ['queued.txt'] }).then(
        (value) => ({ status: 'fulfilled', value }),
        (error) => ({ status: 'rejected', error }),
      );
      expect(await waitForCondition(() => fs.existsSync(commitGates.entered))).toBe(true);

      const fetchGates = useStallingGit('fetch', 'origin');
      const fetchPromise = fetchRemoteBranchRef(repo, 'origin', 'main').then(
        (value) => ({ status: 'fulfilled', value }),
        (error) => ({ status: 'rejected', error }),
      );

      // While the commit is held, the fetch's git process cannot even have
      // started when the write is queued: `entered` stays absent. Unqueued,
      // the fetch spawns and arms the sentinel long before the poll ends.
      const overlappedWhileCommitHeld = await waitForCondition(() => fs.existsSync(fetchGates.entered), 2_000);
      expect(overlappedWhileCommitHeld).toBe(false);

      commitGates.release();
      const committed = await commitPromise;
      expect(committed.status).toBe('fulfilled');
      expect(await waitForCondition(() => fs.existsSync(fetchGates.entered))).toBe(true);
      fetchGates.release();
      const fetched = await fetchPromise;
      expect(fetched.status).toBe('fulfilled');
    } finally {
      commitGates.release();
    }
  }, 30_000);
});

describe('applyUpstreamConfiguration', () => {
  it('runs the upstream write behind a mutation-queue barrier', async () => {
    const { repo } = createRepositoryWithRemote();
    const worktreeDir = path.join(root, 'upstream-barrier-wt');
    git(repo, ['worktree', 'add', '-q', '-b', 'feature/upstream-barrier', worktreeDir]);

    // The write spawns `git branch --set-upstream-to`; `upstream-entered`
    // is proof that process started.
    const bin = createTempDir('ohpichamber-git-minors-bin-');
    const upstreamEntered = path.join(bin, 'upstream-entered');
    const wrapper = path.join(bin, 'upstream-sentinel-git');
    fs.writeFileSync(wrapper, [
      '#!/bin/sh',
      'case " $* " in',
      '  *" --set-upstream-to"*)',
      `    touch "${upstreamEntered}"`,
      '    ;;',
      'esac',
      `exec "${vanillaGit}" "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('GIT_BINARY', wrapper);

    // Hold the repository mutation queue behind a pure promise barrier —
    // no git process, so nothing in git itself can serialize the write.
    // `barrierEntered` is positive proof the barrier task runs inside the
    // queue hold, so nothing below depends on how long queue acquisition
    // takes. Queued, the upstream write cannot start until the barrier
    // releases; unqueued it would start within a few hundred milliseconds.
    let releaseBarrier = () => { };
    let markBarrierEntered = () => { };
    const barrierEntered = new Promise((resolve) => { markBarrierEntered = resolve; });
    const barrier = new Promise((resolve) => { releaseBarrier = resolve; });
    const barrierHeld = withGitRepositoryMutationQueue(repo, () => {
      markBarrierEntered();
      return barrier;
    });
    await barrierEntered;

    await startWorktreeBootstrap({
      directory: worktreeDir,
      primaryWorktree: repo,
      localBranch: 'feature/upstream-barrier',
      setUpstream: true,
      upstreamRemote: 'origin',
      upstreamBranch: 'main',
      ensureRemoteName: '',
      ensureRemoteUrl: '',
      startCommand: undefined,
      contributorFork: false,
      checkoutRemoteName: '',
      populated: true,
    });

    const spawnedWhileHeld = await waitForCondition(() => fs.existsSync(upstreamEntered), 1_500);
    expect(spawnedWhileHeld).toBe(false);

    releaseBarrier();
    await barrierHeld.catch(() => { });
    expect(await waitForCondition(() => fs.existsSync(upstreamEntered), 5_000)).toBe(true);
    await expect.poll(
      async () => (await getWorktreeBootstrapStatus(worktreeDir)).status,
      { timeout: 20_000 },
    ).not.toBe('pending');
    expect(branchConfig(repo, 'feature/upstream-barrier', 'remote')).toBe('origin');
  }, 30_000);

  it('reports a failed upstream write as a failed bootstrap instead of ready', async () => {
    const { repo } = createRepositoryWithRemote();
    // `--set-upstream-to` answers every invocation with a failure, so the
    // upstream write cannot succeed; the bootstrap must surface the failure
    // instead of completing ready with a missing upstream.
    const bin = createTempDir('ohpichamber-git-minors-bin-');
    const wrapper = path.join(bin, 'failing-upstream-git');
    fs.writeFileSync(wrapper, [
      '#!/bin/sh',
      'case " $* " in',
      '  *" --set-upstream-to"*) echo "fatal: forced upstream failure" >&2; exit 1;;',
      'esac',
      `exec "${vanillaGit}" "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('GIT_BINARY', wrapper);

    const created = await createWorktree(repo, {
      mode: 'new',
      branchName: 'feature/upstream-fails',
      worktreeName: 'upstream-fails',
      setUpstream: true,
      upstreamRemote: 'origin',
      upstreamBranch: 'main',
    }, { hydrateCheckout: noOpHydration });

    await expect.poll(
      async () => (await getWorktreeBootstrapStatus(created.path)).status,
      { timeout: 20_000 },
    ).not.toBe('pending');
    const status = await getWorktreeBootstrapStatus(created.path);
    expect(status).toMatchObject({ status: 'failed', errorCode: 'UPSTREAM_CONFIGURATION_FAILED' });
  }, 30_000);

  it('fails the bootstrap with UPSTREAM_CONFIGURATION_FAILED when the upstream remote ref is missing', async () => {
    const { repo } = createRepositoryWithRemote();
    // No remote publishes `missing`, so `refs/remotes/origin/missing` never
    // exists locally: the upstream write must fail loudly rather than leave
    // a ready checkout with silent missing tracking.
    const created = await createWorktree(repo, {
      mode: 'new',
      branchName: 'feature/upstream-missing',
      worktreeName: 'upstream-missing',
      setUpstream: true,
      upstreamRemote: 'origin',
      upstreamBranch: 'missing',
    }, { hydrateCheckout: noOpHydration });

    await expect.poll(
      async () => (await getWorktreeBootstrapStatus(created.path)).status,
      { timeout: 20_000 },
    ).not.toBe('pending');
    const status = await getWorktreeBootstrapStatus(created.path);
    expect(status).toMatchObject({ status: 'failed', errorCode: 'UPSTREAM_CONFIGURATION_FAILED' });
    expect(branchConfig(repo, 'feature/upstream-missing', 'remote')).toBe('');
  }, 30_000);

  it('fails the bootstrap when the upstream ref disappears inside the mutation queue', async () => {
    const { repo } = createRepositoryWithRemote();
    // The first show-ref probe still sees the remote-tracking ref. Inside
    // the queue, the wrapper deletes it before the re-check, so the
    // disappearance is only discovered at the check-then-act point.
    const bin = createTempDir('ohpichamber-git-minors-bin-');
    const probed = path.join(bin, 'probed');
    const wrapper = path.join(bin, 'vanishing-ref-git');
    fs.writeFileSync(wrapper, [
      '#!/bin/sh',
      'case " $* " in',
      '  *" show-ref "*)',
      '    case " $* " in',
      '      *" refs/remotes/origin/main"*)',
      `        if [ -f "${probed}" ]; then`,
      '          case " $* " in',
      '            *" --verify "*)',
      `              "${vanillaGit}" -C "${repo}" update-ref -d refs/remotes/origin/main`,
      '              ;;',
      '          esac',
      '        else',
      `          touch "${probed}"`,
      '        fi',
      '        ;;',
      '    esac',
      '    ;;',
      'esac',
      `exec "${vanillaGit}" "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('GIT_BINARY', wrapper);

    const worktreeDir = path.join(root, 'upstream-vanishes-wt');
    execFileSync(vanillaGit, ['-C', repo, 'worktree', 'add', '-q', '-b', 'feature/upstream-vanishes', worktreeDir], { encoding: 'utf8' });

    await startWorktreeBootstrap({
      directory: worktreeDir,
      primaryWorktree: repo,
      localBranch: 'feature/upstream-vanishes',
      setUpstream: true,
      upstreamRemote: 'origin',
      upstreamBranch: 'main',
      ensureRemoteName: '',
      ensureRemoteUrl: '',
      startCommand: undefined,
      contributorFork: false,
      checkoutRemoteName: '',
      populated: true,
    });

    await expect.poll(
      async () => (await getWorktreeBootstrapStatus(worktreeDir)).status,
      { timeout: 20_000 },
    ).not.toBe('pending');
    const status = await getWorktreeBootstrapStatus(worktreeDir);
    expect(status).toMatchObject({ status: 'failed', errorCode: 'UPSTREAM_CONFIGURATION_FAILED' });
  }, 30_000);
});

describe('worktree create command', () => {
  it('does not hold the repository mutation mutex while the user command runs', async () => {
    const { repo } = createRepositoryWithRemote();
    // The create command blocks on a barrier file: while it waits, a queued
    // commit must still proceed — proof the command does not hold the
    // repository mutex. The command creates the worktree only after the
    // commit has observably completed.
    const bin = createTempDir('ohpichamber-git-minors-bin-');
    const commandHold = path.join(bin, 'command-hold');
    const commandEntered = path.join(bin, 'command-entered');
    fs.writeFileSync(commandHold, 'wait\n');
    const script = path.join(bin, 'create-command.sh');
    fs.writeFileSync(script, [
      '#!/bin/sh',
      `touch "${commandEntered}"`,
      `while [ -f "${commandHold}" ]; do sleep 0.01; done`,
      `"${vanillaGit}" -C "$1" worktree add --no-checkout "$WORKTREE_PATH" "$WORKTREE_BRANCH"`,
      '',
    ].join('\n'), { mode: 0o755 });

    const createPromise = createWorktree(repo, {
      mode: 'new',
      branchName: 'feature/command-created',
      worktreeName: 'command-created',
      createCommand: `sh "${script}" "${repo}"`,
    }, { hydrateCheckout: noOpHydration }).then(
      (value) => ({ status: 'fulfilled', value }),
      (error) => ({ status: 'rejected', error }),
    );

    expect(await waitForCondition(() => fs.existsSync(commandEntered))).toBe(true);

    // The command is observably blocked on its barrier. A queued mutation
    // must proceed now: if the command held the mutex, this commit would
    // stall behind it for the command's remaining lifetime.
    fs.writeFileSync(path.join(repo, 'during-command.txt'), 'committed while the create command runs\n');
    const committed = await commit(repo, 'commit while create command blocked', { files: ['during-command.txt'] });
    expect(committed).toBeTruthy();

    fs.rmSync(commandHold, { force: true });
    const created = await createPromise;
    expect(created.status).toBe('fulfilled');
    if (created.status !== 'fulfilled') return;
    await expect.poll(
      async () => (await getWorktreeBootstrapStatus(created.value.path)).status,
      { timeout: 20_000 },
    ).not.toBe('pending');
    expect(await getWorktreeBootstrapStatus(created.value.path)).toMatchObject({ status: 'ready' });
    expect(git(repo, ['worktree', 'list', '--porcelain'])).toContain('feature/command-created');
  }, 30_000);
});

describe('initializeRepository mutation queueing', () => {
  it('runs git init through the repository mutation queue keyed on the target directory', async () => {
    const { initializeRepository } = await import('./repository-probe.js');
    // The queue runner derives its key from one `rev-parse --git-common-dir`
    // probe before running the task, so a queued init is always preceded by
    // that probe; unqueued, init would run with no probe at all.
    const bin = createTempDir('ohpichamber-git-minors-bin-');
    const probes = path.join(bin, 'probes');
    const wrapper = path.join(bin, 'init-sentinel-git');
    fs.writeFileSync(wrapper, [
      '#!/bin/sh',
      'case " $* " in',
      '  *" rev-parse "*" --git-common-dir"*|*"--git-common-dir "*)',
      `    echo rev-parse >> "${probes}"`,
      '    ;;',
      '  *" init"*)',
      `    echo init >> "${probes}"`,
      '    ;;',
      'esac',
      `exec "${vanillaGit}" "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('GIT_BINARY', wrapper);

    const target = path.join(createTempDir(), 'init-target');
    fs.mkdirSync(target);
    await initializeRepository(target);

    expect(fs.existsSync(path.join(target, '.git'))).toBe(true);
    const recorded = fs.existsSync(probes) ? fs.readFileSync(probes, 'utf8').trim().split('\n') : [];
    expect(recorded).toContain('rev-parse');
    expect(recorded).toContain('init');
    expect(recorded.indexOf('rev-parse')).toBeLessThan(recorded.indexOf('init'));
  }, 30_000);

  it('holds the queue for a directory that already is a repository so init serializes behind in-flight mutations', async () => {
    const { initializeRepository } = await import('./repository-probe.js');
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

    const bin = createTempDir('ohpichamber-git-minors-bin-');
    const wrapper = path.join(bin, 'init-count-git');
    fs.writeFileSync(wrapper, [
      '#!/bin/sh',
      'case " $* " in',
      '  *" init"*)',
      `    echo init >> "${bin}/inits"`,
      '    ;;',
      'esac',
      `exec "${vanillaGit}" "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('GIT_BINARY', wrapper);

    // Re-initializing an existing repository is a valid serialized mutation:
    // it rewrites `.git` content and therefore must queue behind mutations
    // already in flight for the same repository.
    const initPromise = initializeRepository(repo).then(
      (value) => ({ status: 'fulfilled', value }),
      (error) => ({ status: 'rejected', error }),
    );

    const overlappedWhileHeld = await waitForCondition(() => fs.existsSync(`${bin}/inits`), 400);
    expect(overlappedWhileHeld).toBe(false);

    releaseBarrier();
    await barrierHeld.catch(() => { });
    const outcome = await initPromise;
    expect(outcome.status).toBe('fulfilled');
    expect(fs.existsSync(`${bin}/inits`)).toBe(true);
  }, 30_000);
});
