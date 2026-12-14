import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { commit } from './commit.js';
import { revertFile, stageFiles, unstageFiles } from './file-mutations.js';

let repo;
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
const write = (name, value) => fs.writeFileSync(path.join(repo, name), value);
const read = (name) => fs.readFileSync(path.join(repo, name), 'utf8');
const index = (name) => git('show', ':' + name);
const staged = () => git('diff', '--cached', '--no-renames', '--name-only', '-z').split('\0').filter(Boolean);
const committed = () => git('show', '--format=', '--no-renames', '--name-only', '-z', 'HEAD').split('\0').filter(Boolean);
const seed = (files) => {
  for (const [name, value] of Object.entries(files)) write(name, value);
  git('add', '.');
  git('commit', '-qm', 'base');
};

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-file-actions-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('working-only versus explicit all', () => {
  it('restores a partial edit or an unstaged deletion from the index, not HEAD', async () => {
    seed({ document: 'committed' });
    write('document', 'staged');
    git('add', 'document');
    write('document', 'working');
    await revertFile(repo, 'document', { scope: 'working' });
    expect(read('document')).toBe('staged');
    expect(index('document')).toBe('staged');
    fs.unlinkSync(path.join(repo, 'document'));
    await revertFile(repo, 'document', { scope: 'working' });
    expect(read('document')).toBe('staged');
    await revertFile(repo, 'document', { scope: 'all' });
    expect(read('document')).toBe('committed');
    expect(staged()).toEqual([]);
  });

  it('restores a staged addition, removes only a new untracked file, and honors explicit all', async () => {
    seed({ base: 'first' });
    write('new', 'first version');
    git('add', 'new');
    write('new', 'edited');
    write('draft', 'discard');
    await revertFile(repo, 'new', { scope: 'working' });
    await revertFile(repo, 'draft', { scope: 'working' });
    expect(fs.existsSync(path.join(repo, 'draft'))).toBe(false);
    expect(read('new')).toBe('first version');
    expect(staged()).toEqual(['new']);
    await revertFile(repo, 'new', { scope: 'all' });
    expect(git('status', '--porcelain')).toBe('');
  });

  it('preserves a staged deletion when discarding its recreation, then restores it on all', async () => {
    seed({ removed: 'original' });
    git('rm', '-q', 'removed');
    write('removed', 'recreated');
    await revertFile(repo, 'removed', { scope: 'working' });
    expect(fs.existsSync(path.join(repo, 'removed'))).toBe(false);
    expect(staged()).toEqual(['removed']);
    await revertFile(repo, 'removed', { scope: 'all' });
    expect(read('removed')).toBe('original');
    expect(staged()).toEqual([]);
  });

  it('never turns a rejected working discard into an all-scope conflict resolution', async () => {
    seed({ conflict: 'original' });
    const ours = git('rev-parse', ':conflict').trim();
    const theirs = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'theirs', encoding: 'utf8' }).trim();
    execFileSync('git', ['update-index', '--index-info'], {
      cwd: repo, input: '0 ' + '0'.repeat(ours.length) + '\tconflict\n100644 ' + ours + ' 2\tconflict\n100644 ' + theirs + ' 3\tconflict\n',
    });
    write('conflict', 'manual resolution in progress');
    const entries = git('ls-files', '--unmerged');
    await expect(revertFile(repo, 'conflict', { scope: 'working' })).rejects.toThrow();
    expect(git('ls-files', '--unmerged')).toBe(entries);
    expect(read('conflict')).toBe('manual resolution in progress');
  });

  it('can discard an addition before the first commit', async () => {
    write('added', 'staged');
    git('add', 'added');
    write('added', 'editing');
    await revertFile(repo, 'added', { scope: 'working' });
    expect(read('added')).toBe('staged');
    await revertFile(repo, 'added', { scope: 'all' });
    expect(git('status', '--porcelain')).toBe('');
  });
});

