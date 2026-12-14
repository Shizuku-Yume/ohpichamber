import { readGitStatus } from './git-status/batch';
import { z } from 'zod';
import {
  HostGitCanonicalWorktreeStateSchema,
  HostGitStatusSchema,
  HostGitValidateDirectoryResultSchema,
  type HostGitCanonicalWorktreeState,
  type HostGitValidateDirectoryResult,
} from '@ohpichamber/agent-contract';
import type { GitStatus, GitIdentityProfile, GitIdentitySummary, GitRemote } from './api/types';
import { readProjectOverview } from './api/git-worktrees';
import { readGitRepositoryCache, seedGitRepositoryCache } from './git-status/repository-cache';
import {
  gitIdentityMutationResultSchema,
  gitIdentityProfileSchema,
  gitIdentityProfilesSchema,
  gitIdentitySummarySchema,
} from './api/git-identity';
import { normalizePath } from './pathNormalization';
import { runtimeFetch } from './runtime-fetch';
import { getRuntimeKey } from './runtime-switch';
import { subscribeGitStatusInvalidations } from './gitStatusInvalidation';
import { GIT_REPOSITORY_UNREADABLE, GitRepositoryUnreadableError } from './gitRepositoryUnreadable';
import { readHostError, throwHostError } from './hostProblem';
import { API_BASE, buildUrl, invalidateGitStatusCache } from './gitHttpRequest';

const legacyNonRepositoryStatusSchema = z.strictObject({
  isGitRepository: z.literal(false),
  files: z.array(z.unknown()),
  branch: z.null(),
  ahead: z.number(),
  behind: z.number(),
});

const emptyGitStatus: GitStatus = {
  current: null,
  tracking: null,
  unborn: false,
  ahead: 0,
  behind: 0,
  aheadBase: null,
  files: [],
  isClean: true,
};

const parseGitStatusPayload = (payload: unknown): GitStatus => {
  const strict = HostGitStatusSchema.safeParse(payload);
  if (strict.success) return strict.data;
  if (legacyNonRepositoryStatusSchema.safeParse(payload).success) return emptyGitStatus;
  return HostGitStatusSchema.parse(payload);
};

const GIT_STATUS_CACHE_TTL_MS = 1200;
const gitStatusCache = new Map<string, { value: GitStatus; expiresAt: number }>();
const gitStatusInFlight = new Map<string, Promise<GitStatus>>();
const gitStatusCacheVersions = new Map<string, number>();
const normalizeDirectoryKey = (directory: string): string => directory.trim();
const getDirectoryCacheKey = (runtimeKey: string, directory: string): string =>
  JSON.stringify([runtimeKey, normalizeDirectoryKey(directory)]);
const getStatusCacheKey = (runtimeKey: string, directory: string, mode?: 'light'): string =>
  JSON.stringify([runtimeKey, normalizeDirectoryKey(directory), mode ?? 'full']);

const getStatusCacheVersion = (runtimeKey: string, directory: string): number =>
  gitStatusCacheVersions.get(getDirectoryCacheKey(runtimeKey, directory)) ?? 0;

export const clearGitStatusCache = (runtimeKey: string, directory: string): void => {
  const key = getDirectoryCacheKey(runtimeKey, directory);
  gitStatusCacheVersions.set(key, getStatusCacheVersion(runtimeKey, directory) + 1);
  for (const mode of [undefined, 'light'] as const) {
    const statusKey = getStatusCacheKey(runtimeKey, directory, mode);
    gitStatusCache.delete(statusKey);
    gitStatusInFlight.delete(statusKey);
  }
};

subscribeGitStatusInvalidations((directory) => {
  clearGitStatusCache(getRuntimeKey(), directory);
});

export async function prefetchProjectStatuses(directories: string[]): Promise<void> {
  const runtimeKey = getRuntimeKey();
  const now = Date.now();
  const pending = directories.filter((directory) => {
    const key = getStatusCacheKey(runtimeKey, directory, undefined);
    const cached = gitStatusCache.get(key);
    return !(cached && cached.expiresAt > now) && !gitStatusInFlight.has(key);
  });
  await Promise.allSettled(pending.map((directory) => getGitStatus(directory)));
}

