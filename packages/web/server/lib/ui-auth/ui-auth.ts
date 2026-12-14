import crypto from 'crypto';
import type { Request, Response, NextFunction, RequestHandler } from '../shared/http-contracts.js';
import type { BearerRequest, ClientInput, CreatedClient, RemoteClient } from '../client-auth/contracts.js';
import type { PasskeyOptions } from './ui-passkeys.js';
import { isString } from '../shared/guards.js';
import { problem } from '../shared/http-problem.js';
import { createUiPasskeys } from './ui-passkeys.js';
import { createClientCredentials, getBearerTokenFromRequest } from './client-credentials.js';
import { createSignedSessions } from './signed-sessions.js';
import { createPasskeyHandlers } from './passkey-handlers.js';
import { admitLoginAttempt, clearRateLimit, disposeLoginRateLimit, recordFailedAttempt, startRateLimitCleanup } from './login-rate-limit.js';
import { isTrustedDeviceRequest, readBody, type AuthRequest, type CookieResponse, type SessionCreated } from './auth-request.js';

export { getBearerTokenFromRequest };

export interface ClientAuthentication {
  ok: boolean;
  sessionToken?: string;
  clientId?: string;
  id?: string;
  client?: RemoteClient;
}

export interface UiAuthOptions {
  password?: unknown;
  cookieName?: string;
  sessionTtlMs?: number;
  trustedSessionTtlMs?: number;
  readSettingsFromDiskMigrated?: PasskeyOptions['readSettingsFromDiskMigrated'];
  clientAuthController?: {
    authenticateBearerToken?: (token: string, req: BearerRequest) => Promise<ClientAuthentication | null>;
    createClient?: (input: ClientInput) => Promise<CreatedClient>;
  } | null;
  requireClientAuth?: boolean;
}

export interface AuthContext {
  type: 'session' | 'client';
  token: string | null | undefined;
  clientId?: string | null;
  client?: RemoteClient | null;
}

const SESSION_COOKIE_NAME = 'oc_ui_session';
const HOUR_MS = 60 * 60 * 1000;

export const readSessionTtlMs = (raw: string | undefined, unitMs: number, fallbackMs: number) => {
  const value = Number(String(raw ?? '').trim());
  return Number.isFinite(value) && value > 0 ? Math.round(value * unitMs) : fallbackMs;
};

const SESSION_TTL_MS = readSessionTtlMs(process.env.OHPICHAMBER_UI_SESSION_TTL_HOURS, HOUR_MS, 12 * HOUR_MS);
const TRUSTED_DEVICE_SESSION_TTL_MS = readSessionTtlMs(
  process.env.OHPICHAMBER_UI_TRUSTED_SESSION_TTL_DAYS,
  24 * HOUR_MS,
  7 * 24 * HOUR_MS,
);

const normalizePassword = (candidate: UiAuthOptions['password']) => {
  if (!isString(candidate)) {
    return '';
  }
  return candidate.normalize().trim();
};

