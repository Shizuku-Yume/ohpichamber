import { z } from 'zod';
import { HostGitChangeIdResultSchema, HostGitCommitFileDiffSchema } from '@ohpichamber/agent-contract';
import type {
  GitDiffResponse,
  GetGitDiffOptions,
  GetGitDiffsOptions,
  GitPathDiffBatchEntry,
  GetGitRangeDiffOptions,
  GetGitRangeFilesOptions,
  GetGitCommitDiffOptions,
  GitPathDiffResponse,
  GitLogOptions,
  GitLogResponse,
  GitCommitFilesResponse,
  CommitFileDiffResponse,
} from './api/types';
import { runtimeFetch } from './runtime-fetch';
import { gitSubmoduleStateSchema, pathDiffResponseError } from './api/git-path-diff';
import { readHostError, throwHostError } from './hostProblem';
import { API_BASE, buildUrl, completeStatusMutation } from './gitHttpRequest';

const gitFileVersionsSchema = z.object({ original: z.string(), modified: z.string() });
const gitRangeDiffSchema = z.object({ diff: z.string() });
const gitRangeFilesSchema = z.object({ files: z.array(z.object({ path: z.string(), status: z.string(), previousPath: z.string().optional(), revision: z.string().optional() })) });
const gitCommitFilesSchema = z.object({
  files: z.array(z.object({
    path: z.string(), previousPath: z.string().optional(), changeType: z.string(),
    insertions: z.number(), deletions: z.number(), isBinary: z.boolean(),
  }))
});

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

async function rangeResponseError(response: Response): Promise<Error> {
  return readHostError(response);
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
  return completeStatusMutation(directory, response, HostGitChangeIdResultSchema);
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
