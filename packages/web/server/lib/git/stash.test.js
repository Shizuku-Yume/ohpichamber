import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostGitStashFileCountsSchema, HostGitStashListSchema, HostGitStashRefResultSchema } from '@ohpichamber/agent-contract';
import { countStashFiles, listStashes, stashApply, stashDrop, stashPop, stashPush } from './stash.js';

const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
}).trim();

let root;
let repo;
let peer;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-stash-')));
  repo = path.join(root, 'repo');
  peer = path.join(root, 'peer');
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  git(root, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Base');
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

const save = async (directory, name) => {
  fs.writeFileSync(path.join(directory, name), name);
  await stashPush(directory, { message: name });
  return git(directory, 'rev-parse', 'refs/stash');
};

const hashes = () => git(repo, 'stash', 'list', '--format=%H').split('\n').filter(Boolean);

describe('stash identity across worktrees', () => {
  it.each([
    ['apply', stashApply],
    ['pop', stashPop],
    ['drop', stashDrop],
  ])('%s follows the listed ref and file count after another worktree pushes', async (action, mutate) => {
    git(repo, 'worktree', 'add', '-q', '-b', 'peer', peer);
    fs.writeFileSync(path.join(repo, 'staged'), 'staged');
    git(repo, 'add', 'staged');
    const original = await save(repo, 'mine');
    const { stashes: [listed] } = HostGitStashListSchema.parse({ stashes: await listStashes(repo) });
    const other = await save(peer, 'theirs');

    // The dialog sends only the listed ref, not a second hash field.
    const { ref } = listed;
    const counts = await countStashFiles(repo, [ref]);
    expect(HostGitStashFileCountsSchema.parse({ counts })).toEqual({ counts: { [ref]: 2 } });
    expect(HostGitStashRefResultSchema.parse(await mutate(repo, { ref }))).toEqual({ success: true, ref });
    expect(hashes()).toEqual(action === 'apply' ? [other, original] : [other]);
    expect(fs.existsSync(path.join(repo, 'theirs'))).toBe(false);
    expect(fs.existsSync(path.join(repo, 'mine'))).toBe(action !== 'drop');
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe(action === 'drop' ? '' : 'staged');
  });

  it.skipIf(process.platform === 'win32')('rechecks the drop position after applying even for a legacy positional pop', async () => {
    git(repo, 'worktree', 'add', '-q', '-b', 'peer', peer);
    await save(repo, 'mine');
    fs.writeFileSync(path.join(peer, 'theirs'), 'theirs');
    const wrapper = path.join(root, 'git-with-peer');
    fs.writeFileSync(wrapper, [
      '#!/bin/sh',
      'set -e',
      'git "$@"',
      'case " $* " in',
      '  *" stash apply "*) git -C "$PEER_WORKTREE" stash push -q -u -m peer ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('PEER_WORKTREE', peer);
    vi.stubEnv('GIT_BINARY', wrapper);

    await stashPop(repo, { ref: 'stash@{0}' });
    expect(fs.readFileSync(path.join(repo, 'mine'), 'utf8')).toBe('mine');
    expect(git(peer, 'status', '--porcelain')).toBe('');
    expect(git(repo, 'stash', 'list', '--format=%gs')).toBe('On peer: peer');
  });

  it('preserves a separator in a message and accepts full hashes and legacy positions', async () => {
    fs.writeFileSync(path.join(repo, 'odd'), 'odd');
    await stashPush(repo, { message: 'odd\x1fmessage\x1fhere' });
    const hash = git(repo, 'rev-parse', 'refs/stash');
    const [entry] = await listStashes(repo);
    expect(entry).toMatchObject({ hash, message: 'On main: odd\x1fmessage\x1fhere' });
    await save(repo, 'later');
    await stashApply(repo, { ref: hash });
    expect(fs.readFileSync(path.join(repo, 'odd'), 'utf8')).toBe('odd');
    await stashDrop(repo, { ref: 'stash@{1}' });
    await stashDrop(repo, {});
    expect(hashes()).toEqual([]);
  });

  it('refuses a removed stash even while its commit still exists', async () => {
    const hash = await save(repo, 'removed');
    const [{ ref }] = await listStashes(repo);
    git(repo, 'stash', 'drop');
    const other = await save(repo, 'kept');
    for (const mutate of [stashApply, stashPop, stashDrop]) {
      await expect(mutate(repo, { ref })).rejects.toThrow('no longer in the list');
      await expect(mutate(repo, { ref: hash })).rejects.toThrow('no longer in the list');
    }
    expect(hashes()).toEqual([other]);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('refuses ambiguous rows before applying or dropping either copy', async () => {
    const hash = await save(repo, 'twice');
    const [{ ref }] = await listStashes(repo);
    const other = await save(repo, 'middle');
    git(repo, 'stash', 'store', '-m', 'again', hash);
    const entries = await listStashes(repo);
    expect(new Set(entries.map((entry) => entry.ref)).size).toBe(3);
    await expect(stashPop(repo, { ref })).rejects.toThrow('listed more than once');
    await expect(stashDrop(repo, { ref: hash })).rejects.toThrow('listed more than once');
    expect(hashes()).toEqual([hash, other, hash]);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('does not interpret a malformed target as the latest stash', async () => {
    const before = await save(repo, 'kept');
    for (const ref of ['', '   ', null, 42, 'HEAD', before.slice(0, 12), 'stash@{0} (short)']) {
      for (const mutate of [stashApply, stashPop, stashDrop]) {
        await expect(mutate(repo, { ref })).rejects.toThrow('Invalid stash reference');
      }
    }
    expect(hashes()).toEqual([before]);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('keeps both stashes when the selected one cannot be restored', async () => {
    const mine = await save(repo, 'mine');
    const other = await save(repo, 'theirs');
    fs.writeFileSync(path.join(repo, 'mine'), 'do not replace');
    await expect(stashPop(repo, { ref: mine })).rejects.toThrow();
    expect(hashes()).toEqual([other, mine]);
    expect(fs.readFileSync(path.join(repo, 'mine'), 'utf8')).toBe('do not replace');
  });
});
