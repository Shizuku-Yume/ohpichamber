import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostGitStatusBatchEntrySchema, HostGitStatusSchema } from '@ohpichamber/agent-contract';
import { registerGitRoutes } from './routes.js';
import { getStatus as readRealStatus } from './status.js';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const createTempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-outgoing-validation-'));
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

const ndjsonRows = (response) => response.text
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line));

const renamedFieldStatus = (overrides = {}) => ({
  current: 'main',
  upstream: null,
  unborn: false,
  ahead: 0,
  behind: 0,
  aheadBase: null,
  files: [],
  isClean: true,
  mergeInProgress: null,
  rebaseInProgress: null,
  ...overrides,
});

describe('git route outgoing validation', () => {
  it('answers a 500 problem when the real status payload violates the wire contract', async () => {
    const directory = createRepository();
    const payload = renamedFieldStatus();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const response = await request(appWith({
        gitLibraries: { getStatus: async () => payload },
      })).get('/api/git/status').query({ directory });

      expectProblemBody(response, 500, 'OPERATION_FAILED');
      expect(response.body.detail).toBe('The git status could not be read.');
      expect(response.text).not.toContain('upstream');
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it('passes a valid real repository status through validation unchanged', async () => {
    const directory = createRepository();
    fs.writeFileSync(path.join(directory, 'dirty.txt'), 'content\n');

    const response = await request(appWith()).get('/api/git/status').query({ directory });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).not.toMatch(/problem/);
    const parsed = HostGitStatusSchema.safeParse(response.body);
    expect(parsed.success).toBe(true);
    expect(Object.keys(response.body).sort()).toEqual(Object.keys(parsed.data).sort());
    expect(response.body.current).toBe('main');
    expect(response.body.files.some((file) => file.path === 'dirty.txt')).toBe(true);
  });

  it('streams schema-valid rows for a real repository and a non-repository directory', async () => {
    const repository = createRepository();
    const plain = createTempDir();

    const response = await request(appWith())
      .post('/api/git/status/batch')
      .send({ directories: [repository, plain] });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/x-ndjson');
    const rows = ndjsonRows(response);
    expect(rows).toHaveLength(2);
    const byDirectory = new Map(rows.map((row) => [row.directory, row]));
    for (const row of rows) {
      expect(HostGitStatusBatchEntrySchema.safeParse(row).success).toBe(true);
    }
    const repoRow = byDirectory.get(repository);
    expect(repoRow.isGitRepository).toBe(true);
    expect(repoRow.status.current).toBe('main');
    const plainRow = byDirectory.get(plain);
    expect(plainRow).toEqual({
      directory: plain,
      isGitRepository: false,
      status: {
        current: '', tracking: null, unborn: false, ahead: 0, behind: 0, aheadBase: null, files: [], isClean: true,
      },
    });
  });

  it('converts an invalid batch status payload into a valid error row without corrupting siblings', async () => {
    const repository = createRepository();
    const otherRepository = createRepository();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const response = await request(appWith({
        gitLibraries: {
          getStatus: async (directory, options) => (directory === repository
            ? renamedFieldStatus()
            : readRealStatus(directory, options)),
        },
      }))
        .post('/api/git/status/batch')
        .send({ directories: [repository, otherRepository] });

      expect(response.status).toBe(200);
      const rows = ndjsonRows(response);
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(HostGitStatusBatchEntrySchema.safeParse(row).success).toBe(true);
      }
      const byDirectory = new Map(rows.map((row) => [row.directory, row]));
      const brokenRow = byDirectory.get(repository);
      expect(brokenRow).toEqual({
        directory: repository,
        error: expect.any(String),
        code: null,
      });
      expect(JSON.stringify(brokenRow)).not.toContain('upstream');
      const healthyRow = byDirectory.get(otherRepository);
      expect(healthyRow.isGitRepository).toBe(true);
      expect(healthyRow.status).toBeDefined();
      expect(consoleError).toHaveBeenCalled();
      const logged = consoleError.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
      expect(logged).toContain('violates the wire contract');
      expect(logged).toContain(repository);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('answers a 500 problem when an injected network operation plan violates the wire contract and sends no payload', async () => {
    const invalidPlan = {
      operationId: 'git_injected',
      runtimeIdentity: { id: 'runtime-1', platform: 'web' },
      transport: { mode: 'managed', verification: { status: 'verified', method: 'credential' } },
      target: {
        operation: 'push',
        repositoryId: 'repo-1',
        bindingRevision: 1,
        configRevision: 'cfg-1',
        remote: {
          name: 'origin',
          endpoint: { displayUrl: 'https://example.com/o/r.git?token=leak', fingerprint: 'a'.repeat(43) },
        },
        sourceRef: 'refs/heads/main',
        destinationRef: 'refs/heads/main',
      },
      completedSteps: [],
      state: 'planned',
    };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const response = await request(appWith({
        networkOperations: { plan: async () => invalidPlan },
      }))
        .post('/api/git/network-operations')
        .send({ operation: 'push' });

      expectProblemBody(response, 500, 'OPERATION_FAILED');
      expect(response.body.detail).toBe('The Git network operation could not be planned.');
      expect(response.text).not.toContain('token=leak');
      expect(response.text).not.toContain('git_injected');
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
