import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { archiveWorktree, listWorktreeArchives, restoreWorktreeArchive } from './worktree-archive.js';
import { fingerprintWorktreeRestore } from './worktree-snapshot.js';

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpi-archive-test-'));
  vi.stubEnv('HOME', root);
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'global'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('GIT_ALLOW_PROTOCOL', '');
  vi.stubEnv('SSH_AUTH_SOCK', path.join(root, 'unused'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (repo, name, value) => fs.writeFileSync(path.join(repo, name), value);
const read = (repo, name) => fs.readFileSync(path.join(repo, name), 'utf8');
const init = (repo) => {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main', '--template=');
  git(repo, 'config', 'user.name', 'Archive Fixture');
  git(repo, 'config', 'user.email', 'archive@example.invalid');
  write(repo, 'tracked', 'base');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
};
const fixture = ({ nested = false } = {}) => {
  const repo = path.join(root, 'main');
  const target = path.join(root, 'task');
  const child = path.join(target, 'vendor', 'child');
  init(repo);
  if (nested) {
    const seed = path.join(root, 'seed');
    init(seed);
    write(repo, '.gitmodules', '[submodule "child"]\n path = vendor/child\n url = ../child.git\n');
    git(repo, 'add', '.gitmodules');
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${git(seed, 'rev-parse', 'HEAD')},vendor/child`);
    git(repo, 'commit', '-qm', 'add submodule');
    git(repo, 'worktree', 'add', '-q', '-b', 'task', target);
    fs.rmdirSync(child);
    fs.renameSync(seed, child);
  } else git(repo, 'worktree', 'add', '-q', '-b', 'task', target);
  const save = () => archiveWorktree(repo, { directory: target, id: 'fixture' });
  const recreate = () => git(repo, 'worktree', 'add', '-q', target, 'task');
  const restore = (archiveSessions = { prepareWorktreeArchiveRestore: async () => null }) =>
    restoreWorktreeArchive(target, { id: 'fixture' }, { archiveSessions });
  return { repo, target, child, save, recreate, restore };
};

it('round-trips exact partial staging, including staged-only content missing from the working tree', async () => {
  const { repo, target, save, recreate, restore } = fixture();
  write(target, 'tracked', 'index');
  write(target, 'added', 'index addition');
  write(target, 'removed', 'only the index sees this');
  git(target, 'add', '.');
  write(target, 'tracked', 'base');
  write(target, 'added', 'later edit');
  fs.unlinkSync(path.join(target, 'removed'));
  const index = git(target, 'write-tree');
  const before = git(target, 'status', '--porcelain');
  await save();
  expect(fs.existsSync(target)).toBe(false);
  recreate();
  await expect(restore()).resolves.toMatchObject({ conflicts: false });
  expect(git(target, 'write-tree')).toBe(index);
  expect(git(target, 'status', '--porcelain')).toBe(before);
  expect(read(target, 'added')).toBe('later edit');
  expect(read(target, 'tracked')).toBe('base');
  expect(fs.existsSync(path.join(target, 'removed'))).toBe(false);
  expect(await listWorktreeArchives(repo)).toEqual([]);
});

it('keeps a nested detached checkout, private branch, tags, stashes and unstaged work across GC and host restore', async () => {
  const { repo, target, child, save, recreate, restore } = fixture({ nested: true });
  const grandchild = path.join(child, 'nested');
  init(grandchild);
  git(grandchild, 'checkout', '--detach', '-q');
  write(grandchild, 'tracked', 'inner edit');
  git(child, 'checkout', '-qb', 'child-work');
  git(child, 'update-index', '--add', '--cacheinfo', `160000,${git(grandchild, 'rev-parse', 'HEAD')},nested`);
  git(child, 'commit', '-qm', 'local-only child history');
  git(child, 'tag', '-a', 'local-tag', '-m', 'local');
  git(child, 'branch', 'other');
  for (const message of ['first', 'second']) {
    write(child, 'tracked', message);
    git(child, 'stash', 'push', '-qm', message);
  }
  write(child, 'tracked', 'child staged');
  git(child, 'add', 'tracked');
  write(child, 'tracked', 'child unstaged');
  write(child, 'new', 'child untracked');
  const index = git(child, 'write-tree');
  const head = git(child, 'rev-parse', 'HEAD');
  const before = await fingerprintWorktreeRestore(target);
  write(grandchild, 'tracked', 'another edit');
  expect(await fingerprintWorktreeRestore(target)).not.toEqual(before);
  write(grandchild, 'tracked', 'inner edit');
  const archive = await save();
  expect(fs.existsSync(child)).toBe(false);
  git(repo, 'gc', '--prune=now');
  recreate();
  let binding = { archiveRef: archive.ref, snapshotCommit: archive.commit, revision: 1 };
  const advance = async () => binding;
  const restored = await restore({
    prepareWorktreeArchiveRestore: async () => ({ binding }),
    pinWorktreeArchiveRestore: async (_owner, input) => {
      binding = { ...binding, preapplyFingerprint: JSON.stringify(input.preapplyFingerprint), expectedFingerprint: JSON.stringify(input.expectedFingerprint) };
      return binding;
    },
    markWorktreeArchiveRestoreAttempted: advance,
    finishWorktreeArchiveRestore: advance,
    finalizeWorktreeArchiveRestore: advance,
    markWorktreeArchiveRestoreCasStarted: advance,
    markWorktreeArchiveRestoreCasCompleted: advance,
  });
  expect(restored).toMatchObject({ conflicts: false, sessionBinding: { status: 'bound' } });
  expect(git(child, 'write-tree')).toBe(index);
  expect(git(child, 'rev-parse', 'HEAD')).toBe(head);
  expect(git(child, 'branch', '--show-current')).toBe('child-work');
  expect(git(child, 'rev-parse', 'other')).toBe(head);
  expect(git(child, 'rev-parse', 'local-tag^{}')).toBe(head);
  expect(git(child, 'stash', 'list', '--format=%gs')).toBe('On child-work: second\nOn child-work: first');
  expect(read(child, 'tracked')).toBe('child unstaged');
  expect(read(child, 'new')).toBe('child untracked');
  expect(read(grandchild, 'tracked')).toBe('inner edit');
  expect(git(grandchild, 'branch', '--show-current')).toBe('');
  expect(await listWorktreeArchives(repo)).toEqual([]);
});

it('restores dirty child files even when both parent trees stayed identical', async () => {
  const { child, save, recreate, restore } = fixture({ nested: true });
  write(child, 'tracked', 'nested edit');
  await save();
  recreate();
  await restore();
  expect(read(child, 'tracked')).toBe('nested edit');
});

it('refuses a populated restore target and keeps both versions available', async () => {
  const { repo, child, save, recreate, restore } = fixture({ nested: true });
  write(child, 'tracked', 'saved');
  await save();
  recreate();
  write(child, 'tracked', 'target');
  await expect(restore()).rejects.toMatchObject({ code: 'WORKTREE_ARCHIVE_NOT_APPLIED' });
  expect(read(child, 'tracked')).toBe('target');
  expect(await listWorktreeArchives(repo)).toHaveLength(1);
});

it('refuses unsupported private refs before removal and leaves no temporary refs', async () => {
  const { repo, child, save } = fixture({ nested: true });
  git(child, 'update-ref', 'refs/private/only', 'HEAD');
  await expect(save()).rejects.toThrow(/unsupported local refs/);
  expect(read(child, 'tracked')).toBe('base');
  expect(git(child, 'for-each-ref', 'refs/ohpichamber')).toBe('');
  expect(await listWorktreeArchives(repo)).toEqual([]);
});
