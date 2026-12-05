import { readGitStatus } from './git-status/batch';
import { z } from 'zod';
import {
  HostGitBranchListSchema,
  HostGitBranchMutationResultSchema,
  HostGitBranchPushStatusSchema,
  HostGitCanonicalWorktreeStateSchema,
  HostGitChangeIdResultSchema,
  HostGitCheckoutTrustDecisionSchema,
  HostGitCheckoutTrustSchema,
  HostGitCommitFileDiffSchema,
  HostGitCommitResultSchema,
  HostGitConflictDetailsSchema,
  HostGitContributorDestinationCandidatesSchema,
  HostGitContributorDestinationSchema,
  HostGitNetworkErrorCodeSchema,
  HostGitNetworkOperationPlanSchema,
  HostGitNetworkOperationSnapshotSchema,
  HostGitSequencerResultSchema,
  HostGitStashFileCountsSchema,
  HostGitStashListSchema,
  HostGitStashPushResultSchema,
  HostGitStashRefResultSchema,
  HostGitStatusSchema,
  HostGitSuccessResultSchema,
  HostGitValidateDirectoryResultSchema,
  type HostGitCanonicalWorktreeState,
  type HostGitValidateDirectoryResult,
} from '@ohpichamber/agent-contract';
import type {
  GitStatus,
  GitDiffResponse,
  GetGitDiffOptions,
  GetGitDiffsOptions,
  GitPathDiffBatchEntry,
  GetGitRangeDiffOptions,
  GetGitRangeFilesOptions,
  GetGitCommitDiffOptions,
  GitPathDiffResponse,
  GitBranch,
  GitBranchListOptions,
  GitUnpushedBranchCounts,
  GitDeleteBranchPayload,
  GitRemoveRemotePayload,
  CreateGitCommitOptions,
  GitCommitExtrasFailure,
  GitCommitResult,
  GitPushResult,
  GitPullResult,
  GitPullOptions,
  GitNetworkOperation,
  GitNetworkOperationPlan,
  GitNetworkOperationRequest,
  GitNetworkOperationErrorCode,
  GitContributorDestinationRequest,
  GitContributorDestinationSelection,
  GitContributorDestinationCandidates,
  GitCheckoutTrustInspection,
  GitStashEntry,
  GitLogOptions,
  GitLogResponse,
  GitCommitFilesResponse,
  CommitFileDiffResponse,
  GitIdentityProfile,
  GitIdentitySummary,
  GitRemote,
  MergeConflictDetails,
  CheckoutCommitResponse,
  CherryPickResponse,
  RevertCommitResponse,
  ResetToCommitResponse,
} from './api/types';
import { GitNetworkOperationRequestError } from './api/types';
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
import { getRuntimeUrlResolver } from './runtime-url';
import { getRuntimeKey } from './runtime-switch';
import { notifyGitStatusInvalidated, subscribeGitStatusInvalidations } from './gitStatusInvalidation';
import { notifyGitPush } from './gitPushEvents';
import { gitSubmoduleStateSchema, pathDiffResponseError } from './api/git-path-diff';
export { getGitFileDiff } from './api/git-file-diff';
import { GIT_REPOSITORY_UNREADABLE, GitRepositoryUnreadableError } from './gitRepositoryUnreadable';
import { readHostError, throwHostError } from './hostProblem';

const API_BASE = '/api/git';
const gitFileVersionsSchema = z.object({ original: z.string(), modified: z.string() });
const gitRangeDiffSchema = z.object({ diff: z.string() });
const gitRangeFilesSchema = z.object({ files: z.array(z.object({ path: z.string(), status: z.string(), previousPath: z.string().optional(), revision: z.string().optional() })) });
const gitCommitFilesSchema = z.object({
  files: z.array(z.object({
    path: z.string(), previousPath: z.string().optional(), changeType: z.string(),
    insertions: z.number(), deletions: z.number(), isBinary: z.boolean(),
  }))
});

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
const gitLogEntrySchema = z.object({
  hash: z.string(), date: z.string(), message: z.string(), refs: z.string(), body: z.string(),
  author_name: z.string(), author_email: z.string(), filesChanged: z.number(),
  insertions: z.number(), deletions: z.number(), parents: z.array(z.string()),
});
const gitLogSchema = z.object({ all: z.array(gitLogEntrySchema), latest: gitLogEntrySchema.nullable(), total: z.number() });

const gitPathDiffSchema = z.object({ diff: z.string(), submodule: gitSubmoduleStateSchema.nullable().default(null) });
const gitPathDiffsSchema = z.object({
  diffs: z.array(z.union([
    z.object({ path: z.string(), diff: z.string(), submodule: gitSubmoduleStateSchema.nullable().default(null) }),
    z.object({ path: z.string(), error: z.string(), code: z.enum(['path_not_found', 'nested_repository', 'untracked_directory']).nullable() }),
  ])),
});
const commitExtrasFailureSchema = z.object({
  error: z.string(),
  code: z.literal('COMMIT_EXTRAS_FAILED'),
  commit: z.string(),
  branch: z.string(),
  extras: z.object({
    changeId: z.string().nullable(),
    notes: z.boolean(),
    failed: z.array(z.object({ extra: z.enum(['changeId', 'notes']), code: z.string(), message: z.string() })),
  }),
});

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