describe('literal paths', () => {
  it('does not stage, unstage, revert or commit a matching neighbor', async () => {
    const bracket = 'page[1].ts';
    const plain = 'page1.ts';
    seed({ [bracket]: 'a', [plain]: 'b' });
    write(bracket, 'stage this');
    write(plain, 'other');
    await stageFiles(repo, [bracket]);
    expect(staged()).toEqual([bracket]);
    await stageFiles(repo, [plain]);
    await unstageFiles(repo, [bracket]);
    expect(staged()).toEqual([plain]);
    await revertFile(repo, bracket);
    expect(read(bracket)).toBe('a');
    expect(index(plain)).toBe('other');
    write(bracket, 'commit this');
    await commit(repo, 'bracket only', { files: [bracket] });
    expect(committed()).toEqual([bracket]);
    expect(staged()).toEqual([plain]);
  });

  it('treats an option-like file as a name and never retries as an unrestricted commit', async () => {
    seed({ base: 'old' });
    write('--amend', 'new');
    write('other', 'keep');
    git('add', 'other');
    await commit(repo, 'new commit', { files: ['--amend'] });
    expect(committed()).toEqual(['--amend']);
    expect(git('rev-list', '--count', 'HEAD').trim()).toBe('2');
    expect(staged()).toEqual(['other']);
    const head = git('rev-parse', 'HEAD');
    write('.gitignore', '*.tmp\n');
    write('ignored.tmp', 'ignored');
    await expect(commit(repo, 'ignored', { files: ['ignored.tmp'] })).rejects.toThrow();
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(staged()).toEqual(['other']);
  });

  it.runIf(path.sep === '/')('handles wildcard, pathspec magic, whitespace and newline names with inherited literal mode', async () => {
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1');
    const selected = ['file*', ':(exclude)other', ' spaced ', 'line\nbreak', 'literal\\slash'];
    seed({ other: 'other' });
    for (const file of selected) write(file, file);
    write('file1', 'neighbor');
    await stageFiles(repo, selected);
    expect(staged()).toEqual([...selected].sort());
    await commit(repo, 'literal', { files: selected, stageFiles: [] });
    expect(committed()).toEqual([...selected].sort());
    write('file*', 'discard');
    await revertFile(repo, 'file*', { scope: 'working' });
    expect(read('file*')).toBe('file*');
    expect(read('file1')).toBe('neighbor');
  });

  it.runIf(path.sep === '/')('unstages a deleted colon-prefixed name present only in HEAD', async () => {
    seed({ ':name': 'literal', name: 'other' });
    git('--literal-pathspecs', 'rm', '-q', '--', ':name');
    await unstageFiles(repo, [':name']);
    expect(staged()).toEqual([]);
    expect(index(':name')).toBe('literal');
  });

  it('still refuses a nested repository under a literal directory when literal mode is inherited', async () => {
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1');
    git('init', '-q', '-b', 'main', 'batch[1]/child');
    await expect(stageFiles(repo, ['batch[1]/'])).rejects.toMatchObject({ code: 'nested_repository' });
  });

  it.runIf(path.sep === '/')('cleans an untracked wildcard without deleting matching neighbors', async () => {
    write('draft*', 'discard');
    write('draft1', 'safe');
    await revertFile(repo, 'draft*', { scope: 'working' });
    expect(fs.existsSync(path.join(repo, 'draft*'))).toBe(false);
    expect(read('draft1')).toBe('safe');
  });
});

