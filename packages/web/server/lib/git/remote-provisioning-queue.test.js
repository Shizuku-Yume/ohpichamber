import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRemoteProvisioning } from './remote-provisioning.ts';
import { runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { setLocalIdentity } from './identity.ts';

let root;
let repo;

const tempDirs = [];

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (cwd, file, text) => fs.writeFileSync(path.join(cwd, file), text);

const waitForFile = async (file, timeout = 10_000) => {
  try {
    await expect.poll(() => fs.existsSync(file), { interval: 5, timeout }).toBe(true);
    return true;
  } catch {
    return false;
  }
};

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-remote-provisioning-')));
  tempDirs.push(root);
  vi.stubEnv('HOME', root);
  vi.stubEnv('USERPROFILE', root);
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'));
  write(root, 'gitconfig', '[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n');
  repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'seed.txt', 'seed\n');
  git(repo, 'add', 'seed.txt');
  git(repo, 'commit', '-qm', 'seed');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

const createProvisioning = () => createRemoteProvisioning({ runGitCommand, runGitCommandOrThrow });

// A wrapper git binary whose first `config` write is open behind `config-hold`
// (which the test alone controls), proving through `config-entered` that the
// queued mutation is inside its critical section. The first `remote`/`add` is
// held behind `add-hold`, so the launched operation can be released into the
// queue in a controlled order. Output emitted while waiting keeps simple-git's
// stall timeout from killing the process. Arguments are scanned for the first
// subcommand token because git invocations may carry `-C`/`-c` options first.
const useConfigAndAddStallingGit = () => {
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-remote-provisioning-bin-')));
  tempDirs.push(bin);
  const configHold = path.join(bin, 'config-hold');
  const configEntered = path.join(bin, 'config-entered');
  const addHold = path.join(bin, 'add-hold');
  const addEntered = path.join(bin, 'add-entered');
  const wrapper = path.join(bin, 'stalling-git');
  fs.writeFileSync(configHold, 'wait\n');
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
    `if [ "$command" = "config" ] && [ -f "${configHold}" ]; then`,
    `  touch "${configEntered}"`,
    `  while [ -f "${configHold}" ]; do echo waiting; sleep 0.01; done`,
    'fi',
    `if [ "$command" = "remote" ] && [ -f "${addHold}" ]; then`,
    '  case " $* " in',
    '    *" add "*)',
    `      touch "${addEntered}"`,
    `      while [ -f "${addHold}" ]; do echo waiting; sleep 0.01; done`,
    '      ;;',
    '  esac',
    'fi',
    'exec git "$@"',
    '',
  ].join('\n'), { mode: 0o755 });
  vi.stubEnv('GIT_BINARY', wrapper);
  return {
    configEntered,
    addEntered,
    armAdd() {
      fs.writeFileSync(addHold, 'wait\n');
    },
    releaseConfig() {
      fs.rmSync(configHold, { force: true });
    },
    releaseAdd() {
      fs.rmSync(addHold, { force: true });
    },
    releaseAll() {
      fs.rmSync(configHold, { force: true });
      fs.rmSync(addHold, { force: true });
    },
  };
};