async function rangeResponseError(response: Response): Promise<Error> {
  return readHostError(response);
}
const GIT_STATUS_CACHE_TTL_MS = 1200;
const gitStatusCache = new Map<string, { value: GitStatus; expiresAt: number }>();
const gitStatusInFlight = new Map<string, Promise<GitStatus>>();
const gitStatusCacheVersions = new Map<string, number>();
const NETWORK_OPERATION_TRACKING_MAX_ENTRIES = 256;
const NETWORK_OPERATION_ACTIVE_RETENTION_MS = 15 * 60 * 1000;
const NETWORK_OPERATION_TERMINAL_RETENTION_MS = 60 * 60 * 1000;
type NetworkOperationTracking = {
  operationId: string;
  runtimeKey: string;
  directory: string;
  runtimeIdentity: GitNetworkOperation['runtimeIdentity'];
  transport: GitNetworkOperation['transport'];
  target: GitNetworkOperation['target'];
  observedAt: number;
  terminalState?: Exclude<GitNetworkOperation['state'], 'planned' | 'running'>;
};

const networkOperationTracking = new Map<string, NetworkOperationTracking>();
const normalizeDirectoryKey = (directory: string): string => directory.trim();
const getDirectoryCacheKey = (runtimeKey: string, directory: string): string =>
  JSON.stringify([runtimeKey, normalizeDirectoryKey(directory)]);
const getStatusCacheKey = (runtimeKey: string, directory: string, mode?: 'light'): string =>
  JSON.stringify([runtimeKey, normalizeDirectoryKey(directory), mode ?? 'full']);

const getStatusCacheVersion = (runtimeKey: string, directory: string): number =>
  gitStatusCacheVersions.get(getDirectoryCacheKey(runtimeKey, directory)) ?? 0;

const clearGitStatusCache = (runtimeKey: string, directory: string): void => {
  const key = getDirectoryCacheKey(runtimeKey, directory);
  gitStatusCacheVersions.set(key, getStatusCacheVersion(runtimeKey, directory) + 1);
  for (const mode of [undefined, 'light'] as const) {
    const statusKey = getStatusCacheKey(runtimeKey, directory, mode);
    gitStatusCache.delete(statusKey);
    gitStatusInFlight.delete(statusKey);
  }
};


const getTrackingKey = (runtimeKey: string, serverRuntimeId: string, operationId: string): string =>
  JSON.stringify([runtimeKey, serverRuntimeId, operationId]);

const pruneNetworkOperationTracking = (now = Date.now()): void => {
  for (const [key, tracking] of networkOperationTracking) {
    const retention = tracking.terminalState
      ? NETWORK_OPERATION_TERMINAL_RETENTION_MS
      : NETWORK_OPERATION_ACTIVE_RETENTION_MS;
    if (tracking.observedAt <= now - retention) networkOperationTracking.delete(key);
  }
  while (networkOperationTracking.size > NETWORK_OPERATION_TRACKING_MAX_ENTRIES) {
    let oldest: { key: string; observedAt: number } | null = null;
    for (const [key, tracking] of networkOperationTracking) {
      if (!tracking.terminalState) continue;
      if (!oldest || tracking.observedAt < oldest.observedAt) {
        oldest = { key, observedAt: tracking.observedAt };
      }
    }
    if (!oldest) {
      for (const [key, tracking] of networkOperationTracking) {
        if (!oldest || tracking.observedAt < oldest.observedAt) {
          oldest = { key, observedAt: tracking.observedAt };
        }
      }
    }
    if (!oldest) return;
    networkOperationTracking.delete(oldest.key);
  }
};

const findNetworkOperationTracking = (
  runtimeKey: string,
  operationId: string,
  serverRuntimeId?: string,
): { key: string; value: NetworkOperationTracking } | null => {
  pruneNetworkOperationTracking();
  for (const [key, value] of networkOperationTracking) {
    if (value.runtimeKey === runtimeKey
      && value.operationId === operationId
      && (!serverRuntimeId || value.runtimeIdentity.id === serverRuntimeId)) {
      return { key, value };
    }
  }
  return null;
};

const removeNetworkOperationTracking = (runtimeKey: string, operationId: string): void => {
  let match: string | null = null;
  for (const [key, value] of networkOperationTracking) {
    if (value.runtimeKey === runtimeKey && value.operationId === operationId) {
      if (match) return;
      match = key;
    }
  }
  if (match) networkOperationTracking.delete(match);
};

const touchNetworkOperationTracking = (runtimeKey: string, operationId: string): void => {
  pruneNetworkOperationTracking();
  const now = Date.now();
  for (const tracking of networkOperationTracking.values()) {
    if (tracking.runtimeKey === runtimeKey
      && tracking.operationId === operationId
      && !tracking.terminalState) {
      tracking.observedAt = now;
    }
  }
};

const sameValue = <T>(left: T, right: T): boolean => JSON.stringify(left) === JSON.stringify(right);
const durableTargetText = (target: GitNetworkOperation['target']): string => JSON.stringify(target, (key, value) => {
  if (key === 'forceWithLease') return undefined;
  if (key !== 'displayUrl') return value;
  const displayUrl = z.string().safeParse(value);
  if (!displayUrl.success || displayUrl.data.includes('://')) return value;
  const match = displayUrl.data.match(/^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/);
  return match ? `${match[1]}:${match[2]}` : displayUrl.data;
});

