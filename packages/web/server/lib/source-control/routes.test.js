import { describe, expect, it, vi } from 'vitest';
import { registerSourceControlRoutes } from './routes.js';
import express from 'express';
import { once } from 'node:events';
import { createBindingService } from './binding-service.js';
import { configureWebAuxiliaryBinding, configureWebTransportBinding, createWebSourceControlAPI } from '../../../src/api/source-control';
import { createHttpsCredentialReference } from '../git/credential-resolver.js';
import { buildExtensionDescriptor } from './extension-descriptor.js';
import { createProviderDescriptors } from './provider-descriptors.js';
import { createSourceControlProviders } from './provider-registry.js';
import { githubDescriptor } from '../github/descriptor.js';

// A second provider the instance listing can merge and fail independently of
// GitHub: an extension-shaped host whose inventory the test owns outright.
const forgeContribution = {
  wire: 1,
  label: 'Forge',
  terminology: { changeRequest: 'pullRequest', ci: 'checks' },
  referencePrefix: { changeRequest: '#', issue: '#' },
  repositoryPath: 'owner/name',
  instances: {
    defaultInstances: [],
    custom: true,
    allowLoopbackHttp: true,
    allowPort: true,
    placeholder: 'https://forge.example.com',
  },
  capabilities: {
    projects: true, issues: true, changeRequests: true, draftChangeRequests: false,
    merge: { methods: ['merge'] }, ci: false, comments: true, commentEdit: false, reviews: false,
    state: true, labels: false, reviewers: false, changeRequestPatch: false, liveSummaries: true,
  },
  token: { header: 'authorization', scheme: 'token', scopes: ['repo'] },
  transport: { httpsUsername: { kind: 'login' }, appendDotGitToHttpsClone: false },
  limits: { commentMaxLength: 65_536, reviewerId: 'numeric', labelsMax: 20, reviewersMax: 10 },
  trackedItems: { batchLimit: 25 },
  presentation: {
    abbreviation: 'PR',
    promptNoun: 'pull request',
    sharedNumberSpace: true,
    iconPath: 'M2 6h15v5.5z',
    urls: { changeRequest: ['/{owner}/{repo}/pulls/{number}'], issue: ['/{owner}/{repo}/issues/{number}'] },
    features: { authorCanReview: true, issueCloseReason: false },
    changeRequestTemplates: [],
  },
};
const forgeProviders = ({ instances = [], failing = false } = {}) => {
  const descriptor = buildExtensionDescriptor({ guestId: 'forge', contribution: forgeContribution, guest: { name: 'Forge', version: '1.0.0' } });
  const descriptors = createProviderDescriptors([githubDescriptor]);
  descriptors.attachExtension(descriptor);
  return createSourceControlProviders({
    descriptors,
    loaders: {
      github: async () => ({ createProvider: () => ({
        classifyFailure: () => 'provider-error',
        auth: { listInstances: async () => [], listConnectedAccounts: async () => [] },
        resources: {},
      }) }),
      [descriptor.id]: async () => ({ createProvider: () => ({
        classifyFailure: () => 'provider-error',
        auth: {
          listInstances: failing ? async () => { throw new Error('store unreadable'); } : async () => instances,
          listConnectedAccounts: async () => [],
        },
        resources: {},
      }) }),
    },
  });
};

