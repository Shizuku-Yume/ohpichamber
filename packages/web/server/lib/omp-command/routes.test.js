import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';

import {
  OMP_COMMAND_STATE_PATH,
  OMP_COMMAND_INSTALL_PATH,
  OMP_COMMAND_REMOVE_PATH,
  registerOmpCommandRoutes,
} from './routes.js';
import { registerAuthAndAccessRoutes } from '../server-frame/core-routes.js';

const RUNTIME_VERSION = '19.2.1';

const makeRuntime = (root) => {
  const binDir = path.join(root, 'runtime', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const bunPath = path.join(binDir, 'bun');
  fs.writeFileSync(bunPath, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(bunPath, 0o755);
  const cliDir = path.join(root, 'runtime', 'cli');
  fs.mkdirSync(cliDir, { recursive: true });
  const cliEntry = path.join(cliDir, 'cli.js');
  fs.writeFileSync(cliEntry, '// fake omp cli\n');
  // Stable like the npm package / image install tree: the launcher may
  // reference these paths without a user-data copy.
  return { bunPath, cliEntry, version: RUNTIME_VERSION, id: 'ohpichamber-test-runtime', stable: true };
};

describe('omp-command routes', () => {
  let root;
  let homeDir;
  let pathBin;
  let app;

  const buildContext = () => ({
    platform: process.platform,
    env: { PATH: pathBin, HOME: homeDir },
    homeDir,
    runtime: makeRuntime(root),
  });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-routes-'));
    homeDir = path.join(root, 'home');
    pathBin = path.join(root, 'pathbin');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(pathBin, { recursive: true });
    app = express();
    app.use(express.json());
    registerOmpCommandRoutes(app, { buildContext });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('GET state answers absent with the launcher paths when nothing is installed', async () => {
    const response = await request(app).get(OMP_COMMAND_STATE_PATH);
    expect(response.status).toBe(200);
    expect(response.body.state).toBe('absent');
    expect(response.body.binDir).toBe(path.join(homeDir, '.local', 'bin'));
    expect(response.body.launcherPath).toContain('.local');
    expect(response.body.runtimeVersion).toBe(RUNTIME_VERSION);
  });

  it('POST install writes the launcher and answers the new state', async () => {
    const response = await request(app).post(OMP_COMMAND_INSTALL_PATH).send({});
    expect(response.status).toBe(200);
    const launcherPath = path.join(homeDir, '.local', 'bin', process.platform === 'win32' ? 'omp.cmd' : 'omp');
    expect(fs.existsSync(launcherPath)).toBe(true);
    expect(['installed', 'path-missing']).toContain(response.body.state);
  });

  it('POST remove deletes the launcher and answers absent', async () => {
    await request(app).post(OMP_COMMAND_INSTALL_PATH).send({});
    const launcherPath = path.join(homeDir, '.local', 'bin', process.platform === 'win32' ? 'omp.cmd' : 'omp');
    expect(fs.existsSync(launcherPath)).toBe(true);
    const response = await request(app).post(OMP_COMMAND_REMOVE_PATH).send({});
    expect(response.status).toBe(200);
    expect(fs.existsSync(launcherPath)).toBe(false);
    expect(response.body.state).toBe('absent');
  });

  it('state, install and remove serialize the documented fields', async () => {
    await request(app).post(OMP_COMMAND_INSTALL_PATH).send({});
    const response = await request(app).get(OMP_COMMAND_STATE_PATH);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      state: expect.any(String),
      launcherPath: expect.any(String),
      binDir: expect.any(String),
      runtimeVersion: RUNTIME_VERSION,
    });
  });
});

