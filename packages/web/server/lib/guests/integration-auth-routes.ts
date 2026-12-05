import express from 'express';
import { z } from 'zod';

import { resolveIntegrationAuth } from 'ohpichamber-sdk';

import type { Application, Request } from '../shared/http-contracts.js';
import { operationFailedProblem, problem, reasonProblem } from '../shared/http-problem.js';
import { isRecord, isString } from '../shared/guards.js';
import { redactGitText } from '../git/redaction.js';
import type { TrackerRegistry } from '../trackers/tracker-contract.js';
import type { InstalledGuest } from './catalog.js';
import type { GuestRecord } from './contracts.js';
import { getGuestAuth, patchGuestAuth } from './auth-store.js';
import {
  GuestOAuthError,
  consumeGuestAuthorization,
  disconnectGuestAuth,
  saveGuestOAuthClient,
  guestRedirectUri,
  saveGuestAccessToken,
  startGuestAuthorization,
  takeUsableGuestAuth,
  toPublicGuestAuth,
  toolLinkSettingsOf,
} from './oauth.js';
import { disconnectHostGuest, startHostGuestAuthorization, toGuestAuthResponse } from './host-session.js';

const json16 = express.json({ limit: '16kb' });

const clientBodySchema = z.object({
  clientId: z.string().trim().min(1).max(400),
  clientSecret: z.string().trim().min(1).max(400).optional(),
});

const tokenBodySchema = z.object({
  token: z.string().trim().min(1).max(800),
  username: z.string().trim().max(200).optional(),
});

export type GuestIntegrationAuthRoutesOptions = {
  authPath: string;
  loadGuest: (id: string | undefined) => Promise<InstalledGuest | null>;
  trackers: TrackerRegistry | null;
  announce: () => void;
};

export const requestOrigin = (req: Pick<Request, 'headers' | 'secure'>) => {
  const forwarded = req.headers['x-forwarded-proto'];
  const proto = isString(forwarded) && forwarded.split(',')[0]
    ? forwarded.split(',')[0]?.trim()
    : req.secure
      ? 'https'
      : 'http';
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  const host = isString(hostHeader) ? hostHeader.split(',')[0]?.trim() : '';
  if (!host) {
    return null;
  }
  return `${proto}://${host}`;
};

