import { z } from 'zod';
import {
  HostGitWorktreeBootstrapStatusSchema,
  HostGitWorktreeListSchema,
  type HostGitWorktreeInfo,
} from '@ohpichamber/agent-contract';
import type {
  ArchiveGitWorktreePayload,
  CreateGitWorktreePayload,
  DeleteGitWorktreeArchivePayload,
  GitWorktreeArchive,
  GitWorktreeArchiveRestoreResult,
  GitWorktreeBootstrapStatus,
  GitWorktreeCreateResult,
  GitWorktreePinResult,
  GitWorktreeSnapshotPayload,
  GitWorktreeSnapshotResult,
  GitWorktreeTitleResult,
  GitWorktreeValidationResult,
  RemoveGitWorktreePayload,
  TeardownGitWorktreePayload,
} from './types';
import { GitWorktreeRequestError } from './types';
import { runtimeFetch } from '../runtime-fetch';
import { getRuntimeUrlResolver } from '../runtime-url';
import { getRuntimeKey } from '../runtime-switch';
import { GIT_REPOSITORY_UNREADABLE, GitRepositoryUnreadableError } from '../gitRepositoryUnreadable';
import { readHostError, throwHostError } from '../hostProblem';

const API_BASE = '/api/git';

function buildUrl(
  path: string,
  directory: string | null | undefined,
  params?: Record<string, string | number | boolean | undefined>
): string {
  const query = { ...params };
  if (directory) query.directory = directory;

  return getRuntimeUrlResolver().api(path, query);
}

type ProjectOverviewField = 'repo' | 'root' | 'worktrees';

type ProjectOverviewResponse = {
  directory: string;
  isGitRepository?: boolean;
  root?: string | null;
  worktrees?: HostGitWorktreeInfo[] | null;
  errors?: string[];
  error?: string;
  code?: string;
};

type ProjectOverviewWaiter = {
  resolve: (overview: ProjectOverviewResponse) => void;
  reject: (error: Error) => void;
};

type ProjectOverviewBatch = {
  runtimeKey: string;
  field: ProjectOverviewField;
  waiters: Map<string, ProjectOverviewWaiter[]>;
  timer: ReturnType<typeof setTimeout> | null;
};

const PROJECT_OVERVIEW_BATCH_WINDOW_MS = 15;
const PROJECT_OVERVIEW_BATCH_MAX_DIRECTORIES = 200;

const projectOverviewEndpoint = (field: ProjectOverviewField): string =>
  field === 'worktrees' ? `${API_BASE}/project-worktrees` : `${API_BASE}/projects`;

const projectOverviewBody = (field: ProjectOverviewField, directories: string[]): string =>
  JSON.stringify(field === 'root' ? { directories, fields: [field] } : { directories });

const pendingProjectOverviews = new Map<string, ProjectOverviewBatch>();

const flushProjectOverviews = async (batchKey: string): Promise<void> => {
  const batch = pendingProjectOverviews.get(batchKey);
  pendingProjectOverviews.delete(batchKey);
  if (!batch) return;

  if (batch.runtimeKey !== getRuntimeKey()) {
    const error = new Error('Runtime changed before project repository batch was sent');
    for (const waiters of batch.waiters.values()) {
      for (const waiter of waiters) waiter.reject(error);
    }
    return;
  }

  const directories = [...batch.waiters.keys()];

  const endpoint = projectOverviewEndpoint(batch.field);
  const byDirectory = new Map<string, ProjectOverviewResponse>();
  const chunks: string[][] = [];
  for (let index = 0; index < directories.length; index += PROJECT_OVERVIEW_BATCH_MAX_DIRECTORIES) {
    chunks.push(directories.slice(index, index + PROJECT_OVERVIEW_BATCH_MAX_DIRECTORIES));
  }
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const response = await runtimeFetch(buildUrl(endpoint, chunk[0]), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: projectOverviewBody(batch.field, chunk),
      });
      if (!response.ok) await throwHostError(response);
      // SAFETY: this shape is produced by this app's own `/api/git/projects` and
      // `/api/git/project-worktrees` handlers.
      const payload = await response.json() as { projects?: ProjectOverviewResponse[] } | null;
      for (const project of payload?.projects ?? []) {
        byDirectory.set(project.directory, project);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to read project repositories';
      for (const directory of chunk) {
        byDirectory.set(directory, { directory, error: message });
      }
    }
  }));

  for (const [directory, project] of byDirectory) {
    if (typeof project.isGitRepository === 'boolean') {
      noteProjectRepositoryState(batch.runtimeKey, directory, project.isGitRepository);
    }
  }

  for (const [directory, waiters] of batch.waiters) {
    const overview = byDirectory.get(directory) ?? null;
    for (const waiter of waiters) {
      if (!overview) {
        waiter.reject(new Error('Project repository read missing from batch response'));
      } else if (overview.error) {
        waiter.reject(overview.code === GIT_REPOSITORY_UNREADABLE
          ? new GitRepositoryUnreadableError(overview.error)
          : new Error(overview.error));
      } else if (overview.errors?.includes(batch.field)) {
        waiter.reject(new Error(`Failed to read project ${batch.field}`));
      } else {
        waiter.resolve(overview);
      }
    }
  }
};

