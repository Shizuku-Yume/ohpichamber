import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { sendLockProblem } from './problem-fields.js';
import { sendProviderMutationError } from './provider-mutations.js';

const mutationErrorOptions = {
  label: 'GitHub',
  invalidateRefusedAccount: async () => null,
  sendResourceError: async (res) => res.status(500).json({ unexpected: true }),
  sendSourceControlFailure: (res) => res.status(409).json({ unexpected: true }),
};

const providerWithPresentError = (body, status = 502) => ({
  mutations: {
    presentError: () => ({ status, body }),
  },
});

describe('source-control problem details', () => {
  it('answers the fallback detail when a provider presentError body carries no error text', async () => {
    const app = express();
    app.get('/probe', async (_req, res) => {
      await sendProviderMutationError(res, providerWithPresentError({ code: 'PROVIDER_UNKNOWN' }), new Error('boom'), mutationErrorOptions);
    });
    const response = await request(app).get('/probe');
    expect(response.status).toBe(502);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body.detail).toBe('Source control request failed');
    expect(response.body.details?.reason).toBe('PROVIDER_UNKNOWN');
  });

  it('answers the fallback detail when a provider presentError body carries an empty error text', async () => {
    const app = express();
    app.get('/probe', async (_req, res) => {
      await sendProviderMutationError(res, providerWithPresentError({ error: '', code: 'PROVIDER_EMPTY' }), new Error('boom'), mutationErrorOptions);
    });
    const response = await request(app).get('/probe');
    expect(response.status).toBe(502);
    expect(response.body.detail).toBe('Source control request failed');
  });

  it('answers the fallback detail when a lock error carries no message', async () => {
    const app = express();
    app.get('/probe', (_req, res) => {
      sendLockProblem(res, { code: 'SOURCE_CONTROL_LOCK_FAILED', message: '', status: 500 });
    });
    const response = await request(app).get('/probe');
    expect(response.status).toBe(500);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body.detail).toBe('Source control request failed');
    expect(response.body.details?.reason).toBe('SOURCE_CONTROL_LOCK_FAILED');
  });

  it('answers the fallback detail when the lock error itself is missing', async () => {
    const app = express();
    app.get('/probe', (_req, res) => {
      sendLockProblem(res, undefined);
    });
    const response = await request(app).get('/probe');
    expect(response.status).toBe(500);
    expect(response.body.detail).toBe('Source control request failed');
  });

  it('drops the provider error text at 5xx while keeping its machine reason', async () => {
    const app = express();
    app.get('/probe', async (_req, res) => {
      await sendProviderMutationError(res, providerWithPresentError({ error: 'Upstream refused the push', code: 'PROVIDER_REFUSED' }), new Error('boom'), mutationErrorOptions);
    });
    const response = await request(app).get('/probe');
    expect(response.status).toBe(502);
    expect(response.body.detail).toBe('Source control request failed');
    expect(response.body.details?.reason).toBe('PROVIDER_REFUSED');
    expect(JSON.stringify(response.body)).not.toContain('Upstream refused the push');
  });

  it('prefers the provider error text when the presented status is below 500', async () => {
    const app = express();
    app.get('/probe', async (_req, res) => {
      await sendProviderMutationError(res, providerWithPresentError({ error: 'Upstream refused the push', code: 'PROVIDER_REFUSED' }, 422), new Error('boom'), mutationErrorOptions);
    });
    const response = await request(app).get('/probe');
    expect(response.status).toBe(422);
    expect(response.body.detail).toBe('Upstream refused the push');
    expect(response.body.details?.reason).toBe('PROVIDER_REFUSED');
  });
});
