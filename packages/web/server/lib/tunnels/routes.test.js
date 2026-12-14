import { describe, expect, it } from 'bun:test';
import { createTunnelRoutesRuntime } from './routes.js';
import { TunnelServiceError, normalizeOptionalPath, normalizeTunnelProvider } from './types.js';

describe('public tunnel password optionality', () => {
  const createRuntime = (hasUiPassword) => {
    let starts = 0;
    const runtime = createTunnelRoutesRuntime({
      hasUiPassword,
      crypto: { randomUUID: () => 'tunnel-1' },
      TunnelServiceError,
      readSettingsFromDiskMigrated: async () => ({}),
      readManagedRemoteTunnelConfigFromDisk: async () => ({ tunnels: [] }),
      normalizeTunnelProvider,
      normalizeTunnelMode: () => 'quick',
      normalizeOptionalPath,
      normalizeManagedRemoteTunnelHostname: () => undefined,
      normalizeTunnelBootstrapTtlMs: () => 60_000,
      normalizeTunnelSessionTtlMs: () => 60_000,
      isSupportedTunnelMode: () => true,
      resolveManagedRemoteTunnelToken: async () => '',
      getRuntimeManagedRemoteTunnelHostname: () => undefined,
      getRuntimeManagedRemoteTunnelToken: () => '',
      setActiveTunnelController: () => {},
      getActivePort: () => 3000,
      tunnelProviderRegistry: { get: () => ({ capabilities: { modes: [{ key: 'quick' }] } }) },
      tunnelAuthController: {
        getActiveTunnelId: () => null,
        getActiveTunnelMode: () => null,
        setActiveTunnel: () => {},
        clearActiveTunnel: () => {},
        issueBootstrapToken: () => ({ token: 'boot-token', expiresAt: 60_000 }),
        listTunnelSessions: () => [],
        getTtlConfig: () => ({ bootstrapTtlMs: 60_000, sessionTtlMs: 60_000 }),
      },
      tunnelService: {
        start: async () => {
          starts += 1;
          return { provider: 'cloudflare', publicUrl: 'https://example.com', activeMode: 'quick' };
        },
        resolveActiveProvider: () => null,
        getPublicUrl: () => null,
      },
      TUNNEL_PROVIDER_CLOUDFLARE: 'cloudflare',
      TUNNEL_MODE_MANAGED_REMOTE: 'managed-remote',
    });
    return { runtime, getStarts: () => starts };
  };

  it('allows starting a tunnel without a UI password', async () => {
    const { runtime, getStarts } = createRuntime(false);
    const result = await runtime.startTunnelWithNormalizedRequest({ provider: 'cloudflare', mode: 'quick' });
    expect(result.publicUrl).toBe('https://example.com');
    expect(getStarts()).toBe(1);
  });

  it('allows the HTTP start route without a UI password', async () => {
    const { runtime, getStarts } = createRuntime(false);
    const routes = new Map();
    const app = {
      get: (path, handler) => routes.set(`GET ${path}`, handler),
      post: (path, handler) => routes.set(`POST ${path}`, handler),
      put: (path, handler) => routes.set(`PUT ${path}`, handler),
    };
    runtime.registerRoutes(app);
    let status = 200;
    let body;
    const response = {
      status(code) { status = code; return this; },
      header() { return this; },
      type() { return this; },
      json(payload) { body = payload; return this; },
    };
    await routes.get('POST /api/ohpichamber/tunnel/start')({ body: {} }, response);
    expect(status).toBe(200);
    expect(body?.url).toBe('https://example.com');
    expect(getStarts()).toBe(1);
  });

  it('allows a password-protected runtime to start a tunnel', async () => {
    const { runtime, getStarts } = createRuntime(true);
    const result = await runtime.startTunnelWithNormalizedRequest({ provider: 'cloudflare', mode: 'quick' });
    expect(result.publicUrl).toBe('https://example.com');
    expect(getStarts()).toBe(1);
  });
});