const escapeHtml = <Value>(value: Value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

export const renderOauthCallbackPage = <Message>({ title, message }: { title: string; message: Message }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — OhPiChamber</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
         background: Canvas; color: CanvasText; }
  main { max-width: 34rem; padding: 2.5rem 2rem; text-align: center; }
  h1 { font-size: 1.25rem; margin: 0 0 0.75rem; }
  p { margin: 0; line-height: 1.5; opacity: 0.85; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
</main>
</body>
</html>`;

const declaredSettings = (guest: GuestRecord) => {
  const fields = guest.integration?.settings ?? [];
  return new Map(fields.map((field) => [field.id, field]));
};

const queryValue = (req: Request, key: string) => {
  const raw = req.query?.[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return isString(value) ? value.trim() : '';
};

export const registerGuestIntegrationAuthRoutes = (app: Application, { authPath, loadGuest, trackers, announce }: GuestIntegrationAuthRoutesOptions) => {
  app.get('/api/guests/:id/oauth/status', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return reasonProblem(res, 404, 'The extension is not installed.', 'not-found');
      }
      const origin = requestOrigin(req);
      const stored = await takeUsableGuestAuth(guest, authPath);
      const auth = resolveIntegrationAuth(guest.integration ?? {});
      res.json({
        ...await toGuestAuthResponse(guest.integration, stored, trackers),
        redirectUri: auth === 'oauth' && origin ? guestRedirectUri(origin, guest.id) : '',
      });
    } catch (error) {
      console.error('Failed to read guest oauth status:', redactGitText(error));
      operationFailedProblem(res, 'Failed to read guest oauth status');
    }
  });

  app.put('/api/guests/:id/oauth/client', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return reasonProblem(res, 404, 'The extension is not installed.', 'not-found');
      }
      if (resolveIntegrationAuth(guest.integration) !== 'oauth') {
        return problem(res, 400, 'INVALID_REQUEST', 'The extension does not use OAuth integration.', { details: { reason: 'NO_INTEGRATION' } });
      }
      const parsed = clientBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The OAuth client credentials are invalid.', { details: { reason: 'invalid-client' } });
      }
      const stored = await saveGuestOAuthClient({
        guest,
        persistPath: authPath,
        clientId: parsed.data.clientId,
        clientSecret: parsed.data.clientSecret,
      });
      res.json(toPublicGuestAuth(stored, guest.integration));
    } catch (error) {
      console.error('Failed to save guest oauth client:', redactGitText(error));
      operationFailedProblem(res, 'Failed to save guest oauth client');
    }
  });

  app.put('/api/guests/:id/token', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return reasonProblem(res, 404, 'The extension is not installed.', 'not-found');
      }
      if (resolveIntegrationAuth(guest.integration) !== 'token') {
        return problem(res, 400, 'INVALID_REQUEST', 'The extension does not use token authentication.', { details: { reason: 'NO_TOKEN_AUTH' } });
      }
      const parsed = tokenBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The access token is invalid.', { details: { reason: 'invalid-token' } });
      }
      await saveGuestAccessToken({ guest, persistPath: authPath, token: parsed.data.token, username: parsed.data.username });
      const stored = await getGuestAuth(guest.id, authPath);
      res.json(await toGuestAuthResponse(guest.integration, stored, trackers));
    } catch (error) {
      if (error instanceof GuestOAuthError) {
        return problem(res, 400, 'INVALID_REQUEST', error.message, { details: { reason: error.code } });
      }
      console.error('Failed to save guest token:', redactGitText(error));
      operationFailedProblem(res, 'Failed to save guest token');
    }
  });

  app.put('/api/guests/:id/settings', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return reasonProblem(res, 404, 'The extension is not installed.', 'not-found');
      }
      if (!isRecord(req.body)) {
        return problem(res, 400, 'INVALID_REQUEST', 'The settings payload is invalid.', { details: { reason: 'invalid-settings' } });
      }
      const allowed = declaredSettings(guest);
      const settings: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.body)) {
        if (!allowed.has(key) || !isString(value)) {
          continue;
        }
        const trimmed = value.trim().slice(0, 2000);
        if (allowed.get(key)?.secret && !trimmed) continue;
        settings[key] = trimmed;
      }
      let linkSettingsBefore = {};
      const stored = await patchGuestAuth(guest.id, (current) => {
        linkSettingsBefore = toolLinkSettingsOf(current, guest);
        return {
          settings: {
            ...Object.fromEntries(Object.entries(current?.settings ?? {}).filter(([key]) => allowed.get(key)?.secret)),
            ...settings,
          },
        };
      }, authPath);
      if (JSON.stringify(linkSettingsBefore) !== JSON.stringify(toolLinkSettingsOf(stored, guest))) announce();
      res.json(await toGuestAuthResponse(guest.integration, stored, trackers));
    } catch (error) {
      console.error('Failed to save guest settings:', redactGitText(error));
      operationFailedProblem(res, 'Failed to save guest settings');
    }
  });

  app.post('/api/guests/:id/oauth/start', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return reasonProblem(res, 404, 'The extension is not installed.', 'not-found');
      }
      const auth = resolveIntegrationAuth(guest.integration);
      if (auth === 'host') {
        const started = await startHostGuestAuthorization(guest.integration, trackers);
        if (!started) {
          return problem(res, 400, 'INVALID_REQUEST', 'The extension does not declare a host integration.', { details: { reason: 'NO_INTEGRATION' } });
        }
        return res.json(started);
      }
      const origin = requestOrigin(req);
      if (!origin) {
        return problem(res, 400, 'INVALID_REQUEST', 'The request origin is missing.', { details: { reason: 'missing-origin' } });
      }
      const started = await startGuestAuthorization({ guest, persistPath: authPath, origin });
      res.json(started);
    } catch (error) {
      if (error instanceof GuestOAuthError) {
        return problem(res, 400, 'INVALID_REQUEST', error.message, { details: { reason: error.code } });
      }
      console.error('Failed to start guest oauth:', redactGitText(error));
      operationFailedProblem(res, 'Failed to start guest oauth');
    }
  });

  app.get('/api/guests/:id/oauth/callback', async (req, res) => {
    const finish = (status: number, title: string, message: string) => {
      res.status(status).type('html').send(renderOauthCallbackPage({ title, message }));
    };
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return finish(404, 'Unknown extension', 'That extension is not installed.');
      }
      await consumeGuestAuthorization({
        guest,
        persistPath: authPath,
        code: queryValue(req, 'code'),
        state: queryValue(req, 'state'),
        error: queryValue(req, 'error'),
        errorDescription: queryValue(req, 'error_description'),
      });
      finish(200, 'Connected', 'You can close this tab and return to OhPiChamber.');
    } catch (error) {
      if (error instanceof GuestOAuthError) {
        return finish(400, 'Could not connect', error.message);
      }
      console.error('Failed to finish guest oauth:', redactGitText(error));
      finish(500, 'Could not connect', 'The authorization callback failed.');
    }
  });

  app.delete('/api/guests/:id/oauth', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return reasonProblem(res, 404, 'The extension is not installed.', 'not-found');
      }
      await disconnectHostGuest(guest.integration, trackers);
      await disconnectGuestAuth(guest.id, authPath);
      const stored = await getGuestAuth(guest.id, authPath);
      res.json(await toGuestAuthResponse(guest.integration, stored, trackers));
    } catch (error) {
      console.error('Failed to disconnect guest oauth:', redactGitText(error));
      operationFailedProblem(res, 'Failed to disconnect guest oauth');
    }
  });
};
