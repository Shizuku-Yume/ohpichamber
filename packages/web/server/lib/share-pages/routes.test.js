import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerReceivedPageRoutes, registerSharePageRoutes } from './routes.js';
import { createSharePagesRuntime, parseShareRequest } from './runtime.js';
import { createSharePageStore } from './store.js';

const directories = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const createApp = async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-share-routes-'));
  directories.push(dataDir);
  let counter = 0;
  const relay = {
    create: vi.fn(async (base) => {
      counter += 1;
      return { id: `id${counter}`, url: `${base}/p/id${counter}` };
    }),
    states: vi.fn(async (_base, ids) => ids.map((id) => ({ id, status: 'open', opens: [] }))),
    close: vi.fn(async (_base, id) => ({ id, status: 'cancelled', closed: true })),
  };
  const runtime = createSharePagesRuntime({
    crypto,
    store: createSharePageStore({ fsPromises: fs, path, dataDir }),
    relay,
    postSynthetic: vi.fn(),
    resolveRelayBase: async () => 'https://share.test',
    setIntervalImpl: () => ({ unref() {} }),
  });
  await runtime.createGroup({ sessionId: 'ses_1', callId: 'call_1', title: 'Schema', share: parseShareRequest({ recipients: ['Yulia'], summary: 'Pick a schema' }) });
  const app = express();
  registerSharePageRoutes(app, runtime);
  return { app, relay };
};

const BASE = '/api/ohpichamber/sessions/ses_1/share-pages/call_1';

describe('share page routes', () => {
  it('serve the group, take the document, withdraw a link and give the preview, as the card expects', async () => {
    const { app } = await createApp();

    const before = await request(app).get(BASE).expect(200);
    expect(before.body).toMatchObject({ title: 'Schema', kind: 'questionnaire', expectAnswer: true, summary: 'Pick a schema', documentState: 'preparing' });
    expect(before.body.recipients[0]).toEqual({
      recipientId: 'r1', revision: expect.any(String), expiresAt: before.body.expiresAt, label: 'Yulia', status: 'preparing', link: null, pin: null, opens: [], answeredAt: null, answerSummary: null, error: null,
    });

    const uploaded = await request(app).post(`${BASE}/document`).send({ html: '<p>Pick</p>', title: 'Schema' }).expect(200);
    expect(uploaded.body.documentState).toBe('ready');
    expect(uploaded.body.recipients[0].link).toMatch(/^https:\/\/share\.test\/p\/id1#[A-Za-z0-9_-]{43}$/);
    expect(uploaded.body.recipients[0].pin).toMatch(/^\d{6}$/);
    await request(app).post(`${BASE}/document`).send({ html: '<p>Pick</p>' }).expect(409);

    expect((await request(app).get(`${BASE}/preview`).expect(200)).body).toEqual({ html: '<p>Pick</p>' });
    const cancelled = await request(app).post(`${BASE}/recipients/r1/cancel`).expect(200);
    expect(cancelled.body.recipients[0].status).toBe('cancelled');
  });

  it('lists metadata without credentials and binds changes to the original recipient revision', async () => {
    const { app, relay } = await createApp();
    await request(app).post(`${BASE}/document`).send({ html: '<p>Pick</p>' }).expect(200);
    const waiting = '/api/ohpichamber/share-pages/waiting';
    const { body } = await request(app).get(waiting).expect(200);
    const [recipient] = body.pages[0].recipients;
    expect(recipient).not.toHaveProperty('pin');
    expect(recipient).not.toHaveProperty('link');
    const endpoint = `${BASE}/recipients/r1`;
    await request(app).post(`${endpoint}/resend`).expect(409);
    await request(app).post(`${endpoint}/resend`).set('If-Match', recipient.revision).expect(200);
    await request(app).post(`${endpoint}/resend`).set('If-Match', recipient.revision).expect(409);
    await request(app).post(`${endpoint}/cancel`).set('If-Match', recipient.revision).expect(409);
    expect(relay.create).toHaveBeenCalledTimes(2);
    const updated = (await request(app).get(waiting)).body.pages[0].recipients[0];
    await request(app).post(`${endpoint}/cancel`).set('If-Match', updated.revision).expect(200);
    expect((await request(app).get(waiting)).body.pages).toEqual([]);
  });

  it('answer 404 for an unknown call and upload the document for a known one', async () => {
    const { app, relay } = await createApp();
    await request(app).get('/api/ohpichamber/sessions/ses_1/share-pages/other').expect(404);
    const uploaded = await request(app).post(`${BASE}/document`).send({ html: '<p>Pick</p>' }).expect(200);
    expect(uploaded.body.documentState).toBe('ready');
    expect(relay.create).toHaveBeenCalled();
  });

  it('keeps document fields unchecked and preserves missing-body and array errors', async () => {
    const { app } = await createApp();
    for (const body of [undefined, [], { html: 42 }]) {
      const response = body === undefined
        ? await request(app).post(`${BASE}/document`).expect(400)
        : await request(app).post(`${BASE}/document`).send(body).expect(400);
      expect(response.body).toMatchObject({ status: 400, code: 'INVALID_REQUEST', detail: 'html is required' });
    }
    const uploaded = await request(app).post(`${BASE}/document`).send({ html: '<p>Pick</p>', title: 42, source: [] }).expect(200);
    expect(uploaded.body.title).toBe('Schema');
  });
});

describe('received page request fields', () => {
  it('passes unchecked fields and absent values to the runtime and rejects primitive JSON', async () => {
    const register = vi.fn(async () => ({ accepted: true }));
    const open = vi.fn(async () => ({ accepted: true }));
    const app = express();
    registerReceivedPageRoutes(app, { register, open });
    const received = '/api/ohpichamber/received-pages';

    await request(app).post(received).expect(200);
    await request(app).post(received).send([]).expect(200);
    await request(app).post(received).send({ url: { nested: true } }).expect(200);
    expect(register.mock.calls).toEqual([[undefined], [undefined], [{ nested: true }]]);

    await request(app).post(`${received}/rp_test/open`).send({ pin: ['123456'] }).expect(200);
    expect(open).toHaveBeenCalledWith('rp_test', ['123456']);
    await request(app).post(received).type('json').send('"link"').expect(400);
    expect(register).toHaveBeenCalledTimes(3);
  });
});
