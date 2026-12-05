import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createPluginNotificationEmitter, registerNotificationEmitRoutes } from './emit-route.js';

const UI_TOKEN = 'Bearer ui-token';

const createApp = ({ settings = { nativeNotificationsEnabled: true, notificationMode: 'hidden-only' }, now = () => 0 } = {}) => {
  const delivered = [];
  const pushed = [];
  const app = express();
  const emitter = createPluginNotificationEmitter({
    readSettingsFromDiskMigrated: async () => settings,
    emitDesktopNotification: () => false,
    broadcastUiNotification: (payload, options) => delivered.push({ payload, options }),
    pushPluginNotification: async (notice) => { pushed.push(notice); },
    now,
  });
  const routes = registerNotificationEmitRoutes(app, { express, emitter });
  routes.registerApiRoute((req, res, next) => (
    req.headers.authorization === UI_TOKEN ? next() : res.status(401).json({ error: 'UI session missing' })
  ));
  return { app, delivered, pushed };
};

describe('POST /api/notifications/emit', () => {
  it('delivers an authenticated notification and pushes it to web push and the phones', async () => {
    const { app, delivered, pushed } = createApp();
    const response = await request(app).post('/api/notifications/emit').set('Authorization', UI_TOKEN)
      .send({ title: ' Build done ', body: 'Ready', sessionId: 'ses_1' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ delivered: true });
    expect(delivered[0].payload).toMatchObject({ title: 'Build done', body: 'Ready', kind: 'plugin', sessionId: 'ses_1' });
    expect(pushed).toEqual([delivered[0].payload]);
  });

  it('rejects unauthenticated callers', async () => {
    const { app } = createApp();
    await request(app).post('/api/notifications/emit').send({ body: 'Hi' }).expect(401);
    await request(app).post('/api/notifications/emit').set('Authorization', 'Bearer wrong').send({ body: 'Hi' }).expect(401);
  });

  it('refuses to register the API route without a gate', () => {
    const app = express();
    const routes = registerNotificationEmitRoutes(app, {
      express,
      isAgentToolRequestAuthorized: () => false,
      emitter: { emit: async () => ({ status: 200, body: {} }) },
    });

    expect(() => routes.registerApiRoute()).toThrow(TypeError);
  });

  it('never lets a caller choose the notification kind', async () => {
    const { app, delivered } = createApp();
    await request(app).post('/api/notifications/emit').set('Authorization', UI_TOKEN)
      .send({ title: 'x', kind: 'opencode-restart-interrupted' }).expect(200);
    expect(delivered[0].payload.kind).toBe('plugin');
  });

  it('rejects empty and oversized payloads', async () => {
    const { app, delivered } = createApp();
    const post = (body) => request(app).post('/api/notifications/emit').set('Authorization', UI_TOKEN).send(body);
    const empty = await post({}).expect(400);
    expect(empty.body).toMatchObject({ status: 400, code: 'INVALID_REQUEST', detail: 'title or body required' });
    await post({ title: '   ' }).expect(400);
    await post({ title: 'x'.repeat(121) }).expect(400);
    await post({ body: 'x'.repeat(501) }).expect(400);
    expect(delivered).toEqual([]);
  });

  it('never pushes an invalid payload', async () => {
    const { app, pushed } = createApp();
    await request(app).post('/api/notifications/emit').set('Authorization', UI_TOKEN).send({}).expect(400);
    expect(pushed).toEqual([]);
  });

  it('limits the rate and recovers after the window', async () => {
    let clock = 0;
    const { app, delivered, pushed } = createApp({ now: () => clock });
    const post = () => request(app).post('/api/notifications/emit').set('Authorization', UI_TOKEN).send({ body: 'tick' });
    for (let index = 0; index < 10; index += 1) await post().expect(200);
    const limited = await post();
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('10');
    expect(limited.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(limited.body).toMatchObject({ status: 429, detail: 'too many notifications' });
    clock = 10_000;
    await post().expect(200);
    expect(delivered).toHaveLength(11);
    expect(pushed).toHaveLength(11);
  });

  it('follows notification settings for the pop-ups and still pushes when they are off', async () => {
    const off = createApp({ settings: { nativeNotificationsEnabled: false } });
    const skipped = await request(off.app).post('/api/notifications/emit').set('Authorization', UI_TOKEN).send({ body: 'x' });
    expect(skipped.body).toEqual({ delivered: false, reason: 'notifications-disabled' });
    expect(off.delivered).toEqual([]);
    // The switch covers pop-ups in open windows only; push follows the subscription.
    expect(off.pushed).toEqual([expect.objectContaining({ title: 'OhPiChamber', body: 'x', kind: 'plugin' })]);

    const always = createApp({ settings: { nativeNotificationsEnabled: true, notificationMode: 'always' } });
    await request(always.app).post('/api/notifications/emit').set('Authorization', UI_TOKEN).send({ body: 'x' }).expect(200);
    expect(always.delivered[0].payload.showWhenFocused).toBe(true);
  });
});