describe('tunnel doctor required fields', () => {
  it('retains truthiness checks for inherited dictionary members', async () => {
    const routes = new Map();
    const provider = {
      capabilities: {
        provider: 'cloudflare',
        modes: [{ key: 'quick', requires: ['constructor', 'toString', 'hostname', 'token', 'configPath'] }],
      },
    };
    const runtime = createTunnelRoutesRuntime({
      URL,
      TunnelServiceError,
      TUNNEL_PROVIDER_CLOUDFLARE: 'cloudflare',
      tunnelProviderRegistry: { get: () => provider },
      tunnelService: { checkAvailability: async () => ({ available: true }) },
      readSettingsFromDiskMigrated: async () => ({}),
      readManagedRemoteTunnelConfigFromDisk: async () => ({ tunnels: [] }),
      normalizeTunnelProvider,
      normalizeOptionalPath,
      normalizeManagedRemoteTunnelHostname: () => undefined,
      resolveManagedRemoteTunnelToken: async () => '',
      getRuntimeManagedRemoteTunnelHostname: () => undefined,
      getRuntimeManagedRemoteTunnelToken: () => '',
    });
    runtime.registerRoutes({
      get: (path, handler) => routes.set(`GET ${path}`, handler),
      post: (path, handler) => routes.set(`POST ${path}`, handler),
      put: (path, handler) => routes.set(`PUT ${path}`, handler),
    });
    let result;
    await routes.get('GET /api/ohpichamber/tunnel/doctor')(
      { query: { provider: 'cloudflare' }, body: {} },
      { json: (body) => { result = body; } },
    );
    const checks = result.modes[0].checks;
    expect(checks.find((check) => check.id === 'requirement_constructor').status).toBe('pass');
    expect(checks.find((check) => check.id === 'requirement_toString').status).toBe('pass');
    expect(checks.find((check) => check.id === 'requirement_hostname').status).toBe('fail');
    expect(checks.find((check) => check.id === 'requirement_token').status).toBe('fail');
    expect(checks.find((check) => check.id === 'requirement_configPath').status).toBe('fail');
  });
});

describe('tunnel status managed token presence', () => {
  const statusResponse = async ({ token, settings = {}, readSettingsError } = {}) => {
    const routes = new Map();
    const runtime = createTunnelRoutesRuntime({
      readSettingsFromDiskMigrated: async () => {
        if (readSettingsError) throw readSettingsError;
        return settings;
      },
      readManagedRemoteTunnelConfigFromDisk: async () => ({ tunnels: [] }),
      normalizeTunnelMode: () => 'quick',
      normalizeManagedRemoteTunnelHostname: () => null,
      normalizeTunnelBootstrapTtlMs: () => 60_000,
      normalizeTunnelSessionTtlMs: () => 60_000,
      normalizeTunnelProvider,
      getRuntimeManagedRemoteTunnelToken: () => token,
      getActivePort: () => 3000,
      tunnelAuthController: {
        listTunnelSessions: () => [],
        getActiveTunnelMode: () => null,
      },
      tunnelService: {
        resolveActiveProvider: () => null,
        getPublicUrl: () => null,
      },
    });
    runtime.registerRoutes({
      get: (path, handler) => routes.set(`GET ${path}`, handler),
      post: (path, handler) => routes.set(`POST ${path}`, handler),
      put: (path, handler) => routes.set(`PUT ${path}`, handler),
    });
    let status = 200;
    let body;
    await routes.get('GET /api/ohpichamber/tunnel/status')({}, {
      status(code) { status = code; return this; },
      header() { return this; },
      type() { return this; },
      json(payload) { body = payload; return this; },
    });
    return { status, body };
  };

  it.each([undefined, null, ''])('accepts an empty runtime token (%s)', async (token) => {
    const { status, body } = await statusResponse({ token });
    expect(status).toBe(200);
    expect(body).toMatchObject({ active: false, hasManagedRemoteTunnelToken: false });
  });

  it('reports a configured runtime token without returning it', async () => {
    const { status, body } = await statusResponse({ token: 'configured-runtime-token' });
    expect(status).toBe(200);
    expect(body.hasManagedRemoteTunnelToken).toBe(true);
    expect(JSON.stringify(body)).not.toContain('configured-runtime-token');
  });

  it('reports a stored token when the runtime has no token', async () => {
    const { status, body } = await statusResponse({ settings: { managedRemoteTunnelToken: 'stored-token' } });
    expect(status).toBe(200);
    expect(body.hasManagedRemoteTunnelToken).toBe(true);
    expect(JSON.stringify(body)).not.toContain('stored-token');
  });

  it('does not turn a settings read failure into an empty status', async () => {
    const { status, body } = await statusResponse({ readSettingsError: new Error('unreadable settings') });
    expect(status).toBe(500);
    expect(body).toEqual({
      type: 'urn:ohpichamber:problem:OPERATION_FAILED',
      title: 'Host operation failed',
      status: 500,
      detail: 'Failed to get tunnel status',
      code: 'OPERATION_FAILED',
      retryable: true,
    });
  });
});
