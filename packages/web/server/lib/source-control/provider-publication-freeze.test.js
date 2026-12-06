import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { registerSourceControlRoutes } from './routes.js';
import { createSourceControlProviders } from './provider-registry.js';
import frozen from './provider-publication-freeze.json' with { type: 'json' };

/**
 * What the built-in publishes, frozen. Change-based review hosts extend the
 * descriptor contract with optional fields; a host that declares none of
 * them must publish byte for byte what it did before, so an older client
 * reads GitHub exactly as it always has. GitHub declares discussions, which
 * add `urls.discussion` and `features.discussions` beside the fields it
 * always had; older clients leave both unread. So are `features.reviewDrafts`
 * and `features.reviewDraftFileComments`.
 */
const BUILT_INS = ['github'];
const INSTANCES = { github: 'github.com' };

const appWith = () => {
  // The instance probe is the implementation's; the static half is the descriptor's.
  const loaders = Object.fromEntries(BUILT_INS.map((id) => [id, async () => ({
    createProvider: () => ({
      classifyFailure: () => 'provider-error',
      auth: {
        capabilities: vi.fn(async () => ({ authentication: true, authenticationMethods: { pat: { available: true } } })),
        listInstances: vi.fn(async () => []),
        listConnectedAccounts: vi.fn(async () => []),
      },
      resources: {},
    }),
  })]));
  const providers = createSourceControlProviders({ loaders });
  const app = express();
  app.use(express.json());
  registerSourceControlRoutes(app, {
    providers,
    bindingService: { validateReadContext: vi.fn(), validateMutationContext: vi.fn(), accountUnavailable: vi.fn(), accountConnected: vi.fn() },
    identityProvisioning: { backfillAccountIdentities: vi.fn(), ensureAccountIdentity: vi.fn(), repointAccountIdentities: vi.fn() },
    mutationExecutor: { read: vi.fn(), execute: vi.fn() },
  });
  return app;
};

describe('published built-in providers', () => {
  it('answers /providers for GitHub exactly as frozen', async () => {
    const response = await request(appWith()).get('/api/source-control/providers').expect(200);
    const builtIns = response.body.providers.filter((provider) => BUILT_INS.includes(provider.id));
    expect(builtIns).toEqual(frozen.providers);
  });

  it.each(BUILT_INS)('answers /capabilities for %s exactly as frozen', async (id) => {
    const response = await request(appWith()).get(`/api/source-control/${id}/capabilities`).query({ instance: INSTANCES[id] }).expect(200);
    expect(response.body).toEqual(frozen.capabilities[id]);
  });
});