const redactRemoteUrl = (value: string): string => {
  const remote = value.trim();
  try {
    const url = new URL(remote);
    url.username = '';
    url.password = '';
    url.hostname = url.hostname.toLowerCase();
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    const scpRemote = remote.match(/^([^@/:\s]+)@([^/:\s]+):(.+)$/);
    return scpRemote
      ? `${scpRemote[1]}@${scpRemote[2].toLowerCase()}:${scpRemote[3].replace(/[?#].*$/, '')}`
      : remote.replace(/[?#].*$/, '');
  }
};

const assertPlanMatchesRequest = (
  request: GitNetworkOperationRequest,
  operation: GitNetworkOperationPlan,
): void => {
  const transport = operation.transport;
  if (operation.target.operation !== request.operation || transport === null) {
    throw new Error('Malformed Git network operation plan response');
  }
  if (request.operation === 'sync') {
    if (!('fetch' in transport)
      || transport.fetch.mode !== request.fetch.transportMode
      || transport.push.mode !== request.push.transportMode) {
      throw new Error('Malformed Git network operation plan response');
    }
    const expectedPush = {
      ...request.push.remote,
      sourceRef: request.push.sourceRef,
      destinationRef: request.push.destinationRef,
      forceWithLease: request.push.forceWithLease,
    };
    const expectedTarget = {
      operation: 'sync' as const,
      repositoryId: request.repositoryId,
      bindingRevision: request.bindingRevision,
      configRevision: request.configRevision,
      fetch: {
        ...request.fetch.remote,
        sourceRef: request.fetch.sourceRef,
        destinationRef: request.fetch.destinationRef,
      },
      pull: request.pull,
      push: expectedPush,
    };
    if (!sameValue(operation.target, expectedTarget)) {
      throw new Error('Malformed Git network operation plan response');
    }
    return;
  }
  if ('fetch' in transport) {
    throw new Error('Malformed Git network operation plan response');
  }
  if (request.operation === 'checkout-hydration') {
    const target = operation.target;
    if (target.operation !== 'checkout-hydration' || !sameValue({
      repositoryId: target.repositoryId,
      bindingRevision: target.bindingRevision,
      configRevision: target.configRevision,
      remote: target.remote,
    }, {
      repositoryId: request.repositoryId,
      bindingRevision: request.bindingRevision,
      configRevision: request.configRevision,
      remote: request.remote,
    })) throw new Error('Malformed Git network operation plan response');
    return;
  }
  if (transport.mode !== request.transportMode) {
    throw new Error('Malformed Git network operation plan response');
  }
  if (request.operation === 'clone') {
    const target = operation.target;
    if (target.operation !== 'clone') {
      throw new Error('Malformed Git network operation plan response');
    }
    const destinationName = request.destinationPath.trim().split(/[\\/]/).filter(Boolean).at(-1);
    if (target.remote.displayUrl !== redactRemoteUrl(request.remoteUrl)
      || target.destination.displayName !== destinationName) {
      throw new Error('Malformed Git network operation plan response');
    }
    return;
  }
  if (request.operation === 'delete-remote-branch') {
    if (!sameValue(operation.target, {
      operation: 'delete-remote-branch',
      repositoryId: request.repositoryId,
      bindingRevision: request.bindingRevision,
      configRevision: request.configRevision,
      remote: request.remote,
      destinationRef: request.destinationRef,
    })) {
      throw new Error('Malformed Git network operation plan response');
    }
    return;
  }
  if (request.operation === 'fetch' && request.fetchScope === 'remote') {
    const target = operation.target;
    if (target.operation !== 'fetch' || target.fetchScope !== 'remote' || !sameValue(target, {
      operation: 'fetch', fetchScope: 'remote',
      repositoryId: request.repositoryId, bindingRevision: request.bindingRevision,
      configRevision: request.configRevision, remote: request.remote, force: target.force,
    })) throw new Error('Malformed Git network operation plan response');
    return;
  }
  const commonTarget = {
    repositoryId: request.repositoryId,
    bindingRevision: request.bindingRevision,
    configRevision: request.configRevision,
    remote: request.remote,
    sourceRef: request.sourceRef,
    destinationRef: request.destinationRef,
  };
  const expectedTarget: GitNetworkOperation['target'] = request.operation === 'fetch'
    ? { operation: 'fetch', fetchScope: request.fetchScope, ...commonTarget }
    : { operation: request.operation, ...commonTarget };
  if (request.operation === 'push' && request.forceWithLease) {
    Object.assign(expectedTarget, { forceWithLease: request.forceWithLease });
  }
  if (request.operation === 'push' && request.configureUpstream) {
    Object.assign(expectedTarget, { configureUpstream: true });
  }
  if (!sameValue(operation.target, expectedTarget)) {
    throw new Error('Malformed Git network operation plan response');
  }
};

const shouldInvalidateForTerminalOperation = (operation: GitNetworkOperation): boolean => {
  if (operation.target.operation === 'clone') return false;
  if (operation.state === 'succeeded') return true;
  return operation.completedSteps.includes('transferred')
    || operation.completedSteps.includes('updated-local-repository');
};

const transportMatches = (
  expected: GitNetworkOperation['transport'],
  actual: GitNetworkOperation['transport'],
  allowMissingActor = false,
): boolean => {
  if (expected === null || actual === null) return expected === null && actual === null;
  if ('fetch' in expected || 'fetch' in actual) {
    if (!('fetch' in expected) || !('fetch' in actual)) return false;
    return transportMatches(expected.fetch, actual.fetch, allowMissingActor)
      && transportMatches(expected.push, actual.push, allowMissingActor);
  }
  return expected.mode === actual.mode
    && sameValue(expected.verification, actual.verification)
    && (expected.mode !== 'managed'
      || (actual.mode === 'managed' && (!expected.actor
        || allowMissingActor && !actual.actor
        || sameValue(expected.actor, actual.actor))));
};

subscribeGitStatusInvalidations((directory) => {
  clearGitStatusCache(getRuntimeKey(), directory);
});

const invalidateGitStatusCache = (directory: string): void => {
  notifyGitStatusInvalidated(directory);
};

const completeStatusMutation = async <Output>(
  directory: string,
  response: Response,
  schema: z.ZodType<Output>,
): Promise<Output> => {
  const payload = await response.json();
  invalidateGitStatusCache(directory);
  return schema.parse(payload);
};
/** The commit exists; at least one requested extra did not apply. */
export class GitCommitExtrasError extends Error {
  readonly result: GitCommitExtrasFailure;

  constructor(result: GitCommitExtrasFailure) {
    super(result.error);
    this.name = 'GitCommitExtrasError';
    this.result = result;
  }
}

function buildUrl(
  path: string,
  directory: string | null | undefined,
  params?: Record<string, string | number | boolean | undefined>
): string {
  const query: Record<string, string | number | boolean | undefined> = { ...params };
  if (directory) query.directory = directory;

  return getRuntimeUrlResolver().api(path, query);
}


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

export async function listGitDirectories(root: string): Promise<string[]> {
  const response = await runtimeFetch('/api/fs/git-dirs', { query: { path: root, directory: root } });
  if (response.status === 501) {
    throw new GitDirectoriesUnsupportedError();
  }
  if (!response.ok) await throwHostError(response);
  // SAFETY: the route is ours (`GET /api/fs/git-dirs`) and answers this exact
  // shape on every 2xx; a malformed body fails the array check below.
  const data = await response.json() as { repositories?: Array<{ path?: string | null }> };
  if (!Array.isArray(data?.repositories)) {
    throw new Error('Unexpected git directories response');
  }
  return data.repositories
    .map((entry) => normalizePath(entry?.path ?? null))
    .filter((path): path is string => path !== null);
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

export async function getGitCommitSummaries(
  directory: string,
  shas: string[]
): Promise<{ commits: Array<{ sha: string; short: string; subject: string }> }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/commit-summaries`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shas }),
  });
  if (!response.ok) await throwHostError(response);
  const payload = await response.json().catch(() => ({})) as {
    commits?: Array<{ sha?: string; short?: string; subject?: string }>;
  };
  return {
    commits: Array.isArray(payload.commits)
      ? payload.commits
        .map((entry) => ({
          sha: typeof entry.sha === 'string' ? entry.sha : '',
          short: typeof entry.short === 'string' ? entry.short : '',
          subject: typeof entry.subject === 'string' ? entry.subject : '',
        }))
        .filter((entry) => entry.sha && entry.short)
      : [],
  };
}

export async function getGitDiff(directory: string, options: GetGitDiffOptions): Promise<GitPathDiffResponse> {
  const { path, staged, contextLines, previousPath } = options;
  if (!path) {
    throw new Error('path is required to fetch git diff');
  }

  const response = await runtimeFetch(
    buildUrl(`${API_BASE}/diff`, directory, {
      path,
      staged: staged ? 'true' : undefined,
      context: contextLines,
      previousPath: previousPath || undefined,
    })
  );

  if (!response.ok) {
    throw await pathDiffResponseError(response);
  }

  return gitPathDiffSchema.parse(await response.json());
}

const GIT_DIFFS_MAX_PATHS = 1000;

export async function getGitDiffs(directory: string, options: GetGitDiffsOptions): Promise<GitPathDiffBatchEntry[]> {
  const { paths, staged, contextLines } = options;
  const entries: GitPathDiffBatchEntry[] = [];
  for (let start = 0; start < paths.length; start += GIT_DIFFS_MAX_PATHS) {
    const response = await runtimeFetch(buildUrl(`${API_BASE}/diffs`, directory), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: paths.slice(start, start + GIT_DIFFS_MAX_PATHS), staged: staged === true, context: contextLines }),
    });
    if (!response.ok) {
      throw await pathDiffResponseError(response);
    }
    for (const entry of gitPathDiffsSchema.parse(await response.json()).diffs) {
      entries.push('diff' in entry
        ? { path: entry.path, ok: true, diff: { diff: entry.diff, submodule: entry.submodule } }
        : { path: entry.path, ok: false, error: entry.error, reason: entry.code });
    }
  }
  return entries;
}

export async function getGitRangeDiff(
  directory: string,
  options: GetGitRangeDiffOptions
): Promise<GitDiffResponse> {
  const { base, head, path, contextLines, includeWorkingTree, previousPath } = options;
  if (!base || !head) {
    throw new Error('base and head are required to fetch git range diff');
  }

  const response = await runtimeFetch(
    buildUrl(`${API_BASE}/range-diff`, directory, {
      base,
      head,
      path: path || undefined,
      context: contextLines,
      includeWorkingTree,
      previousPath: previousPath || undefined,
    })
  );

  if (!response.ok) {
    throw await rangeResponseError(response);
  }

  return gitRangeDiffSchema.parse(await response.json());
}

export async function getGitCommitDiff(directory: string, options: GetGitCommitDiffOptions): Promise<GitDiffResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/commit-diff`, directory, {
    hash: options.hash,
    path: options.path,
    previousPath: options.previousPath,
    context: options.contextLines,
  }));
  if (!response.ok) throw await rangeResponseError(response);
  return gitRangeDiffSchema.parse(await response.json());
}