export const createUiAuth = ({
  password,
  cookieName = SESSION_COOKIE_NAME,
  sessionTtlMs = SESSION_TTL_MS,
  trustedSessionTtlMs = TRUSTED_DEVICE_SESSION_TTL_MS,
  readSettingsFromDiskMigrated,
  clientAuthController = null,
  requireClientAuth = false,
}: UiAuthOptions = {}) => {
  const normalizedPassword = normalizePassword(password);
  const {
    authenticateClientRequest, authenticateUrlAuthToken, issueUrlAuthTokenForSession,
    clientSessionToken, clientAuthContext, clearUrlTokens,
  } = createClientCredentials(clientAuthController);
  const sessions = createSignedSessions({ cookieName, sessionTtlMs, trustedSessionTtlMs, normalizedPassword });
  const { resolveSessionTtlMs, getTokenFromRequest, isSessionValid, issueSession, clearSessionCookie } = sessions;

  if (!normalizedPassword) {
    const passwordlessSessionToken = (req: AuthRequest) => getBearerTokenFromRequest(req) || getTokenFromRequest(req);
    const ensureSessionToken = async (req: AuthRequest, res: CookieResponse): Promise<string> => {
      const token = passwordlessSessionToken(req);
      if (!requireClientAuth && token && await isSessionValid(token)) {
        return token;
      }
      return issueSession(req, res);
    };

    const requireAuth: RequestHandler = async (req, res, next) => {
      if (!requireClientAuth) {
        return next();
      }
      if (req.method === 'OPTIONS') {
        return next();
      }
      const clientAuth = await authenticateClientRequest(req);
      if (clientAuth) {
        return next();
      }
      return problem(res, 401, 'UNAUTHORIZED', 'Client authentication required', { details: { locked: true, clientAuthRequired: true } });
    };

    const requireSessionAuth: RequestHandler = async (req, res, next) => {
      if (!requireClientAuth) {
        return next();
      }
      if (req.method === 'OPTIONS') {
        return next();
      }
      return problem(res, 401, 'UNAUTHORIZED', 'UI session authentication required', { details: { locked: true } });
    };

    const resolveAuthContext = async (
      req: AuthRequest,
      res: CookieResponse,
      { allowClientAuth = true, allowUrlToken = true, allowAnonymousSession = true }: {
        allowClientAuth?: boolean;
        allowUrlToken?: boolean;
        allowAnonymousSession?: boolean;
      } = {},
    ): Promise<AuthContext | null> => {
      const token = passwordlessSessionToken(req);
      if (!requireClientAuth && token && await isSessionValid(token)) {
        return { type: 'session', token };
      }
      if (allowClientAuth) {
        const clientAuth = await authenticateClientRequest(req, { allowUrlToken });
        if (clientAuth) return clientAuthContext(clientAuth);
      }
      if (allowAnonymousSession && !requireClientAuth) {
        const issued = await ensureSessionToken(req, res);
        return { type: 'session', token: issued };
      }
      return null;
    };

    return {
      enabled: false,
      requireAuth,
      requireSessionAuth,
      resolveAuthContext,
      handleSessionStatus: async (req: Request, res: Response) => {
        if (requireClientAuth) {
          const clientAuth = await authenticateClientRequest(req);
          if (clientAuth) {
            return res.json({ authenticated: true, disabled: true, scope: 'client' });
          }
          return res.status(401).json({ authenticated: false, locked: true, ...(requireClientAuth ? { clientAuthRequired: true } : { disabled: true }) });
        }
        const token = passwordlessSessionToken(req);
        if (token && !await isSessionValid(token)) {
          const clientAuth = await authenticateClientRequest(req, { allowUrlToken: false });
          if (clientAuth) {
            return res.json({ authenticated: true, disabled: true, scope: 'client' });
          }
          return res.status(401).json({ authenticated: false, locked: true, disabled: true });
        }
        await ensureSessionToken(req, res);
        res.json({ authenticated: true, disabled: true });
      },
      handleSessionCreate: async (req: Request, res: Response) => {
        const body = readBody(req);
        if (requireClientAuth || body?.issueSessionToken !== true) {
          return problem(res, 400, 'INVALID_REQUEST', 'UI password not configured');
        }
        const sessionToken = await issueSession(req, res, { trustDevice: isTrustedDeviceRequest(body?.trustDevice) });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ authenticated: true, disabled: true, sessionToken });
      },
      handleUrlAuthToken: async (req: Request, res: Response) => {
        const clientAuth = await authenticateClientRequest(req, { allowUrlToken: false });
        if (clientAuth) {
          res.setHeader('Cache-Control', 'no-store');
          return res.json(issueUrlAuthTokenForSession(clientSessionToken(clientAuth)));
        }
        if (requireClientAuth) {
          return problem(res, 401, 'UNAUTHORIZED', 'Client authentication required', { details: { locked: true, clientAuthRequired: true } });
        }
        const sessionToken = await ensureSessionToken(req, res);
        res.setHeader('Cache-Control', 'no-store');
        return res.json(issueUrlAuthTokenForSession(sessionToken));
      },
      handlePasskeyStatus: (_req: Request, res: Response) => {
        res.json({ enabled: false, hasPasskeys: false, passkeyCount: 0, rpID: null });
      },
      handlePasskeyRegistrationOptions: (_req: Request, res: Response) => {
        problem(res, 400, 'INVALID_REQUEST', 'UI password not configured');
      },
      handlePasskeyRegistrationVerify: (_req: Request, res: Response) => {
        problem(res, 400, 'INVALID_REQUEST', 'UI password not configured');
      },
      handlePasskeyAuthenticationOptions: (_req: Request, res: Response) => {
        problem(res, 400, 'INVALID_REQUEST', 'UI password not configured');
      },
      handlePasskeyAuthenticationVerify: (_req: Request, res: Response) => {
        problem(res, 400, 'INVALID_REQUEST', 'UI password not configured');
      },
      handlePasskeyList: (_req: Request, res: Response) => {
        res.json({ passkeys: [] });
      },
      handlePasskeyRevoke: (_req: Request, res: Response) => {
        problem(res, 400, 'INVALID_REQUEST', 'UI password not configured');
      },
      handlePasskeyRename: (_req: Request, res: Response) => {
        problem(res, 400, 'INVALID_REQUEST', 'UI password not configured');
      },
      handleResetAuth: (_req: Request, res: Response) => {
        problem(res, 400, 'INVALID_REQUEST', 'UI password not configured');
      },
      ensureSessionToken: async (req: AuthRequest, res: CookieResponse) => {
        const clientAuth = await authenticateClientRequest(req);
        if (clientAuth) return clientSessionToken(clientAuth);
        return ensureSessionToken(req, res);
      },
      dispose: () => {

      },
    };
  }

  const salt = crypto.randomBytes(16);
  let expectedHash: Buffer | null = null;
  const readExpectedHash = () => expectedHash ??= crypto.scryptSync(normalizedPassword, salt, 64);
  let passwordBinding = sessions.passwordBinding();
  let passkeyController = createUiPasskeys({
    passwordBinding,
    readSettingsFromDiskMigrated,
  });

  const rebuildPasskeyController = () => {
    passkeyController.dispose();
    passwordBinding = sessions.passwordBinding();
    passkeyController = createUiPasskeys({
      passwordBinding,
      readSettingsFromDiskMigrated,
    });
  };

  const rotateJwtSecret = () => {
    sessions.rotateSigningSecret();
    clearUrlTokens();
    rebuildPasskeyController();
  };

  const verifyPassword = (candidate: string) => {
    if (!candidate) {
      return false;
    }
    const normalizedCandidate = normalizePassword(candidate);
    if (!normalizedCandidate) {
      return false;
    }
    try {
      const candidateHash = crypto.scryptSync(normalizedCandidate, salt, 64);
      return crypto.timingSafeEqual(candidateHash, readExpectedHash());
    } catch {
      return false;
    }
  };

  startRateLimitCleanup();

  const respondUnauthorized = (req: Request, res: Response) => {
    if (req.headers.accept?.includes('application/json') || req.path?.startsWith('/api')) {
      problem(res, 401, 'UNAUTHORIZED', 'UI authentication required', { details: { locked: true } });
    } else {
      res.status(401);
      res.type('text/plain').send('Authentication required');
    }
  };

  const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') {
      return next();
    }
    const token = getTokenFromRequest(req);
    if (await isSessionValid(token)) {
      return next();
    }
    const clientAuth = await authenticateClientRequest(req);
    if (clientAuth) {
      return next();
    }
    clearSessionCookie(req, res);
    return respondUnauthorized(req, res);
  };

  const requireSessionAuth = async (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') {
      return next();
    }
    const token = getTokenFromRequest(req);
    if (await isSessionValid(token)) {
      return next();
    }
    clearSessionCookie(req, res);
    return respondUnauthorized(req, res);
  };

  const handleSessionStatus = async (req: Request, res: Response) => {
    const authorization = req.headers?.authorization;
    const hasBearer = isString(authorization) && authorization.toLowerCase().startsWith('bearer ');
    if (hasBearer) {
      const clientAuth = await authenticateClientRequest(req, { allowUrlToken: false });
      if (clientAuth) {
        res.json({ authenticated: true, scope: 'client' });
        return;
      }
      res.status(401).json({ authenticated: false, locked: true });
      return;
    }
    const token = getTokenFromRequest(req);
    if (await isSessionValid(token)) {
      res.json({ authenticated: true });
      return;
    }
    const clientAuth = await authenticateClientRequest(req);
    if (clientAuth) {
      res.json({ authenticated: true, scope: 'client' });
      return;
    }
    clearSessionCookie(req, res);
    res.status(401).json({ authenticated: false, locked: true });
  };

  const resolveAuthenticatedSessionToken = async (req: AuthRequest, { allowUrlToken = true } = {}) => {
    const token = getTokenFromRequest(req);
    if (await isSessionValid(token)) {
      return token;
    }
    const clientAuth = await authenticateClientRequest(req, { allowUrlToken });
    return clientAuth ? clientSessionToken(clientAuth) : null;
  };

  const resolveAuthContext = async (req: AuthRequest, _res: CookieResponse, { allowClientAuth = true, allowUrlToken = true } = {}): Promise<AuthContext | null> => {
    const token = getTokenFromRequest(req);
    if (await isSessionValid(token)) {
      return { type: 'session', token };
    }
    if (!allowClientAuth) return null;
    const clientAuth = await authenticateClientRequest(req, { allowUrlToken });
    return clientAuth ? clientAuthContext(clientAuth) : null;
  };

  const handleUrlAuthToken = async (req: Request, res: Response) => {
    const sessionToken = await resolveAuthenticatedSessionToken(req, { allowUrlToken: false });
    if (!sessionToken) {
      clearSessionCookie(req, res);
      return respondUnauthorized(req, res);
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.json(issueUrlAuthTokenForSession(sessionToken));
  };

  const handleSessionCreate = async (req: Request, res: Response) => {
    if (!(await admitLoginAttempt(req, res))) {
      return;
    }

    const body = readBody(req);
    const candidate = isString(body?.password) ? body.password : '';
    if (!verifyPassword(candidate)) {
      await recordFailedAttempt(req);
      clearSessionCookie(req, res);
      problem(res, 401, 'UNAUTHORIZED', 'Invalid credentials');
      return;
    }

    await clearRateLimit(req);

    const trustDevice = isTrustedDeviceRequest(body?.trustDevice);
    const ttlMs = resolveSessionTtlMs(trustDevice);
    await issueSession(req, res, { trustDevice });
    let clientTokenResult: CreatedClient | null = null;
    if (body?.issueClientToken === true && clientAuthController?.createClient) {
      clientTokenResult = await clientAuthController.createClient({
        fallbackLabel: body?.clientLabel,
        expiresAt: new Date(Date.now() + ttlMs).toISOString(),
        clientKind: body?.clientKind,
        dedupeKey: body?.dedupeKey,
        authMethod: 'password',
        deviceName: body?.deviceName,
        devicePlatform: body?.devicePlatform,
        deviceModel: body?.deviceModel,
        appVersion: body?.appVersion,
      });
    }
    res.setHeader('Cache-Control', 'no-store');
    const result: SessionCreated = { authenticated: true };
    if (clientTokenResult?.token) {
      result.clientToken = clientTokenResult.token;
      result.client = clientTokenResult.client;
    }
    res.json(result);
  };

  const passkeyHandlers = createPasskeyHandlers({
    getPasskeys: () => passkeyController,
    clientAuthController,
    sessions,
    rotateJwtSecret,
  });

  const dispose = () => {
    disposeLoginRateLimit();
    passkeyController.dispose();
  };

  return {
    enabled: true,
    requireAuth,
    requireSessionAuth,
    resolveAuthContext,
    handleSessionStatus,
    handleSessionCreate,
    handleUrlAuthToken,
    ...passkeyHandlers,
    ensureSessionToken: (req: AuthRequest, _res: CookieResponse) => {
      const urlAuth = authenticateUrlAuthToken(req);
      if (urlAuth) return clientSessionToken(urlAuth);
      return resolveAuthenticatedSessionToken(req);
    },
    dispose,
  };
};
