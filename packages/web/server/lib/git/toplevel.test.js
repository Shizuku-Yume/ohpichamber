import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { registerGitRoutes } from './routes.js';
import { resolveWorktreeTopLevel } from './repository-reads.ts';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const createTempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-toplevel-'));
  tempDirs.push(dir);
  return dir;
};

const runGit = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

const createRepository = () => {
  const directory = createTempDir();
  runGit(directory, ['init', '-q', '-b', 'main']);
  runGit(directory, ['config', 'user.name', 'T']);
  runGit(directory, ['config', 'user.email', 't@example.com']);
  runGit(directory, ['commit', '--allow-empty', '-q', '-m', 'Base']);
  return directory;
};

const appWith = (options = {}) => {
  const app = express();
  app.use(express.json());
  registerGitRoutes(app, options);
  return app;
};

describe('resolveWorktreeTopLevel', () => {
  it('resolves the worktree root and prefix for a repository subdirectory', async () => {
    const repo = createRepository();
    const subdirectory = path.join(repo, 'packages', 'app');
    fs.mkdirSync(subdirectory, { recursive: true });

    const resolved = await resolveWorktreeTopLevel(subdirectory);
    expect(fs.realpathSync(resolved.root)).toBe(fs.realpathSync(repo));
    expect(resolved.prefix).toBe('packages/app');
  });

  it('reports a plain non-repository directory as not a repository instead of echoing the input as root', async () => {
    const plain = createTempDir();

    const resolved = await resolveWorktreeTopLevel(plain);
    expect(resolved.isRepository).toBe(false);
    expect(resolved.root).toBeNull();
    expect(resolved.prefix).toBeUndefined();
  });

  it('reports a missing directory as not a repository instead of echoing the input as root', async () => {
    const missing = path.join(createTempDir(), 'does-not-exist');

    const resolved = await resolveWorktreeTopLevel(missing);
    expect(resolved.isRepository).toBe(false);
    expect(resolved.root).toBeNull();
  });
});

describe('GET /api/git/toplevel', () => {
  it('answers root and prefix for a repository subdirectory', async () => {
    const repo = createRepository();
    const subdirectory = path.join(repo, 'packages', 'app');
    fs.mkdirSync(subdirectory, { recursive: true });

    const response = await request(appWith()).get('/api/git/toplevel').query({ directory: subdirectory });

    expect(response.status).toBe(200);
    expect(fs.realpathSync(response.body.root)).toBe(fs.realpathSync(repo));
    expect(response.body.prefix).toBe('packages/app');
  });

  it('does not answer authoritative success for a non-repository directory', async () => {
    const plain = createTempDir();

    const response = await request(appWith()).get('/api/git/toplevel').query({ directory: plain });

    // Before the fix the route answered 200 with `{ root: <input> }`, echoing
    // the scratch directory as an authoritative repository root.
    expect(response.status).not.toBe(200);
    expect(response.body?.root).not.toBe(plain);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body.code).toBe('NOT_FOUND');
    expect(response.body.details).toEqual({ reason: 'not-a-git-repository' });
  });

  it('does not answer authoritative success for a missing directory', async () => {
    const missing = path.join(createTempDir(), 'does-not-exist');

    const response = await request(appWith()).get('/api/git/toplevel').query({ directory: missing });

    expect(response.status).not.toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  });
});