export const readProjectOverview = (directory: string, field: ProjectOverviewField): Promise<ProjectOverviewResponse> => {
  const runtimeKey = getRuntimeKey();
  const batchKey = field;
  const existing = pendingProjectOverviews.get(batchKey);
  if (existing && existing.runtimeKey !== runtimeKey) {
    void flushProjectOverviews(batchKey);
  }
  let batch = pendingProjectOverviews.get(batchKey);
  if (!batch) {
    batch = { runtimeKey, field, waiters: new Map(), timer: null };
    pendingProjectOverviews.set(batchKey, batch);
  }
  const current = batch;
  return new Promise<ProjectOverviewResponse>((resolve, reject) => {
    const waiters = current.waiters.get(directory) ?? [];
    waiters.push({ resolve, reject });
    current.waiters.set(directory, waiters);
    if (current.timer === null) {
      current.timer = setTimeout(() => {
        void flushProjectOverviews(batchKey);
      }, PROJECT_OVERVIEW_BATCH_WINDOW_MS);
    }
  });
};

let noteProjectRepositoryState: (runtimeKey: string, directory: string, isGitRepository: boolean) => void = () => undefined;

export const wireProjectOverviewRepositoryCache = (
  note: (runtimeKey: string, directory: string, isGitRepository: boolean) => void,
): void => {
  noteProjectRepositoryState = note;
};

export async function resolveGitPrimaryRoot(directory: string): Promise<{ root: string }> {
  const overview = await readProjectOverview(directory, 'root');
  return { root: overview.root ? overview.root : directory };
}

export async function listGitWorktrees(directory: string): Promise<HostGitWorktreeInfo[]> {
  const overview = await readProjectOverview(directory, 'worktrees');
  if (overview.worktrees == null) return [];
  return HostGitWorktreeListSchema.parse(overview.worktrees);
}

export async function validateGitWorktree(directory: string, payload: CreateGitWorktreePayload): Promise<GitWorktreeValidationResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/validate`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });

  if (!response.ok) await throwHostError(response);

  return response.json();
}

export async function getGitWorktreeBootstrapStatus(directory: string): Promise<GitWorktreeBootstrapStatus> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/bootstrap-status`, directory));
  if (!response.ok) await throwHostError(response);
  return HostGitWorktreeBootstrapStatusSchema.parse(await response.json());
}

export async function previewGitWorktree(directory: string, payload: CreateGitWorktreePayload): Promise<GitWorktreeCreateResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/preview`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });

  if (!response.ok) await throwHostError(response);

  return response.json();
}

export async function createGitWorktree(directory: string, payload: CreateGitWorktreePayload): Promise<GitWorktreeCreateResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });

  if (!response.ok) {
    const hostError = await readHostError(response);
    const remoteName = z.string().min(1).safeParse(hostError.problem.details?.remoteName);
    throw new GitWorktreeRequestError(
      hostError.reason || 'UNKNOWN', hostError.message, response.status, remoteName.success ? remoteName.data : undefined,
    );
  }

  return response.json();
}

export async function deleteGitWorktree(directory: string, payload: RemoveGitWorktreePayload): Promise<{ success: boolean }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees`, directory), {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });

  if (!response.ok) await throwWorktreeTeardownAwareError(response);

  return response.json();
}

