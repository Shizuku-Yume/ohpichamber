import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import type { Request, Response } from '../shared/http-contracts.js';
import { isString } from '../shared/guards.js';
import { sessionCookieNameForRequest } from './session-cookie.js';
import type { AuthRequest, CookieResponse } from './auth-request.js';

let josePending: Promise<typeof import('jose')> | undefined;
const loadJose = () => {
  josePending ??= import('jose');
  return josePending;
};

const isSecureRequest = (req: AuthRequest) => {
  if (req.secure) {
    return true;
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (isString(forwardedProto)) {
    const firstProto = forwardedProto.split(',')[0]?.trim().toLowerCase();
    return firstProto === 'https';
  }
  return false;
};

const parseCookies = (cookieHeader: Request['headers']['cookie']): Record<string, string> => {
  if (!cookieHeader || !isString(cookieHeader)) {
    return {};
  }

  return cookieHeader.split(';').reduce<Record<string, string>>((acc, segment) => {
    const [name, ...rest] = segment.split('=');
    if (!name) {
      return acc;
    }
    const key = name.trim();
    if (!key) {
      return acc;
    }
    const value = rest.join('=').trim();
    try {
      acc[key] = decodeURIComponent(value || '');
    } catch {
      acc[key] = value || '';
    }
    return acc;
  }, {});
};

const buildCookie = ({
  name,
  value,
  maxAge,
  secure,
}: { name: string; value: string; maxAge: number; secure: boolean }) => {
  const attributes = [
    `${name}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
  ];

  attributes.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);

  const expires = maxAge === 0
    ? 'Thu, 01 Jan 1970 00:00:00 GMT'
    : new Date(Date.now() + maxAge * 1000).toUTCString();

  attributes.push(`Expires=${expires}`);

  if (secure) {
    attributes.push('Secure');
  }

  return attributes.join('; ');
};

const OHPICHAMBER_DATA_DIR = process.env.OHPICHAMBER_DATA_DIR
  ? path.resolve(process.env.OHPICHAMBER_DATA_DIR)
  : path.join(os.homedir(), '.config', 'ohpichamber');
const JWT_SECRET_FILE = path.join(OHPICHAMBER_DATA_DIR, 'jwt-secret');

function getOrCreateJwtSecret() {
  const envSecret = process.env.OPENCODE_JWT_SECRET;
  if (envSecret) {
    return new TextEncoder().encode(envSecret);
  }

  try {
    if (fs.existsSync(JWT_SECRET_FILE)) {
      return new TextEncoder().encode(fs.readFileSync(JWT_SECRET_FILE, 'utf8').trim());
    }
  } catch {
    console.warn('[JWT] Failed to read the Host session signing secret');
  }

  const secret = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(OHPICHAMBER_DATA_DIR, { recursive: true });
    fs.writeFileSync(JWT_SECRET_FILE, secret, { mode: 0o600 });
    console.log('[JWT] Generated and persisted the Host session signing secret');
  } catch {
    console.warn('[JWT] Failed to persist the Host session signing secret');
  }

  return new TextEncoder().encode(secret);
}

function persistJwtSecret(secret: string) {
  if (process.env.OPENCODE_JWT_SECRET) {
    const error: Error & { statusCode?: number } = new Error('Global sign-out is unavailable while OPENCODE_JWT_SECRET is set');
    error.statusCode = 400;
    throw error;
  }

  fs.mkdirSync(OHPICHAMBER_DATA_DIR, { recursive: true });
  fs.writeFileSync(JWT_SECRET_FILE, secret, { mode: 0o600 });
  return new TextEncoder().encode(secret);
}

interface SessionOptions {
  cookieName: string;
  sessionTtlMs: number;
  trustedSessionTtlMs: number;
  normalizedPassword: string;
}

export function createSignedSessions({ cookieName, sessionTtlMs, trustedSessionTtlMs, normalizedPassword }: SessionOptions) {
  let jwtSecret = getOrCreateJwtSecret();
  const resolveSessionTtlMs = (trustDevice: boolean) => (trustDevice ? trustedSessionTtlMs : sessionTtlMs);
  const getTokenFromRequest = (req: AuthRequest): string | null => {
    const cookies = parseCookies(req.headers.cookie);
    const name = sessionCookieNameForRequest(req, cookieName);
    if (cookies[name]) {
      return cookies[name];
    }
    return null;
  };

  const setSessionCookie = (req: AuthRequest, res: CookieResponse, token: string, ttlMs: number) => {
    if (res === null) {
      throw new TypeError('setSessionCookie requires a response object');
    }
    const secure = isSecureRequest(req);
    const maxAgeSeconds = Math.floor(ttlMs / 1000);
    const header = buildCookie({
      name: sessionCookieNameForRequest(req, cookieName),
      value: encodeURIComponent(token),
      maxAge: maxAgeSeconds,
      secure,
    });
    res.setHeader('Set-Cookie', header);
  };

  const isSessionValid = async (token: string | null) => {
    if (!token) {
      return false;
    }
    try {
      const { jwtVerify } = await loadJose();
      const { payload } = await jwtVerify(token, jwtSecret);
      return payload.type === (normalizedPassword ? 'ui-session' : 'ui-passwordless');
    } catch {
      return false;
    }
  };

  const issueSession = async (req: AuthRequest, res: CookieResponse, { trustDevice = false } = {}) => {
    const ttlMs = resolveSessionTtlMs(trustDevice);
    const { SignJWT } = await loadJose();
    const token = await new SignJWT({ type: normalizedPassword ? 'ui-session' : 'ui-passwordless' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime(ttlMs / 1000 + 's')
      .sign(jwtSecret);
    setSessionCookie(req, res, token, ttlMs);
    return token;
  };

  const clearSessionCookie = (req: AuthRequest, res: Response) => {
    const secure = isSecureRequest(req);
    const header = buildCookie({
      name: sessionCookieNameForRequest(req, cookieName),
      value: '',
      maxAge: 0,
      secure,
    });
    res.setHeader('Set-Cookie', header);
  };

  const passwordBinding = () => crypto.createHmac('sha256', jwtSecret).update(normalizedPassword).digest('hex');
  const rotateSigningSecret = () => {
    const nextSecret = crypto.randomBytes(32).toString('hex');
    jwtSecret = persistJwtSecret(nextSecret);
  };

  return {
    resolveSessionTtlMs,
    getTokenFromRequest,
    isSessionValid,
    issueSession,
    clearSessionCookie,
    passwordBinding,
    rotateSigningSecret,
  };
}
