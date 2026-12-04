import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import * as providers from './providers/index.js';
import { registerQuotaRoutes } from './routes.js';

const selection = { workspaceId: 'workspace_1', agentDirectoryId: 'agent_1', providerId: 'deepseek', credentialRef: 'credential_1' };
const createApp = (overrides = {}) => {
  const app = express();
  registerQuotaRoutes(app, {
    getQuotaProviders: async () => providers,
    resolveQuotaSelection: async () => selection,
    listQuotaSelections: async () => [{ providerId: 'deepseek' }],
    resolveCredential: async () => { throw new Error('Selected credential unavailable'); },
    ...overrides,
  });
  return app;
};
describe('selected quota routes', () => {
  it('lists only public workspace catalog selections', async () => {
    const response = await request(createApp()).get('/api/quota/providers');
    expect(response.body).toEqual({ providers: ['deepseek'], nativeToLogical: {} });
  });
  it('returns a normal unconfigured result when no provider credential is selected', async () => {
    const response = await request(createApp({
      resolveQuotaSelection: async () => {
        throw Object.assign(new Error('no stored credential'), { code: 'CREDENTIAL_UNAVAILABLE', status: 422 });
      },
    })).get('/api/quota/claude');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ providerId: 'claude', providerName: 'Claude', ok: false, configured: false, usage: null });
    expect(response.body.error).toBeUndefined();
  });
  it('wires the unconfigured result through the production quota module', async () => {
    const resolveUnavailable = async () => {
      throw Object.assign(new Error('no stored credential'), { code: 'CREDENTIAL_UNAVAILABLE', status: 422 });
    };
    const productionApp = createApp({
      getQuotaProviders: () => import('./index.js'),
      resolveQuotaSelection: resolveUnavailable,
    });
    const configured = await request(productionApp).get('/api/quota/claude');
    expect(configured.status).toBe(200);
    expect(configured.body).toMatchObject({ providerId: 'claude', providerName: 'Claude', ok: false, configured: false, usage: null });
    expect(configured.body.error).toBeUndefined();
    expect((await request(productionApp).get('/api/quota/not-a-quota-provider')).status).toBe(503);
  });
  it('does not turn an unsupported provider into an unconfigured success', async () => {
    const response = await request(createApp({
      resolveQuotaSelection: async () => {
        throw Object.assign(new Error('no stored credential'), { code: 'CREDENTIAL_UNAVAILABLE', status: 422 });
      },
    })).get('/api/quota/not-a-quota-provider');
    expect(response.status).toBe(503);
  });
  it('keeps a configured provider failure visible', async () => {
    const response = await request(createApp()).get('/api/quota/deepseek');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ providerId: 'deepseek', ok: false, configured: true, error: 'Selected credential unavailable' });
  });
  it('returns no private error content when scope resolution fails', async () => {
    const response = await request(createApp({ resolveQuotaSelection: async () => { throw new Error('private-secret'); } })).get('/api/quota/deepseek');
    expect(response.status).toBe(503);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body).toMatchObject({
      type: 'urn:ohpichamber:problem:SERVICE_UNAVAILABLE',
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
      detail: 'Selected quota credential unavailable',
    });
    expect(JSON.stringify(response.body)).not.toContain('private-secret');
  });
  it('requires selected scope callbacks at construction', () => {
    expect(() => registerQuotaRoutes(express(), {})).toThrow('selected workspace');
  });
  it('rejects fractional and non-positive gift reset record ids before resolving credentials', async () => {
    const app = createApp({ resolveCredential: async () => ({ type: 'api_key', key: 'key' }) });
    for (const recordId of [1.5, 0, -5]) {
      const response = await request(app).post('/api/quota/zai-coding-plan/gift-reset/use').send({ recordId, resetType: 'FIVE_HOUR' });
      expect(response.status).toBe(400);
      expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
      expect(response.body).toMatchObject({
        type: 'urn:ohpichamber:problem:INVALID_REQUEST',
        code: 'INVALID_REQUEST',
        status: 400,
        detail: 'Invalid gift reset request',
      });
    }
  });
  it('answers an unsupported gift reset provider with a 404 problem carrying the reason', async () => {
    const response = await request(createApp()).post('/api/quota/deepseek/gift-reset/use').send({ recordId: 1, resetType: 'FIVE_HOUR' });
    expect(response.status).toBe(404);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body).toMatchObject({
      type: 'urn:ohpichamber:problem:NOT_FOUND',
      code: 'NOT_FOUND',
      status: 404,
      detail: 'Unsupported quota provider',
      details: { reason: 'UNSUPPORTED_PROVIDER' },
    });
  });
});
