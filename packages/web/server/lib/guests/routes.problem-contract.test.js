import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { registerGuestRoutes } from './routes.js';

const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const harness = async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'oc-guests-problem-')));
  roots.push(root);
  const app = express();
  registerGuestRoutes(app, { ohpichamberDataDir: root, resolveGitBinaryForSpawn: () => 'git' });
  return { app, root };
};

const expectProblemBody = (response, status, code) => {
  expect(response.status).toBe(status);
  expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(response.body.code).toBe(code);
  expect(response.body.type).toBe(`urn:ohpichamber:problem:${code}`);
  expect(response.body.status).toBe(status);
  expect(response.body.title).toEqual(expect.any(String));
  expect(response.body.detail).toEqual(expect.any(String));
  expect(response.body.retryable).toEqual(expect.any(Boolean));
};

describe('guest route problem contract', () => {
  it('answers an unknown extension uninstall with a 404 problem carrying the machine reason', async () => {
    const { app } = await harness();
    const response = await request(app).delete('/api/guests/missing-guest');

    expectProblemBody(response, 404, 'NOT_FOUND');
    expect(response.body.details).toEqual({ reason: 'not-found' });
  });

  it('answers an unparsable install payload with a 400 problem carrying the machine reason', async () => {
    const { app } = await harness();
    const response = await request(app).post('/api/guests').send({ url: '' });

    expectProblemBody(response, 400, 'INVALID_REQUEST');
    expect(response.body.details).toEqual({ reason: 'invalid-url' });
  });

  it('answers an install payload without path or url with the invalid-path machine reason', async () => {
    const { app } = await harness();
    const response = await request(app).post('/api/guests').send({ replace: true });

    expectProblemBody(response, 400, 'INVALID_REQUEST');
    expect(response.body.details).toEqual({ reason: 'invalid-path' });
  });

  it('answers a disabled-state change on an unknown extension with a 404 problem', async () => {
    const { app } = await harness();
    const response = await request(app).put('/api/guests/missing-guest/enabled').send({ enabled: false });

    expectProblemBody(response, 404, 'NOT_FOUND');
    expect(response.body.details).toEqual({ reason: 'not-found' });
  });

  it('answers a mention resolve without an id with a 400 problem', async () => {
    const { app } = await harness();
    const response = await request(app).post('/api/guests/desk/mentions/resolve').send({});

    expectProblemBody(response, 400, 'INVALID_REQUEST');
    expect(response.body.details).toEqual({ reason: 'BAD_REQUEST' });
  });

  it('answers a storage request without a valid body with the HOST_REJECTED machine reason', async () => {
    const { app } = await harness();
    const response = await request(app).post('/api/guests/desk/storage').send({ op: 'nope' });

    expectProblemBody(response, 400, 'INVALID_REQUEST');
    expect(response.body.details).toEqual({ reason: 'HOST_REJECTED' });
    expect(response.body.detail).toBe('Invalid storage request.');
  });

  it('answers a device-scoped storage request with its documented human detail', async () => {
    const { app } = await harness();
    const response = await request(app).post('/api/guests/desk/storage').send({ op: 'get', scope: 'device', key: 'count' });

    expectProblemBody(response, 400, 'INVALID_REQUEST');
    expect(response.body.details).toEqual({ reason: 'HOST_REJECTED' });
    expect(response.body.detail).toBe('Device storage is not available on this route.');
  });
});