export async function getGitRangeFiles(
  directory: string,
  options: GetGitRangeFilesOptions
): Promise<import('./api/types').GitRangeFileEntry[]> {
  const { base, head, includeWorkingTree } = options;
  if (!base || !head) {
    throw new Error('base and head are required to fetch git range files');
  }

  const response = await runtimeFetch(
    buildUrl(`${API_BASE}/range-files`, directory, { base, head, includeWorkingTree })
  );

  if (!response.ok) {
    throw await rangeResponseError(response);
  }

  return gitRangeFilesSchema.parse(await response.json()).files;
}

export async function getBranchBase(
  directory: string,
  branch: string
): Promise<import('./api/types').GitBranchBaseResponse> {
  if (!branch) {
    throw new Error('branch is required to get branch base');
  }

  const response = await runtimeFetch(
    buildUrl(`${API_BASE}/branch-base`, directory, { branch })
  );

  if (!response.ok) await throwHostError(response);

  return response.json();
}

export async function revertGitFile(
  directory: string,
  filePath: string,
  options?: { scope?: 'all' | 'working' }
): Promise<void> {
  if (!filePath) {
    throw new Error('path is required to revert git changes');
  }

  const response = await runtimeFetch(buildUrl(`${API_BASE}/revert`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: filePath, scope: options?.scope }),
  });

  if (!response.ok) await throwHostError(response);

  invalidateGitStatusCache(directory);
}

