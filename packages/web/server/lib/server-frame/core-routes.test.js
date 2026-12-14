import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createTunnelAuth } from '../tunnels/tunnel-auth.js';
import { isString } from '../shared/object-guards.js';
import { createUiAuth } from '../ui-auth/ui-auth.js';
import { createBootstrapRuntime } from './bootstrap-runtime.js';
import { registerAuthAndAccessRoutes, registerCommonRequestMiddleware, registerServerStatusRoutes } from './core-routes.js';

const expectProblem = (response, status, code, detail) => {
  expect(response.status).toBe(status);
  expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(response.body.type).toBe(`urn:ohpichamber:problem:${code}`);
  expect(response.body.code).toBe(code);
  expect(response.body.status).toBe(status);
  expect(response.body.detail).toBe(detail);
  expect(response.body.error).toBeUndefined();
};

const disposers = [];

describe('core-routes', () => {
  afterEach(() => {
    vi.useRealTimers();
    while (disposers.length > 0) disposers.pop()();
  });

  it('should call gracefulShutdown with exitProcess: true on /api/system/shutdown', async () => {
    const app = express();
    let shutdownOpts = null;
    const dependencies = {
      gracefulShutdown: vi.fn(async (opts) => {
        shutdownOpts = opts;
      }),
      getHealthSnapshot: () => ({ status: 'ok' }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      tunnelAuthController: { classifyRequestScope: () => 'local' },
      uiAuthController: { requireAuth: (_req, _res, next) => next() },
    };

    registerServerStatusRoutes(app, dependencies);

    await request(app).post('/api/system/shutdown');

    expect(dependencies.gracefulShutdown).toHaveBeenCalled();
    expect(shutdownOpts).toEqual({ exitProcess: true });
  });

  it('serves /api/diagnostics/local-files for loopback requests', async () => {
    const app = express();
    const dependencies = {
      express,
      getServerPort: () => 4000,
      uiAuthController: { requireAuth: (_req, _res, next) => next() },
      tunnelAuthController: { classifyRequestScope: () => 'local' },
    };
    registerServerStatusRoutes(app, dependencies);
    const res = await request(app).get('/api/diagnostics/local-files');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('events');
    expect(res.body).toHaveProperty('coverage');
  });
  it('lets the agent credential helper past the UI session guard, and nothing else', async () => {
    const app = express();
    const requireAuth = vi.fn((_req, res) => res.status(401).json({ error: 'Unauthorized' }));
    registerAuthAndAccessRoutes(app, {
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: vi.fn(),
        getTunnelSessionFromRequest: vi.fn(),
        clearTunnelSessionCookie: vi.fn(),
        exchangeBootstrapToken: vi.fn(),
      },
      uiAuthController: {
        requireAuth,
        handleSessionStatus: vi.fn(), handleSessionCreate: vi.fn(), handlePasskeyStatus: vi.fn(),
        handlePasskeyAuthenticationOptions: vi.fn(), handlePasskeyAuthenticationVerify: vi.fn(),
        handlePasskeyRegistrationOptions: vi.fn(), handlePasskeyRegistrationVerify: vi.fn(),
        handlePasskeyList: vi.fn(), handlePasskeyRevoke: vi.fn(), handleResetAuth: vi.fn(),
      },
      readSettingsFromDiskMigrated: vi.fn(async () => ({})),
      normalizeTunnelSessionTtlMs: vi.fn(),
    });
    // Registered after the guard, exactly as the git feature routes are.
    app.post('/api/git/repository-credential', (_req, res) => res.json({ mode: 'none' }));
    app.post('/api/git/identities', (_req, res) => res.json({ reached: true }));

    // Git's helper has no UI session and cannot get one; its own bearer secret
    // and same-machine check are what protect it.
    await request(app).post('/api/git/repository-credential').send({}).expect(200, { mode: 'none' });
    expect(requireAuth).not.toHaveBeenCalled();

    await request(app).post('/api/git/identities').send({}).expect(401);
    expect(requireAuth).toHaveBeenCalledTimes(1);
  });

  it('should require UI auth before /api/system/shutdown when auth is configured', async () => {
    const app = express();
    const dependencies = {
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok' }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: vi.fn(),
      },
      uiAuthController: {
        requireAuth: vi.fn((_req, res) => res.status(401).json({ error: 'Unauthorized' })),
      },
    };

    registerServerStatusRoutes(app, dependencies);

    await request(app)
      .post('/api/system/shutdown')
      .expect(401, { error: 'Unauthorized' });

    expect(dependencies.uiAuthController.requireAuth).toHaveBeenCalledTimes(1);
    expect(dependencies.gracefulShutdown).not.toHaveBeenCalled();
  });

  it('should allow authenticated /api/system/shutdown requests', async () => {
    const app = express();
    const dependencies = {
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok' }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: vi.fn(),
      },
      uiAuthController: {
        requireAuth: vi.fn((_req, _res, next) => next()),
      },
    };

    registerServerStatusRoutes(app, dependencies);

    await request(app)
      .post('/api/system/shutdown')
      .expect(200, { ok: true });

    expect(dependencies.uiAuthController.requireAuth).toHaveBeenCalledTimes(1);
    expect(dependencies.gracefulShutdown).toHaveBeenCalledWith({ exitProcess: true });
  });

  it('should require tunnel auth for tunneled /api/system/shutdown requests', async () => {
    const app = express();
    const dependencies = {
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok' }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'tunnel',
        requireTunnelSession: vi.fn((_req, res) => res.status(401).json({ error: 'Tunnel auth required' })),
      },
      uiAuthController: {
        requireAuth: vi.fn((_req, _res, next) => next()),
      },
    };

    registerServerStatusRoutes(app, dependencies);

    await request(app)
      .post('/api/system/shutdown')
      .expect(401, { error: 'Tunnel auth required' });

    expect(dependencies.tunnelAuthController.requireTunnelSession).toHaveBeenCalledTimes(1);
    expect(dependencies.uiAuthController.requireAuth).not.toHaveBeenCalled();
    expect(dependencies.gracefulShutdown).not.toHaveBeenCalled();
  });

  it('leaves skipped and unknown API bodies untouched for generic routing', async () => {
    const app = express();
    registerCommonRequestMiddleware(app, { express, skipBodyParsing: (req) => req.path.startsWith('/api/proxy-stream/') });
    const raw = (req, res) => {
      // A body a parser read is complete already, and its stream ends no second time.
      if (req.complete) {
        res.json({ body: req.body ?? null, raw: '' });
        return;
      }
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => res.json({ body: req.body ?? null, raw: Buffer.concat(chunks).toString('utf8') }));
    };
    app.post('/api/proxy-stream/abc/form', raw);
    app.post('/api/proxy-stream/abc/agent/v1/workspaces/w/prompts', raw);
    app.post('/api/other/form', raw);
    app.post('/api/small-model/generate', raw);

    const kept = await request(app).post('/api/proxy-stream/abc/form').type('form').send('a=1&b=2').expect(200);
    expect(kept.body).toEqual({ body: null, raw: 'a=1&b=2' });
    const keptJson = await request(app).post('/api/proxy-stream/abc/agent/v1/workspaces/w/prompts').send({ content: 'x' }).expect(200);
    expect(keptJson.body).toEqual({ body: null, raw: '{"content":"x"}' });
    const genericSmallModelFallback = await request(app).post('/api/small-model/generate').send({ prompt: 'x' }).expect(200);
    expect(genericSmallModelFallback.body).toEqual({ body: null, raw: '{"prompt":"x"}' });
    // Elsewhere the parsers still run, and a parsed body leaves nothing to read.
    const parsed = await request(app).post('/api/other/form').type('form').send('a=1&b=2').expect(200);
    expect(parsed.body).toEqual({ body: { a: '1', b: '2' }, raw: '' });
  });

  it('should parse JSON bodies for custom provider upsert routes', async () => {
    const app = express();
    registerCommonRequestMiddleware(app, { express });
    app.put('/api/provider', (req, res) => {
      res.json({ body: req.body });
    });

    const response = await request(app)
      .put('/api/provider')
      .send({
        providerID: 'campus-llm',
        config: {
          name: 'Campus LLM',
          options: { baseURL: 'https://llm.example.edu/v1' },
          models: { fast: { name: 'Fast' } },
        },
      })
      .expect(200);

    expect(response.body).toEqual({
      body: {
        providerID: 'campus-llm',
        config: {
          name: 'Campus LLM',
          options: { baseURL: 'https://llm.example.edu/v1' },
          models: { fast: { name: 'Fast' } },
        },
      },
    });
  });

  it('should require API auth before probing loopback preview URLs', async () => {
    const app = express();
    const originalFetch = globalThis.fetch;
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    registerAuthAndAccessRoutes(app, {
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: vi.fn(),
        getTunnelSessionFromRequest: vi.fn(),
        clearTunnelSessionCookie: vi.fn(),
        exchangeBootstrapToken: vi.fn(),
      },
      uiAuthController: {
        requireAuth: (_req, res) => res.status(401).json({ error: 'Unauthorized' }),
        handleSessionStatus: vi.fn(),
        handleSessionCreate: vi.fn(),
        handlePasskeyStatus: vi.fn(),
        handlePasskeyAuthenticationOptions: vi.fn(),
        handlePasskeyAuthenticationVerify: vi.fn(),
        handlePasskeyRegistrationOptions: vi.fn(),
        handlePasskeyRegistrationVerify: vi.fn(),
        handlePasskeyList: vi.fn(),
        handlePasskeyRevoke: vi.fn(),
        handleResetAuth: vi.fn(),
      },
      readSettingsFromDiskMigrated: vi.fn(async () => ({})),
      normalizeTunnelSessionTtlMs: vi.fn(),
    });

    try {
      await request(app)
        .post('/api/system/probe-url')
        .send({ url: 'http://127.0.0.1:5173/' })
        .expect(401);

      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
  it('reports legacy presence without exposing a path', async () => {
    const { app } = createPairingRouteApp({ getLegacyDataPresence: async () => true });
    const response = await request(app).get('/api/host/legacy-data').expect(200, { present: true });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(Object.keys(response.body)).toEqual(['present']);
  });

  it('lets only GET html-preview file reads past API auth; the owning route checks the grant', async () => {
    const app = express();
    const requireAuth = vi.fn((_req, res) => res.status(401).json({ error: 'Unauthorized' }));
    registerAuthAndAccessRoutes(app, {
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: vi.fn(),
        getTunnelSessionFromRequest: vi.fn(),
        clearTunnelSessionCookie: vi.fn(),
        exchangeBootstrapToken: vi.fn(),
      },
      uiAuthController: {
        requireAuth,
        handleSessionStatus: vi.fn(),
        handleSessionCreate: vi.fn(),
        handlePasskeyStatus: vi.fn(),
        handlePasskeyAuthenticationOptions: vi.fn(),
        handlePasskeyAuthenticationVerify: vi.fn(),
        handlePasskeyRegistrationOptions: vi.fn(),
        handlePasskeyRegistrationVerify: vi.fn(),
        handlePasskeyList: vi.fn(),
        handlePasskeyRevoke: vi.fn(),
        handleResetAuth: vi.fn(),
      },
      readSettingsFromDiskMigrated: vi.fn(async () => ({})),
      normalizeTunnelSessionTtlMs: vi.fn(),
    });
    app.get(/^\/api\/fs\/preview\/.+$/, (_req, res) => res.json({ reached: true }));
    app.post('/api/fs/preview', (_req, res) => res.json({ reached: true }));
    app.get('/api/fs/read', (_req, res) => res.json({ reached: true }));

    await request(app).get('/api/fs/preview/grant-1/repo/index.html').expect(200, { reached: true });
    await request(app).post('/api/fs/preview').send({ path: '/repo/index.html' }).expect(401);
    await request(app).get('/api/fs/preview/grant-1').expect(401);
    await request(app).get('/api/fs/read?path=/repo/index.html').expect(401);
    expect(requireAuth).toHaveBeenCalledTimes(3);
  });

  it('should probe loopback preview URLs and return ok: true for status codes 200-599', async () => {
    const app = express();
    const originalFetch = globalThis.fetch;
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    registerAuthAndAccessRoutes(app, {
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: vi.fn(),
        getTunnelSessionFromRequest: vi.fn(),
        clearTunnelSessionCookie: vi.fn(),
        exchangeBootstrapToken: vi.fn(),
      },
      uiAuthController: {
        requireAuth: (_req, _res, next) => next(),
        handleSessionStatus: vi.fn(),
        handleSessionCreate: vi.fn(),
        handlePasskeyStatus: vi.fn(),
        handlePasskeyAuthenticationOptions: vi.fn(),
        handlePasskeyAuthenticationVerify: vi.fn(),
        handlePasskeyRegistrationOptions: vi.fn(),
        handlePasskeyRegistrationVerify: vi.fn(),
        handlePasskeyList: vi.fn(),
        handlePasskeyRevoke: vi.fn(),
        handleResetAuth: vi.fn(),
      },
      readSettingsFromDiskMigrated: vi.fn(async () => ({})),
      normalizeTunnelSessionTtlMs: vi.fn(),
    });

    try {
      const testCases = [
        { status: 200, expectedOk: true },
        { status: 302, expectedOk: true },
        { status: 404, expectedOk: true },
        { status: 500, expectedOk: true },
        { status: 600, expectedOk: false },
      ];

      for (const { status, expectedOk } of testCases) {
        fetchMock.mockResolvedValueOnce({
          status,
          ok: status >= 200 && status < 300,
        });

        const response = await request(app)
          .post('/api/system/probe-url')
          .send({ url: 'http://127.0.0.1:5173/' })
          .expect(200);

        expect(response.body).toEqual({ ok: expectedOk, status });
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  const createPairingRouteApp = (overrides = {}) => {
    const app = express();
    const dependencies = {
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: vi.fn(),
        getTunnelSessionFromRequest: vi.fn(),
        clearTunnelSessionCookie: vi.fn(),
        exchangeBootstrapToken: vi.fn(),
      },
      uiAuthController: {
        resolveAuthContext: vi.fn(async () => ({ type: 'session', token: 'session-token' })),
        requireAuth: vi.fn((_req, _res, next) => next()),
        requireSessionAuth: vi.fn((_req, _res, next) => next()),
        handleSessionStatus: vi.fn(),
        handleSessionCreate: vi.fn(),
        handleUrlAuthToken: vi.fn(),
        handlePasskeyStatus: vi.fn(),
        handlePasskeyAuthenticationOptions: vi.fn(),
        handlePasskeyAuthenticationVerify: vi.fn(),
        handlePasskeyRegistrationOptions: vi.fn(),
        handlePasskeyRegistrationVerify: vi.fn(),
        handlePasskeyList: vi.fn(),
        handlePasskeyRevoke: vi.fn(),
        handleResetAuth: vi.fn(),
      },
      remoteClientAuthRuntime: {
        listClients: vi.fn(async () => []),
        createClient: vi.fn(),
        revokeClient: vi.fn(),
        purgeRevokedClients: vi.fn(),
      },
      clientPairingRuntime: {
        createPairingSession: vi.fn(async () => ({ pairing: { id: 'pair_1', secret: 'secret', expiresAt: '2099-01-01T00:00:00.000Z', fingerprint: 'ABCD-1234' } })),
        cancelPairingSession: vi.fn(async () => ({ cancelled: true })),
        redeemPairingSession: vi.fn(async () => ({
          pairing: { fingerprint: 'ABCD-1234' },
          client: { id: 'client-1', label: 'Phone', authMethod: 'pairing' },
          token: 'oc_client_token',
        })),
      },
      readSettingsFromDiskMigrated: vi.fn(async () => ({})),
      normalizeTunnelSessionTtlMs: vi.fn(),
      ...overrides,
    };
    registerAuthAndAccessRoutes(app, dependencies);
    return { app, dependencies };
  };

  it('keeps pairing redemption ahead of the API guard, without exempting its neighbours', async () => {
    const requireAuth = vi.fn((_req, res) => res.sendStatus(401));
    const requireSessionAuth = vi.fn((_req, res) => res.sendStatus(403));
    const { app, dependencies } = createPairingRouteApp({ uiAuthController: { requireAuth, requireSessionAuth } });
    await request(app).post('/api/client-auth/pairing/redeem').send({ pairingId: 'p', secret: 's' }).expect(200);
    await request(app).post('/api/client-auth/pairing/sessions').send({}).expect(403);
    await request(app).post('/api/client-auth/pairing/redeem/other').send({}).expect(401);
    expect(dependencies.clientPairingRuntime.redeemPairingSession).toHaveBeenCalledTimes(1);
    expect(dependencies.clientPairingRuntime.createPairingSession).not.toHaveBeenCalled();
    expect(requireSessionAuth).toHaveBeenCalledTimes(1);
    expect(requireAuth).toHaveBeenCalledTimes(1);
  });

  it('creates pairing sessions behind owner auth and returns no-store payload data', async () => {
    const { app, dependencies } = createPairingRouteApp();

    const response = await request(app)
      .post('/api/client-auth/pairing/sessions')
      .set('Host', 'runtime.example')
      .send({ label: 'Pair phone', allowedClientKinds: ['mobile'] })
      .expect(201);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.pairing).toMatchObject({ id: 'pair_1', secret: 'secret' });
    expect(response.body.server.candidates).toEqual([{ type: 'lan', url: 'http://runtime.example', priority: 10 }]);
    expect(dependencies.clientPairingRuntime.createPairingSession).toHaveBeenCalledWith({
      label: 'Pair phone',
      allowedClientKinds: ['mobile'],
      createdByClientId: null,
      usesRelay: false,
      localOnly: true,
    });
  });

  it('advertises the caller-supplied serverUrl first and keeps the request origin as a fallback candidate', async () => {
    const { app } = createPairingRouteApp();

    const response = await request(app)
      .post('/api/client-auth/pairing/sessions')
      .set('Host', 'chamber.example.com')
      .set('X-Forwarded-Proto', 'https')
      .send({ label: 'Pair phone', serverUrl: 'http://192.168.1.20:2606' })
      .expect(201);

    expect(response.body.server.candidates).toEqual([
      { type: 'lan', url: 'http://192.168.1.20:2606', priority: 10 },
      { type: 'tunnel', url: 'https://chamber.example.com', priority: 20 },
    ]);
  });

  it('does not duplicate the request origin when it matches the caller-supplied serverUrl', async () => {
    const { app } = createPairingRouteApp();

    const response = await request(app)
      .post('/api/client-auth/pairing/sessions')
      .set('Host', '192.168.1.20:2606')
      .send({ label: 'Pair phone', serverUrl: 'http://192.168.1.20:2606' })
      .expect(201);

    expect(response.body.server.candidates).toEqual([
      { type: 'lan', url: 'http://192.168.1.20:2606', priority: 10 },
    ]);
  });

  it('skips a loopback request origin as the fallback candidate', async () => {
    const { app } = createPairingRouteApp();

    const response = await request(app)
      .post('/api/client-auth/pairing/sessions')
      .set('Host', '127.0.0.1:2606')
      .send({ label: 'Pair phone', serverUrl: 'http://192.168.1.20:2606' })
      .expect(201);

    expect(response.body.server.candidates).toEqual([
      { type: 'lan', url: 'http://192.168.1.20:2606', priority: 10 },
    ]);
  });

  it('folds in a relay candidate when the host relay is enabled', async () => {
    const relayCandidate = {
      type: 'relay',
      relayUrl: 'wss://relay.example/ws',
      serverId: 'srv_1',
      hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: 'aaa', y: 'bbb' },
      priority: 30,
    };
    const { app, dependencies } = createPairingRouteApp({ getRelayPairingCandidate: vi.fn(async () => relayCandidate) });

    const response = await request(app)
      .post('/api/client-auth/pairing/sessions')
      .set('Host', 'runtime.example')
      .send({ label: 'Pair phone' })
      .expect(201);

    expect(response.body.server.candidates).toEqual([
      { type: 'lan', url: 'http://runtime.example', priority: 10 },
      relayCandidate,
    ]);
    expect(dependencies.clientPairingRuntime.createPairingSession).toHaveBeenCalledWith(
      expect.objectContaining({ usesRelay: true, localOnly: false }),
    );
  });

  it('does not mark a device local-only when it may reach the server through a public tunnel', async () => {
    const { app, dependencies } = createPairingRouteApp();

    await request(app)
      .post('/api/client-auth/pairing/sessions')
      .set('Host', 'chamber.example.com')
      .set('X-Forwarded-Proto', 'https')
      .send({ label: 'Pair phone', serverUrl: 'http://192.168.1.20:2606', includeRelay: false })
      .expect(201);

    expect(dependencies.clientPairingRuntime.createPairingSession).toHaveBeenCalledWith(
      expect.objectContaining({ usesRelay: false, localOnly: false }),
    );
  });

  it('still returns the direct candidate when the relay candidate lookup throws', async () => {
    const { app } = createPairingRouteApp({
      getRelayPairingCandidate: vi.fn(async () => { throw new Error('relay status read failed'); }),
    });

    const response = await request(app)
      .post('/api/client-auth/pairing/sessions')
      .set('Host', 'runtime.example')
      .send({ label: 'Pair phone' })
      .expect(201);

    expect(response.body.server.candidates).toEqual([{ type: 'lan', url: 'http://runtime.example', priority: 10 }]);
  });

  it('keeps a valid serverUrl and label when includeRelay is mistyped', async () => {
    const { app, dependencies } = createPairingRouteApp();

    const response = await request(app)
      .post('/api/client-auth/pairing/sessions')
      .set('Host', 'runtime.example')
      .send({ label: 'Pair phone', serverUrl: 'http://192.168.1.20:2606', allowedClientKinds: ['mobile'], includeRelay: 'yes' })
      .expect(201);

    // A non-boolean includeRelay degrades only itself; it must not wipe the
    // valid serverUrl, label or allowedClientKinds the same body carries.
    expect(response.body.server.candidates[0]).toEqual({ type: 'lan', url: 'http://192.168.1.20:2606', priority: 10 });
    expect(dependencies.clientPairingRuntime.createPairingSession).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Pair phone', allowedClientKinds: ['mobile'] }),
    );
  });

  it('keeps the pairing secret when a sibling redemption field is mistyped', async () => {
    const { app, dependencies } = createPairingRouteApp();

    await request(app)
      .post('/api/client-auth/pairing/redeem')
      .send({ pairingId: 'pair_1', secret: 'secret', clientKind: 'mobile', deviceName: 42 })
      .expect(200);

    expect(dependencies.clientPairingRuntime.redeemPairingSession).toHaveBeenCalledWith(
      expect.objectContaining({ pairingId: 'pair_1', secret: 'secret', deviceName: 42 }),
    );
  });

  it('requires owner auth before creating or cancelling pairing sessions', async () => {
    const { app, dependencies } = createPairingRouteApp({
      uiAuthController: {
        resolveAuthContext: vi.fn(async () => null),
        requireAuth: vi.fn((_req, res) => res.status(401).json({ error: 'Unauthorized' })),
        requireSessionAuth: vi.fn((_req, res) => res.status(401).json({ error: 'Unauthorized' })),
      },
    });

    await request(app).post('/api/client-auth/pairing/sessions').send({}).expect(401);
    await request(app).delete('/api/client-auth/pairing/sessions/pair_1').expect(401);
    expect(dependencies.clientPairingRuntime.createPairingSession).not.toHaveBeenCalled();
    expect(dependencies.clientPairingRuntime.cancelPairingSession).not.toHaveBeenCalled();
  });

  it('redeems pairing sessions with no-store response and generic errors', async () => {
    const { app, dependencies } = createPairingRouteApp();

    const response = await request(app)
      .post('/api/client-auth/pairing/redeem')
      .set('Host', 'runtime.example')
      .send({ pairingId: 'pair_1', secret: 'secret', clientKind: 'mobile', deviceName: 'Phone' })
      .expect(200);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({
      ok: true,
      server: { label: 'OhPiChamber', url: 'http://runtime.example', fingerprint: 'ABCD-1234' },
      client: { id: 'client-1', authMethod: 'pairing' },
      clientToken: 'oc_client_token',
    });
    expect(dependencies.clientPairingRuntime.redeemPairingSession).toHaveBeenCalledWith(expect.objectContaining({
      pairingId: 'pair_1',
      secret: 'secret',
      clientKind: 'mobile',
      deviceName: 'Phone',
    }));

    dependencies.clientPairingRuntime.redeemPairingSession.mockRejectedValueOnce(new Error('Invalid or expired pairing session'));
    await request(app)
      .post('/api/client-auth/pairing/redeem')
      .send({ pairingId: 'pair_2', secret: 'wrong' })
      .expect(400).then((problemResponse) => expectProblem(problemResponse, 400, 'INVALID_REQUEST', 'Invalid or expired pairing session'));
  });

  it('removes the push registrations of the device record a pairing replaces before answering', async () => {
    const removeClientPushDevices = vi.fn(async () => { });
    const { app, dependencies } = createPairingRouteApp({ removeClientPushDevices });
    dependencies.clientPairingRuntime.redeemPairingSession.mockResolvedValueOnce({
      pairing: { fingerprint: 'ABCD-1234' },
      client: { id: 'client-2', label: 'Phone', authMethod: 'pairing' },
      token: 'oc_client_token',
      replacedClientIds: ['client-1'],
    });

    await request(app)
      .post('/api/client-auth/pairing/redeem')
      .send({ pairingId: 'pair_1', secret: 'secret', clientKind: 'mobile' })
      .expect(200);

    expect(removeClientPushDevices).toHaveBeenCalledWith(['client-1']);
  });

  it('rate limits pairing redeem attempts by socket address and pairingId, then resets after the window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { app, dependencies } = createPairingRouteApp();
    app.set('trust proxy', true);
    dependencies.clientPairingRuntime.redeemPairingSession.mockRejectedValue(new Error('Invalid or expired pairing session'));

    // The X-Forwarded-For headers below are deliberate spoof attempts: the rate
    // limiter buckets by socket address (not forwarded headers), so rotating the
    // header must NOT reset the counter or evade the lockout.
    for (let index = 0; index < 10; index += 1) {
      await request(app)
        .post('/api/client-auth/pairing/redeem')
        .set('X-Forwarded-For', `203.0.113.${index}`)
        .send({ pairingId: 'pair_rate', secret: `wrong-${index}` })
        .expect(400).then((problemResponse) => expectProblem(problemResponse, 400, 'INVALID_REQUEST', 'Invalid or expired pairing session'));
    }

    const locked = await request(app)
      .post('/api/client-auth/pairing/redeem')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ pairingId: 'pair_rate', secret: 'wrong-locked' })
      .expect(429);
    expectProblem(locked, 429, 'OPERATION_FAILED', 'Invalid or expired pairing session');
    expect(locked.headers['retry-after']).toBe('300');
    expect(dependencies.clientPairingRuntime.redeemPairingSession).toHaveBeenCalledTimes(10);

    vi.setSystemTime(new Date('2026-01-01T00:05:01Z'));
    await request(app)
      .post('/api/client-auth/pairing/redeem')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ pairingId: 'pair_rate', secret: 'wrong-after-reset' })
      .expect(400).then((problemResponse) => expectProblem(problemResponse, 400, 'INVALID_REQUEST', 'Invalid or expired pairing session'));
    expect(dependencies.clientPairingRuntime.redeemPairingSession).toHaveBeenCalledTimes(11);
  });

  it('no longer exempts preview-proxy style credentials from API auth', async () => {
    const app = express();
    const requireAuth = vi.fn((_req, res) => res.status(401).type('text/plain').send('Authentication required'));

    registerAuthAndAccessRoutes(app, {
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        requireTunnelSession: vi.fn(),
        getTunnelSessionFromRequest: vi.fn(),
        clearTunnelSessionCookie: vi.fn(),
        exchangeBootstrapToken: vi.fn(),
      },
      uiAuthController: {
        requireAuth,
        handleSessionStatus: vi.fn(),
        handleSessionCreate: vi.fn(),
        handlePasskeyStatus: vi.fn(),
        handlePasskeyAuthenticationOptions: vi.fn(),
        handlePasskeyAuthenticationVerify: vi.fn(),
        handlePasskeyRegistrationOptions: vi.fn(),
        handlePasskeyRegistrationVerify: vi.fn(),
        handlePasskeyList: vi.fn(),
        handlePasskeyRevoke: vi.fn(),
        handleResetAuth: vi.fn(),
      },
      readSettingsFromDiskMigrated: vi.fn(async () => ({})),
      normalizeTunnelSessionTtlMs: vi.fn(),
    });

    app.use('/api/preview/proxy', (_req, res) => res.json({ reached: true }));

    // The preview proxy is gone; the token that used to bypass the auth gate
    // must no longer open a hole for any route that happens to match the path.
    await request(app)
      .get('/api/preview/proxy/abc123/?oc_preview_token=preview-secret')
      .expect(401, 'Authentication required');

    await request(app)
      .get('/api/preview/proxy/abc123/')
      .set('Cookie', 'oc_preview_token=preview-secret')
      .expect(401, 'Authentication required');

    expect(requireAuth).toHaveBeenCalledTimes(2);
  });
  describe('/api/system/dev-shutdown', () => {
    const devShutdownProcess = () => ({
      env: { OHPICHAMBER_DEV_SHUTDOWN: 'true' },
      platform: process.platform,
      pid: process.pid,
      ppid: process.ppid,
      kill: vi.fn(),
      exit: vi.fn(),
    });

    const createDevShutdownApp = (overrides = {}) => {
      const app = express();
      // The header is a test-only peer override: a non-loopback attacker cannot
      // reach this hook, because it only exists in the test app composition.
      app.use((req, _res, next) => {
        const peer = req.headers['x-test-remote-address'];
        if (isString(peer) && peer) {
          Object.defineProperty(req.socket, 'remoteAddress', { value: peer, configurable: true });
        }
        next();
      });
      const dependencies = {
        process: devShutdownProcess(),
        serverStartedAt: '2026-01-01T00:00:00.000Z',
        gracefulShutdown: vi.fn(async () => { }),
        getHealthSnapshot: () => ({ status: 'ok' }),
        ohpichamberVersion: '1.0.0',
        runtimeName: 'test',
        express,
        ...overrides,
      };
      registerServerStatusRoutes(app, dependencies);
      return { app, dependencies };
    };

    const postDevShutdown = (app, peer) => {
      const pending = request(app)
        .post('/api/system/dev-shutdown')
        .set('Host', '127.0.0.1:2606')
        .set('Origin', 'http://127.0.0.1:2606')
        .send({});
      return peer ? pending.set('x-test-remote-address', peer) : pending;
    };

    it('refuses an unauthenticated request with matching Origin and Host when auth is configured', async () => {
      const { app, dependencies } = createDevShutdownApp({
        tunnelAuthController: {
          classifyRequestScope: () => 'local',
          requireTunnelSession: vi.fn(),
        },
        uiAuthController: {
          requireAuth: vi.fn((_req, res) => res.status(401).json({ error: 'Unauthorized' })),
        },
      });

      await postDevShutdown(app).expect(401, { error: 'Unauthorized' });

      expect(dependencies.uiAuthController.requireAuth).toHaveBeenCalledTimes(1);
      expect(dependencies.gracefulShutdown).not.toHaveBeenCalled();
      expect(dependencies.process.kill).not.toHaveBeenCalled();
      expect(dependencies.process.exit).not.toHaveBeenCalled();
    });

    // `gracefulShutdown` runs inside the fire-and-forget kill sequence after the
    // response, behind real lsof/ps probes; the assertion waits on the effect
    // itself instead of guessing how long those probes take.
    const expectGracefulShutdownCalled = async (shutdown) => {
      await vi.waitFor(() => expect(shutdown).toHaveBeenCalledWith({ exitProcess: false }));
    };

    it('serves an authenticated request when the flag is set, without killing the test process', async () => {
      const { app, dependencies } = createDevShutdownApp({
        tunnelAuthController: {
          classifyRequestScope: () => 'local',
          requireTunnelSession: vi.fn(),
        },
        uiAuthController: {
          requireAuth: vi.fn((_req, _res, next) => next()),
        },
      });

      await postDevShutdown(app).expect(200, { ok: true });

      expect(dependencies.uiAuthController.requireAuth).toHaveBeenCalledTimes(1);
      await expectGracefulShutdownCalled(dependencies.gracefulShutdown);
    });

    it('requires tunnel auth for a tunneled dev-shutdown request', async () => {
      const { app, dependencies } = createDevShutdownApp({
        tunnelAuthController: {
          classifyRequestScope: () => 'tunnel',
          requireTunnelSession: vi.fn((_req, res) => res.status(401).json({ error: 'Tunnel auth required' })),
        },
        uiAuthController: {
          requireAuth: vi.fn((_req, _res, next) => next()),
        },
      });

      await postDevShutdown(app).expect(401, { error: 'Tunnel auth required' });

      expect(dependencies.tunnelAuthController.requireTunnelSession).toHaveBeenCalledTimes(1);
      expect(dependencies.uiAuthController.requireAuth).not.toHaveBeenCalled();
      expect(dependencies.gracefulShutdown).not.toHaveBeenCalled();
      expect(dependencies.process.kill).not.toHaveBeenCalled();
    });

    it('refuses a non-loopback peer the same way when no auth controller is wired at all', async () => {
      // The socket peer is no longer part of the admission decision: a remote
      // network caller gains nothing from the missing controller either.
      const { app, dependencies } = createDevShutdownApp();

      await postDevShutdown(app, '203.0.113.10').expect(403).then((problemResponse) => expectProblem(problemResponse, 403, 'FORBIDDEN', 'Shutdown requires authentication'));

      expect(dependencies.gracefulShutdown).not.toHaveBeenCalled();
      expect(dependencies.process.kill).not.toHaveBeenCalled();
      expect(dependencies.process.exit).not.toHaveBeenCalled();
    });

    it('refuses even a loopback peer when no auth controller is wired at all', async () => {
      // Defense in depth: shutdown never fails open. Production always wires the
      // auth controllers, so an absent controller means a wiring defect, and the
      // one-shot kill primitive must stay closed rather than guess.
      const { app, dependencies } = createDevShutdownApp();

      await postDevShutdown(app).expect(403).then((problemResponse) => expectProblem(problemResponse, 403, 'FORBIDDEN', 'Shutdown requires authentication'));

      expect(dependencies.gracefulShutdown).not.toHaveBeenCalled();
      expect(dependencies.process.kill).not.toHaveBeenCalled();
      expect(dependencies.process.exit).not.toHaveBeenCalled();
    });

    it('still admits a loopback peer when an auth controller exists but no password is set', async () => {
      const { app, dependencies } = createDevShutdownApp({
        tunnelAuthController: {
          classifyRequestScope: () => 'local',
          requireTunnelSession: vi.fn(),
        },
        uiAuthController: {
          requireAuth: vi.fn((_req, _res, next) => next()),
        },
      });

      await postDevShutdown(app).expect(200, { ok: true });

      await expectGracefulShutdownCalled(dependencies.gracefulShutdown);
    });

    it('still refuses every caller when the dev shutdown flag is unset', async () => {
      const { app, dependencies } = createDevShutdownApp();
      dependencies.process.env.OHPICHAMBER_DEV_SHUTDOWN = '';

      await postDevShutdown(app).expect(403).then((problemResponse) => expectProblem(problemResponse, 403, 'FORBIDDEN', 'Dev shutdown is disabled'));

      expect(dependencies.gracefulShutdown).not.toHaveBeenCalled();
    });
  });

});

