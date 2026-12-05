import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getRemotes } from './branches.js';
import { getCurrentIdentity, hasLocalIdentity } from './identity.js';
import { listUntrackedPaths } from './diff.js';
import { continueMerge, continueRebase, rebase } from './sequencer.js';

const tempDirs = [];

const createTempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-git-read-failures-'));
  tempDirs.push(dir);
  return dir;
};

const runGit = (cwd, args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.platform === 'win32'
      ? { ...process.env, LC_ALL: 'C', MSYS: [process.env.MSYS, 'noglob'].filter(Boolean).join(' ') }
      : { ...process.env, LC_ALL: 'C' },
  });

const canRunGit = () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-git-check-'));
  try {
    execFileSync('git', ['--version'], { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

// Matches service.test.js: fixture git reads must not observe the developer's
// global config, so every git invocation sees an empty global config instead.
const emptyGlobalGitConfig = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-git-read-failures-config-')),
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

const createCommittedRepo = () => {
  const repo = createTempDir();
  runGit(repo, ['init', '-b', 'main']);
  runGit(repo, ['config', 'user.email', 'test@example.com']);
  runGit(repo, ['config', 'user.name', 'Test User']);
  runGit(repo, ['commit', '--allow-empty', '-m', 'Initial commit']);
  return repo;
};

const corruptConfig = (repo) => {
  fs.appendFileSync(path.join(repo, '.git', 'config'), 'broken config line\n');
};

describe.runIf(canRunGit())('git read failures surface distinctly from empty state', () => {
  it('lists no untracked paths for a clean repository, and fails when ls-files cannot read the repository', async () => {
    const repo = createCommittedRepo();
    expect(await listUntrackedPaths(repo)).toEqual([]);

    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'new\n');
    expect(await listUntrackedPaths(repo)).toEqual(['untracked.txt']);

    // A truncated index still lets rev-parse resolve the repository root, so
    // the failure reaches ls-files itself rather than the repository probe.
    fs.writeFileSync(path.join(repo, '.git', 'index'), 'garbage');
    await expect(listUntrackedPaths(repo)).rejects.toThrow();
  });

  it('returns an empty remote list when none is configured, and fails when the remote read fails', async () => {
    const repo = createCommittedRepo();
    expect(await getRemotes(repo)).toEqual([]);

    runGit(repo, ['remote', 'add', 'origin', 'https://example.invalid/repo.git']);
    expect(await getRemotes(repo)).toEqual([
      { name: 'origin', fetchUrl: 'https://example.invalid/repo.git', pushUrl: 'https://example.invalid/repo.git' },
    ]);

    corruptConfig(repo);
    await expect(getRemotes(repo)).rejects.toThrow();
  });

  it('reads a null identity when nothing is configured, and fails when the config cannot be read', async () => {
    const repo = createCommittedRepo();
    runGit(repo, ['config', '--local', '--unset-all', 'user.name']);
    runGit(repo, ['config', '--local', '--unset-all', 'user.email']);
    expect(await getCurrentIdentity(repo)).toEqual({ userName: null, userEmail: null, sshCommand: null });

    corruptConfig(repo);
    await expect(getCurrentIdentity(repo)).rejects.toThrow();
  });

  it('reads a configured identity through the local scope', async () => {
    const repo = createCommittedRepo();
    expect(await getCurrentIdentity(repo)).toEqual({
      userName: 'Test User',
      userEmail: 'test@example.com',
      sshCommand: null,
    });
  });

  it('reports no local identity when the keys are unset, and fails when the config cannot be read', async () => {
    const repo = createCommittedRepo();
    expect(await hasLocalIdentity(repo)).toBe(true);

    runGit(repo, ['config', '--local', '--unset-all', 'user.name']);
    runGit(repo, ['config', '--local', '--unset-all', 'user.email']);
    expect(await hasLocalIdentity(repo)).toBe(false);

    corruptConfig(repo);
    await expect(hasLocalIdentity(repo)).rejects.toThrow();
  });
});

describe.runIf(canRunGit())('continueRebase/continueMerge decide from repository state', () => {
  /** `feature` and `main` both change file.txt and conflict on rebase. */
  const createConflictingRebase = ({ applyBackend = false } = {}) => {
    const repo = createTempDir();
    runGit(repo, ['init', '-b', 'main']);
    runGit(repo, ['config', 'user.email', 'test@example.com']);
    runGit(repo, ['config', 'user.name', 'Test User']);
    if (applyBackend) runGit(repo, ['config', 'rebase.backend', 'apply']);
    fs.writeFileSync(path.join(repo, 'file.txt'), 'base\n');
    runGit(repo, ['add', 'file.txt']);
    runGit(repo, ['commit', '-m', 'Initial commit']);
    runGit(repo, ['checkout', '-b', 'feature']);
    fs.writeFileSync(path.join(repo, 'file.txt'), 'feature\n');
    runGit(repo, ['commit', '-am', 'feature change']);
    runGit(repo, ['checkout', 'main']);
    fs.writeFileSync(path.join(repo, 'file.txt'), 'main\n');
    runGit(repo, ['commit', '-am', 'main change']);
    runGit(repo, ['checkout', 'feature']);
    return repo;
  };

  it('skips the commit whose resolution leaves nothing staged, decided from the index rather than message text', async () => {
    const repo = createConflictingRebase({ applyBackend: true });
    expect(await rebase(repo, { onto: 'main' })).toMatchObject({ success: false, conflict: true });

    // Resolving to main's exact content empties the commit: the index matches
    // HEAD and `rebase --continue` cannot commit anything.
    fs.writeFileSync(path.join(repo, 'file.txt'), 'main\n');
    runGit(repo, ['add', 'file.txt']);

    await expect(continueRebase(repo)).resolves.toMatchObject({ success: true, conflict: false });
    expect(runGit(repo, ['log', '--format=%s', '-1']).trim()).toBe('main change');
    expect(runGit(repo, ['status', '--porcelain', '--branch'])).toContain('## feature');
  });

  it('does not commit staged changes when no merge is in progress', async () => {
    const repo = createCommittedRepo();
    fs.writeFileSync(path.join(repo, 'unrelated.txt'), 'staged\n');
    runGit(repo, ['add', 'unrelated.txt']);

    await expect(continueMerge(repo)).resolves.toEqual({ success: true, conflict: false });
    expect(runGit(repo, ['log', '--format=%s', '-1']).trim()).toBe('Initial commit');
    // The unrelated change stays staged; continuing nothing must not commit it.
    expect(runGit(repo, ['status', '--porcelain'])).toContain('A  unrelated.txt');
  });

  it('reports an unreadable rebase parent record instead of treating it as absent', async () => {
    const repo = createConflictingRebase();
    expect(await rebase(repo, { onto: 'main' })).toMatchObject({ success: false, conflict: true });

    const stateDirectory = fs.existsSync(path.join(repo, '.git', 'rebase-merge'))
      ? path.join(repo, '.git', 'rebase-merge')
      : path.join(repo, '.git', 'rebase-apply');
    const recordPath = path.join(stateDirectory, 'ohpichamber-parent.json');
    expect(fs.existsSync(recordPath)).toBe(true);
    fs.writeFileSync(recordPath, 'not json at all{');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    fs.writeFileSync(path.join(repo, 'file.txt'), 'resolved\n');
    runGit(repo, ['add', 'file.txt']);

    const result = await continueRebase(repo);
    expect(result).toMatchObject({ success: true, conflict: false, parentRecordUnreadable: true });
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[0] ?? '')).toContain('rebase parent record');
  });

  it('consumes the parent record without reporting when it is readable', async () => {
    const repo = createConflictingRebase();
    expect(await rebase(repo, { onto: 'main' })).toMatchObject({ success: false, conflict: true });

    fs.writeFileSync(path.join(repo, 'file.txt'), 'resolved\n');
    runGit(repo, ['add', 'file.txt']);

    const result = await continueRebase(repo);
    expect(result).toEqual({ success: true, conflict: false });
    expect(runGit(repo, ['config', '--get', 'branch.feature.gh-merge-base']).trim()).toBe('main');
  });
});
