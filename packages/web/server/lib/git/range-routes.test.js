import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as gitIndex from './index.js';
import { registerGitRangeRoutes } from './range-routes.js';

const tempDirs = [];

const createTempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-range-routes-'));
  tempDirs.push(dir);
  return dir;
};

const runGit = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('registerGitRangeRoutes', () => {
  it('exposes POST /api/git/refresh-remote-ref and refreshes a stale remote base ref', async () => {
    const handlers = new Map();
    const app = {
      get: (routePath, handler) => {
        handlers.set(`GET ${routePath}`, handler);
      },
      post: (routePath, handler) => {
        handlers.set(`POST ${routePath}`, handler);
      },
    };
    registerGitRangeRoutes(app, async () => gitIndex);

    const handler = handlers.get('POST /api/git/refresh-remote-ref');
    expect(handler).toBeDefined();

    const remote = createTempDir();
    runGit(remote, ['init', '--bare', '-b', 'main']);
    const peer = createTempDir();
    runGit(peer, ['clone', remote, '.']);
    runGit(peer, ['config', 'user.email', 'test@example.com']);
    runGit(peer, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(peer, 'base.txt'), 'v1\n');
    runGit(peer, ['add', 'base.txt']);
    runGit(peer, ['commit', '-m', 'base v1']);
    runGit(peer, ['push', '-u', 'origin', 'main']);

    const repo = createTempDir();
    runGit(repo, ['clone', remote, '.']);
    const staleOid = runGit(repo, ['rev-parse', 'origin/main']).trim();

    fs.writeFileSync(path.join(peer, 'base.txt'), 'v2\n');
    runGit(peer, ['add', 'base.txt']);
    runGit(peer, ['commit', '-m', 'base v2']);
    runGit(peer, ['push', 'origin', 'main']);
    const latestOid = runGit(peer, ['rev-parse', 'HEAD']).trim();

    expect(runGit(repo, ['rev-parse', 'origin/main']).trim()).toBe(staleOid);

    let statusCode = 200;
    let payload = null;
    const res = {
      status(code) { statusCode = code; return this; },
      json(body) { payload = body; return this; },
    };

    await handler({ query: { directory: repo }, body: { ref: 'origin/main' } }, res);
    expect(statusCode).toBe(200);
    expect(payload).toEqual({ updated: true, oid: latestOid });
    expect(runGit(repo, ['rev-parse', 'origin/main']).trim()).toBe(latestOid);
  });
});