describe('client auth routes', () => {
  const createDependencies = (options = {}) => {
    const clients = [];
    const requireAuth = vi.fn((_req, _res, next) => next());
    const requireSessionAuth = vi.fn((_req, _res, next) => next());
    const resolveAuthContext = vi.fn(options.resolveAuthContext || (async () => ({ type: 'session' })));
    return {
      express,
      tunnelAuthController: {
        classifyRequestScope: () => 'local',
        getTunnelSessionFromRequest: () => null,
        clearTunnelSessionCookie: () => { },
        requireTunnelSession: (_req, _res, next) => next(),
      },
      uiAuthController: {
        handleSessionStatus: (_req, res) => res.json({ authenticated: true }),
        handleSessionCreate: (_req, res) => res.json({ authenticated: true }),
        handlePasskeyStatus: (_req, res) => res.json({ enabled: false }),
        handlePasskeyAuthenticationOptions: (_req, res) => res.json({}),
        handlePasskeyAuthenticationVerify: (_req, res) => res.json({ authenticated: true }),
        requireAuth,
        requireSessionAuth,
        resolveAuthContext,
        handlePasskeyRegistrationOptions: (_req, res) => res.json({}),
        handlePasskeyRegistrationVerify: (_req, res) => res.json({}),
        handlePasskeyList: (_req, res) => res.json({ passkeys: [] }),
        handlePasskeyRevoke: (_req, res) => res.json({ revoked: true }),
        handleResetAuth: (_req, res) => res.json({ cleared: true }),
      },
      remoteClientAuthRuntime: {
        listClients: async () => clients,
        createClient: async ({ label, clientKind }) => {
          const client = {
            id: `client-${clients.length + 1}`,
            label: label || 'Remote client',
            createdAt: 'now',
            lastUsedAt: null,
            revokedAt: null,
            clientKind: clientKind || null,
          };
          clients.push(client);
          return { client, token: 'oc_client_secret' };
        },
        revokeClient: async (id) => {
          const client = clients.find((entry) => entry.id === id);
          if (!client) return { revoked: false };
          client.revokedAt = 'revoked';
          return { revoked: true, client };
        },
        purgeRevokedClients: async () => {
          const before = clients.length;
          for (let index = clients.length - 1; index >= 0; index -= 1) {
            if (clients[index].revokedAt) clients.splice(index, 1);
          }
          return { purged: before - clients.length };
        },
      },
      readSettingsFromDiskMigrated: async () => ({}),
      normalizeTunnelSessionTtlMs: () => 1000,
      testHooks: { clients, requireAuth, requireSessionAuth, resolveAuthContext },
    };
  };

  it('creates, lists, and revokes remote client tokens', async () => {
    const app = express();
    const dependencies = createDependencies();
    registerAuthAndAccessRoutes(app, dependencies);

    const created = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'Laptop' });
    expect(created.status).toBe(201);
    expect(created.body.token).toBe('oc_client_secret');
    expect(created.headers['cache-control']).toBe('no-store');

    const listed = await request(app).get('/api/client-auth/clients');
    expect(listed.status).toBe(200);
    expect(listed.body.clients).toHaveLength(1);
    expect(listed.body.clients[0]).not.toHaveProperty('token');

    const revoked = await request(app).delete('/api/client-auth/clients/client-1');
    expect(revoked.status).toBe(200);
    expect(revoked.body.revoked).toBe(true);

    const purged = await request(app).delete('/api/client-auth/clients');
    expect(purged.status).toBe(200);
    expect(purged.body.purged).toBe(1);

    const listedAfterPurge = await request(app).get('/api/client-auth/clients');
    expect(listedAfterPurge.body.clients).toHaveLength(0);
  });

  it('reports current connection candidates with server identity for paired devices', async () => {
    const app = express();
    const relayCandidate = {
      type: 'relay',
      relayUrl: 'wss://relay.example/ws',
      serverId: 'server-abc',
      hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
      priority: 30,
    };
    const dependencies = {
      ...createDependencies({ resolveAuthContext: async () => ({ type: 'client', clientId: 'client-1' }) }),
      getDirectCandidateUrls: () => ['http://192.168.1.20:3000', 'http://10.0.0.5:3000', 'not-a-url'],
      getRelayPairingCandidate: async () => relayCandidate,
      getServerId: async () => 'server-abc',
      getServerLabel: () => 'my-host',
    };
    registerAuthAndAccessRoutes(app, dependencies);

    const response = await request(app).get('/api/client-auth/connection/candidates');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.serverId).toBe('server-abc');
    expect(response.body.label).toBe('my-host');
    expect(response.body.candidates).toEqual([
      { type: 'lan', url: 'http://192.168.1.20:3000', priority: 10 },
      { type: 'lan', url: 'http://10.0.0.5:3000', priority: 10 },
      relayCandidate,
    ]);
  });

  it('keeps the relay away from a device paired for the home network only', async () => {
    const app = express();
    const dependencies = {
      ...createDependencies({ resolveAuthContext: async () => ({ type: 'client', clientId: 'client-1', client: { id: 'client-1', localOnly: true } }) }),
      getDirectCandidateUrls: () => ['http://192.168.1.20:3000'],
      getRelayPairingCandidate: async () => ({ type: 'relay', relayUrl: 'wss://relay.example/ws', serverId: 'server-abc', hostEncPubJwk: {}, priority: 30 }),
      getServerId: async () => 'server-abc',
    };
    registerAuthAndAccessRoutes(app, dependencies);

    const response = await request(app).get('/api/client-auth/connection/candidates');
    expect(response.status).toBe(200);
    expect(response.body.candidates).toEqual([{ type: 'lan', url: 'http://192.168.1.20:3000', priority: 10 }]);
  });

  it('judges the device by its own bearer token when a cookie session rides along', async () => {
    const app = express();
    const dependencies = createDependencies({ resolveAuthContext: async () => ({ type: 'session', token: 'cookie' }) });
    dependencies.remoteClientAuthRuntime.authenticateBearerToken = async (token) => (
      token === 'oc_client_home' ? { ok: true, client: { id: 'client-1', localOnly: true } } : null
    );
    dependencies.getDirectCandidateUrls = () => ['http://192.168.1.20:3000'];
    dependencies.getRelayPairingCandidate = async () => ({ type: 'relay', relayUrl: 'wss://relay.example/ws', serverId: 's', hostEncPubJwk: {}, priority: 30 });
    registerAuthAndAccessRoutes(app, dependencies);

    const home = await request(app).get('/api/client-auth/connection/candidates').set('Authorization', 'Bearer oc_client_home');
    expect(home.body.candidates.map((candidate) => candidate.type)).toEqual(['lan']);
    const owner = await request(app).get('/api/client-auth/connection/candidates');
    expect(owner.body.candidates.map((candidate) => candidate.type)).toEqual(['lan', 'relay']);
  });

  it('omits serverId and relay candidate when unavailable and survives failures', async () => {
    const app = express();
    const dependencies = {
      ...createDependencies(),
      getDirectCandidateUrls: () => {
        throw new Error('scan failed');
      },
      getRelayPairingCandidate: async () => {
        throw new Error('relay status failed');
      },
      getServerId: async () => null,
    };
    registerAuthAndAccessRoutes(app, dependencies);

    const response = await request(app).get('/api/client-auth/connection/candidates');
    expect(response.status).toBe(200);
    expect(response.body).not.toHaveProperty('serverId');
    expect(response.body.candidates).toEqual([]);
  });

  it('scopes non-desktop client credentials to list and revoke only themselves', async () => {
    const app = express();
    let authContext = { type: 'session' };
    const dependencies = createDependencies({
      resolveAuthContext: async () => authContext,
    });
    registerAuthAndAccessRoutes(app, dependencies);

    const current = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'OhPiChamber Desktop', clientKind: 'desktop-local' });
    const other = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'Other device' });

    // A regular (non-desktop-local) client token only sees and manages itself.
    authContext = { type: 'client', clientId: other.body.client.id, client: other.body.client };

    const listed = await request(app).get('/api/client-auth/clients');
    expect(listed.status).toBe(200);
    expect(listed.body.clients).toEqual([other.body.client]);

    const denied = await request(app).delete(`/api/client-auth/clients/${current.body.client.id}`);
    expectProblem(denied, 403, 'FORBIDDEN', 'Client tokens can only revoke themselves');

    const deniedPurge = await request(app).delete('/api/client-auth/clients');
    expect(deniedPurge.status).toBe(403);

    const revoked = await request(app).delete(`/api/client-auth/clients/${other.body.client.id}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.revoked).toBe(true);
    expect(revoked.body.client.id).toBe(other.body.client.id);
  });

  it('lets the local desktop client list and revoke every device', async () => {
    const app = express();
    let authContext = { type: 'session' };
    const dependencies = createDependencies({
      resolveAuthContext: async () => authContext,
    });
    registerAuthAndAccessRoutes(app, dependencies);

    const desktop = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'OhPiChamber Desktop', clientKind: 'desktop-local' });
    const other = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'Other device' });

    // The trusted desktop shell client manages all devices like a UI session.
    authContext = { type: 'client', clientId: desktop.body.client.id, client: desktop.body.client };

    const listed = await request(app).get('/api/client-auth/clients');
    expect(listed.status).toBe(200);
    const listedIds = listed.body.clients.map((client) => client.id).sort();
    expect(listedIds).toEqual([desktop.body.client.id, other.body.client.id].sort());

    const revoked = await request(app).delete(`/api/client-auth/clients/${other.body.client.id}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.revoked).toBe(true);
    expect(revoked.body.client.id).toBe(other.body.client.id);

    const purged = await request(app).delete('/api/client-auth/clients');
    expect(purged.status).toBe(200);
    expect(purged.body.purged).toBe(1);
  });

  it('allows only the local desktop client token to create remote client tokens', async () => {
    const app = express();
    let authContext = { type: 'session' };
    const dependencies = createDependencies({
      resolveAuthContext: async () => authContext,
    });
    registerAuthAndAccessRoutes(app, dependencies);

    const desktop = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'OhPiChamber Desktop', clientKind: 'desktop-local' });
    const remote = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'Phone' });

    authContext = { type: 'client', clientId: remote.body.client.id, client: remote.body.client };
    const denied = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'Another phone' });
    expect(denied.status).toBe(403);
    expectProblem(denied, 403, 'FORBIDDEN', 'Client tokens cannot create remote clients');

    authContext = { type: 'client', clientId: desktop.body.client.id, client: desktop.body.client };
    const created = await request(app)
      .post('/api/client-auth/clients')
      .send({ label: 'Mobile' });
    expect(created.status).toBe(201);
    expect(created.body.client.label).toBe('Mobile');
  });

  it('requires UI-session auth for passkey registration management routes', async () => {
    const app = express();
    const dependencies = createDependencies();
    registerAuthAndAccessRoutes(app, dependencies);

    await request(app).post('/auth/passkey/register/options').expect(200);
    await request(app).post('/auth/passkey/register/verify').expect(200);

    expect(dependencies.testHooks.requireSessionAuth).toHaveBeenCalledTimes(2);
    expect(dependencies.testHooks.requireAuth).not.toHaveBeenCalled();
  });

  it('treats private LAN hosts as local even when a tunnel is active', async () => {
    const app = express();
    const dependencies = createDependencies();
    const tunnelAuthController = createTunnelAuth();
    tunnelAuthController.setActiveTunnel({ tunnelId: 'tunnel-1', publicUrl: 'https://tunnel.example.com' });
    dependencies.tunnelAuthController = tunnelAuthController;
    dependencies.uiAuthController.handlePasskeyStatus = vi.fn((_req, res) => {
      res.json({ enabled: true, hasPasskeys: true, passkeyCount: 1, rpID: 'example.com' });
    });

    registerAuthAndAccessRoutes(app, dependencies);

    await request(app)
      .get('/auth/passkey/status')
      .set('Host', '192.168.1.5:57123')
      .expect(200, { enabled: true, hasPasskeys: true, passkeyCount: 1, rpID: 'example.com' });

    expect(dependencies.uiAuthController.handlePasskeyStatus).toHaveBeenCalledTimes(1);
  });

  it('labels a locked tunnel session without changing the login requirement', async () => {
    const app = express();
    const dependencies = createDependencies();
    const tunnelAuthController = createTunnelAuth();
    tunnelAuthController.setActiveTunnel({ tunnelId: 'tunnel-1', publicUrl: 'https://tunnel.example.com' });
    dependencies.tunnelAuthController = tunnelAuthController;
    registerAuthAndAccessRoutes(app, dependencies);

    await request(app).get('/auth/session').set('Host', 'tunnel.example.com').expect(401, {
      authenticated: false,
      locked: true,
      tunnelLocked: true,
      reason: 'tunnel_locked',
    });
    const passkeys = await request(app).get('/auth/passkey/status').set('Host', 'tunnel.example.com').expect(200);
    expect(passkeys.body).toMatchObject({ enabled: false, tunnelLocked: true, reason: 'tunnel_locked' });
  });

  it('does not trust a private Host header from a public socket peer', () => {
    const tunnelAuthController = createTunnelAuth();
    tunnelAuthController.setActiveTunnel({ tunnelId: 'tunnel-1', publicUrl: 'https://tunnel.example.com' });

    expect(tunnelAuthController.classifyRequestScope({
      headers: { host: '192.168.1.5:57123' },
      socket: { remoteAddress: '203.0.113.10' },
    })).toBe('unknown-public');
  });

  const signedIn = { resolveAuthContext: async () => ({ type: 'session' }) };

  it('reports null port and tunnel URL on /api/system/info when no getters are wired', async () => {
    const app = express();
    registerServerStatusRoutes(app, {
      process,
      serverStartedAt: '2026-01-01T00:00:00.000Z',
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok' }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      uiAuthController: signedIn,
    });

    const response = await request(app).get('/api/system/info');
    expect(response.status).toBe(200);
    expect(response.body.ohpichamberVersion).toBe('1.0.0');
    expect(response.body.runtime).toBe('test');
    expect(response.body.pid).toBeTypeOf('number');
    expect(response.body.startedAt).toBeTypeOf('string');
    expect(response.body.port).toBeNull();
    expect(response.body.tunnelUrl).toBeNull();
  });

  it('reports the instance port and tunnel URL on /api/system/info from the wired getters', async () => {
    const app = express();
    registerServerStatusRoutes(app, {
      process,
      serverStartedAt: '2026-01-01T00:00:00.000Z',
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok' }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      getServerPort: () => 9988,
      getTunnelUrl: () => 'https://worktree-a.example.trycloudflare.com',
      uiAuthController: signedIn,
    });

    const response = await request(app).get('/api/system/info');
    expect(response.status).toBe(200);
    expect(response.body.port).toBe(9988);
    expect(response.body.tunnelUrl).toBe('https://worktree-a.example.trycloudflare.com');
  });
  it('reports the OMP runtime version on /api/system/info from the wired getter', async () => {
    const app = express();
    registerServerStatusRoutes(app, {
      process,
      serverStartedAt: '2026-01-01T00:00:00.000Z',
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok' }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      getOmpVersion: () => '19.1.0',
      uiAuthController: signedIn,
    });

    const response = await request(app).get('/api/system/info');
    expect(response.status).toBe(200);
    expect(response.body.ompVersion).toBe('19.1.0');
  });

  it('falls back to the health snapshot agent-service state for the OMP version', async () => {
    const app = express();
    registerServerStatusRoutes(app, {
      process,
      serverStartedAt: '2026-01-01T00:00:00.000Z',
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok', agentService: { phase: 'ready', pid: 123, port: 4567, ompVersion: '19.1.0' } }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      uiAuthController: signedIn,
    });

    const response = await request(app).get('/api/system/info');
    expect(response.status).toBe(200);
    expect(response.body.ompVersion).toBe('19.1.0');
  });

  it('reports a null OMP version when no source has one', async () => {
    const app = express();
    registerServerStatusRoutes(app, {
      process,
      serverStartedAt: '2026-01-01T00:00:00.000Z',
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok', agentService: { phase: 'starting', pid: null, port: null, ompVersion: null } }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      uiAuthController: signedIn,
    });

    const response = await request(app).get('/api/system/info');
    expect(response.status).toBe(200);
    expect(response.body.ompVersion).toBeNull();
  });


  it('keeps the pid but not where the server is reachable on /api/system/info before login', async () => {
    const app = express();
    registerServerStatusRoutes(app, {
      process,
      serverStartedAt: '2026-01-01T00:00:00.000Z',
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ status: 'ok' }),
      ohpichamberVersion: '1.0.0',
      runtimeName: 'test',
      express,
      getServerPort: () => 9988,
      getTunnelUrl: () => 'https://worktree-a.example.trycloudflare.com',
      uiAuthController: { resolveAuthContext: async () => null },
    });

    const response = await request(app).get('/api/system/info');
    expect(response.status).toBe(200);
    // The CLI identifies its own server by pid before it has any credential.
    expect(response.body.pid).toBe(process.pid);
    expect(response.body).not.toHaveProperty('port');
    expect(response.body).not.toHaveProperty('tunnelUrl');
  });

  it('gates GET /api/system/free-port behind API auth in bootstrap wiring', async () => {
    const app = express();
    const uiAuth = createUiAuth({ password: 'secret' });
    disposers.push(() => uiAuth.dispose());
    createBootstrapRuntime({
      express,
      createUiAuth: () => uiAuth,
      registerServerStatusRoutes,
      registerCommonRequestMiddleware,
      registerAuthAndAccessRoutes,
      registerTtsRoutes: vi.fn(),
      registerNotificationRoutes: vi.fn(),
      registerOhPiChamberRoutes: vi.fn(),
    }).setupBaseRoutes(app, {
      process,
      ohpichamberVersion: '1.0.0',
      runtimeName: 'web',
      serverStartedAt: '2026-01-01T00:00:00.000Z',
      gracefulShutdown: vi.fn(async () => { }),
      getHealthSnapshot: () => ({ agentService: { phase: 'ready', pid: 123, port: 4567, ompVersion: '19.2.1' } }),
      uiPassword: 'secret',
      tunnelAuthController: createTunnelAuth(),
      readSettingsFromDiskMigrated: async () => ({}),
      normalizeTunnelSessionTtlMs: (value) => value,
      isRequestOriginAllowed: () => true,
      pluginNotificationEmitter: { emit: vi.fn() },
      canonicalAgentRoutes: {
        service: { request: async () => new Response('{}'), getState: () => ({ phase: 'ready', pid: 123, port: 4567, ompVersion: '19.2.1' }) },
        resolveWorkspaceScope: async () => null,
        resolveWorkspaceDirectory: async () => null,
        resolveSessionScope: async () => null,
        resolveHostSessionScope: async () => null,
        listProjects: async () => ({ projects: [] }),
        listWorkspaces: async () => ({ workspaces: [] }),
        resolveCredentialHandoff: async () => ({ ok: false }),
        queueRoutes: vi.fn(),
        sessionRoutes: vi.fn(),
        attachmentRoutes: vi.fn(),
      },
      sessionRuntime: {
        getSessionActivitySnapshot: () => ({}),
        getSessionStateSnapshot: () => ({}),
        getPendingBlockingRequestsSnapshot: () => ({}),
        getSessionState: () => null,
      },
    });

    await request(app).get('/api/system/free-port').expect(401);

    const server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    disposers.push(() => server.close());
    const origin = `http://127.0.0.1:${server.address().port}`;
    const login = await request(origin).post('/auth/session').send({ password: 'secret' }).expect(200);
    const cookie = login.headers['set-cookie'].map((entry) => entry.split(';', 1)[0]).join('; ');
    const authorized = await request(origin).get('/api/system/free-port').set('Cookie', cookie).expect(200);
    expect(authorized.body.port).toBeGreaterThan(0);
  });

  it('answers /health with Agent Service details only to a direct loopback caller and blocks proxied local diagnostics', async () => {
    const createApp = (remoteAddress) => {
      const app = express();
      if (remoteAddress) {
        app.use((req, _res, next) => {
          Object.defineProperty(req.socket, 'remoteAddress', { configurable: true, value: remoteAddress });
          next();
        });
      }
      registerServerStatusRoutes(app, {
        express,
        process,
        ohpichamberVersion: '1.2.3',
        runtimeName: 'web',
        serverStartedAt: '2026-01-01T00:00:00.000Z',
        getHealthSnapshot: () => ({
          agentService: { phase: 'ready', pid: 4242, port: 4321, ompVersion: '19.2.1' },
          desktopNotifyEnabled: true,
          planModeExperimentalEnabled: false,
          apiOnly: false,
        }),
        getServerId: async () => 'srv-1',
        gracefulShutdown: vi.fn(),
        tunnelAuthController: createTunnelAuth(),
        uiAuthController: { requireAuth: (_req, _res, next) => next() },
      });
      return app;
    };

    const direct = await request(createApp()).get('/health').expect(200);
    expect(direct.body).toMatchObject({
      status: 'ok',
      serverId: 'srv-1',
      agentService: { phase: 'ready', pid: 4242, port: 4321, ompVersion: '19.2.1' },
      desktopNotifyEnabled: true,
      planModeExperimentalEnabled: false,
      apiOnly: false,
    });

    const lan = await request(createApp('192.168.1.20')).get('/health').expect(200);
    const proxied = await request(createApp()).get('/health')
      .set('Host', 'chamber.example.com')
      .set('X-Real-IP', '203.0.113.7')
      .set('X-Forwarded-For', '203.0.113.7')
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-Host', 'chamber.example.com')
      .expect(200);
    const forwardedHeader = await request(createApp()).get('/health').set('Forwarded', 'for=203.0.113.7').expect(200);
    const relayed = await request(createApp()).get('/health').set('x-ohpichamber-relay-connection', 'conn-1').expect(200);
    for (const response of [lan, proxied, forwardedHeader, relayed]) {
      expect(response.body).toMatchObject({
        status: 'ok',
        ohpichamberVersion: '1.2.3',
        runtime: 'web',
        serverId: 'srv-1',
      });
      expect(response.body).not.toHaveProperty('agentService');
      expect(response.body).not.toHaveProperty('desktopNotifyEnabled');
      expect(response.body).not.toHaveProperty('planModeExperimentalEnabled');
      expect(response.body).not.toHaveProperty('apiOnly');
      expect(JSON.stringify(response.body)).not.toMatch(/4242|4321|19\.2\.1/);
    }

    await request(createApp()).get('/api/diagnostics/local-files').set('X-Forwarded-For', '127.0.0.1').expect(403);
    await request(createApp()).get('/api/diagnostics/local-files').set('Forwarded', 'for=127.0.0.1').expect(403);
    await request(createApp()).get('/api/diagnostics/local-files').set('X-Real-IP', '127.0.0.1').expect(403);
    await request(createApp()).get('/api/diagnostics/local-files').set('X-Forwarded-Host', 'chamber.example.com').expect(403);
  });
});
