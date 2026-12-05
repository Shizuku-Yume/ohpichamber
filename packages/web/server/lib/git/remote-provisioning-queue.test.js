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

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (cwd, file, text) => fs.writeFileSync(path.join(cwd, file), text);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-remote-provisioning-')));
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
  fs.rmSync(root, { recursive: true, force: true });
});

const createProvisioning = () => createRemoteProvisioning({ runGitCommand, runGitCommandOrThrow });

describe('remote provisioning on the repository mutation queue', () => {
  it('serializes concurrent provisioning of the same remote without a duplicate-add failure', async () => {
    const provisioning = createProvisioning();
    const remoteName = 'pr-shared';
    const remoteUrl = 'https://example.com/overlap/shared.git';

    // Two concurrent ensure calls for the same remote: serialized, the second
    // observes the first's completed add. Unserialized, both pass the get-url
    // check and both run `git remote add`; one fails `remote already exists`.
    const first = provisioning.ensureRemoteWithUrl(repo, remoteName, remoteUrl);
    const second = provisioning.ensureRemoteWithUrl(repo, remoteName, remoteUrl);

    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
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
    const provisioning = createProvisioning();
    const remoteName = 'pr-config-overlap';
    const remoteUrl = 'https://example.com/overlap/config.git';

    // The provisioning `git remote add` writes `.git/config`; so does the
    // queued `setLocalIdentity`. On the unfixed tree the bespoke per-remote
    // queue is a different mutex than the canonical repository mutation queue,
    // so the two writes race `.git/config.lock`. After the fix both serialize
    // on the canonical queue, so neither surfaces `could not lock config file`.
    // The config-write retry loop in worktree-metadata.ts is the in-repo proof
    // that this collision occurs in practice.
    const iterations = 5;
    const configWrites = [];
    for (let index = 0; index < iterations; index += 1) {
      configWrites.push(setLocalIdentity(repo, { userName: `Queued ${index}`, userEmail: `queued${index}@example.com` }));
    }

    const provisioned = provisioning.ensureRemoteWithUrl(repo, remoteName, remoteUrl);

    const results = await Promise.allSettled([...configWrites, provisioned]);
    const lockFailures = results.filter((result) => result.status === 'rejected'
      && /could not lock config file/i.test(String(result.reason?.message || result.reason)));
    expect(lockFailures).toEqual([]);
    await expect(provisioned).resolves.toBeUndefined();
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
