import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createTunnelAuth } from '../tunnels/tunnel-auth.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { registerAuthAndAccessRoutes } from './core-routes.js';
import { registerFreePortRoute } from './free-port-route.js';

const disposers = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()();
});

const createPasswordProtectedServer = () => {
  const uiAuthController = createUiAuth({ password: 'secret' });
  disposers.push(() => uiAuthController.dispose());
  const requireAuth = vi.spyOn(uiAuthController, 'requireAuth');
  const app = express();
  app.use(express.json());
  const { requireApiAuth } = registerAuthAndAccessRoutes(app, {
    express,
    tunnelAuthController: createTunnelAuth(),
    uiAuthController,
    readSettingsFromDiskMigrated: async () => ({}),
    normalizeTunnelSessionTtlMs: (value) => value,
  });
  registerFreePortRoute({ app, requireAuth: requireApiAuth });
  return { app, requireAuth };
};

describe('free-port route', () => {
  it('refuses a request without a session', async () => {
    const { app } = createPasswordProtectedServer();

    const response = await request(app).get('/api/system/free-port').expect(401);
    expect(response.body).toMatchObject({ code: 'UNAUTHORIZED', detail: 'UI authentication required', status: 401, details: { locked: true } });
    expect(response.body.error).toBeUndefined();
  });

  it('answers a signed-in session with a free loopback port after one auth check', async () => {
    const { app, requireAuth } = createPasswordProtectedServer();
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    disposers.push(() => server.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    const login = await request(origin).post('/auth/session').send({ password: 'secret' }).expect(200);
    const cookie = login.headers['set-cookie'].map((entry) => entry.split(';', 1)[0]).join('; ');
    requireAuth.mockClear();

    const response = await request(origin).get('/api/system/free-port').set('Cookie', cookie).expect(200);
    expect(response.body.port).toBeGreaterThan(0);
    expect(requireAuth).toHaveBeenCalledTimes(1);
  });

  it('answers a desktop-local client bearer token after one auth check', async () => {
    const uiAuthController = createUiAuth({
      password: 'secret',
      clientAuthController: {
        authenticateBearerToken: async (token) => (token === 'desktop-token'
          ? { ok: true, clientId: 'desktop-1', client: { id: 'desktop-1', clientKind: 'desktop-local' } }
          : null),
      },
    });
    disposers.push(() => uiAuthController.dispose());
    const requireAuth = vi.spyOn(uiAuthController, 'requireAuth');
    const app = express();
    app.use(express.json());
    const { requireApiAuth } = registerAuthAndAccessRoutes(app, {
      express,
      tunnelAuthController: createTunnelAuth(),
      uiAuthController,
      readSettingsFromDiskMigrated: async () => ({}),
      normalizeTunnelSessionTtlMs: (value) => value,
    });
    registerFreePortRoute({ app, requireAuth: requireApiAuth });

    const response = await request(app)
      .get('/api/system/free-port')
      .set('Authorization', 'Bearer desktop-token')
      .expect(200);
    expect(response.body.port).toBeGreaterThan(0);
    expect(requireAuth).toHaveBeenCalledTimes(1);
  });

  const routedVariants = [
    ['GET', '/api/system/free-port/'],
    ['GET', '/API/SYSTEM/FREE-PORT'],
    ['HEAD', '/api/system/free-port'],
  ];

  it.each(routedVariants)('refuses %s %s without a session', async (method, path) => {
    const { app } = createPasswordProtectedServer();

    await request(app)[method.toLowerCase()](path).expect(401);
  });

  it.each(routedVariants)('checks auth once for a signed-in %s %s', async (method, path) => {
    const { app, requireAuth } = createPasswordProtectedServer();
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    disposers.push(() => server.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    const login = await request(origin).post('/auth/session').send({ password: 'secret' }).expect(200);
    const cookie = login.headers['set-cookie'].map((entry) => entry.split(';', 1)[0]).join('; ');
    requireAuth.mockClear();

    await request(origin)[method.toLowerCase()](path).set('Cookie', cookie).expect(200);
    expect(requireAuth).toHaveBeenCalledTimes(1);
  });

  it('still gates a path Express does not route to free-port', async () => {
    const { app } = createPasswordProtectedServer();

    await request(app).get('/api/system/free-port//').expect(401);
    await request(app).post('/api/system/free-port').expect(401);
  });
});
