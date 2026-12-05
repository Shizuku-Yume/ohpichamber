import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { problem, parseBody, parseQuery, controlErrorProblem } from './http-problem.ts';

describe('http-problem', () => {
  it('answers application/problem+json with the contract shape', async () => {
    const app = express();
    app.get('/probe', (_req, res) => {
      problem(res, 409, 'CONFLICT', 'The workspace changed underneath the operation.');
    });
    const res = await request(app).get('/probe');
    expect(res.status).toBe(409);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      type: 'urn:ohpichamber:problem:CONFLICT',
      title: 'Host request failed',
      status: 409,
      detail: 'The workspace changed underneath the operation.',
      code: 'CONFLICT',
      retryable: false,
    });
  });

  it('marks 5xx problems retryable and accepts the operation title', async () => {
    const app = express();
    app.get('/probe', (_req, res) => {
      problem(res, 500, 'OPERATION_FAILED', 'The operation could not be completed.', { title: 'Host operation failed' });
    });
    const res = await request(app).get('/probe');
    expect(res.status).toBe(500);
    expect(res.body.title).toBe('Host operation failed');
    expect(res.body.retryable).toBe(true);
  });

  it('parseBody returns parsed data for a valid body', async () => {
    const app = express();
    app.use(express.json());
    const schema = z.strictObject({ directory: z.string().min(1), depth: z.number().int().optional() });
    app.post('/probe', (req, res) => {
      const body = parseBody(schema, req, res);
      if (!body) return;
      res.status(200).json({ directory: body.directory });
    });
    const res = await request(app).post('/probe').send({ directory: '/tmp/work' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ directory: '/tmp/work' });
  });

  it('parseBody answers a 400 problem carrying the zod issue path for a malformed body', async () => {
    const app = express();
    app.use(express.json());
    const schema = z.strictObject({ directory: z.string().min(1), options: z.strictObject({ recursive: z.boolean() }).optional() });
    app.post('/probe', (req, res) => {
      const body = parseBody(schema, req, res);
      if (!body) return;
      res.status(200).json({ ok: true });
    });
    const missing = await request(app).post('/probe').send({});
    expect(missing.status).toBe(400);
    expect(missing.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(missing.body.code).toBe('INVALID_REQUEST');
    expect(missing.body.type).toBe('urn:ohpichamber:problem:INVALID_REQUEST');
    expect(missing.body.details).toEqual({ path: 'directory' });

    const nested = await request(app).post('/probe').send({ directory: '/tmp/work', options: { recursive: 'yes' } });
    expect(nested.status).toBe(400);
    expect(nested.body.details).toEqual({ path: 'options.recursive' });
  });

  it('parseBody omits the path detail when the failure is at the root', async () => {
    const app = express();
    app.use(express.json());
    const schema = z.strictObject({ directory: z.string() });
    app.post('/probe', (req, res) => {
      const body = parseBody(schema, req, res);
      if (!body) return;
      res.status(200).json({ ok: true });
    });
    const res = await request(app).post('/probe').send('not-an-object');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_REQUEST');
    expect(res.body.details).toBeUndefined();
  });

  it('parseQuery validates query strings and answers 400 problems', async () => {
    const app = express();
    const schema = z.strictObject({ path: z.string().min(1), limit: z.coerce.number().int().positive().optional() });
    app.get('/probe', (req, res) => {
      const query = parseQuery(schema, req, res);
      if (!query) return;
      res.status(200).json({ path: query.path });
    });
    const ok = await request(app).get('/probe?path=/tmp/work');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ path: '/tmp/work' });

    const bad = await request(app).get('/probe');
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_REQUEST');
    expect(bad.body.details).toEqual({ path: 'path' });
  });

  it('parseBody rejects unexpected keys in strict schemas', async () => {
    const app = express();
    app.use(express.json());
    const schema = z.strictObject({ directory: z.string() });
    app.post('/probe', (req, res) => {
      const body = parseBody(schema, req, res);
      if (!body) return;
      res.status(200).json({ ok: true });
    });
    const res = await request(app).post('/probe').send({ directory: '/tmp/work', injected: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_REQUEST');
  });

  it('controlErrorProblem passes a control status through with the control message', async () => {
    const app = express();
    app.get('/probe', (_req, res) => {
      controlErrorProblem(res, Object.assign(new Error('Already running'), { statusCode: 409 }), 'fallback');
    });
    const res = await request(app).get('/probe');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'CONFLICT', status: 409, detail: 'Already running' });
  });

  it('controlErrorProblem clamps an out-of-range status to 500 and keeps the operation title', async () => {
    const app = express();
    vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      app.get('/probe', (_req, res) => {
        controlErrorProblem(res, Object.assign(new Error('broken'), { statusCode: 99 }), 'fallback');
      });
      const res = await request(app).get('/probe');
      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({ code: 'OPERATION_FAILED', title: 'Host operation failed', detail: 'fallback', retryable: true });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('controlErrorProblem answers >=500 failures with the fixed fallback and keeps the raw message out of the body', async () => {
    const planted = 'planted-token-qs07control';
    const app = express();
    vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      app.get('/probe', (_req, res) => {
        controlErrorProblem(res, new Error(`upstream fetch failed: https://user:${planted}@127.0.0.1:59999/api/global/event`), 'Could not read workflow runs');
      });
      const res = await request(app).get('/probe');
      expect(res.status).toBe(500);
      expect(res.body.detail).toBe('Could not read workflow runs');
      expect(JSON.stringify(res.body)).not.toContain(planted);
      expect(JSON.stringify(res.body)).not.toContain('127.0.0.1:59999');
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('controlErrorProblem logs the raw >=500 failure server-side redacted', async () => {
    const planted = 'planted-token-qs07log';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => { });
    const app = express();
    try {
      app.get('/probe', (_req, res) => {
        controlErrorProblem(res, new Error(`upstream fetch failed: https://user:${planted}@127.0.0.1:59999/api/global/event`), 'route fallback');
      });
      const res = await request(app).get('/probe');
      expect(res.status).toBe(500);
      expect(spy).toHaveBeenCalled();
      const logged = spy.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
      expect(logged).toContain('upstream fetch failed');
      expect(logged).not.toContain(planted);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('controlErrorProblem does not log control failures answered with a <500 status', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => { });
    const app = express();
    try {
      app.get('/probe', (_req, res) => {
        controlErrorProblem(res, Object.assign(new Error('Already running'), { statusCode: 409 }), 'fallback');
      });
      const res = await request(app).get('/probe');
      expect(res.status).toBe(409);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('controlErrorProblem falls back when the message is empty and honors the TypeError status', async () => {
    const app = express();
    app.get('/probe', (_req, res) => {
      controlErrorProblem(res, Object.assign(new TypeError(''), { statusCode: 422 }), 'the route fallback', { typeErrorStatus: 400 });
    });
    const res = await request(app).get('/probe');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_REQUEST', detail: 'the route fallback' });
  });

});
