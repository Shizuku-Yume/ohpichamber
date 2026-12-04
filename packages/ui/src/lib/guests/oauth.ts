import { z } from 'zod';

import {
  resolveHostRequestErrorCode,
  type GuestConnection,
  type GuestRequest,
  type GuestRequestResult,
  type GuestSettings,
  type HostRequestErrorCode,
} from 'ohpichamber-sdk';

import { readHostProblem } from '@/lib/hostProblem';
import { runtimeFetch } from '@/lib/runtime-fetch';

const SETTING_KEY = /^[a-z][a-z0-9-]*$/;

const statusSchema = z.object({
  connected: z.boolean(),
  account: z.string(),
  hasClient: z.boolean(),
  settings: z.record(z.string().regex(SETTING_KEY), z.string()),
  secretsSet: z.array(z.string()).optional().default([]),
  redirectUri: z.string().optional(),
});

const startSchema = z.object({
  authorizationUrl: z.string().min(1),
});

const requestResultSchema = z.object({
  status: z.number().int().min(100).max(599),
  body: z.string(),
});

export type GuestRequestProxyResult =
  | { ok: true; result: GuestRequestResult }
  | { ok: false; code: HostRequestErrorCode; message: string };

const requestFailed = (code: HostRequestErrorCode, message: string): GuestRequestProxyResult => ({
  ok: false,
  code,
  message,
});

export const parseGuestRequestProxyResponse = async (
  response: Response,
): Promise<GuestRequestProxyResult> => {
  if (!response.ok) {
    const problem = await readHostProblem(response);
    if (!problem) {
      return requestFailed('HOST_REJECTED', 'Request failed.');
    }
    const reason = typeof problem.details?.reason === 'string' ? problem.details.reason : undefined;
    return requestFailed(resolveHostRequestErrorCode(reason), problem.detail);
  }
  const parsed = requestResultSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    return requestFailed('HOST_REJECTED', 'Request failed.');
  }
  return { ok: true, result: parsed.data };
};

export type GuestOauthStatus = {
  connection: GuestConnection;
  settings: GuestSettings;
  secretsSet: string[];
  hasClient: boolean;
  redirectUri: string;
};

const toStatus = (parsed: z.infer<typeof statusSchema>): GuestOauthStatus => ({
  connection: { connected: parsed.connected, account: parsed.account },
  settings: parsed.settings,
  secretsSet: parsed.secretsSet,
  hasClient: parsed.hasClient,
  redirectUri: parsed.redirectUri ?? '',
});

const parseStatus = async (response: Response): Promise<GuestOauthStatus | null> => {
  if (!response.ok) {
    return null;
  }
  const parsed = statusSchema.safeParse(await response.json().catch(() => null));
  return parsed.success ? toStatus(parsed.data) : null;
};

export const loadGuestOauthStatus = async (guestId: string): Promise<GuestOauthStatus | null> => {
  try {
    return await parseStatus(await runtimeFetch(`/api/guests/${guestId}/oauth/status`));
  } catch {
    return null;
  }
};

type GuestOauthClientBody = {
  clientId: string;
  clientSecret?: string;
};

export const saveGuestOauthClient = async (
  guestId: string,
  clientId: string,
  clientSecret?: string,
): Promise<GuestOauthStatus | null> => {
  const body: GuestOauthClientBody = { clientId };
  if (clientSecret) {
    body.clientSecret = clientSecret;
  }
  try {
    return await parseStatus(await runtimeFetch(`/api/guests/${guestId}/oauth/client`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
  } catch {
    return null;
  }
};

export const saveGuestAccessToken = async (
  guestId: string,
  token: string,
  username?: string,
): Promise<GuestOauthStatus | null> => {
  try {
    return await parseStatus(await runtimeFetch(`/api/guests/${guestId}/token`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(username ? { token, username } : { token }),
    }));
  } catch {
    return null;
  }
};

export const saveGuestSettings = async (
  guestId: string,
  settings: GuestSettings,
): Promise<GuestOauthStatus | null> => {
  try {
    return await parseStatus(await runtimeFetch(`/api/guests/${guestId}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }));
  } catch {
    return null;
  }
};

export const startGuestOauth = async (guestId: string): Promise<string | null> => {
  try {
    const response = await runtimeFetch(`/api/guests/${guestId}/oauth/start`, { method: 'POST' });
    if (!response.ok) {
      return null;
    }
    const parsed = startSchema.safeParse(await response.json().catch(() => null));
    return parsed.success ? parsed.data.authorizationUrl : null;
  } catch {
    return null;
  }
};

export const disconnectGuestOauth = async (guestId: string): Promise<GuestOauthStatus | null> => {
  try {
    return await parseStatus(await runtimeFetch(`/api/guests/${guestId}/oauth`, { method: 'DELETE' }));
  } catch {
    return null;
  }
};

export const AUTHORIZATION_WATCH_MS = 3 * 60_000;
export const AUTHORIZATION_POLL_MS = 1_500;

export const guestAuthorizationCompleted = (
  previous: GuestOauthStatus['connection'],
  next: GuestOauthStatus['connection'],
): boolean => {
  if (!next.connected) {
    return false;
  }
  if (!previous.connected) {
    return true;
  }
  return next.account !== previous.account;
};

export const proxyGuestRequest = async (
  guestId: string,
  request: GuestRequest,
): Promise<GuestRequestProxyResult> => {
  try {
    const response = await runtimeFetch(`/api/guests/${guestId}/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    return parseGuestRequestProxyResponse(response);
  } catch {
    return requestFailed('HOST_REJECTED', 'Request failed.');
  }
};