describe('partial commit index isolation', () => {
  const prepare = () => {
    seed({ old: 'renamed', partial: 'base', removed: 'keep on disk', selected: 'before' });
    git('mv', 'old', 'renamed');
    git('rm', '--cached', '-q', 'removed');
    write('partial', 'staged only');
    write('selected', 'selected index');
    git('add', 'partial', 'selected');
    git('update-index', '--chmod=+x', 'partial');
    write('partial', 'not staged');
    write('selected', 'selected worktree');
  };

  it('commits only the selected blob; staged modes, deletion, rename and partial content survive', async () => {
    prepare();
    const before = git('ls-files', '--stage', '-z');
    await commit(repo, 'one blob', { files: ['selected'], stageFiles: [] });
    expect(committed()).toEqual(['selected']);
    expect(git('show', 'HEAD:selected')).toBe('selected index');
    expect(read('selected')).toBe('selected worktree');
    expect(git('ls-files', '--stage', '-z')).toBe(before);
    expect(staged()).toEqual(['old', 'partial', 'removed', 'renamed']);
    expect(read('partial')).toBe('not staged');
    expect(read('removed')).toBe('keep on disk');
  });

  it('publishes only the requested working file even when the other changes are staged', async () => {
    prepare();
    await commit(repo, 'one worktree file', { files: ['selected'], stageFiles: ['selected'] });
    expect(committed()).toEqual(['selected']);
    expect(git('show', 'HEAD:selected')).toBe('selected worktree');
    expect(index('selected')).toBe('selected worktree');
    expect(index('partial')).toBe('staged only');
    expect(read('partial')).toBe('not staged');
    expect(staged()).toEqual(['old', 'partial', 'removed', 'renamed']);
  });

  it.each([{ stageFiles: [] }, { stageFiles: ['selected'] }])('leaves HEAD and the original index intact on real hook failure (%j)', async ({ stageFiles }) => {
    prepare();
    const head = git('rev-parse', 'HEAD');
    const before = git('ls-files', '--stage', '-z');
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho rejected >&2\nexit 1\n', { mode: 0o755 });
    await expect(commit(repo, 'blocked', { files: ['selected'], stageFiles })).rejects.toThrow(/rejected/);
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('ls-files', '--stage', '-z')).toBe(before);
    expect(read('selected')).toBe('selected worktree');
    expect(read('partial')).toBe('not staged');
  });

  it('commits both sides of a selected rename and leaves other staged files alone', async () => {
    prepare();
    await commit(repo, 'rename', { files: ['renamed'], stageFiles: [] });
    expect(committed()).toEqual(['old', 'renamed']);
    expect(staged()).toEqual(['partial', 'removed', 'selected']);
  });

  it('does not include a staged rename destination when committing its recreated source', async () => {
    seed({ old: 'renamed' });
    git('mv', 'old', 'new');
    write('old', 'recreated');
    await commit(repo, 'recreate', { files: ['old'], stageFiles: ['old'] });
    expect(committed()).toEqual(['old']);
    expect(index('old')).toBe('recreated');
    expect(staged()).toEqual(['new']);
  });

  it('rejects an out-of-selection staging request without moving HEAD or changing the index', async () => {
    prepare();
    const head = git('rev-parse', 'HEAD');
    const before = git('write-tree');
    await expect(commit(repo, 'bad selection', { files: ['selected'], stageFiles: ['partial'] })).rejects.toThrow(/outside/);
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('write-tree')).toBe(before);
  });

  it('does not touch the real index when a selected staged addition disappeared', async () => {
    seed({ base: 'init' });
    write('vanished', 'once staged');
    write('unrelated', 'keep');
    git('add', '.');
    fs.unlinkSync(path.join(repo, 'vanished'));
    const head = git('rev-parse', 'HEAD');
    await expect(commit(repo, 'invalid', { files: ['vanished'] })).rejects.toThrow();
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(index('vanished')).toBe('once staged');
    expect(staged()).toEqual(['unrelated', 'vanished']);
  });

  it.runIf(path.sep === '/')('never widens the selection to a trailing space or a renamed file with an embedded newline', async () => {
    seed({ old: 'rename' });
    git('mv', 'old', 'new\nname');
    write('notes ', 'other');
    git('add', '--', 'notes ');
    write('notes', 'selected');
    await commit(repo, 'notes', { files: ['notes'], stageFiles: ['notes'] });
    expect(committed()).toEqual(['notes']);
    expect(staged()).toEqual(['new\nname', 'notes ', 'old']);
    expect(index('notes ')).toBe('other');
  });

  it.runIf(path.sep === '/')('fails closed when status contains an undecodable path', async () => {
    seed({ base: 'init' });
    const head = git('rev-parse', 'HEAD');
    const blob = git('rev-parse', ':base').trim();
    execFileSync('git', ['update-index', '-z', '--index-info'], {
      cwd: repo, input: Buffer.concat([Buffer.from('100644 ' + blob + '\tbad-'), Buffer.from([0xff, 0])]),
    });
    const previous = git('write-tree');
    write('selected', 'new');
    await expect(commit(repo, 'unsafe', { files: ['selected'] })).rejects.toThrow(/UTF-8/);
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('write-tree')).toBe(previous);
  });

  it('does not turn a large unrelated index into a per-file command line', async () => {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'staged', encoding: 'utf8' }).trim();
    const names = Array.from({ length: 15000 }, (_, i) => 'batch/' + String(i).padStart(24, '0'));
    execFileSync('git', ['update-index', '-z', '--index-info'], { cwd: repo, input: names.map((name) => '100644 ' + blob + '\t' + name + '\0').join('') });
    write('selected', 'initial commit');
    await commit(repo, 'one file', { files: ['selected'], stageFiles: ['selected'] });
    expect(committed()).toEqual(['selected']);
    expect(staged()).toEqual(names);
  });
});