export async function stageGitFile(directory: string, filePath: string): Promise<void> {
  await stageGitFiles(directory, [filePath]);
}

export async function stageGitFiles(directory: string, filePaths: string[]): Promise<void> {
  const paths = filePaths.map((path) => path.trim()).filter(Boolean);

  if (paths.length === 0) {
    throw new Error('path is required to stage git changes');
  }

  const response = await runtimeFetch(buildUrl(`${API_BASE}/stage`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths }),
  });

  if (!response.ok) await throwHostError(response);

  invalidateGitStatusCache(directory);
}

export async function unstageGitFile(directory: string, filePath: string): Promise<void> {
  await unstageGitFiles(directory, [filePath]);
}

export async function unstageGitFiles(directory: string, filePaths: string[]): Promise<void> {
  const paths = filePaths.map((path) => path.trim()).filter(Boolean);

  if (paths.length === 0) {
    throw new Error('path is required to unstage git changes');
  }

  const response = await runtimeFetch(buildUrl(`${API_BASE}/unstage`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths }),
  });

  if (!response.ok) await throwHostError(response);

  invalidateGitStatusCache(directory);
}

export async function stageGitHunk(directory: string, filePath: string, patch: string): Promise<void> {
  await applyGitHunk(directory, filePath, patch, 'stage');
}

export async function unstageGitHunk(directory: string, filePath: string, patch: string): Promise<void> {
  await applyGitHunk(directory, filePath, patch, 'unstage');
}

export async function revertGitHunk(directory: string, filePath: string, patch: string): Promise<void> {
  await applyGitHunk(directory, filePath, patch, 'discard');
}

async function applyGitHunk(
  directory: string,
  filePath: string,
  patch: string,
  action: 'stage' | 'unstage' | 'discard',
): Promise<void> {
  if (!filePath) {
    throw new Error('path is required to apply a git hunk');
  }
  if (typeof patch !== 'string' || !patch.trim()) {
    throw new Error('patch is required to apply a git hunk');
  }

  const response = await runtimeFetch(buildUrl(`${API_BASE}/apply-hunk`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: filePath, patch, action }),
  });

  if (!response.ok) await throwHostError(response);

  invalidateGitStatusCache(directory);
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

export async function getGitBranches(directory: string, options?: GitBranchListOptions): Promise<GitBranch> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/branches`, directory, options?.remote ? { remote: options.remote } : undefined));
  if (!response.ok) await throwHostError(response);
  return HostGitBranchListSchema.parse(await response.json());
}

export async function getGitUnpushedBranchCounts(directory: string, branches: string[]): Promise<GitUnpushedBranchCounts> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/branch-push-status`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branches }),
  });
  if (!response.ok) await throwHostError(response);
  return HostGitBranchPushStatusSchema.parse(await response.json());
}

export async function deleteGitBranch(directory: string, payload: GitDeleteBranchPayload): Promise<{ success: boolean }> {
  if (!payload?.branch) {
    throw new Error('branch is required to delete a branch');
  }

  const response = await runtimeFetch(buildUrl(`${API_BASE}/branches`, directory), {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) await throwHostError(response);

  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}


export async function removeRemote(directory: string, payload: GitRemoveRemotePayload): Promise<{ success: boolean }> {
  const remote = payload?.remote?.trim();
  if (!remote) {
    throw new Error('remote is required to remove a remote');
  }

  const response = await runtimeFetch(buildUrl(`${API_BASE}/remotes`, directory), {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ remote }),
  });

  if (!response.ok) await throwHostError(response);

  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}


