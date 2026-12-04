import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createTerminalErrorHandler } from './error-middleware.ts';

const buildApp = (registerRoutes) => {
  const log = vi.fn();
  const app = express();
  app.use(express.json());
  registerRoutes(app);
  app.use(createTerminalErrorHandler(log));
  return { app, log };
};

describe('terminal error middleware', () => {
  it('answers application/problem+json when a synchronous route throws', async () => {
    const { app, log } = buildApp((app) => {
      app.get('/boom-sync', () => {
        throw new Error('sync failure with /private/path and secret-token');
      });
    });
    const res = await request(app).get('/boom-sync');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toEqual({
      type: 'urn:ohpichamber:problem:INTERNAL_ERROR',
      title: 'Host request failed',
      status: 500,
      detail: 'The host encountered an unexpected error while handling the request.',
      code: 'INTERNAL_ERROR',
      retryable: true,
    });
    expect(JSON.stringify(res.body)).not.toContain('secret-token');
    expect(JSON.stringify(res.body)).not.toContain('/private/path');
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toContain('sync failure');
  });

  it('answers application/problem+json when an async route rejects', async () => {
    const { app } = buildApp((app) => {
      app.get('/boom-async', async () => {
        throw new Error('async failure');
      });
    });
    const res = await request(app).get('/boom-async');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('async failure');
  });

  it('answers application/problem+json when an async route awaits a rejection', async () => {
    const { app } = buildApp((app) => {
      app.post('/boom-await', async () => {
        await Promise.reject(new Error('awaited rejection'));
      });
    });
    const res = await request(app).post('/boom-await');
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
  });

  it('does not answer HTML from the Express default handler', async () => {
    const { app } = buildApp((app) => {
      app.get('/boom', () => {
        throw new Error('html check');
      });
    });
    const res = await request(app).get('/boom');
    expect(res.headers['content-type']).not.toMatch(/text\/html/);
  });

  it('passes non-error rejections through the same shape', async () => {
    const { app, log } = buildApp((app) => {
      app.get('/boom-string', async () => {
        return Promise.reject('plain string rejection');
      });
    });
    const res = await request(app).get('/boom-string');
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
    expect(log).toHaveBeenCalledOnce();
  });

  it('reaches errors thrown inside nested mounted routers', async () => {
    const log = vi.fn();
    const app = express();
    const nested = express.Router();
    nested.get('/deep', async () => {
      throw new Error('nested router failure');
    });
    app.use('/api/agent/v1', nested);
    app.use(createTerminalErrorHandler(log));
    const res = await request(app).get('/api/agent/v1/deep');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body.code).toBe('INTERNAL_ERROR');
  });

  it('destroys the socket without appending a problem document when the response already started', async () => {
    const { app, log } = buildApp((app) => {
      app.get('/stream-boom', (_req, res) => {
        res.write('partial-success-payload');
        throw new Error('mid-stream failure');
      });
    });
    let failure = null;
    try {
      await request(app).get('/stream-boom');
    } catch (error) {
      failure = error;
    }
    expect(failure).not.toBeNull();
    expect(failure.message).toMatch(/ECONNRESET|socket hang up|aborted/i);
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toContain('mid-stream failure');
  });

  it('leaves successful routes untouched', async () => {
    const { app } = buildApp((app) => {
      app.get('/fine', (_req, res) => res.json({ ok: true }));
    });
    const res = await request(app).get('/fine');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});
