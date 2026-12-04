import type { GuestCapability } from 'ohpichamber-sdk';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { readHostProblem } from '@/lib/hostProblem';
import { z } from 'zod';

import { parseInstallAnswerJson } from './parse.ts';
import type { InstalledGuest } from './types.ts';
import type { GuestRequestFailure } from './request-failure.ts';
import { removeDeviceGuestStorage } from './device-storage.ts';
import { useGuestsStore } from './store.ts';

const installErrorCodeSchema = z.enum([
  'invalid-path',
  'invalid-url',
  'not-found',
  'invalid-manifest',
  'id-taken',
  'already-installed',
  'missing-build',
  'invalid-opencode-plugin',
  'host-too-old',
  'bundled',
  'reserved-id',
  'clone-failed',
  'clone-auth-failed',
  'extract-failed',
  'too-large',
  'invalid-folders',
]);

const installErrorDetailsSchema = z.object({
  reason: installErrorCodeSchema,
  required: z.string().trim().min(1).max(64).optional(),
  id: z.string().trim().min(1).max(128).optional(),
  manifestReason: z.string().trim().min(1).max(1000).optional(),
});

export type InstallGuestErrorCode =
  | 'invalid-path'
  | 'invalid-url'
  | 'not-found'
  | 'invalid-manifest'
  | 'id-taken'
  | 'already-installed'
  | 'missing-build'
  | 'invalid-opencode-plugin'
  | 'host-too-old'
  | 'bundled'
  | 'reserved-id'
  | 'clone-failed'
  | 'clone-auth-failed'
  | 'extract-failed'
  | 'too-large'
  | 'invalid-folders'
  | 'unreadable'
  | 'failed';

type InstallGuestResult =
  | { ok: true; guest: InstalledGuest; replaced?: boolean }
  | { ok: false; code: InstallGuestErrorCode; required?: string; id?: string; reason?: string; diagnostic?: GuestRequestFailure };

type UninstallGuestResult =
  | { ok: true }
  | { ok: false; code: InstallGuestErrorCode };

type InstallGuestRequest = ({ path: string } | { url: string }) & { replace?: boolean; gitIdentityId?: string; folders?: string[] };

type ParseInstallInputResult =
  | { ok: true; request: InstallGuestRequest }
  | { ok: false; code: 'invalid-path' | 'invalid-url' };

export const parseInstallInput = (raw: string): ParseInstallInputResult => {
  const value = raw.trim();
  if (!value) {
    return { ok: false, code: 'invalid-path' };
  }
  if (value.slice(0, 8).toLowerCase() === 'https://') {
    return { ok: true, request: { url: value } };
  }
  if (value.slice(0, 6).toLowerCase() === 'ssh://' || /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*\.[A-Za-z0-9.-]+:[^\s]+$/.test(value)) {
    return { ok: true, request: { url: value } };
  }
  const windowsPath = /^[a-zA-Z]:[\\/]/.test(value);
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !windowsPath) {
    return { ok: false, code: 'invalid-url' };
  }
  if (value.startsWith('/') || windowsPath || value.startsWith('\\\\')) {
    return { ok: true, request: { path: value } };
  }
  return { ok: false, code: 'invalid-path' };
};

const readInstallError = async (
  response: Response,
): Promise<{ code: InstallGuestErrorCode; required?: string; id?: string; reason?: string }> => {
  const problem = await readHostProblem(response);
  if (!problem) {
    return { code: 'failed' };
  }
  const details = installErrorDetailsSchema.safeParse(problem.details);
  if (!details.success) {
    return { code: 'failed' };
  }
  const { reason: code, required, id, manifestReason } = details.data;
  if (code === 'host-too-old' && required && id) {
    return { code, required, id };
  }
  if (code === 'host-too-old' && required) {
    return { code, required };
  }
  if (id) {
    return { code, id };
  }
  if (code === 'invalid-manifest' && manifestReason) {
    return { code, reason: manifestReason };
  }
  return { code };
};