export async function createGitCommit(
  directory: string,
  message: string,
  options: CreateGitCommitOptions = {}
): Promise<GitCommitResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/commit`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message,
      addAll: options.addAll ?? false,
      files: options.files,
      stageFiles: options.stageFiles,
      // Omitted rather than false when the setting is off, so the server keeps
      // the plain direct-commit path for a client that never asked.
      ...(options.changeId ? { changeId: true } : {}),
      ...(options.notes ? { notes: true } : {}),
    }),
  });
  if (!response.ok) {
    const hostError = await readHostError(response);
    if (hostError.reason === 'COMMIT_EXTRAS_FAILED') {
      const failure = commitExtrasFailureSchema.safeParse({
        error: hostError.message,
        code: 'COMMIT_EXTRAS_FAILED',
        commit: hostError.problem.details?.commit,
        branch: hostError.problem.details?.branch,
        extras: hostError.problem.details?.extras,
      });
      if (failure.success) {
        invalidateGitStatusCache(directory);
        throw new GitCommitExtrasError(failure.data);
      }
    }
    throw hostError;
  }
  return completeStatusMutation(directory, response, HostGitCommitResultSchema);
}

// Legacy /push /pull /fetch always answer a 409 problem on current hosts, so the
// shared wire contract deliberately has no schema for them. An older host can
// still answer the legacy payload; the client only acts on the `success` flag,
// so these loose schemas pin exactly that and pass the rest of the legacy shape
// through rather than freezing keys a cross-version producer may not emit.
const legacyGitPushResultSchema = z.looseObject({
  success: z.boolean(),
  pushed: z.array(z.looseObject({ local: z.string(), remote: z.string() })).optional(),
  repo: z.string().optional(),
  ref: z.unknown().optional(),
});
const legacyGitPullResultSchema = z.looseObject({
  success: z.boolean(),
  summary: z.looseObject({ changes: z.number(), insertions: z.number(), deletions: z.number() }).optional(),
  files: z.array(z.string()).optional(),
  insertions: z.number().optional(),
  deletions: z.number().optional(),
  conflict: z.boolean().optional(),
  conflictFiles: z.array(z.string()).optional(),
});
const legacyGitFetchResultSchema = z.looseObject({ success: z.boolean() });

export async function gitPush(
  directory: string,
  options: { remote?: string; branch?: string; options?: string[] | Record<string, unknown> } = {}
): Promise<GitPushResult> {
  const runtimeKey = getRuntimeKey();
  const response = await runtimeFetch(buildUrl(`${API_BASE}/push`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  const result = legacyGitPushResultSchema.parse(await response.json());
  invalidateGitStatusCache(directory);
  if (result.success) notifyGitPush(directory, runtimeKey);
  return result;
}

export async function gitPull(
  directory: string,
  options: GitPullOptions = {}
): Promise<GitPullResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/pull`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  const result = legacyGitPullResultSchema.parse(await response.json());
  invalidateGitStatusCache(directory);
  return result;
}

export async function gitFetch(
  directory: string,
  options: { remote?: string; branch?: string } = {}
): Promise<{ success: boolean }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/fetch`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  const result = legacyGitFetchResultSchema.parse(await response.json());
  invalidateGitStatusCache(directory);
  return result;
}

const parseNetworkOperationErrorCode = (reason: string | undefined): GitNetworkOperationErrorCode => {
  const parsed = HostGitNetworkErrorCodeSchema.safeParse(reason);
  return parsed.success ? parsed.data : 'UNKNOWN';
};

const requestNetworkOperation = async (
  path: string,
  init?: RequestInit,
  trackedRequest?: { runtimeKey: string; operationId: string },
): Promise<GitNetworkOperation> => {
  const response = await runtimeFetch(path, init);
  if (!response.ok) {
    const hostError = await readHostError(response);
    const operationCode = parseNetworkOperationErrorCode(hostError.reason);
    if (operationCode === 'NOT_FOUND' && trackedRequest) {
      removeNetworkOperationTracking(trackedRequest.runtimeKey, trackedRequest.operationId);
    }
    throw new GitNetworkOperationRequestError(operationCode, hostError.message, response.status);
  }
  return HostGitNetworkOperationSnapshotSchema.parse(await response.json());
};

const requestNetworkOperationPlan = async (
  path: string,
  init: RequestInit,
): Promise<GitNetworkOperationPlan> => {
  const response = await runtimeFetch(path, init);
  if (!response.ok) {
    const hostError = await readHostError(response);
    throw new GitNetworkOperationRequestError(parseNetworkOperationErrorCode(hostError.reason), hostError.message, response.status);
  }
  return HostGitNetworkOperationPlanSchema.parse(await response.json());
};

const handleNetworkOperationSnapshot = (
  operationId: string,
  requestRuntimeKey: string,
  operation: GitNetworkOperation,
): GitNetworkOperation => {
  if (operation.operationId !== operationId) {
    throw new Error('Malformed Git network operation response');
  }
  const tracked = findNetworkOperationTracking(requestRuntimeKey, operationId, operation.runtimeIdentity.id);
  if (!tracked && findNetworkOperationTracking(requestRuntimeKey, operationId)) {
    throw new Error('Malformed Git network operation response');
  }
  if (tracked) {
    const expectedTransport = tracked.value.transport;
    const terminal = operation.state !== 'planned' && operation.state !== 'running';
    const targetMatches = sameValue(tracked.value.target, operation.target)
      || terminal
      && durableTargetText(tracked.value.target) === JSON.stringify(operation.target);
    if (!sameValue(tracked.value.runtimeIdentity, operation.runtimeIdentity)
      || !targetMatches
      || !transportMatches(expectedTransport, operation.transport, terminal)) {
      throw new Error('Malformed Git network operation response');
    }
    if (tracked.value.terminalState) {
      if (operation.state === 'planned' || operation.state === 'running'
        || operation.state !== tracked.value.terminalState) {
        throw new Error('Malformed Git network operation response');
      }
    }
    if (sameValue(expectedTransport, operation.transport) === false) {
      tracked.value.transport = operation.transport;
    }
    if (operation.state !== 'planned' && operation.state !== 'running') {
      if (!tracked.value.terminalState) {
        if (shouldInvalidateForTerminalOperation(operation)) {
          clearGitStatusCache(tracked.value.runtimeKey, tracked.value.directory);
          if (tracked.value.runtimeKey === getRuntimeKey()) {
            notifyGitStatusInvalidated(tracked.value.directory);
          }
        }
        tracked.value.terminalState = operation.state;
        tracked.value.observedAt = Date.now();
      }
    } else {
      tracked.value.observedAt = Date.now();
    }
  }
  if (getRuntimeKey() !== requestRuntimeKey) {
    throw new Error('Git network operation response belongs to a stale runtime');
  }
  return operation;
};

export async function planNetworkOperation(request: GitNetworkOperationRequest): Promise<GitNetworkOperationPlan> {
  const runtimeKey = getRuntimeKey();
  const operation = await requestNetworkOperationPlan(`${API_BASE}/network-operations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (getRuntimeKey() !== runtimeKey) {
    throw new Error('Git network operation response belongs to a stale runtime');
  }
  assertPlanMatchesRequest(request, operation);
  const key = getTrackingKey(runtimeKey, operation.runtimeIdentity.id, operation.operationId);
  const tracked = findNetworkOperationTracking(runtimeKey, operation.operationId, operation.runtimeIdentity.id);
  if (tracked?.value.terminalState) {
    throw new Error('Malformed Git network operation plan response');
  }
  networkOperationTracking.set(key, {
    operationId: operation.operationId,
    runtimeKey,
    directory: request.operation === 'clone' ? request.destinationPath : request.directory,
    runtimeIdentity: operation.runtimeIdentity,
    transport: operation.transport,
    target: operation.target,
    observedAt: Date.now(),
  });
  pruneNetworkOperationTracking();
  return operation;
}


