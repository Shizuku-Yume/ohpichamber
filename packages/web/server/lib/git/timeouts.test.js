import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prepareWorktreeCreateSource } from './worktree-source.js';
import { createWorktree } from './worktree-create.js';
import { continueRebase, rebase } from './sequencer.js';
import { getBranches } from './branches.js';
import { initializeRepository } from './repository-probe.js';

const tempDirs = [];

const createTempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-git-timeouts-'));
  tempDirs.push(dir);
  return dir;
};

const runGit = (cwd, args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, LC_ALL: 'C' },
  });

const emptyGlobalGitConfig = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-git-timeouts-config-')),
  'git-config',
);
fs.writeFileSync(emptyGlobalGitConfig, '');

let savedGitConfigGlobal;

beforeAll(() => {
  savedGitConfigGlobal = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = emptyGlobalGitConfig;
});

afterAll(() => {
  if (savedGitConfigGlobal === undefined) {
    delete process.env.GIT_CONFIG_GLOBAL;
  } else {
    process.env.GIT_CONFIG_GLOBAL = savedGitConfigGlobal;
  }
  fs.rmSync(path.dirname(emptyGlobalGitConfig), { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const canRunGit = () => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const writeHangingGitWrapper = (hangOn) => {
  const bin = createTempDir();
  const wrapper = path.join(bin, 'fake-git');
  fs.writeFileSync(wrapper, [
    '#!/bin/sh',
    'for arg in "$@"; do',
    `  if [ "$arg" = '${hangOn}' ]; then`,
    '    exec sleep 3600',
    '  fi',
    'done',
    'exec git "$@"',
    '',
  ].join('\n'), { mode: 0o755 });
  return wrapper;
};

const useHangingGit = (hangOn) => {
  const wrapper = writeHangingGitWrapper(hangOn);
  vi.stubEnv('GIT_BINARY', wrapper);
};

const createRepository = () => {
  const repository = createTempDir();
  runGit(repository, ['init', '-b', 'main']);
  runGit(repository, ['config', 'user.email', 'test@example.com']);
  runGit(repository, ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repository, 'README.md'), '# Test\n');
  runGit(repository, ['add', 'README.md']);
  runGit(repository, ['commit', '-m', 'init']);
  return repository;
};



const describePosix = process.platform === 'win32' || !canRunGit() ? describe.skip : describe;

describePosix('git command deadlines', () => {
  it('stops a hanging runGitCommand at the default deadline without an explicit timeout', async () => {
    useHangingGit('init');
    vi.stubEnv('OHPICHAMBER_GIT_COMMAND_TIMEOUT_MS', '200');

    const target = createTempDir();
    const outcome = await initializeRepository(target).then(() => 'completed', (error) => error);
    expect(outcome).toBeInstanceOf(Error);
  }, 8_000);

  it('stops a stalled simple-git read at the default stall deadline', async () => {
    useHangingGit('branch');
    vi.stubEnv('OHPICHAMBER_GIT_STALL_TIMEOUT_MS', '200');

    const repository = createRepository();
    const outcome = await getBranches(repository).then(() => 'completed', (error) => error);
    expect(outcome).toBeInstanceOf(Error);
  }, 8_000);

  it('lets a mutation run past the default stall deadline and stops it at the mutation deadline', async () => {
    useHangingGit('rebase');
    vi.stubEnv('OHPICHAMBER_GIT_STALL_TIMEOUT_MS', '150');
    vi.stubEnv('OHPICHAMBER_GIT_MUTATION_TIMEOUT_MS', '1000');

    const repository = createRepository();
    runGit(repository, ['checkout', '-b', 'feature']);
    fs.writeFileSync(path.join(repository, 'feature.txt'), 'feature\n');
    runGit(repository, ['add', 'feature.txt']);
    runGit(repository, ['commit', '-m', 'feature']);
    runGit(repository, ['checkout', 'main']);

    const started = Date.now();
    const outcome = await rebase(repository, { onto: 'feature' }).then(() => 'completed', (error) => error);
    const elapsed = Date.now() - started;
    expect(outcome).toBeInstanceOf(Error);
    expect(elapsed).toBeGreaterThanOrEqual(800);
  }, 8_000);

  it('stops a hanging rebase --continue at the mutation deadline rather than the default command deadline', async () => {
    useHangingGit('--continue');
    vi.stubEnv('OHPICHAMBER_GIT_COMMAND_TIMEOUT_MS', '200');
    vi.stubEnv('OHPICHAMBER_GIT_MUTATION_TIMEOUT_MS', '1000');

    const repository = createRepository();
    const started = Date.now();
    const outcome = await continueRebase(repository).then(() => 'completed', (error) => error);
    const elapsed = Date.now() - started;
    expect(outcome).toBeInstanceOf(Error);
    expect(elapsed).toBeGreaterThanOrEqual(800);
  }, 8_000);

  it('keeps the local source with a warning when a published branch fetch reaches its deadline', async () => {
    const repository = createRepository();
    runGit(repository, ['remote', 'add', 'origin', repository]);
    runGit(repository, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    runGit(repository, ['branch', '--set-upstream-to=origin/main', 'main']);
    useHangingGit('fetch');
    vi.stubEnv('OHPICHAMBER_GIT_COMMAND_TIMEOUT_MS', '500');
    const input = { mode: 'new', startRef: 'main' };
    const source = await prepareWorktreeCreateSource({ primaryWorktree: repository }, input);
    expect(source).toEqual({ input, sourceFetchFailed: true });
  }, 8_000);

  it('stops a hanging worktree add at the mutation deadline rather than the default command deadline', async () => {
    const bin = createTempDir();
    const wrapper = path.join(bin, 'fake-git');
    fs.writeFileSync(wrapper, [
      '#!/bin/sh',
      'saw_worktree=0',
      'saw_add=0',
      'for arg in "$@"; do',
      '  [ "$arg" = "worktree" ] && saw_worktree=1',
      '  [ "$arg" = "add" ] && saw_add=1',
      'done',
      'if [ "$saw_worktree" = 1 ] && [ "$saw_add" = 1 ]; then',
      '  exec sleep 3600',
      'fi',
      'exec git "$@"',
      '',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('GIT_BINARY', wrapper);
    vi.stubEnv('OHPICHAMBER_GIT_COMMAND_TIMEOUT_MS', '200');
    vi.stubEnv('OHPICHAMBER_GIT_MUTATION_TIMEOUT_MS', '1000');
    vi.stubEnv('OHPICHAMBER_DATA_DIR', createTempDir());

    const repository = createRepository();
    const started = Date.now();
    const outcome = await createWorktree(repository, { mode: 'new', branchName: 'hung-add', worktreeName: 'hung-add' }).then(() => 'completed', (error) => error);
    const elapsed = Date.now() - started;
    expect(outcome).toBeInstanceOf(Error);
    expect(elapsed).toBeGreaterThanOrEqual(800);
    expect(elapsed).toBeLessThan(8_000);
  }, 12_000);
});
