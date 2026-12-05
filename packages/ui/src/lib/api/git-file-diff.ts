import { z } from 'zod';
import type { GitSubmoduleState } from './types';
import { gitSubmoduleStateSchema, pathDiffResponseError } from './git-path-diff';
import { runtimeFetch } from '../runtime-fetch';
import { getRuntimeUrlResolver } from '../runtime-url';

export interface GitFileDiffResponse {
  original: string;
  modified: string;
  path: string;
  isBinary?: boolean;
  submodule: GitSubmoduleState | null;
}

export interface GetGitFileDiffOptions {
  path: string;
  staged?: boolean;
  previousPath?: string;
  signal?: AbortSignal;
}

const gitFileDiffSchema = z.object({
  original: z.string(),
  modified: z.string(),
  path: z.string(),
  isBinary: z.boolean().optional(),
  submodule: gitSubmoduleStateSchema.nullable().default(null),
});

export async function getGitFileDiff(directory: string, options: GetGitFileDiffOptions): Promise<GitFileDiffResponse> {
  const { path, staged, previousPath, signal } = options;
  if (!path) {
    throw new Error('path is required to fetch git file diff');
  }

  const response = await runtimeFetch(
    getRuntimeUrlResolver().api('/api/git/file-diff', {
      path,
      staged: staged ? 'true' : undefined,
      previousPath: previousPath || undefined,
      directory,
    }),
    signal ? { signal } : undefined,
  );

  if (!response.ok) {
    throw await pathDiffResponseError(response);
  }

  return gitFileDiffSchema.parse(await response.json());
}