export async function issueContributorDestination(
  request: GitContributorDestinationRequest,
): Promise<GitContributorDestinationSelection> {
  const response = await runtimeFetch(`${API_BASE}/contributor-destinations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    const hostError = await readHostError(response);
    const parsedCode = HostGitNetworkErrorCodeSchema.safeParse(hostError.reason);
    throw new GitNetworkOperationRequestError(parsedCode.success ? parsedCode.data : 'UNKNOWN', hostError.message, response.status);
  }
  return HostGitContributorDestinationSchema.parse(await response.json());
}

export async function listContributorDestinations(directory: string): Promise<GitContributorDestinationCandidates> {
  const runtimeKey = getRuntimeKey();
  const response = await runtimeFetch(buildUrl(`${API_BASE}/contributor-destinations`, directory));
  if (!response.ok) {
    const hostError = await readHostError(response);
    const parsedCode = HostGitNetworkErrorCodeSchema.safeParse(hostError.reason);
    throw new GitNetworkOperationRequestError(parsedCode.success ? parsedCode.data : 'UNKNOWN', hostError.message, response.status);
  }
  const result = HostGitContributorDestinationCandidatesSchema.parse(await response.json());
  if (getRuntimeKey() !== runtimeKey) throw new Error('Contributor destinations belong to a stale runtime');
  return result;
}

export async function inspectCheckoutTrust(directory: string): Promise<GitCheckoutTrustInspection> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/checkout-trust`, directory));
  if (!response.ok) await throwHostError(response);
  return HostGitCheckoutTrustSchema.parse(await response.json());
}

export async function decideCheckoutTrust(
  directory: string,
  digest: string,
  decision: 'run' | 'skip',
): Promise<{ state: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/checkout-trust`, directory), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ digest, decision }),
  });
  if (!response.ok) await throwHostError(response);
  return z.union([HostGitCheckoutTrustDecisionSchema, HostGitNetworkOperationSnapshotSchema]).parse(await response.json());
}

const requestTrackedNetworkOperation = async (
  operationId: string,
  action?: 'execute' | 'cancel',
): Promise<GitNetworkOperation> => {
  const runtimeKey = getRuntimeKey();
  touchNetworkOperationTracking(runtimeKey, operationId);
  const actionPath = action ? `/${action}` : '';
  const init = action ? { method: 'POST' } : undefined;
  const operation = await requestNetworkOperation(
    `${API_BASE}/network-operations/${encodeURIComponent(operationId)}${actionPath}`,
    init,
    { runtimeKey, operationId },
  );
  return handleNetworkOperationSnapshot(operationId, runtimeKey, operation);
};

export async function executeNetworkOperation(operationId: string): Promise<GitNetworkOperation> {
  return requestTrackedNetworkOperation(operationId, 'execute');
}

export async function getNetworkOperation(operationId: string): Promise<GitNetworkOperation> {
  return requestTrackedNetworkOperation(operationId);
}

export async function cancelNetworkOperation(operationId: string): Promise<GitNetworkOperation> {
  return requestTrackedNetworkOperation(operationId, 'cancel');
}

export async function listGitStashes(directory: string): Promise<{ stashes: GitStashEntry[] }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/stashes`, directory));
  if (!response.ok) await throwHostError(response);
  return HostGitStashListSchema.parse(await response.json());
}

export async function countGitStashFiles(directory: string, refs: string[]): Promise<{ counts: Record<string, number> }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/stashes/file-counts`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refs }),
  });
  if (!response.ok) await throwHostError(response);
  return HostGitStashFileCountsSchema.parse(await response.json());
}

export async function stashGitChanges(directory: string, options: { message?: string } = {}): Promise<{ success: boolean; created: boolean; message: string; output: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/stash`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitStashPushResultSchema);
}

