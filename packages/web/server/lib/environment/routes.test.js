import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerEnvironmentRoutes } from './routes.js';
import { createEnvironmentStore } from './store.js';

describe('environment routes', () => {
  let root;
  let store;
  let runtime;
  let app;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-environment-routes-'));
    store = createEnvironmentStore({ filePath: path.join(root, 'environment.json') });
    runtime = {
      projectStatus: vi.fn(() => null),
      invalidateProject: vi.fn(),
      reloadProject: vi.fn(async () => ({ state: 'applied', count: 3, at: 1 })),
    };
    app = express();
    app.use(express.json());
    registerEnvironmentRoutes(app, {
      store,
      runtime,
      listProjects: async () => [{ id: 'path_project', path: '/repo' }],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    try {
      fs.chmodSync(root, 0o755);
    } catch { void 0; }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('stores user variables and never answers a value', async () => {
    const saved = await request(app).put('/api/environment').send({ variables: { API_TOKEN: 'secret-value' } });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ names: ['API_TOKEN'] });

    const read = await request(app).get('/api/environment');
    expect(read.body).toEqual({ names: ['API_TOKEN'] });
    expect(read.text).not.toContain('secret-value');
  });

  it('answers a 400 INVALID_REQUEST problem for a malformed update', async () => {
    const response = await request(app).put('/api/environment').send({ variables: { 'BAD NAME': 'x' } });
    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.body).toMatchObject({
      detail: expect.any(String),
      code: 'INVALID_REQUEST',
      status: 400,
    });
  });

  it('answers 500 when the stored file is broken instead of an empty list', async () => {
    const filePath = path.join(root, 'environment.json');
    fs.writeFileSync(filePath, 'broken');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => { });
    const response = await request(app).get('/api/environment');
    expect(response.status).toBe(500);
    expect(response.body.code).toBe('OPERATION_FAILED');
    expect(response.body.detail).toBe('Failed to read environment variables');
    expect(response.text).not.toContain(filePath);
    expect(response.text).not.toContain(root);
    expect(response.text).not.toContain('broken');
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('Failed to read environment variables', expect.any(String));
    logged.mockRestore();
  });

  it('answers 500 with the fixed detail when saving fails on disk', async () => {
    const filePath = path.join(root, 'environment.json');
    const saved = await request(app).put('/api/environment').send({ variables: { API_TOKEN: 'secret-value' } });
    expect(saved.status).toBe(200);
    expect(fs.existsSync(filePath)).toBe(true);
    // A read-only directory makes the store's atomic temporary-file write fail with EACCES.
    fs.chmodSync(root, 0o555);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => { });
    const response = await request(app).put('/api/environment').send({ variables: { OTHER: 'x' } });
    expect(response.status).toBe(500);
    expect(response.body.code).toBe('OPERATION_FAILED');
    expect(response.body.detail).toBe('Failed to save environment variables');
    expect(response.text).not.toContain(filePath);
    expect(response.text).not.toContain(root);
    expect(response.text).not.toContain('EACCES');
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('Failed to save environment variables', expect.any(String));
    logged.mockRestore();
  });

  it('answers 500 with the fixed detail when the reload command cannot start', async () => {
    await store.updateProject('path_project', { command: 'direnv export json' });
    runtime.reloadProject.mockRejectedValueOnce(new Error('spawn /private/home/user/bin/direnv ENOENT'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => { });
    const response = await request(app).post('/api/environment/projects/path_project/reload');
    expect(response.status).toBe(500);
    expect(response.body.code).toBe('OPERATION_FAILED');
    expect(response.body.detail).toBe('Failed to run the environment command');
    expect(response.text).not.toContain('/private/home/user');
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith('Failed to run the environment command', expect.any(String));
    logged.mockRestore();
  });

  it('saves a project environment and forgets what the runtime kept for it', async () => {
    const response = await request(app)
      .put('/api/environment/projects/path_project')
      .send({ variables: { DATABASE_URL: 'postgres://user:pw@db' }, command: 'direnv export json' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ names: ['DATABASE_URL'], command: 'direnv export json', status: null });
    expect(response.text).not.toContain('postgres://');
    expect(runtime.invalidateProject).toHaveBeenCalledWith('path_project');
  });

  it('refuses a project id that is not one', async () => {
    const response = await request(app).put('/api/environment/projects/__proto__').send({ command: 'x' });
    expect(response.status).toBe(400);
  });

  it('runs the command in the project on reload', async () => {
    await store.updateProject('path_project', { command: 'direnv export json' });
    runtime.projectStatus.mockReturnValue({ state: 'applied', count: 3, at: 1 });
    const response = await request(app).post('/api/environment/projects/path_project/reload');
    expect(response.status).toBe(200);
    expect(runtime.reloadProject).toHaveBeenCalledWith('path_project', '/repo');
    expect(response.body.status).toEqual({ state: 'applied', count: 3, at: 1 });
  });

  it('answers 404 when reloading a project that is not configured', async () => {
    const response = await request(app).post('/api/environment/projects/path_other/reload');
    expect(response.status).toBe(404);
  });
});
