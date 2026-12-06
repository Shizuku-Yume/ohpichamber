import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerGitRoutes } from './routes.js';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

const createTempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-problem-contract-'));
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

const expectProblemBody = (response, status, code) => {
  expect(response.status).toBe(status);
  expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(response.body.code).toBe(code);
  expect(response.body.type).toBe(`urn:ohpichamber:problem:${code}`);
  expect(response.body.status).toBe(status);
  expect(response.body.title).toEqual(expect.any(String));
  expect(response.body.detail).toEqual(expect.any(String));
  expect(response.body.retryable).toEqual(expect.any(Boolean));
};

describe('git route problem contract', () => {
  it('answers a malformed body with a 400 problem carrying the zod issue path', async () => {
    const directory = createRepository();
    const response = await request(appWith())
      .post('/api/git/diffs')
      .query({ directory })
      .send({ paths: 'not-an-array' });

    expectProblemBody(response, 400, 'INVALID_REQUEST');
    expect(response.body.details).toEqual({ path: 'paths' });
  });

  it('answers a missing required body field with the field path in details', async () => {
    const directory = createRepository();
    const response = await request(appWith())
      .post('/api/git/commit')
      .query({ directory })
      .send({ changeId: true });

    expectProblemBody(response, 400, 'INVALID_REQUEST');
    expect(response.body.details).toEqual({ path: 'message' });
  });

  it('answers a missing directory query with a 400 problem', async () => {
    const response = await request(appWith()).get('/api/git/status');
    expectProblemBody(response, 400, 'INVALID_REQUEST');
    expect(response.body.details).toEqual({ path: 'directory' });
  });

  it('keeps a planted private path and token out of the 500 body while the log redacts them', async () => {
    const directory = createRepository();
    const privatePath = path.join(directory, '.git');
    const token = 'ghp_secret-test-token-1234abcde';
    const remoteUrl = `https://x-access-token:${token}@git.example.com/group/repo.git`;
    runGit(directory, ['remote', 'add', 'origin', remoteUrl]);
    fs.writeFileSync(path.join(directory, 'conflicted.txt'), 'base\n');
    runGit(directory, ['add', 'conflicted.txt']);
    runGit(directory, ['commit', '-q', '-m', 'add file']);
    runGit(directory, ['remote', 'set-url', 'origin', remoteUrl]);

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const response = await request(appWith({ errorRedactionSecrets: [token, directory] }))
        .post('/api/git/stash/apply')
        .query({ directory })
        .send({ ref: 'stash@{99}' });

      expectProblemBody(response, 500, 'OPERATION_FAILED');
      expect(response.text).not.toContain(token);
      expect(response.text).not.toContain(privatePath);
      expect(response.text).not.toContain(directory);
      expect(response.body.detail).toBe('The stash could not be applied.');

      expect(consoleError).toHaveBeenCalled();
      const logged = consoleError.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
      expect(logged).not.toContain(token);
      expect(logged).not.toContain(privatePath);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('answers an unexpected async route throw as problem+json through the terminal handler', async () => {
    const app = express();
    app.use(express.json());
    registerGitRoutes(app);
    app.get('/api/git/probe-crash', async () => {
      throw new Error('unexpected planner corruption');
    });
    const { createTerminalErrorHandler } = await import('../server-frame/error-middleware.js');
    app.use(createTerminalErrorHandler());

    const response = await request(app).get('/api/git/probe-crash');

    expect(response.status).toBe(500);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.headers['content-type']).not.toMatch(/html/);
    expect(response.body.code).toBe('INTERNAL_ERROR');
    expect(response.body.type).toBe('urn:ohpichamber:problem:INTERNAL_ERROR');
    expect(response.text).not.toContain('unexpected planner corruption');
  });

  it('answers an unexpected service throw inside a git route as OPERATION_FAILED problem+json without the raw message', async () => {
    const directory = createRepository();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const response = await request(appWith())
        .post('/api/git/stash/apply')
        .query({ directory })
        .send({ ref: 'stash@{99}' });

      expectProblemBody(response, 500, 'OPERATION_FAILED');
      expect(response.text).not.toContain('No stash');
      expect(response.text).not.toContain('fatal');
      expect(response.body.detail).toBe('The stash could not be applied.');
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('keeps a planted path and token out of a failed contributor worktree creation problem body', async () => {
    const directory = createRepository();
    const token = 'worktree-planted-token-xyzzy';
    const sourceRequest = {
      context: {
        provider: 'github', instance: 'github.com', directory, repositoryId: 'repo_one',
        accountId: 'account_one', bindingRevision: 2, primaryRemote: 'origin',
      },
      project: { id: 'acme/app', owner: 'acme', name: 'app' }, number: 42,
      expectedHeadSha: 'a'.repeat(40), requestedRemoteName: 'pr-alice',
    };
    const resolvedSource = {
      context: sourceRequest.context,
      targetProject: sourceRequest.project,
      sourceProject: { id: 'alice/app', owner: 'alice', name: 'app' },
      number: 42, headRef: 'refs/heads/feature', headSha: 'a'.repeat(40),
      requestedRemoteName: 'pr-alice', endpoint: 'https://github.com/alice/app.git',
      classification: 'contributor-fork',
    };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const response = await request(appWith({
        resolveChangeRequestSource: async () => resolvedSource,
        resolveSourceControlAccount: async () => ({
          credentialId: 'account_one', credentialRevision: 3,
          providerUserId: 'github.com#42', status: 'valid',
        }),
        createHttpsCredentialReference: () => 'credential_reference',
        networkOperations: {
          transferContributorHead: async () => ({
            state: 'failed',
            error: { code: 'TRANSFER_FAILED', message: `fatal: authentication failed for https://oauth2:${token}@github.com/alice/app.git inside ${directory}` },
          }),
          hydrateBoundCheckout: async () => ({ status: 'not-needed', submodules: [], lfs: [] }),
        },
        contributorProvenance: { compareAndSwap: async () => true },
        worktreeBootstrapStore: { read: async () => null, write: async () => undefined },
      }))
        .post('/api/git/worktrees')
        .query({ directory })
        .send({ mode: 'existing', worktreeName: 'pr-42', branchName: 'feature', changeRequestSource: sourceRequest });

      expectProblemBody(response, 409, 'CONFLICT');
      expect(response.body.details).toEqual({ reason: 'TRANSFER_FAILED' });
      expect(response.text).not.toContain(token);
      expect(response.text).not.toContain(directory);
      expect(response.text).not.toContain('authentication failed');
      expect(consoleError).toHaveBeenCalled();
      const logged = consoleError.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
      expect(logged).not.toContain(token);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('answers a range route failure as problem+json without raw stderr', async () => {
    const directory = createRepository();
    const response = await request(appWith())
      .get('/api/git/range-diff')
      .query({ directory, base: 'refs/heads/nonexistent-base', head: 'refs/heads/nonexistent-head' });

    expectProblemBody(response, 500, 'OPERATION_FAILED');
    expect(response.text).not.toContain('fatal:');
    expect(response.text).not.toContain(directory);
  });

  it('does not leak the resolved directory path in a failed diff read', async () => {
    const directory = createRepository();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const response = await request(appWith())
        .get('/api/git/diff')
        .query({ directory, path: 'missing-file.txt' });

      if (response.status >= 500) {
        expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
        expect(response.text).not.toContain(directory);
        const logged = consoleError.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
        expect(logged).not.toContain(directory);
      } else {
        expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
      }
    } finally {
      consoleError.mockRestore();
    }
  });
});