export async function initializeGit(directory: string): Promise<void> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/init`, directory), { method: 'POST' });
  if (!response.ok) await throwHostError(response);
  invalidateGitStatusCache(directory);
}

export async function checkIsGitRepository(directory: string): Promise<boolean> {
  return readGitRepositoryCache(directory, async () => {
    const overview = await readProjectOverview(directory, 'repo');
    return overview.isGitRepository === true;
  });
}

export class GitDirectoriesUnsupportedError extends Error {
  constructor() {
    super('Nested git repository discovery is not supported by this runtime');
    this.name = 'GitDirectoriesUnsupportedError';
  }
}

export async function listGitDirectories(root: string, onIncomplete?: () => void): Promise<string[]> {
  const response = await runtimeFetch('/api/fs/git-dirs', { query: { path: root, directory: root } });
  if (response.status === 501) {
    throw new GitDirectoriesUnsupportedError();
  }
  if (!response.ok) await throwHostError(response);
  const data = z.object({
    repositories: z.array(z.object({ path: z.string().trim().min(1) })),
    complete: z.boolean().optional(),
  }).parse(await response.json());
  if (data.complete === false) onIncomplete?.();
  return data.repositories.map(({ path }) => normalizePath(path)).filter((path): path is string => path !== null);
}

export async function getGitStatus(directory: string, options?: { mode?: 'light'; fresh?: boolean }): Promise<GitStatus> {
  const mode = options?.mode;
  const runtimeKey = getRuntimeKey();
  if (options?.fresh) {
    clearGitStatusCache(runtimeKey, directory);
  }
  const key = getStatusCacheKey(runtimeKey, directory, mode);
  const now = Date.now();
  const cached = gitStatusCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const inFlight = gitStatusInFlight.get(key);
  if (inFlight) {
    return inFlight;
  }

  const task = (async () => {
    const cacheVersion = getStatusCacheVersion(runtimeKey, directory);
    const result = await readGitStatus(directory, mode, async (signal) => {
      const response = await runtimeFetch(buildUrl(`${API_BASE}/status`, directory, mode ? { mode } : undefined), { signal });
      if (!response.ok) {
        const hostError = await readHostError(response);
        if (hostError.reason === GIT_REPOSITORY_UNREADABLE) throw new GitRepositoryUnreadableError(hostError.message);
        throw hostError;
      }
      return parseGitStatusPayload(await response.json());
    });
    const payload = result.status;
    if (getStatusCacheVersion(runtimeKey, directory) === cacheVersion) {
      if (result.isGitRepository !== undefined) seedGitRepositoryCache(runtimeKey, directory, result.isGitRepository);
      gitStatusCache.set(key, {
        value: payload,
        expiresAt: Date.now() + GIT_STATUS_CACHE_TTL_MS,
      });
    }
    return payload;
  })();

  gitStatusInFlight.set(key, task);
  try {
    return await task;
  } finally {
    if (gitStatusInFlight.get(key) === task) {
      gitStatusInFlight.delete(key);
    }
  }
}

export async function resolveGitRepositoryPrefix(directory: string): Promise<string> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/toplevel`, directory));
  if (!response.ok) await throwHostError(response);
  // SAFETY: the route answers `{ root, prefix }`; a body that is not that object leaves `prefix` undefined, and anything but a string is rejected below.
  const payload = await response.json().catch(() => ({})) as { prefix?: string | null };
  if (payload.prefix === undefined || payload.prefix === null) {
    throw new Error('The server did not report the repository folder');
  }
  return payload.prefix;
}

export async function resolveGitTopLevel(directory: string): Promise<{ root: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/toplevel`, directory));
  if (!response.ok) await throwHostError(response);
  const payload = await response.json().catch(() => ({})) as { root?: string | null };
  if (typeof payload.root !== 'string' || !payload.root) {
    throw new Error('The server did not report the repository root');
  }
  return { root: payload.root };
}

export async function isLinkedWorktree(directory: string): Promise<boolean> {
  if (!directory) {
    return false;
  }
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktree-type`, directory));
  if (!response.ok) await throwHostError(response);
  const data = await response.json();
  return Boolean(data.linked);
}

