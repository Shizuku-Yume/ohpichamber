import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { createProjectDirectoryRuntime } from './project-directory-runtime.js';
import { registerCommonRequestMiddleware } from '../server-frame/core-routes.js';
import { registerProjectDirectoryRoutes } from './routes.js';

const createApp = (overrides = {}) => {
  const app = express();
  registerCommonRequestMiddleware(app, { express });
  const dependencies = {
    fsPromises: { mkdir: vi.fn(async () => undefined) },
    validateDirectoryPath: vi.fn(async (directory) => ({ ok: true, directory })),
    readSettingsFromDisk: vi.fn(async () => ({ projects: [] })),
    sanitizeProjects: (projects) => projects,
    persistSettings: vi.fn(async (settings) => settings),
    ...overrides,
  };
  registerProjectDirectoryRoutes(app, dependencies);
  return { app, dependencies };
};

const missing = (requestedDirectory) => ({ ok: false, reason: 'not-found', error: 'Directory not found', requestedDirectory });
const missingThenValid = (directory) => vi.fn()
  .mockResolvedValueOnce(missing(directory))
  .mockResolvedValueOnce({ ok: true, directory });

describe('OhPiChamber project directory route', () => {
  it('creates and activates a requested project outside the active workspace', async () => {
    const { app, dependencies } = createApp({
      validateDirectoryPath: missingThenValid('/projects/testing-one'),
    });

    const response = await request(app)
      .post('/api/ohpichamber/directory')
      .send({ path: '/projects/testing-one', create: true })
      .expect(200);

    expect(dependencies.fsPromises.mkdir).toHaveBeenCalledWith('/projects/testing-one', { recursive: true });
    expect(dependencies.validateDirectoryPath).toHaveBeenCalledTimes(2);
    expect(dependencies.validateDirectoryPath).toHaveBeenCalledWith('/projects/testing-one');
    expect(response.body).toMatchObject({
      success: true,
      restarted: false,
      path: '/projects/testing-one',
      settings: {
        lastDirectory: '/projects/testing-one',
        projects: [{ path: '/projects/testing-one' }],
      },
    });
    expect(response.body.settings.activeProjectId).toBe(response.body.settings.projects[0].id);
  });

  it('does not create an already valid directory', async () => {
    const { app, dependencies } = createApp();
    await request(app).post('/api/ohpichamber/directory').send({ path: '/existing', create: true }).expect(200);
    expect(dependencies.validateDirectoryPath).toHaveBeenCalledOnce();
    expect(dependencies.fsPromises.mkdir).not.toHaveBeenCalled();
  });

  it.each([
    { ok: false, error: 'Directory not found' },
    { ok: false, error: 'Access to directory denied' },
    { ok: false, error: 'Specified path is not a directory' },
    { ok: false, reason: 'not-found', error: 'Missing resolved path' },
  ])('does not infer permission to create from the error message: %j', async (validation) => {
    const { app, dependencies } = createApp({ validateDirectoryPath: vi.fn(async () => validation) });
    const response = await request(app).post('/api/ohpichamber/directory').send({ path: '/refused', create: true }).expect(400);
    expect(response.body).toMatchObject({ code: 'INVALID_REQUEST', detail: validation.error });
    expect(dependencies.fsPromises.mkdir).not.toHaveBeenCalled();
    expect(dependencies.persistSettings).not.toHaveBeenCalled();
  });

  it('does not activate a directory that fails revalidation', async () => {
    const validateDirectoryPath = vi.fn().mockResolvedValueOnce(missing('/resolved/new'))
      .mockResolvedValueOnce({ ok: false, error: 'Access to directory denied' });
    const { app, dependencies } = createApp({ validateDirectoryPath });
    await request(app).post('/api/ohpichamber/directory').send({ path: '~/new', create: true }).expect(400);
    expect(dependencies.fsPromises.mkdir).toHaveBeenCalledWith('/resolved/new', { recursive: true });
    expect(validateDirectoryPath).toHaveBeenLastCalledWith('~/new', { fresh: true });
    expect(dependencies.persistSettings).not.toHaveBeenCalled();
  });

  it('creates only the expanded, reachable path and leaves refused paths absent on disk', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'project-create-'));
    try {
      const target = path.join(root, 'created');
      const { validateDirectoryPath } = createProjectDirectoryRuntime({
        fsPromises: fs, path, readSettingsFromDiskMigrated: async () => ({}), sanitizeProjects: (value) => value,
        normalizeDirectoryPath: (value) => value === '~/created' ? target : value,
        checkDirectory: async (value) => value === target ? 'available' : 'unreachable',
      });
      const { app, dependencies } = createApp({ fsPromises: fs, validateDirectoryPath });
      for (const refused of [path.join(root, 'denied', 'nested'), path.join(root, 'invalid\0path')]) {
        await request(app).post('/api/ohpichamber/directory').send({ path: refused, create: true }).expect(400);
      }
      expect(await fs.readdir(root)).toEqual([]);
      expect(dependencies.persistSettings).not.toHaveBeenCalled();
      const result = await request(app).post('/api/ohpichamber/directory').send({ path: '~/created', create: true }).expect(200);
      expect(await fs.readdir(root)).toEqual(['created']);
      expect(result.body.path).toBe(await fs.realpath(target));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('does not create a directory for the existing activation flow', async () => {
    const { app, dependencies } = createApp();

    await request(app)
      .post('/api/ohpichamber/directory')
      .send({ path: '/projects/existing' })
      .expect(200);

    expect(dependencies.fsPromises.mkdir).not.toHaveBeenCalled();
  });

  it.each([false, 'true', 1, null, {}, []].map((create) => [create]))('creates nothing for a non-literal create value: %j', async (create) => {
    const { app, dependencies } = createApp();
    await request(app).post('/api/ohpichamber/directory')
      .send({ path: '/projects/existing', create }).expect(200);
    expect(dependencies.fsPromises.mkdir).not.toHaveBeenCalled();
  });

  it.each([
    [{ message: 'Plain error' }, 'object'],
    [Object.create({ message: 'Inherited error' }), 'object'],
    ['error', 'fallback'],
    [null, "Cannot read properties of null (reading 'message')"],
    [undefined, "Cannot read properties of undefined (reading 'message')"],
  ])('keeps exception text out of the 500 body for %j', async (cause, expected) => {
    const { app } = createApp({
      persistSettings: async () => { throw cause; },
    });
    app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await request(app).post('/api/ohpichamber/directory')
        .send({ path: '/projects/new' }).expect(500);
      if (expected === 'object' || expected === 'fallback') {
        expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
        expect(response.body.code).toBe('OPERATION_FAILED');
        expect(response.body.detail).toBe('Failed to update working directory');
        expect(response.body.detail).not.toContain('Plain error');
        expect(response.body.detail).not.toContain('Inherited error');
        expect(response.body.error).toBeUndefined();
      } else {
        expect(response.body).toEqual({ error: expected });
      }
    } finally {
      log.mockRestore();
    }
  });

  it('activates an existing project without duplicating it or changing its metadata', async () => {
    const project = { id: 'existing', path: '/projects/existing', addedAt: 123, lastOpenedAt: 456 };
    const other = { id: 'other', path: '/projects/other' };
    const { app, dependencies } = createApp({
      readSettingsFromDisk: vi.fn(async () => ({ projects: [project, other] })),
    });

    const response = await request(app)
      .post('/api/ohpichamber/directory')
      .send({ path: ' /projects/existing ' })
      .expect(200);

    expect(response.body.settings).toEqual({
      projects: [project, other],
      activeProjectId: 'existing',
      lastDirectory: '/projects/existing',
    });
    expect(dependencies.validateDirectoryPath).toHaveBeenCalledWith('/projects/existing');
  });

  it.each([{}, { path: '' }, { path: '  ' }, { path: 42 }])('refuses an invalid path without side effects: %j', async (body) => {
    const { app, dependencies } = createApp();
    await request(app).post('/api/ohpichamber/directory').send(body).expect(400);
    expect(dependencies.fsPromises.mkdir).not.toHaveBeenCalled();
    expect(dependencies.validateDirectoryPath).not.toHaveBeenCalled();
    expect(dependencies.persistSettings).not.toHaveBeenCalled();
  });

  it('does not update settings when directory validation fails', async () => {
    const { app, dependencies } = createApp({
      validateDirectoryPath: vi.fn(async () => ({ ok: false, error: 'Directory not found' })),
    });
    const response = await request(app)
      .post('/api/ohpichamber/directory')
      .send({ path: '/projects/missing' })
      .expect(400);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body.code).toBe('INVALID_REQUEST');
    expect(response.body.detail).toBe('Directory not found');
    expect(response.body.error).toBeUndefined();
    expect(dependencies.persistSettings).not.toHaveBeenCalled();
  });

  it('reports persistence failure rather than successful activation', async () => {
    const { app, dependencies } = createApp({
      validateDirectoryPath: missingThenValid('/projects/new'),
      persistSettings: vi.fn(async () => { throw new Error('Settings write failed'); }),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await request(app)
        .post('/api/ohpichamber/directory')
        .send({ path: '/projects/new', create: true })
        .expect(500);
      expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(response.body.code).toBe('OPERATION_FAILED');
      expect(response.body.detail).toBe('Failed to update working directory');
      expect(response.body.detail).not.toContain('Settings write failed');
      expect(response.body.error).toBeUndefined();
      expect(dependencies.fsPromises.mkdir).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it('does not register the former OpenCode directory route', async () => {
    const { app, dependencies } = createApp();
    await request(app).post('/api/opencode/directory').send({ path: '/projects/existing' }).expect(404);
    expect(dependencies.persistSettings).not.toHaveBeenCalled();
  });
});
