import { z } from 'zod';
import {
  HostGitCommitResultSchema,
  HostGitStashFileCountsSchema,
  HostGitStashListSchema,
  HostGitStashPushResultSchema,
  HostGitStashRefResultSchema,
} from '@ohpichamber/agent-contract';
import type { CreateGitCommitOptions, GitCommitExtrasFailure, GitCommitResult, GitStashEntry } from './api/types';
import { runtimeFetch } from './runtime-fetch';
import { readHostError, throwHostError } from './hostProblem';
import { API_BASE, buildUrl, invalidateGitStatusCache, completeStatusMutation } from './gitHttpRequest';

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

/** The commit exists; at least one requested extra did not apply. */
export class GitCommitExtrasError extends Error {
  readonly result: GitCommitExtrasFailure;

  constructor(result: GitCommitExtrasFailure) {
    super(result.error);
    this.name = 'GitCommitExtrasError';
    this.result = result;
  }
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
  const paths = filePaths.filter((path) => path.trim());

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
  const paths = filePaths.filter((path) => path.trim());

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
