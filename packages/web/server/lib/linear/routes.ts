import express from 'express';
import { disconnectCurrentLinearWorkspace, readLinearAuthStatus, storeLinearAuthorization } from './auth-status.js';
import { LINEAR_SIGN_IN_SETTING, LINEAR_SIGN_IN_SETTINGS_KEY } from './auth.js';
import { readTrimmedString } from './parse.js';
import { isString } from '../shared/guards.js';
import { problem } from '../shared/http-problem.js';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import type { linearLibraries } from './index.js';

type CallbackPage = { title: string; message: string; desktopReturn?: boolean };
type RouteBody = {
  origin?: unknown;
  id?: unknown;
  stateId?: unknown;
  kind?: unknown;
  sessionId?: unknown;
  issueIdentifier?: unknown;
  sessionOrigin?: unknown;
  sessionComments?: unknown;
  organizationId?: unknown;
};

const PENDING_JSON_LIMIT = '16kb';
const parseJsonBody = express.json({ limit: PENDING_JSON_LIMIT });

function queryValue(req: Request, key: string) {
  const raw = req.query?.[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return readTrimmedString(value);
}

function canReadRouteError(value: unknown): value is { code?: unknown; userError?: unknown; origin?: unknown; message?: unknown } {
  return value != null;
}

function isLinearUserError(error: unknown): error is { message?: unknown } {
  return canReadRouteError(error) && (error.code === 'INVALID' || error.userError === true);
}

function hasCallbackErrorCode(error: unknown): error is Error & { code?: unknown } {
  return error instanceof Error;
}

function routeErrorMessage(cause: unknown) {
  if (!canReadRouteError(cause)) {
    throw new TypeError(process.versions.bun
      ? `${cause} is not an object (evaluating 'error.message')`
      : `Cannot read properties of ${cause} (reading 'message')`);
  }
  return cause.message;
}

function failLinearOperation<Cause>(res: Response, label: string, fallback: string, error: Cause) {
  console.error(`${label}:`, error);
  const message = routeErrorMessage(error);
  const detail = (isString(message) && message) || fallback;
  return problem(res, 500, 'OPERATION_FAILED', detail, { title: 'Host operation failed' });
}

function escapeHtml(value: string) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderLinearOAuthCallbackPage({ title, message, desktopReturn }: CallbackPage) {
  return `<!doctype html>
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
  a.return { display: inline-block; margin-top: 1.5rem; padding: 0.5rem 1.25rem; border-radius: 0.5rem;
             border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); color: inherit; text-decoration: none; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
${desktopReturn ? `<a class="return" href="ohpichamber://focus/linear-auth">Return to OhPiChamber</a>
<script>window.location.href = 'ohpichamber://focus/linear-auth';</script>` : ''}
</main>
</body>
</html>`;
}

export function registerLinearRoutes(app: Application) {
  let loadedLibraries: typeof linearLibraries | null = null;
  const getLinearLibraries = async () => {
    if (!loadedLibraries) {
      const { linearLibraries } = await import('./index.js');
      loadedLibraries = linearLibraries;
    }
    return loadedLibraries;
  };

  app.get('/linear/oauth/callback', async (req, res) => {
    const finish = (status: number, { title, message, desktopReturn = false }: CallbackPage) => {
      res.status(status).type('html').send(renderLinearOAuthCallbackPage({ title, message, desktopReturn }));
    };

    try {
      const libraries = await getLinearLibraries();
      const { consumeAuthorizationCallback } = libraries;
      const result = await consumeAuthorizationCallback({
        code: queryValue(req, 'code'),
        state: queryValue(req, 'state'),
        error: queryValue(req, 'error'),
        errorDescription: queryValue(req, 'error_description'),
      });

      await storeLinearAuthorization(libraries, result);

      return finish(200, {
        title: 'Authorization Complete',
        message: 'You can close this tab and return to OhPiChamber.',
        desktopReturn: result.origin === 'desktop',
      });
    } catch (error) {
      const code = hasCallbackErrorCode(error) ? error.code : '';
      const status = code === 'UNKNOWN_STATE' || code === 'MISSING_CODE' || code === 'ACCESS_DENIED'
        ? 400
        : 502;
      return finish(status, {
        title: 'Authorization Failed',
        message: error instanceof Error ? error.message : 'Linear authorization failed. Return to OhPiChamber and click Connect again.',
        desktopReturn: canReadRouteError(error) && error.origin === 'desktop',
      });
    }
  });

  app.get('/api/linear/auth/status', async (_req, res) => {
    try {
      const libraries = await getLinearLibraries();
      const status = await readLinearAuthStatus(libraries);
      if (libraries.isLinearSignInConfigured()) return res.json(status);
      return res.json({
        ...status,
        signIn: {
          reason: 'broker-url-missing',
          setting: LINEAR_SIGN_IN_SETTING,
          settingsKey: LINEAR_SIGN_IN_SETTINGS_KEY,
        },
      });
    } catch (error) {
      return failLinearOperation(res, 'Failed to get Linear auth status', 'Failed to get Linear auth status', error);
    }
  });

  app.post<RouteBody>('/api/linear/auth/start', parseJsonBody, async (req, res) => {
    try {
      const { startAuthorization } = await getLinearLibraries();
      const origin = req.body?.origin === 'desktop' ? 'desktop' : 'web';
      const payload = await startAuthorization({ origin });
      return res.json(payload);
    } catch (error) {
      const userFixable = canReadRouteError(error)
        && (error.code === 'LINEAR_CLIENT_ID_MISSING' || error.code === 'LINEAR_BROKER_NOT_CONFIGURED');
      if (!userFixable) console.error('Failed to start Linear authorization:', error);
      const rawMessage = routeErrorMessage(error);
      const message = (isString(rawMessage) && rawMessage) || 'Failed to start Linear authorization';
      if (userFixable && canReadRouteError(error)) {
        const reason = isString(error.code) ? error.code : 'LINEAR_AUTH_NOT_CONFIGURED';
        return problem(res, 400, 'INVALID_REQUEST', message, { details: { reason } });
      }
      return problem(res, 500, 'OPERATION_FAILED', message, { title: 'Host operation failed' });
    }
  });

  app.get('/api/linear/issues/list', async (req, res) => {
    try {
      const { listLinearIssues } = await getLinearLibraries();
      const result = await listLinearIssues({
        query: queryValue(req, 'query'),
        cursor: queryValue(req, 'cursor'),
        status: queryValue(req, 'status'),
        assignee: queryValue(req, 'assignee'),
        teamId: queryValue(req, 'teamId'),
        priority: queryValue(req, 'priority'),
      });
      return res.json(result);
    } catch (error) {
      return failLinearOperation(res, 'Failed to list Linear issues', 'Failed to list Linear issues', error);
    }
  });

  app.get('/api/linear/issues/get', async (req, res) => {
    try {
      const id = queryValue(req, 'id');
      if (!id) {
        return problem(res, 400, 'INVALID_REQUEST', 'id is required');
      }
      const { getLinearIssue } = await getLinearLibraries();
      const result = await getLinearIssue(id);
      return res.json(result);
    } catch (error) {
      return failLinearOperation(res, 'Failed to load Linear issue', 'Failed to load Linear issue', error);
    }
  });

  app.get('/api/linear/issues/states', async (req, res) => {
    try {
      const teamId = queryValue(req, 'teamId');
      if (!teamId) {
        return problem(res, 400, 'INVALID_REQUEST', 'teamId is required');
      }
      const { listLinearIssueStates } = await getLinearLibraries();
      const result = await listLinearIssueStates(teamId);
      return res.json(result);
    } catch (error) {
      if (isLinearUserError(error) && isString(error.message)) {
        return problem(res, 400, 'INVALID_REQUEST', error.message, { details: { reason: 'LINEAR_USER_ERROR' } });
      }
      return failLinearOperation(res, 'Failed to load Linear workflow states', 'Failed to load Linear workflow states', error);
    }
  });

  app.post<RouteBody>('/api/linear/issues/update', parseJsonBody, async (req, res) => {
    try {
      const { updateLinearIssue } = await getLinearLibraries();
      const result = await updateLinearIssue({
        id: req.body?.id,
        stateId: req.body?.stateId,
      });
      return res.json(result);
    } catch (error) {
      if (isLinearUserError(error) && isString(error.message)) {
        return problem(res, 400, 'INVALID_REQUEST', error.message, { details: { reason: 'LINEAR_USER_ERROR' } });
      }
      return failLinearOperation(res, 'Failed to update Linear issue', 'Failed to update Linear issue', error);
    }
  });

  app.get('/api/linear/mapping', async (_req, res) => {
    try {
      const {
        listLinearTeams,
        readStoredLinearMapping,
        mergeLinearMappingView,
        LinearMappingError,
      } = await getLinearLibraries();
      const teamsResult = await listLinearTeams();
      if (teamsResult.connected === false) {
        return res.json({ connected: false });
      }
      let stored;
      try {
        stored = readStoredLinearMapping();
      } catch (error) {
        if (error instanceof LinearMappingError && error.code === 'MALFORMED') {
          return problem(res, 500, 'OPERATION_FAILED', error.message, { title: 'Host operation failed', details: { reason: 'LINEAR_MAPPING_MALFORMED' } });
        }
        throw error;
      }
      return res.json({
        connected: true,
        ...mergeLinearMappingView(stored, teamsResult.teams),
      });
    } catch (error) {
      return failLinearOperation(res, 'Failed to load Linear mapping', 'Failed to load Linear mapping', error);
    }
  });

  app.put('/api/linear/mapping', parseJsonBody, async (req, res) => {
    try {
      const {
        getValidLinearAccessToken,
        listLinearTeams,
        setStoredLinearMapping,
        mergeLinearMappingView,
        LinearMappingError,
      } = await getLinearLibraries();
      const accessToken = await getValidLinearAccessToken();
      if (!accessToken) {
        return res.json({ connected: false });
      }
      let stored;
      try {
        stored = setStoredLinearMapping(req.body);
      } catch (error) {
        if (error instanceof LinearMappingError && error.code === 'INVALID') {
          return problem(res, 400, 'INVALID_REQUEST', error.message, { details: { reason: 'LINEAR_MAPPING_INVALID' } });
        }
        throw error;
      }
      const teamsResult = await listLinearTeams();
      if (teamsResult.connected === false) {
        return res.json({
          connected: true,
          ...mergeLinearMappingView(stored, []),
        });
      }
      return res.json({
        connected: true,
        ...mergeLinearMappingView(stored, teamsResult.teams),
      });
    } catch (error) {
      return failLinearOperation(res, 'Failed to save Linear mapping', 'Failed to save Linear mapping', error);
    }
  });

  app.post<RouteBody>('/api/linear/session-status', parseJsonBody, async (req, res) => {
    try {
      const { postLinearSessionStatus, LinearSessionStatusError } = await getLinearLibraries();
      try {
        const result = await postLinearSessionStatus({
          kind: req.body?.kind,
          sessionId: req.body?.sessionId,
          issueIdentifier: req.body?.issueIdentifier,
          sessionOrigin: req.body?.sessionOrigin,
        });
        return res.json(result);
      } catch (error) {
        if (error instanceof LinearSessionStatusError && error.code === 'INVALID') {
          return problem(res, 400, 'INVALID_REQUEST', error.message, { details: { reason: 'LINEAR_SESSION_STATUS_INVALID' } });
        }
        if (error instanceof LinearSessionStatusError && error.code === 'MALFORMED') {
          return problem(res, 500, 'OPERATION_FAILED', error.message, { title: 'Host operation failed', details: { reason: 'LINEAR_SESSION_STATUS_MALFORMED' } });
        }
        throw error;
      }
    } catch (error) {
      return failLinearOperation(res, 'Failed to post Linear session status', 'Failed to post Linear session status', error);
    }
  });

  app.get('/api/linear/preferences', async (_req, res) => {
    try {
      const { getLinearSessionCommentsEnabled } = await getLinearLibraries();
      return res.json({ sessionComments: getLinearSessionCommentsEnabled() });
    } catch (error) {
      return failLinearOperation(res, 'Failed to load Linear preferences', 'Failed to load Linear preferences', error);
    }
  });

  app.put<RouteBody>('/api/linear/preferences', parseJsonBody, async (req, res) => {
    try {
      const sessionComments = req.body?.sessionComments;
      if (sessionComments !== true && sessionComments !== false) {
        return problem(res, 400, 'INVALID_REQUEST', 'sessionComments must be a boolean');
      }
      const { setLinearSessionCommentsEnabled } = await getLinearLibraries();
      return res.json({ sessionComments: setLinearSessionCommentsEnabled(sessionComments) });
    } catch (error) {
      return failLinearOperation(res, 'Failed to save Linear preferences', 'Failed to save Linear preferences', error);
    }
  });

  app.post<RouteBody>('/api/linear/auth/activate', parseJsonBody, async (req, res) => {
    try {
      const {
        activateLinearAuth,
        getLinearAuth,
        getLinearAuthWorkspaces,
        toLinearPublicStatus,
      } = await getLinearLibraries();
      const organizationId = readTrimmedString(req.body?.organizationId);
      if (!organizationId) {
        return problem(res, 400, 'INVALID_REQUEST', 'organizationId is required');
      }
      const activated = activateLinearAuth(organizationId);
      if (!activated) {
        return problem(res, 404, 'NOT_FOUND', 'Linear workspace not found');
      }
      const auth = getLinearAuth();
      if (!auth) {
        return res.json({ connected: false });
      }
      return res.json(toLinearPublicStatus(auth, getLinearAuthWorkspaces()));
    } catch (error) {
      return failLinearOperation(res, 'Failed to switch Linear workspace', 'Failed to switch Linear workspace', error);
    }
  });

  app.delete('/api/linear/auth', async (_req, res) => {
    try {
      const removed = await disconnectCurrentLinearWorkspace(await getLinearLibraries());
      return res.json({ success: true, removed });
    } catch (error) {
      return failLinearOperation(res, 'Failed to disconnect Linear', 'Failed to disconnect Linear', error);
    }
  });
}
