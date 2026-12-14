import { z } from 'zod';

import { isCapacitorApp } from '@/lib/platform';
import { addRuntimeProxyHeaders, fetchBypassingRuntimeBridge } from '@/lib/runtime-fetch';

import { recordMobileConnectDebug } from './mobileConnectionDebug';
import { logDetail } from './mobileSecureStorage';

export const MOBILE_CONNECT_TIMEOUT_MS = 8000;
const MOBILE_NATIVE_HTTP_TIMEOUT_MS = 2500;
export const MOBILE_FAST_PROBE_TIMEOUT_MS = 2500;

export const RELAY_CONNECT_TIMEOUT_MS = 15_000;

export type MobileFetchResponse = {
  ok: boolean;
  status: number;
  source: 'native-http' | 'browser-fetch';
  headers?: Headers;
  json: () => Promise<unknown>;
};

export type MobileAccessBlock =
  | { status: 'tunnel-locked' }
  | { status: 'rate-limited'; retryAfter?: number };

type MobileReply = Pick<MobileFetchResponse, 'headers' | 'status' | 'json'>;

const seconds = z.number().int().positive();
const accessSchema = z.object({
  tunnelLocked: z.boolean().optional().catch(undefined),
  details: z.object({
    reason: z.string().optional().catch(undefined),
    tunnelLocked: z.boolean().optional().catch(undefined),
    retryAfter: seconds.optional().catch(undefined),
  }).optional().catch(undefined),
});

export const readMobileReply = async (response: MobileReply) => {
  const body: unknown = await response.json().catch(() => null);
  const access = accessSchema.safeParse(body).data;
  let block: MobileAccessBlock | undefined;
  if (response.status === 429) {
    const header = response.headers?.get('Retry-After');
    const retryAfter = seconds.safeParse(Number(header)).data ?? access?.details?.retryAfter;
    block = { status: 'rate-limited', retryAfter };
  } else if (access?.tunnelLocked || access?.details?.tunnelLocked || access?.details?.reason === 'tunnel_locked') {
    block = { status: 'tunnel-locked' };
  }
  return { body, block };
};

export const readAccessRefusal = async (response: MobileReply | null): Promise<MobileAccessBlock | undefined> => {
  if (!response || ![401, 403, 429].includes(response.status)) return undefined;
  return (await readMobileReply(response)).block;
};

export const logConnect = (step: string, detail: Record<string, unknown> = {}): void => {
  const serialized = logDetail(detail);
  console.info('[mobile-connect]', step, serialized);
  recordMobileConnectDebug(step, serialized);
};

export const logMobileConnectEvent = (step: string, detail: Record<string, unknown> = {}): void => {
  logConnect(step, detail);
};

const parseMaybeJson = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

const getJsonRequestData = (body: BodyInit | null | undefined): unknown => {
  if (typeof body !== 'string') return body ?? undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
};

const nativeHttpRequest = async (url: string, init?: RequestInit): Promise<MobileFetchResponse | null> => {
  if (!isCapacitorApp()) return null;
  try {
    const { CapacitorHttp } = await import('@capacitor/core');
    const requestHeaders = addRuntimeProxyHeaders(url, new Headers(init?.headers));
    const response = await CapacitorHttp.request({
      url,
      method: init?.method || 'GET',
      headers: Object.fromEntries(requestHeaders.entries()),
      data: getJsonRequestData(init?.body),
      disableRedirects: init?.redirect === 'error',
    });
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      source: 'native-http',
      headers: new Headers(response.headers),
      json: async () => parseMaybeJson(response.data),
    };
  } catch (error) {
    logConnect('native-http:failed', { url, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
};

const browserFetchRequest = async (url: string, init?: RequestInit): Promise<MobileFetchResponse | null> => {
  const response = await fetchBypassingRuntimeBridge(url, init).catch((error) => {
    logConnect('browser-fetch:failed', { url, error: error instanceof Error ? error.message : String(error) });
    return null;
  });
  if (!response) return null;
  return { ok: response.ok, status: response.status, source: 'browser-fetch', headers: response.headers, json: () => response.json() };
};

export const raceWithTimeout = async <T,>(timeoutMs: number, operation: Promise<T | null>, onTimeout?: () => void): Promise<T | null> => {
  let timeoutId: number | undefined;
  const timeout = new Promise<null>((resolve) => {
    timeoutId = window.setTimeout(() => {
      onTimeout?.();
      resolve(null);
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation, timeout]);
  } catch {
    return null;
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  }
};

export const requestDirectOnce = (source: MobileFetchResponse['source'], url: string, init?: RequestInit, timeoutMs = MOBILE_CONNECT_TIMEOUT_MS) => {
  if (source === 'native-http') return raceWithTimeout(timeoutMs, nativeHttpRequest(url, init));
  const controller = new AbortController();
  return raceWithTimeout(timeoutMs, browserFetchRequest(url, { ...init, signal: controller.signal }), () => controller.abort());
};

export const requestWithTimeout = async (
  url: string,
  init?: RequestInit,
  options?: { totalTimeoutMs?: number },
): Promise<MobileFetchResponse | null> => {
  const total = options?.totalTimeoutMs ?? MOBILE_CONNECT_TIMEOUT_MS;
  const startedAt = Date.now();
  const native = await requestDirectOnce('native-http', url, init, Math.min(MOBILE_NATIVE_HTTP_TIMEOUT_MS, total));
  if (native) return native;

  const remainingMs = Math.max(500, total - (Date.now() - startedAt));
  return requestDirectOnce('browser-fetch', url, init, remainingMs);
};

const sessionSchema = z.object({
  authenticated: z.boolean().optional().catch(undefined),
  disabled: z.boolean().optional().catch(undefined),
  scope: z.string().optional().catch(undefined),
});

export const readSessionStatus = async (response: MobileReply) => {
  const { body, block } = await readMobileReply(response);
  return { ...sessionSchema.safeParse(body).data, block };
};

const healthSchema = z.object({ serverId: z.string().min(1) });

export const readHealthServerId = async (response: MobileFetchResponse): Promise<string | undefined> => {
  const payload = await response.json().catch(() => null);
  return healthSchema.safeParse(payload).data?.serverId;
};