type InstallGuestOptions = {
  replace?: boolean;
  gitIdentityId?: string;
  folders?: readonly string[] | undefined;
};

const readInstallResponse = async (response: Response, path: GuestRequestFailure['path']): Promise<InstallGuestResult> => {
  if (!response.ok) {
    const error = await readInstallError(response);
    return { ok: false, ...error, diagnostic: { method: 'POST', path, kind: 'http', status: response.status } };
  }
  const content = await response.text().catch(() => null);
  const guest = content === null ? null : parseInstallAnswerJson(content);
  if (guest === 'unreadable') {
    return { ok: false, code: 'unreadable' };
  }
  if (!guest) {
    return { ok: false, code: 'failed', diagnostic: { method: 'POST', path, kind: 'invalid-response', status: response.status } };
  }
  return { ok: true, guest, replaced: response.status === 200 };
};

export const installGuest = async (
  input: string,
  options: InstallGuestOptions = {},
): Promise<InstallGuestResult> => {
  const parsed = parseInstallInput(input);
  if (!parsed.ok) {
    return parsed;
  }
  const body: InstallGuestRequest = { ...parsed.request };
  if (options.replace) body.replace = true;
  if ('url' in body && options.gitIdentityId) body.gitIdentityId = options.gitIdentityId;
  if (options.folders) body.folders = [...options.folders];
  try {
    const response = await runtimeFetch('/api/guests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    return await readInstallResponse(response, '/api/guests');
  } catch {
    return { ok: false, code: 'failed', diagnostic: { method: 'POST', path: '/api/guests', kind: 'network' } };
  }
};

export const uploadGuestZip = async (
  file: File,
  options: InstallGuestOptions = {},
): Promise<InstallGuestResult> => {
  try {
    const response = await runtimeFetch('/api/guests/upload', {
      method: 'POST',
      query: {
        replace: options.replace ? 'true' : undefined,
        name: file.name || undefined,
        folders: options.folders ? JSON.stringify(options.folders) : undefined,
      },
      headers: { 'Content-Type': 'application/octet-stream', Accept: 'application/json' },
      body: file,
    });
    return await readInstallResponse(response, '/api/guests/upload');
  } catch {
    return { ok: false, code: 'failed', diagnostic: { method: 'POST', path: '/api/guests/upload', kind: 'network' } };
  }
};

export const uninstallGuest = async (id: string): Promise<UninstallGuestResult> => {
  const catalog = useGuestsStore.getState();
  const runtimeKey = getRuntimeKey();
  const storageId = catalog.runtimeKey === runtimeKey
    ? catalog.guests.find((guest) => guest.id === id)?.storageId : undefined;
  try {
    const response = await runtimeFetch(`/api/guests/${id}`, { method: 'DELETE' });
    if (response.status === 204) {
      if (storageId && globalThis.indexedDB) {
        await removeDeviceGuestStorage({ runtimeKey, guestId: id, storageId }).catch(() => {
          console.warn('Could not clear local extension preferences.');
        });
      }
      return { ok: true };
    }
    const error = await readInstallError(response);
    return { ok: false, code: error.code };
  } catch {
    return { ok: false, code: 'failed' };
  }
};

export const setGuestEnabled = async (id: string, enabled: boolean): Promise<boolean> => {
  try {
    const response = await runtimeFetch(`/api/guests/${id}/enabled`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    return response.ok;
  } catch {
    return false;
  }
};

export const setGuestFolders = async (id: string, folders: readonly string[]): Promise<boolean> => {
  try {
    const response = await runtimeFetch(`/api/guests/${id}/folders`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folders }),
    });
    return response.ok;
  } catch {
    return false;
  }
};

export const approveGuestCapabilities = async (id: string, granted: readonly GuestCapability[]): Promise<boolean> => {
  try {
    const response = await runtimeFetch(`/api/guests/${id}/capabilities`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ granted }),
    });
    return response.ok;
  } catch {
    return false;
  }
};
