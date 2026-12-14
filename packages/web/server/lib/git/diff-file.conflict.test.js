import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { getDiff, getPathDiffs } from './diff.js';
import { applyHunk } from './file-mutations.js';
import { getFileDiff } from './diff-file.js';

it('reads a conflicted path as the working copy against HEAD on both sides', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'git-conflict-diff-'));
  const name = 'file[1].txt';
  const file = path.join(directory, name);
  const git = (...args) => execFileSync('git', args, { cwd: directory, stdio: 'pipe' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    writeFileSync(file, 'base\n');
    git('add', '--', name);
    git('commit', '-qm', 'base');
    git('checkout', '-qb', 'topic');
    writeFileSync(file, 'topic\n');
    git('commit', '-qam', 'topic');
    git('checkout', '-q', 'main');
    writeFileSync(file, 'main\n');
    git('commit', '-qam', 'main');
    expect(() => git('merge', 'topic')).toThrow();
    const markers = readFileSync(file, 'utf8');
    expect(markers).toContain('<<<<<<< HEAD');
    for (const staged of [false, true]) {
      const versions = await getFileDiff(directory, { path: name, staged });
      expect(versions.original).toBe('main\n');
      expect(versions.modified).toBe(markers);
      const patch = await getDiff(directory, { path: name, staged });
      expect(patch).toMatch(/^@@ -1 .*@@/m);
      expect(patch).toContain('+<<<<<<< HEAD');
      expect(patch).not.toContain('diff --cc');
      const [batch] = await getPathDiffs(directory, { paths: [name], staged });
      expect(batch.diff).toBe(patch);
      for (const action of staged ? ['unstage'] : ['stage', 'discard']) {
        await expect(applyHunk(directory, name, { patch, action })).rejects.toThrow('Resolve the merge conflict');
      }
    }
    expect(readFileSync(file, 'utf8')).toBe(markers);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