describe('omp-command routes under the /api auth umbrella', () => {
  let root;
  let homeDir;
  let pathBin;

  const buildContext = () => ({
    platform: process.platform,
    env: { PATH: pathBin, HOME: homeDir },
    homeDir,
    runtime: makeRuntime(root),
  });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-routes-auth-'));
    homeDir = path.join(root, 'home');
    pathBin = path.join(root, 'pathbin');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(pathBin, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  // The omp-command routes are feature routes registered after the `/api`
  // auth umbrella, exactly as the server mounts them. This test reproduces
  // that arrangement with the umbrella in enforcing mode and proves the state,
  // install and remove endpoints never answer an unauthenticated request.
  const buildProtectedApp = () => {
    const app = express();
    app.use(express.json());
    const requireAuth = (_req, res) => res.status(401).json({ error: 'Unauthorized' });
    registerAuthAndAccessRoutes(app, {
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: () => { },
        getTunnelSessionFromRequest: () => { },
        clearTunnelSessionCookie: () => { },
        exchangeBootstrapToken: () => { },
      },
      uiAuthController: {
        requireAuth,
        handleSessionStatus: () => { }, handleSessionCreate: () => { }, handlePasskeyStatus: () => { },
        handlePasskeyAuthenticationOptions: () => { }, handlePasskeyAuthenticationVerify: () => { },
        handlePasskeyRegistrationOptions: () => { }, handlePasskeyRegistrationVerify: () => { },
        handlePasskeyList: () => { }, handlePasskeyRevoke: () => { }, handleResetAuth: () => { },
      },
      readSettingsFromDiskMigrated: async () => ({}),
      normalizeTunnelSessionTtlMs: () => { },
    });
    registerOmpCommandRoutes(app, { buildContext });
    return app;
  };

  it('rejects unauthenticated state, install and remove requests with 401', async () => {
    const app = buildProtectedApp();
    const state = await request(app).get(OMP_COMMAND_STATE_PATH);
    expect(state.status).toBe(401);
    const install = await request(app).post(OMP_COMMAND_INSTALL_PATH).send({});
    expect(install.status).toBe(401);
    const remove = await request(app).post(OMP_COMMAND_REMOVE_PATH).send({});
    expect(remove.status).toBe(401);
    // The rejected install never wrote the launcher.
    const launcherPath = path.join(homeDir, '.local', 'bin', process.platform === 'win32' ? 'omp.cmd' : 'omp');
    expect(fs.existsSync(launcherPath)).toBe(false);
  });
});

describe('omp-command route failure surfaces', () => {
  let root;
  let homeDir;
  let pathBin;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-routes-fail-'));
    homeDir = path.join(root, 'home');
    pathBin = path.join(root, 'pathbin');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(pathBin, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const buildApp = (buildContext) => {
    const app = express();
    app.use(express.json());
    registerOmpCommandRoutes(app, { buildContext });
    return app;
  };

  it('every operation answers 503 when the context builder finds no runtime', async () => {
    const app = buildApp(() => null);
    const state = await request(app).get(OMP_COMMAND_STATE_PATH);
    expect(state.status).toBe(503);
    const install = await request(app).post(OMP_COMMAND_INSTALL_PATH).send({});
    expect(install.status).toBe(503);
    const remove = await request(app).post(OMP_COMMAND_REMOVE_PATH).send({});
    expect(remove.status).toBe(503);
  });

  it('install answers 503 with runtime-copy-not-ready when the copy is incomplete and the runtime is unstable', async () => {
    const buildContext = () => {
      const runtime = makeRuntime(root);
      delete runtime.stable;
      return {
        platform: process.platform,
        env: { PATH: pathBin, HOME: homeDir, OHPICHAMBER_DATA_DIR: path.join(root, 'data') },
        homeDir,
        runtime,
      };
    };
    const app = buildApp(buildContext);
    const response = await request(app).post(OMP_COMMAND_INSTALL_PATH).send({});
    expect(response.status).toBe(503);
    expect(response.body.detail).toContain('runtime copy');
    // No launcher was rendered into the unstable packaged paths.
    const launcherPath = path.join(homeDir, '.local', 'bin', process.platform === 'win32' ? 'omp.cmd' : 'omp');
    expect(fs.existsSync(launcherPath)).toBe(false);
  });

  it('install answers 409 for a foreign file at the launcher path', async () => {
    const buildContext = () => ({
      platform: process.platform,
      env: { PATH: pathBin, HOME: homeDir },
      homeDir,
      runtime: makeRuntime(root),
    });
    const app = buildApp(buildContext);
    const launcherPath = path.join(homeDir, '.local', 'bin', process.platform === 'win32' ? 'omp.cmd' : 'omp');
    fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
    fs.writeFileSync(launcherPath, '#!/bin/sh\necho user-written\n');
    const response = await request(app).post(OMP_COMMAND_INSTALL_PATH).send({});
    expect(response.status).toBe(409);
    expect(fs.readFileSync(launcherPath, 'utf8')).toBe('#!/bin/sh\necho user-written\n');
  });
});
