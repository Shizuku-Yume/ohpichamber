import { z } from 'zod';

import {
  resolveHostRequestErrorCode,
  type ServiceStatus,
  type GuestRequest,
  type HostRequestErrorCode,
} from 'ohpichamber-sdk';

import { readHostProblem } from '@/lib/hostProblem';
import { runtimeFetch } from '@/lib/runtime-fetch';

import type { GuestRequestProxyResult } from './oauth';

const requestResultSchema = z.object({
  status: z.number().int().min(100).max(599),
  body: z.string(),
});

const serviceStatusSchema = z.object({
  status: z.enum(['stopped', 'starting', 'ready', 'failed']),
});

const requestFailed = (
  code: HostRequestErrorCode,
  message: string,
): GuestRequestProxyResult => ({ ok: false, code, message });

const parseGuestServiceProxyResponse = async (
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

export const proxyGuestServiceRequest = async (
  guestId: string,
  request: GuestRequest,
  viewerId?: string,
): Promise<GuestRequestProxyResult> => {
  try {
    const response = await runtimeFetch(`/api/guests/${guestId}/service/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(viewerId ? { ...request, viewerId } : request),
    });
    return parseGuestServiceProxyResponse(response);
  } catch {
    return requestFailed('HOST_REJECTED', 'Request failed.');
  }
};

export const loadGuestServiceStatus = async (
  guestId: string,
): Promise<{ ok: true; result: { status: ServiceStatus } } | { ok: false; code: HostRequestErrorCode; message: string }> => {
  try {
    const response = await runtimeFetch(`/api/guests/${guestId}/service/status`);
    if (!response.ok) {
      return { ok: false, code: 'NO_SERVICE', message: 'No service for this extension.' };
    }
    const parsed = serviceStatusSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      return { ok: false, code: 'HOST_REJECTED', message: 'Service status was empty.' };
    }
    return { ok: true, result: parsed.data };
  } catch {
    return { ok: false, code: 'HOST_REJECTED', message: 'Could not read service status.' };
  }
};

const serviceFailureSchema = z.object({
  failure: z.object({ at: z.number(), output: z.string() }).nullable(),
});

export const loadGuestServiceFailure = async (guestId: string): Promise<{ at: number; output: string } | null> => {
  try {
    const response = await runtimeFetch(`/api/guests/${guestId}/service/failure`);
    if (!response.ok) return null;
    return serviceFailureSchema.safeParse(await response.json().catch(() => null)).data?.failure ?? null;
  } catch {
    return null;
  }
};

const socketOverrideResultSchema = z.object({
  guest: z.object({
    id: z.string().min(1),
  }).passthrough(),
});

export const setGuestServiceSocketPath = async (
  guestId: string,
  socketId: string,
  socketPath: string | null,
): Promise<boolean> => {
  try {
    const response = await runtimeFetch(`/api/guests/${guestId}/service/sockets`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: socketId, path: socketPath }),
    });
    if (!response.ok) {
      return false;
    }
    const parsed = socketOverrideResultSchema.safeParse(await response.json().catch(() => null));
    return parsed.success;
  } catch {
    return false;
  }
};