export async function validateWorktreeDirectory(
  directory: string,
  worktreeRoot: string
): Promise<HostGitValidateDirectoryResult> {
  const response = await runtimeFetch(`${API_BASE}/validate-directory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory, worktreeRoot }),
  });
  if (!response.ok) await throwHostError(response);
  return HostGitValidateDirectoryResultSchema.parse(await response.json());
}

export async function canonicalizeWorktreeState(
  directory: string
): Promise<HostGitCanonicalWorktreeState> {
  const response = await runtimeFetch(`${API_BASE}/canonicalize-worktree-state`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory }),
  });
  if (!response.ok) await throwHostError(response);
  return HostGitCanonicalWorktreeStateSchema.parse(await response.json());
}

const remoteDisplayUrlSchema = z.string().max(4096).refine((value) => {
  if (!value) return true;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash;
  } catch {
    if (value.includes('://')) return false;
    return !/[?#]/.test(value);
  }
}, 'Git remote display URLs must not contain credentials, query parameters, or fragments');
export const gitRemoteListSchema = z.array(z.strictObject({
  name: z.string().trim().min(1).max(512),
  fetchUrl: remoteDisplayUrlSchema,
  pushUrl: remoteDisplayUrlSchema,
})).max(256);
export async function getRemotes(directory: string): Promise<GitRemote[]> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/remotes`, directory));
  if (!response.ok) await throwHostError(response);
  return gitRemoteListSchema.parse(await response.json());
}

export async function getGitIdentities(): Promise<GitIdentityProfile[]> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/identities`, undefined));
  if (!response.ok) await throwHostError(response);
  return gitIdentityProfilesSchema.parse(await response.json());
}

export async function createGitIdentity(profile: GitIdentityProfile): Promise<GitIdentityProfile> {
  const input = gitIdentityProfileSchema.parse(profile);
  const response = await runtimeFetch(buildUrl(`${API_BASE}/identities`, undefined), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) await throwHostError(response);
  return gitIdentityProfileSchema.parse(await response.json());
}

export async function updateGitIdentity(id: string, updates: GitIdentityProfile): Promise<GitIdentityProfile> {
  const input = gitIdentityProfileSchema.parse(updates);
  if (input.id !== id) throw new Error('Git identity profile ID does not match the update target');
  const response = await runtimeFetch(buildUrl(`${API_BASE}/identities/${id}`, undefined), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) await throwHostError(response);
  return gitIdentityProfileSchema.parse(await response.json());
}

export async function deleteGitIdentity(id: string): Promise<void> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/identities/${id}`, undefined), {
    method: 'DELETE',
  });
  if (!response.ok) await throwHostError(response);
}

export async function getCurrentGitIdentity(directory: string): Promise<GitIdentitySummary | null> {
  if (!directory) {
    return null;
  }
  const response = await runtimeFetch(buildUrl(`${API_BASE}/current-identity`, directory));
  if (!response.ok) await throwHostError(response);
  const data = await response.json();
  if (!data) {
    return null;
  }
  return gitIdentitySummarySchema.parse(data);
}

export async function hasLocalIdentity(directory: string): Promise<boolean> {
  if (!directory) {
    return false;
  }
  const response = await runtimeFetch(buildUrl(`${API_BASE}/has-local-identity`, directory));
  if (!response.ok) await throwHostError(response);
  const data = await response.json().catch(() => null);
  return data?.hasLocalIdentity === true;
}

export async function getGlobalGitIdentity(): Promise<GitIdentitySummary | null> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/global-identity`, undefined));
  if (!response.ok) await throwHostError(response);
  const data = await response.json();
  if (!data) {
    return null;
  }
  const identity = gitIdentitySummarySchema.parse(data);
  return identity.userName || identity.userEmail ? identity : null;
}

export async function setGitIdentity(
  directory: string,
  profileId: string
): Promise<{ success: boolean; profile: GitIdentityProfile | null }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/set-identity`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profileId }),
  });
  if (!response.ok) await throwHostError(response);
  return gitIdentityMutationResultSchema.parse(await response.json());
}
