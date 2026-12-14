import express from 'express';
import { z } from 'zod';

import { controlErrorFields } from '../ohpichamber-control/error.js';
import type { Application, Request, RequestHandler } from '../shared/http-contracts.js';
import { problem, problemCodeForStatus } from '../shared/http-problem.js';
import type { createReceivedPagesRuntime } from './received-runtime.js';
import type { createSharePagesRuntime } from './runtime.js';

interface PageBody {
  url?: unknown;
  pin?: unknown;
  html?: unknown;
  title?: unknown;
  source?: unknown;
}

const isPageBody = (value: unknown): value is PageBody => value !== null && typeof value === 'object';

const BASE = '/api/ohpichamber/sessions/:sessionId/share-pages/:callId';

const machineCodeSchema = z.string().min(1);

const handle = <Result>(fallback: string, work: (req: Request) => Promise<Result>): RequestHandler => async (req, res) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    return res.json(await work(req));
  } catch (error) {
    const fields = controlErrorFields(error);
    const message = error instanceof Error && error.message ? error.message : fallback;
    const status = Number(fields?.statusCode) || Number(fields?.status) || 500;
    const reason = machineCodeSchema.safeParse(fields?.code).data;
    const options: Parameters<typeof problem>[4] = {};
    if (status >= 500) options.title = 'Host operation failed';
    if (reason !== undefined) options.details = { reason };
    return problem(res, status, problemCodeForStatus(status), message, Object.keys(options).length > 0 ? options : undefined);
  }
};

const RECEIVED = '/api/ohpichamber/received-pages';

export const registerReceivedPageRoutes = (app: Application, runtime: ReturnType<typeof createReceivedPagesRuntime>) => {
  app.get(`${RECEIVED}/config`, handle('Could not read the shared pages settings', () => runtime.config()));
  app.get(RECEIVED, handle('Could not read the shared pages', () => runtime.list()));
  app.post(RECEIVED, express.json({ limit: '16kb' }), handle('Could not read the share link', (req) => runtime.register(isPageBody(req.body) ? req.body.url : undefined)));
  app.get(`${RECEIVED}/:receivedId`, handle('Could not read the shared page', (req) => runtime.get(req.params.receivedId)));
  app.post(`${RECEIVED}/:receivedId/status`, handle('Could not read the shared page', (req) => runtime.refreshStatus(req.params.receivedId)));
  app.post(`${RECEIVED}/:receivedId/open`, express.json({ limit: '16kb' }), handle('Could not open the shared page', (req) => (
    runtime.open(req.params.receivedId, isPageBody(req.body) ? req.body.pin : undefined)
  )));
  app.get(`${RECEIVED}/:receivedId/document`, handle('Could not read the shared page', (req) => runtime.document(req.params.receivedId)));
  app.post(`${RECEIVED}/:receivedId/answer`, express.json({ limit: '64kb' }), handle('Could not send the answer', (req) => (
    runtime.answer(req.params.receivedId, req.body)
  )));
};

export const registerSharePageRoutes = (app: Application, runtime: ReturnType<typeof createSharePagesRuntime>) => {

  app.get('/api/ohpichamber/share-pages/waiting', handle('Could not list pending answers', () => runtime.listWaiting()));

  for (const action of ['resend', 'dismiss'] as const) {
    app.post(`${BASE}/recipients/:recipientId/${action}`, handle('Could not change the link', (req) => (
      runtime.changeRecipient(req.params.sessionId, req.params.callId, req.params.recipientId, req.headers['if-match'], action)
    )));
  }

  app.get(BASE, handle('Could not read the shared page', (req) => runtime.getGroup(req.params.sessionId, req.params.callId)));

  app.post(`${BASE}/document`, express.json({ limit: '40mb' }), handle('Could not share the page', (req) => (
    runtime.uploadDocument(req.params.sessionId, req.params.callId, {
      html: isPageBody(req.body) ? req.body.html : undefined,
      title: isPageBody(req.body) ? req.body.title : undefined,
      source: isPageBody(req.body) ? req.body.source : undefined,
    })
  )));

  app.post(`${BASE}/recipients/:recipientId/cancel`, handle('Could not withdraw the link', (req) => (
    runtime.cancelRecipient(req.params.sessionId, req.params.callId, req.params.recipientId, req.headers['if-match'])
  )));

  app.get(`${BASE}/preview`, handle('Could not read the shared page', (req) => runtime.preview(req.params.sessionId, req.params.callId)));
};