it('configures managed HTTPS through the web Git adapter, HTTP route and binding service without leaking secrets', async () => {
  const endpoint = { rawUrl: 'https://github.com/team/repo.git', displayUrl: 'https://github.com/team/repo.git', fingerprint: 'fingerprint' };
  const auxiliaryEndpoint = { displayUrl: 'https://modules.example/module.git', fingerprint: 'auxiliary-fingerprint' };
  const repository = { supported: true, repositoryId: 'repo_one', configRevision: 'config_one', bare: false,
    remotes: [{ name: 'origin', fetch: endpoint, push: endpoint }], transportRevision: 'private-transport',
  };
  let record = { revision: 0, binding: null };
  const account = { provider: 'github', instance: 'github.com', accountId: 'credential-one' };
  const resolvedAccount = {
    accountId: account.accountId, credentialId: account.accountId, credentialRevision: 2,
    providerUserId: 'github.com#42', status: 'valid', secret: 'runtime-secret',
    source: 'oauth', user: { id: 42, login: 'safe-user' },
  };
  const service = createBindingService({
    resolveRepository: async () => repository,
    resolveTransportRepository: async () => repository,
    readTransportAccount: async () => resolvedAccount,
    resolveCheckoutAuxiliary: async ({ kind, path }) => ({ kind, path, endpoint: auxiliaryEndpoint }),
    store: {
      read: async () => record,
      compareAndSwap: async (repositoryId, revision, binding) => {
        if (record.revision !== revision) throw Object.assign(new Error('conflict'), { code: 'SOURCE_CONTROL_BINDING_CONFLICT' });
        record = { revision: revision + 1, binding: { ...binding, repositoryId, revision: revision + 1 } };
        return record;
      },
    },
  });
  const app = express();
  app.use(express.json());
  registerSourceControlRoutes(app, { bindingService: service });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const bodyLog = [];
  const responseLog = [];
  const transportFetch = async (route, options) => {
    bodyLog.push(options.body);
    const { query, ...init } = options;
    const suffix = query?.toString() ? `?${query}` : '';
    const response = await fetch(`http://127.0.0.1:${address.port}${route}${suffix}`, init);
    if (route === '/api/source-control/binding') expect(response.headers.get('cache-control')).toBe('no-store');
    responseLog.push(await response.clone().text());
    return response;
  };
  try {
    const intent = { directory: '/private/host/repo', expectedRepositoryId: 'repo_one', expectedRevision: 0,
      expectedConfigRevision: 'config_one', expectedFetchFingerprint: 'fingerprint', expectedPushFingerprint: 'fingerprint',
      remote: 'origin', transport: 'https', credentialAccount: account,
    };
    const result = await configureWebTransportBinding(intent, transportFetch);
    expect(result.status).toBe('configured');
    expect(result.binding.binding.remotes[0].credentialId).toBe(createHttpsCredentialReference({
      provider: account.provider, instance: account.instance, credentialId: account.accountId,
      credentialRevision: resolvedAccount.credentialRevision, providerUserId: resolvedAccount.providerUserId,
    }));
    expect(result.binding.binding.remotes[0].presentation).toMatchObject({
      status: 'available', source: 'oauth', username: 'safe-user', providerUserId: 'github.com#42',
    });
    expect(result.binding.binding.providers).toEqual([]);
    const read = await createWebSourceControlAPI({ fetch: transportFetch }).repositoryBinding('/private/host/repo');
    expect(read.binding?.remotes[0].presentation).toEqual({
      status: 'available', transport: 'https', provider: 'github', instance: 'github.com',
      source: 'oauth', username: 'safe-user', providerUserId: 'github.com#42',
    });
    expect(JSON.stringify(read.binding?.remotes[0].presentation)).not.toMatch(/credential-one|runtime-secret/);
    const auxiliary = await configureWebAuxiliaryBinding({
      operation: 'configure', directory: '/private/host/repo', expectedRepositoryId: 'repo_one', expectedRevision: 1,
      expectedConfigRevision: 'config_one', parentRemote: 'origin', expectedParentFingerprint: 'fingerprint',
      kind: 'submodule', path: 'vendor/module', expectedEndpointFingerprint: 'auxiliary-fingerprint', transport: 'anonymous',
    }, transportFetch);
    expect(auxiliary.binding.binding?.auxiliary).toEqual([{
      kind: 'submodule', endpoint: { displayUrl: auxiliaryEndpoint.displayUrl, fingerprint: auxiliaryEndpoint.fingerprint },
      mode: 'anonymous', readiness: 'ready',
    }]);
    await expect(configureWebTransportBinding(intent, transportFetch)).rejects.toMatchObject({ code: 'SOURCE_CONTROL_BINDING_STALE' });
    const { credentialAccount: _account, ...base } = intent;
    await expect(configureWebTransportBinding({ ...base, expectedRevision: 1, transport: 'system', unverifiedConfirmed: false }, transportFetch))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_BINDING' });
    await expect(configureWebTransportBinding({ ...intent, expectedRevision: 2, credentialAccount: { ...account, provider: 'github', instance: 'ghe.example.com' } }, transportFetch))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_BINDING' });
    expect(record.revision).toBe(2);
    expect(bodyLog.join('')).not.toMatch(/runtime-secret|credentialId|rawUrl/);
    expect(responseLog.join('')).not.toMatch(/runtime-secret|\/private\/host|rawUrl|private-transport/);
    expect(bodyLog).toHaveLength(6);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

describe('source-control provider registry', () => {
  it.each([
    ['SOURCE_CONTROL_BINDING_STALE', 409],
    ['SOURCE_CONTROL_BINDING_REPOSITORY_MISMATCH', 409],
    ['SOURCE_CONTROL_BINDING_CONFLICT', 409],
    ['INVALID_SOURCE_CONTROL_BINDING', 400],
    ['SOURCE_CONTROL_LOCK_BUSY', 503],
    ['SOURCE_CONTROL_LOCK_FAILED', 500],
  ])('routes narrow provider mutations and preserves %s failures', async (code, httpStatus) => {
    const handlers = new Map();
    const app = { get: vi.fn(), put: vi.fn(), delete: vi.fn(), use: vi.fn(), post: vi.fn((route, handler) => handlers.set(route, handler)) };
    const current = { revision: 2, binding: null };
    const mutateProvider = vi.fn().mockResolvedValueOnce(current).mockRejectedValueOnce(Object.assign(new Error('Reload and repair'), { code, current, status: httpStatus }));
    registerSourceControlRoutes(app, { bindingService: { mutateProvider } });
    const input = { directory: '/repo', expectedRepositoryId: 'repo_one', expectedRevision: 1, operation: 'remove', target: {
      provider: 'github', instance: 'github.com', accountId: 'github#1', primaryRemote: 'origin',
    } };
    const json = vi.fn();
    const status = vi.fn(() => ({ json, type: vi.fn(() => ({ json })) }));
    const handler = handlers.get('/api/source-control/binding/provider');
    await handler({ body: input }, { json, status, header: vi.fn(), type: vi.fn(() => ({ json })) });
    expect(json).toHaveBeenLastCalledWith(current);
    await handler({ body: input }, { json, status, header: vi.fn(), type: vi.fn(() => ({ json })) });
    expect(mutateProvider).toHaveBeenCalledTimes(2);
    expect(mutateProvider).toHaveBeenLastCalledWith(input);
    expect(status).toHaveBeenCalledWith(httpStatus);
    expect(json).toHaveBeenLastCalledWith(expect.objectContaining({ details: expect.objectContaining({ reason: code }) }));
  });
  it('registers GitHub canonical routes and their aliases', () => {
    const paths = [];
    const app = {
      get: vi.fn((path) => paths.push(path)),
      post: vi.fn((path) => paths.push(path)),
      put: vi.fn((path) => paths.push(path)),
      delete: vi.fn((path) => paths.push(path)),
      use: vi.fn(),
    };
    registerSourceControlRoutes(app);
    expect(paths).toContain('/api/source-control/github/capabilities');
    expect(paths).toContainEqual(['/api/github/auth/status', '/api/source-control/github/auth/status']);
    expect(paths).toContainEqual(['/api/github/auth/token', '/api/source-control/github/auth/token']);
    expect(paths).toContainEqual(['/api/github/auth/accounts', '/api/source-control/github/auth/accounts']);
    expect(paths).toContain('/api/source-control/instances');
    expect(paths).toContain('/api/source-control/repository-context');
    expect(paths).toContain('/api/source-control/binding');
    expect(paths).toContain('/api/source-control/binding/transport/remove');
    expect(paths).toContain('/api/source-control/binding/reset');
  });

  it('routes only explicit transport removal and confirmed binding reset intents', async () => {
    const handlers = new Map();
    const removeTransportBinding = vi.fn(async () => ({ revision: 3, binding: { remotes: [] } }));
    const resetRepositoryBinding = vi.fn(async () => ({ revision: 4, binding: null }));
    const app = { get: vi.fn(), put: vi.fn(), delete: vi.fn(), use: vi.fn(), post: vi.fn((route, handler) => handlers.set(route, handler)) };
    registerSourceControlRoutes(app, { bindingService: { removeTransportBinding, resetRepositoryBinding } });
    const removal = { directory: '/repo', expectedRepositoryId: 'repo_one', expectedRevision: 2,
      expectedConfigRevision: 'config_one', expectedFetchFingerprint: 'fetch', expectedPushFingerprint: 'push', remote: 'origin',
    };
    const reset = { directory: '/repo', expectedRepositoryId: 'repo_one', expectedRevision: 3,
      expectedConfigRevision: 'config_one', confirmed: true,
    };
    const json = vi.fn();
    await handlers.get('/api/source-control/binding/transport/remove')({ body: removal }, { json });
    await handlers.get('/api/source-control/binding/reset')({ body: reset }, { json });
    expect(removeTransportBinding).toHaveBeenCalledExactlyOnceWith(removal);
    expect(resetRepositoryBinding).toHaveBeenCalledExactlyOnceWith(reset);
    expect(json).toHaveBeenCalledTimes(2);
  });

  it.each([
    '/api/source-control/binding/transport',
    '/api/source-control/binding/transport/remove',
    '/api/source-control/binding/reset',
  ])('reports %s as partial when the committed binding cannot reach .git/config', async (route) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handlers = new Map();
    const committed = vi.fn(async () => ({ revision: 3, binding: { remotes: [] } }));
    const app = { get: vi.fn(), put: vi.fn(), delete: vi.fn(), use: vi.fn(), post: vi.fn((path, handler) => handlers.set(path, handler)) };
    registerSourceControlRoutes(app, {
      bindingService: { configureTransportBinding: committed, removeTransportBinding: committed, resetRepositoryBinding: committed },
      onRepositoryTransportChanged: async () => { throw new Error('config locked'); },
    });
    const json = vi.fn();
    const status = vi.fn(() => ({ json, type: vi.fn(() => ({ json })) }));

    await handlers.get(route)({ body: { directory: '/repo' } }, { json, status, header: vi.fn(), type: vi.fn(() => ({ json })) });

    expect(committed).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      detail: 'The repository binding was saved, but its Git configuration could not be updated. Git in a terminal still uses the previous credentials; retry to apply it.',
      details: { reason: 'SOURCE_CONTROL_TRANSPORT_CONFIG_PARTIAL', committed: true },
    }));
  });

  it('lists defaults and configured self-managed instances without duplicates', async () => {
    const previousConfigDir = process.env.GH_CONFIG_DIR;
    process.env.GH_CONFIG_DIR = '/oc-no-gh-cli-config';
    // The instance list also enumerates trusted enterprise hosts from the
    // machine's gh config, so the answer must not depend on ~/.config/gh.
    try {
    const handlers = new Map();
    const app = {
      get: vi.fn((route, handler) => {
        if (Object.prototype.toString.call(route) === '[object String]') handlers.set(route, handler);
      }),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      use: vi.fn(),
    };
    registerSourceControlRoutes(app, {
      providers: forgeProviders({ instances: ['https://forge.example.com', 'https://forge.example.com'] }),
    });
    const json = vi.fn();

    await handlers.get('/api/source-control/instances')({}, { json });

    expect(json).toHaveBeenCalledWith({ instances: [
      { provider: 'github', instance: 'github.com' },
      { provider: 'ext-forge', instance: 'https://forge.example.com' },
    ] });
    } finally {
      if (previousConfigDir === undefined) delete process.env.GH_CONFIG_DIR;
      else process.env.GH_CONFIG_DIR = previousConfigDir;
    }
  });

  it('lists the other providers\' instances when one provider cannot list its own', async () => {
    const previousConfigDir = process.env.GH_CONFIG_DIR;
    process.env.GH_CONFIG_DIR = '/oc-no-gh-cli-config';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const handlers = new Map();
      const app = {
        get: vi.fn((route, handler) => {
          if (Object.prototype.toString.call(route) === '[object String]') handlers.set(route, handler);
        }),
        post: vi.fn(), put: vi.fn(), delete: vi.fn(), use: vi.fn(),
      };
      registerSourceControlRoutes(app, { providers: forgeProviders({ failing: true }) });
      const json = vi.fn();

      await handlers.get('/api/source-control/instances')({}, { json });

      expect(json).toHaveBeenCalledWith({
        instances: [{ provider: 'github', instance: 'github.com' }],
        unavailableProviders: ['ext-forge'],
      });
    } finally {
      warn.mockRestore();
      if (previousConfigDir === undefined) delete process.env.GH_CONFIG_DIR;
      else process.env.GH_CONFIG_DIR = previousConfigDir;
    }
  });

  it('does not expose generic whole-binding replacement or deletion routes', () => {
    const app = {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      use: vi.fn(),
    };
    registerSourceControlRoutes(app, {
      bindingService: {},
    });
    expect(app.put).not.toHaveBeenCalledWith('/api/source-control/binding', expect.anything());
    expect(app.delete).not.toHaveBeenCalledWith('/api/source-control/binding', expect.anything());
  });

  it('reconciles bindings before an exact provider account is removed', async () => {
    const handlers = new Map();
    const account = { id: 'https://forge.example.com#9', token: 'secret', user: { id: 9, login: 'user' }, source: 'pat', status: 'valid' };
    const accountUnavailable = vi.fn(async () => []);
    const app = {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn((route, handler) => {
        if (Object.prototype.toString.call(route) === '[object String]') handlers.set(route, handler);
      }),
      use: vi.fn(),
    };
    // The provider's own removal emits `removed` before it deletes the
    // credential; the route's listener reconciles bindings inside that event.
    const removeAccount = vi.fn(async () => true);
    const descriptor = buildExtensionDescriptor({ guestId: 'forge', contribution: forgeContribution, guest: { name: 'Forge', version: '1.0.0' } });
    const descriptors = createProviderDescriptors([githubDescriptor]);
    descriptors.attachExtension(descriptor);
    let events;
    const providers = createSourceControlProviders({
      descriptors,
      loaders: {
        github: async () => ({ createProvider: () => ({
          classifyFailure: () => 'provider-error',
          auth: { listInstances: async () => [], listConnectedAccounts: async () => [] },
          resources: {},
        }) }),
        [descriptor.id]: async () => ({ createProvider: ({ events: emitted }) => {
          events = emitted;
          return {
            classifyFailure: () => 'provider-error',
            auth: {
              listInstances: async () => [],
              listConnectedAccounts: async () => [],
              remove: async ({ instance, accountId }) => {
                await emitted.removed({ provider: descriptor.id, instance, accountId });
                return { removed: await removeAccount(instance, accountId) };
              },
            },
            resources: {},
          };
        } }),
      },
    });
    registerSourceControlRoutes(app, {
      providers,
      bindingService: { accountUnavailable },
    });
    const json = vi.fn();

    await handlers.get(`/api/source-control/${descriptor.id}/auth`)({ query: { instance: 'https://forge.example.com', accountId: account.id } }, { json });

    expect(accountUnavailable).toHaveBeenCalledWith({ provider: descriptor.id, instance: 'https://forge.example.com', accountId: account.id });
    expect(removeAccount).toHaveBeenCalledWith('https://forge.example.com', account.id);
    expect(accountUnavailable.mock.invocationCallOrder[0]).toBeLessThan(removeAccount.mock.invocationCallOrder[0]);
    expect(events).toBeDefined();
  });

  it('returns binding authority plus provider-neutral source resolution', async () => {
    const bindingService = { validateReadContext: vi.fn(), validateMutationContext: vi.fn(), accountUnavailable: vi.fn() };
    const app = { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), use: vi.fn() };

    const registered = registerSourceControlRoutes(app, {
      bindingService,
    });

    expect(registered).toMatchObject(bindingService);
    expect(registered.resolveChangeRequestSource).toBeInstanceOf(Function);
    await expect(registered.resolveChangeRequestSource({ context: { provider: 'unknown' } }))
      .rejects.toMatchObject({ code: 'INVALID_SOURCE_CONTROL_READ_CONTEXT', status: 400 });
  });

  it('accepts injected mutation executors without constructing or touching a store', () => {
    const mutationExecutor = { execute: vi.fn() };
    const bindingService = { validateReadContext: vi.fn(), validateMutationContext: vi.fn(), accountUnavailable: vi.fn() };
    const dependencies = {
      bindingService,
      mutationExecutor,
      get mutationStore() { throw new Error('mutation store must not be read'); },
    };
    const app = { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), use: vi.fn() };

    expect(() => registerSourceControlRoutes(app, dependencies)).not.toThrow();
  });

  it('builds the shared executor around an injected mutation store', () => {
    const mutationStore = { claim: vi.fn(), complete: vi.fn(), read: vi.fn(), withExecutionLock: vi.fn() };
    const bindingService = { validateReadContext: vi.fn(), validateMutationContext: vi.fn(), accountUnavailable: vi.fn() };
    const app = { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(), use: vi.fn() };

    expect(() => registerSourceControlRoutes(app, {
      configRoot: '/unused', bindingService, mutationStore,
    })).not.toThrow();
  });
});