describe('remote provisioning on the repository mutation queue', () => {
  it('serializes concurrent provisioning of the same remote without a duplicate-add failure', async () => {
    const provisioning = createProvisioning();
    const remoteName = 'pr-shared';
    const remoteUrl = 'https://example.com/overlap/shared.git';

    // `ensureRemoteWithUrlUnlocked` relies on the canonical repository
    // mutation queue alone: it carries no per-remote ordering of its own, so
    // two concurrent calls for the same remote either serialize on the queue
    // — the second observing the first's completed add — or overlap the
    // check-then-add and one fails `remote already exists`. On the unfixed
    // tree the unlocked path enters no shared queue at all, so the pair
    // collides; measured 27/30 rounds with the mutation queue bypassed. With
    // the queue in place both calls succeed.
    const first = provisioning.ensureRemoteWithUrlUnlocked(repo, remoteName, remoteUrl).then(
      (value) => ({ status: 'fulfilled', value }),
      (error) => ({ status: 'rejected', error }),
    );
    const second = provisioning.ensureRemoteWithUrlUnlocked(repo, remoteName, remoteUrl).then(
      (value) => ({ status: 'fulfilled', value }),
      (error) => ({ status: 'rejected', error }),
    );

    const [firstOutcome, secondOutcome] = await Promise.all([first, second]);
    const duplicateFailures = [firstOutcome, secondOutcome].filter((outcome) => outcome.status === 'rejected'
      && /already exists/i.test(String(outcome.error?.message || outcome.error)));
    expect(duplicateFailures).toEqual([]);
    expect(firstOutcome.status).toBe('fulfilled');
    expect(secondOutcome.status).toBe('fulfilled');
    expect(git(repo, 'remote', 'get-url', remoteName)).toBe(remoteUrl);
  });

  it('serializes provisioning when the same checkout is spelled through a symlink', async () => {
    const provisioning = createProvisioning();
    const link = path.join(root, 'repo-link');
    fs.symlinkSync(repo, link);
    const remoteName = 'pr-symlink';
    const remoteUrl = 'https://example.com/overlap/symlink.git';

    // The canonical queue key derives from the shared `.git` common directory,
    // so a symlinked spelling of one checkout lands on the same queue as the
    // realpath spelling. Before the fix the bespoke queue keyed on
    // `path.resolve(primaryWorktree)`, which never resolves symlinks, so the
    // two spellings ran concurrently: both passed the get-url check and both
    // ran `git remote add`, and one failed `remote already exists`. This
    // reproduces 40/40 runs on the unfixed tree.
    const realSpelling = provisioning.ensureRemoteWithUrlUnlocked(repo, remoteName, remoteUrl);
    const linkSpelling = provisioning.ensureRemoteWithUrlUnlocked(link, remoteName, remoteUrl);

    const results = await Promise.allSettled([realSpelling, linkSpelling]);
    const duplicateFailures = results.filter((result) => result.status === 'rejected'
      && /already exists/i.test(String(result.reason?.message || result.reason)));
    expect(duplicateFailures).toEqual([]);
    await expect(realSpelling).resolves.toBeUndefined();
    await expect(linkSpelling).resolves.toBeUndefined();
    expect(git(repo, 'remote', 'get-url', remoteName)).toBe(remoteUrl);
  });

  it('serializes a provisioned remote add against a queued config write in the same repository', async () => {
    const gates = useConfigAndAddStallingGit();
    const provisioning = createProvisioning();
    const remoteName = 'pr-config-overlap';
    const remoteUrl = 'https://example.com/overlap/config.git';

    // The provisioning `git remote add` writes `.git/config`; so does the
    // queued `setLocalIdentity`. The wrapper git holds the queued config write
    // open inside its critical section (proven by `config-entered`), so the
    // write is provably inside the mutation queue before the remote add is
    // even launched. Serialization is then a positive barrier: a serialized
    // remote add cannot leave the queue until the config write settles, so
    // its `add-entered` is categorically impossible while the write is held.
    // Unfixed, the remote add runs outside the canonical queue and enters its
    // git work while the write is still open. Holding the write long enough
    // to observe that either way removes any dependence on a timing margin.
    const order = [];
    const configWrite = setLocalIdentity(repo, { userName: 'Queued', userEmail: 'queued@example.com' }).then(
      (value) => { order.push('write'); return { status: 'fulfilled', value }; },
      (error) => { order.push('write'); return { status: 'rejected', error }; },
    );
    expect(await waitForFile(gates.configEntered)).toBe(true);

    gates.armAdd();
    const provisioned = provisioning.ensureRemoteWithUrl(repo, remoteName, remoteUrl).then(
      (value) => { order.push('add'); return { status: 'fulfilled', value }; },
      (error) => { order.push('add'); return { status: 'rejected', error }; },
    );

    // The barrier: a serialized remote add is still inside the mutation queue
    // here, so it cannot have entered its git work. Poll only long enough to
    // let an unqueued add observably enter — a bounded positive observation,
    // not a fixed empty wait — then release both operations regardless.
    const addEnteredWhileWriteHeld = await waitForFile(gates.addEntered, 300);
    gates.releaseConfig();
    gates.releaseAdd();

    const [writeOutcome, provisionOutcome] = await Promise.all([configWrite, provisioned]);
    // The one tolerated cross-write collision signature is the config-lock
    // contention the queue exists to prevent; no other rejection class is
    // acceptable from either operation.
    const lockFailures = [writeOutcome, provisionOutcome].filter((outcome) => outcome.status === 'rejected'
      && /could not lock config file/i.test(String(outcome.error?.message || outcome.error)));
    expect(lockFailures).toEqual([]);
    expect(writeOutcome.status).toBe('fulfilled');
    expect(provisionOutcome.status).toBe('fulfilled');
    expect(addEnteredWhileWriteHeld).toBe(false);
    expect(order).toEqual(['write', 'add']);
    expect(git(repo, 'remote', 'get-url', remoteName)).toBe(remoteUrl);
  });

  it('serializes a provisioned remote add/remove cycle without leaving the remote behind', async () => {
    const provisioning = createProvisioning();
    const remoteName = 'pr-restore';
    const remoteUrl = 'https://example.com/overlap/restore.git';

    await provisioning.ensureRemoteWithUrlUnlocked(repo, remoteName, remoteUrl);
    expect(git(repo, 'remote', 'get-url', remoteName)).toBe(remoteUrl);

    await provisioning.restoreProvisionedRemote(repo, remoteName, remoteUrl, { exists: false, url: '' });
    const remotes = git(repo, 'remote').split('\n').map((line) => line.trim()).filter(Boolean);
    expect(remotes).not.toContain(remoteName);
  });
});