const postStashRef = async (directory: string, path: string, options: { ref: string }): Promise<{ success: boolean; ref: string }> => {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/${path}`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitStashRefResultSchema);
};

export const applyGitStash = (directory: string, options: { ref: string }) => postStashRef(directory, 'stash/apply', options);
export const popGitStash = (directory: string, options: { ref: string }) => postStashRef(directory, 'stash/pop', options);
export const dropGitStash = (directory: string, options: { ref: string }) => postStashRef(directory, 'stash/drop', options);

export async function checkoutBranch(directory: string, branch: string): Promise<{ success: boolean; branch: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/checkout`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branch }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitBranchMutationResultSchema);
}

export async function createBranch(
  directory: string,
  name: string,
  startPoint?: string
): Promise<{ success: boolean; branch: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/branches`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, startPoint }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitBranchMutationResultSchema);
}

export async function renameBranch(
  directory: string,
  oldName: string,
  newName: string
): Promise<{ success: boolean; branch: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/branches/rename`, directory), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldName, newName }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitBranchMutationResultSchema);
}

export async function getGitLog(
  directory: string,
  options: GitLogOptions = {}
): Promise<GitLogResponse> {
  const response = await runtimeFetch(
    buildUrl(`${API_BASE}/log`, directory, {
      maxCount: options.maxCount,
      from: options.from,
      to: options.to,
      file: options.file,
      all: options.all ? 'true' : undefined,
    })
  );
  if (!response.ok) await throwHostError(response);
  return gitLogSchema.parse(await response.json());
}

export async function addChangeIdToHead(directory: string, expectedHead: string): Promise<{ sha: string; changeId: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/change-id`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedHead }),
  });
  if (!response.ok) await throwHostError(response);
  invalidateGitStatusCache(directory);
  return HostGitChangeIdResultSchema.parse(await response.json());
}

export async function getCommitFiles(
  directory: string,
  hash: string
): Promise<GitCommitFilesResponse> {
  const response = await runtimeFetch(
    buildUrl(`${API_BASE}/commit-files`, directory, { hash })
  );
  if (!response.ok) {
    throw await rangeResponseError(response);
  }
  return gitCommitFilesSchema.parse(await response.json());
}

export async function getGitRangeFileVersions(
  directory: string,
  options: { base: string; head: string; path: string; previousPath?: string; includeWorkingTree?: boolean },
): Promise<{ original: string; modified: string }> {
  const { base, head, path, previousPath, includeWorkingTree } = options;
  const response = await runtimeFetch(buildUrl(`${API_BASE}/range-file-versions`, directory, {
    base,
    head,
    path,
    previousPath,
    includeWorkingTree: includeWorkingTree ? 'true' : undefined,
  }));
  if (!response.ok) throw await rangeResponseError(response);
  return gitFileVersionsSchema.parse(await response.json());
}

export async function getCommitFileDiff(
  directory: string,
  hash: string,
  filePath: string,
  isBinary: boolean,
  previousPath?: string,
): Promise<CommitFileDiffResponse> {
  const response = await runtimeFetch(
    buildUrl(`${API_BASE}/commit-file-diff`, directory, {
      hash,
      path: filePath,
      binary: isBinary ? 'true' : undefined,
      previousPath,
    })
  );
  if (!response.ok) await throwHostError(response);
  return HostGitCommitFileDiffSchema.parse(await response.json());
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

export async function getRemotes(directory: string): Promise<GitRemote[]> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/remotes`, directory));
  if (!response.ok) await throwHostError(response);
  return gitRemoteListSchema.parse(await response.json());
}

export async function rebase(
  directory: string,
  options: { onto: string }
): Promise<{ success: boolean; conflict?: boolean; conflictFiles?: string[] }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/rebase`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function abortRebase(directory: string): Promise<{ success: boolean }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/rebase/abort`, directory), {
    method: 'POST',
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function merge(
  directory: string,
  options: { branch: string }
): Promise<{ success: boolean; conflict?: boolean; conflictFiles?: string[] }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/merge`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function checkoutCommit(
  directory: string,
  hash: string
): Promise<CheckoutCommitResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/checkout-commit`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function cherryPick(
  directory: string,
  hash: string
): Promise<CherryPickResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/cherry-pick`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function revertCommit(
  directory: string,
  hash: string
): Promise<RevertCommitResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/revert-commit`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function resetToCommit(
  directory: string,
  hash: string,
  mode: 'soft' | 'mixed' | 'hard',
  force?: boolean
): Promise<ResetToCommitResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/reset-to-commit`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash, mode, force }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function abortMerge(directory: string): Promise<{ success: boolean }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/merge/abort`, directory), {
    method: 'POST',
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function continueRebase(directory: string): Promise<{ success: boolean; conflict: boolean; conflictFiles?: string[] }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/rebase/continue`, directory), {
    method: 'POST',
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function continueMerge(directory: string): Promise<{ success: boolean; conflict: boolean; conflictFiles?: string[] }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/merge/continue`, directory), {
    method: 'POST',
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function stash(
  directory: string,
  options?: { message?: string; includeUntracked?: boolean }
): Promise<{ success: boolean }> {
  await stashGitChanges(directory, { message: options?.message });
  return { success: true };
}

export async function stashPop(directory: string): Promise<{ success: boolean }> {
  await popGitStash(directory, { ref: 'stash@{0}' });
  return { success: true };
}

export async function getConflictDetails(directory: string): Promise<MergeConflictDetails> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/conflict-details`, directory));
  if (!response.ok) await throwHostError(response);
  return HostGitConflictDetailsSchema.parse(await response.json());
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