export async function teardownGitWorktree(directory: string, payload: TeardownGitWorktreePayload): Promise<{ success: boolean }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/teardown`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) await throwWorktreeTeardownAwareError(response);
  return response.json();
}

const throwWorktreeTeardownAwareError = async (response: Response): Promise<never> => {
  const hostError = await readHostError(response);
  throw hostError.reason ? new GitWorktreeRequestError(hostError.reason, hostError.message, response.status) : hostError;
};

const worktreeTitleResultSchema = z.object({ title: z.string(), branch: z.string() });

export async function setGitWorktreeTitle(directory: string, title: string, by: 'user' | 'agent' = 'user'): Promise<GitWorktreeTitleResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/title`, directory), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, by }),
  });
  if (!response.ok) await throwHostError(response);
  const body = await response.json().catch(() => null);
  const parsed = worktreeTitleResultSchema.safeParse(body);
  if (!parsed.success) throw new Error('Malformed task title response');
  return parsed.data;
}

const worktreePinResultSchema = z.object({ pinned: z.boolean(), branch: z.string() });

export async function setGitWorktreePinned(directory: string, pinned: boolean, list: string | null = null): Promise<GitWorktreePinResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/pin`, directory), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(list ? { pinned, list } : { pinned }),
  });
  if (!response.ok) await throwHostError(response);
  const body = await response.json().catch(() => null);
  const parsed = worktreePinResultSchema.safeParse(body);
  if (!parsed.success) throw new Error('Malformed pin response');
  return parsed.data;
}

const worktreeArchiveSchema = z.object({
  id: z.string().min(1),
  ref: z.string().min(1),
  commit: z.string().min(1),
  head: z.string(),
  path: z.string().min(1),
  branch: z.string(),
  branchExists: z.boolean(),
  title: z.string(),
  archivedAt: z.number(),
  sessionIds: z.array(z.string()),
  // The Host derives the session binding and always reports one.
  sessionBinding: z.object({
    status: z.enum(['bound', 'verified-empty', 'unbound', 'ref-changed']),
    phase: z.string().optional(),
    revision: z.number().optional(),
    recoveryHead: z.string().optional(),
  }),
});

const worktreeArchiveRequest = async <T>(path: string, directory: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> => {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/archives${path}`, directory), {
    ...init,
    headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (!response.ok) {
    const hostError = await readHostError(response);
    throw hostError.reason ? new GitWorktreeRequestError(hostError.reason, hostError.message, response.status) : hostError;
  }
  return schema.parse(await response.json());
};

export const archiveGitWorktree = (directory: string, payload: ArchiveGitWorktreePayload): Promise<GitWorktreeArchive> => (
  worktreeArchiveRequest('', directory, { method: 'POST', body: JSON.stringify(payload) }, worktreeArchiveSchema)
);

export const listGitWorktreeArchives = async (directory: string): Promise<GitWorktreeArchive[]> => (
  (await worktreeArchiveRequest('', directory, { method: 'GET' }, z.object({ archives: z.array(worktreeArchiveSchema) }))).archives
);

export const restoreGitWorktreeArchive = (directory: string, id: string): Promise<GitWorktreeArchiveRestoreResult> => (
  worktreeArchiveRequest('/restore', directory, { method: 'POST', body: JSON.stringify({ id }) }, z.object({ id: z.string(), conflicts: z.boolean() }))
);

export const deleteGitWorktreeArchive = (directory: string, payload: DeleteGitWorktreeArchivePayload): Promise<{ id: string; branchDeleted: boolean }> => (
  worktreeArchiveRequest('', directory, { method: 'DELETE', body: JSON.stringify(payload) }, z.object({ id: z.string(), branchDeleted: z.boolean() }))
);

const worktreeSnapshotResultSchema = z.object({
  ref: z.string(),
  commit: z.string().min(1),
  head: z.string().min(1),
});

export async function snapshotGitWorktree(directory: string, payload: GitWorktreeSnapshotPayload): Promise<GitWorktreeSnapshotResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/snapshot`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) await throwHostError(response);
  return worktreeSnapshotResultSchema.parse(await response.json());
}
