import crypto from 'crypto';
import type { Request } from '../shared/http-contracts.js';
import { sourceControlProviderDescriptors } from '../source-control/provider-descriptors.js';
import { isString } from '../shared/guards.js';
import type { AuthRequest } from './auth-request.js';
import type { AuthContext, ClientAuthentication, UiAuthOptions } from './ui-auth.js';

interface UrlAuthEntry {
  sessionToken: string;
  expiresAt: number;
}

const URL_AUTH_TOKEN_TTL_MS = 60 * 1000;
const URL_AUTH_TOKEN_PREFIX = 'oc_url_';

export const getBearerTokenFromRequest = (req: Partial<Pick<Request, 'headers'>> | null | undefined) => {
  const header = req?.headers?.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  if (isString(value)) {
    const match = value.match(/^Bearer\s+(.+)$/i);
    const token = match?.[1]?.trim() || '';
    if (token) return token;
  }
  return null;
};

const getUrlAuthTokenFromRequest = (req: AuthRequest) => {
  const queryToken = req?.query?.oc_url_token;
  let token = Array.isArray(queryToken) ? queryToken[0] : queryToken;
  if (!isString(token) && req?.url !== undefined) {
    try {
      token = new URL(req.url, 'http://localhost').searchParams.get('oc_url_token') || undefined;
    } catch {
      token = undefined;
    }
  }
  if (isString(token) && token.trim()) return token.trim();
  return null;
};

const getRequestPathname = (req: AuthRequest) => {
  const rawUrl = req?.originalUrl || req?.url;
  if (rawUrl) {
    try {
      return new URL(rawUrl, 'http://localhost').pathname;
    } catch {
      void 0;
    }
  }
  if (req?.baseUrl && req.path) {
    return `${req.baseUrl}${req.path}`.replace(/\/+/g, '/');
  }
  if (req?.path) return req.path;
  return '';
};

const isWebSocketUpgrade = (req: AuthRequest) => {
  const upgrade = req?.headers?.upgrade;
  const upgradeValue = Array.isArray(upgrade) ? upgrade[0] : upgrade;
  return String(upgradeValue || '').toLowerCase() === 'websocket';
};

const MARKDOWN_IMAGE_GRANT_PATH = /^\/api\/ohpichamber\/sessions\/[^/]+\/markdown-image-grants\/[^/]+\/raw$/;

const isUrlAuthReadableHttpPath = (pathname: string) => {
  return pathname === '/api/event'
    || pathname === '/api/global/event'
    || pathname === '/api/ohpichamber/events'
    || pathname === '/api/ohpichamber/realtime-proxy/sse'
    || pathname === '/api/notifications/stream'
    || pathname === '/api/fs/raw'
    || sourceControlProviderDescriptors.list().some((provider) => provider.capabilities.uploads && pathname.startsWith(`/api/source-control/${provider.id}/uploads/`))
    || pathname.startsWith('/api/preview/proxy/')
    || /^\/api\/projects\/[^/]+\/icon$/.test(pathname)
    || MARKDOWN_IMAGE_GRANT_PATH.test(pathname);
};

const isUrlAuthWebSocketPath = (pathname: string) => {
  return pathname === '/api/event/ws'
    || pathname === '/api/global/event/ws'
    || pathname === '/api/ohpichamber/realtime-proxy/ws'
    || pathname === '/api/terminal/ws'
    || pathname === '/api/dictation/ws'
    || pathname === '/api/dev-tunnel'
    || pathname.startsWith('/api/preview/proxy/');
};

const canUseUrlAuthTokenForRequest = (req: AuthRequest) => {
  const method = req?.method !== undefined ? req.method.toUpperCase() : 'GET';
  const pathname = getRequestPathname(req);
  if (isWebSocketUpgrade(req)) {
    return isUrlAuthWebSocketPath(pathname);
  }
  return method === 'GET' && isUrlAuthReadableHttpPath(pathname);
};

export function createClientCredentials(clientAuthController: UiAuthOptions['clientAuthController']) {
  const urlAuthTokens = new Map<string, UrlAuthEntry>();

  const sweepUrlAuthTokens = () => {
    const now = Date.now();
    for (const [token, entry] of urlAuthTokens.entries()) {
      if (!entry || entry.expiresAt <= now) {
        urlAuthTokens.delete(token);
      }
    }
  };

  const issueUrlAuthTokenForSession = (sessionToken: string) => {
    sweepUrlAuthTokens();
    const token = `${URL_AUTH_TOKEN_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
    const expiresAt = Date.now() + URL_AUTH_TOKEN_TTL_MS;
    urlAuthTokens.set(token, { sessionToken, expiresAt });
    return { token, expiresAt, expiresIn: URL_AUTH_TOKEN_TTL_MS };
  };

  const authenticateUrlAuthToken = (req: AuthRequest) => {
    const token = getUrlAuthTokenFromRequest(req);
    if (!token || !token.startsWith(URL_AUTH_TOKEN_PREFIX)) return null;
    const entry = urlAuthTokens.get(token);
    if (!entry || entry.expiresAt <= Date.now()) {
      urlAuthTokens.delete(token);
      return null;
    }
    if (!canUseUrlAuthTokenForRequest(req)) return null;
    return { ok: true, sessionToken: entry.sessionToken || 'url:authenticated' };
  };

  const authenticateClientRequest = async (req: AuthRequest, { allowUrlToken = true } = {}): Promise<ClientAuthentication | null> => {
    if (allowUrlToken) {
      const urlAuth = authenticateUrlAuthToken(req);
      if (urlAuth) return urlAuth;
    }
    const token = getBearerTokenFromRequest(req);
    if (!token || !clientAuthController?.authenticateBearerToken) {
      return null;
    }
    try {
      const result = await clientAuthController.authenticateBearerToken(token, req);
      if (result?.ok) {
        return result;
      }
      return null;
    } catch {
      return null;
    }
  };

  const clientSessionToken = (clientAuth: ClientAuthentication) => {
    const raw = clientAuth?.sessionToken || clientAuth?.clientId || clientAuth?.id;
    if (raw !== undefined && (raw.startsWith('client:') || raw.startsWith('url:'))) return raw;
    return raw !== undefined && raw.length > 0 ? `client:${raw}` : 'client:authenticated';
  };

  const clientAuthClientId = (clientAuth: ClientAuthentication) => {
    const raw = clientAuth?.client?.id || clientAuth?.clientId || clientAuth?.id || clientAuth?.sessionToken;
    if (raw === undefined || raw.length === 0) return null;
    return raw.startsWith('client:') ? raw.slice('client:'.length) : raw;
  };

  const clientAuthContext = (clientAuth: ClientAuthentication): AuthContext => ({
    type: 'client',
    token: clientSessionToken(clientAuth),
    clientId: clientAuthClientId(clientAuth),
    client: clientAuth?.client || null,
  });

  return {
    authenticateClientRequest,
    authenticateUrlAuthToken,
    issueUrlAuthTokenForSession,
    clientSessionToken,
    clientAuthContext,
    clearUrlTokens: () => urlAuthTokens.clear(),
  };
}
