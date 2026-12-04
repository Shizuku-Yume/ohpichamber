import { runtimeFetch } from '@/lib/runtime-fetch';
import { readHostProblem } from '@/lib/hostProblem';
import { z } from 'zod';

import { guestUpdateSchema, parseInstalledGuestJson } from './parse.ts';
import type { GuestUpdate, InstalledGuest } from './types.ts';

const checkResponseSchema = z.object({
  updates: z.record(z.string().min(1), guestUpdateSchema),
});

export type UpdateGuestErrorCode =
  | 'not-git'
  | 'clone-failed'
  | 'clone-auth-failed'
  | 'invalid-manifest'
  | 'missing-build'
  | 'invalid-opencode-plugin'
  | 'host-too-old'
  | 'swap-failed'
  | 'not-found'
  | 'failed';

const updateErrorCodeSchema = z.enum(['not-git', 'clone-failed', 'clone-auth-failed', 'invalid-manifest', 'missing-build', 'invalid-opencode-plugin', 'host-too-old', 'swap-failed', 'not-found']);

type CheckGuestUpdatesResult =
  | { ok: true; updates: Record<string, GuestUpdate> }
  | { ok: false };

type UpdateGuestResult =
  | { ok: true; guest: InstalledGuest }
  | { ok: false; code: UpdateGuestErrorCode; required?: string };

export const checkGuestUpdates = async (force: boolean): Promise<CheckGuestUpdatesResult> => {
  try {
    const response = await runtimeFetch('/api/guests/updates/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ force }),
    });
    if (!response.ok) {
      return { ok: false };
    }
    const parsed = checkResponseSchema.safeParse(JSON.parse(await response.text()));
    return parsed.success ? { ok: true, updates: parsed.data.updates } : { ok: false };
  } catch {
    return { ok: false };
  }
};

const readUpdateError = async (response: Response): Promise<{ code: UpdateGuestErrorCode; required?: string }> => {
  const problem = await readHostProblem(response);
  if (!problem) {
    return { code: 'failed' };
  }
  const machineCode = updateErrorCodeSchema.safeParse(problem.details?.reason);
  if (!machineCode.success) {
    return { code: 'failed' };
  }
  const required = z.string().trim().min(1).max(64).safeParse(problem.details?.required);
  return required.success
    ? { code: machineCode.data, required: required.data }
    : { code: machineCode.data };
};

export const updateGuest = async (id: string): Promise<UpdateGuestResult> => {
  try {
    const response = await runtimeFetch(`/api/guests/${id}/update`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      const error = await readUpdateError(response);
      return error.required
        ? { ok: false, code: error.code, required: error.required }
        : { ok: false, code: error.code };
    }
    const guest = parseInstalledGuestJson(await response.text());
    return guest ? { ok: true, guest } : { ok: false, code: 'failed' };
  } catch {
    return { ok: false, code: 'failed' };
  }
};
