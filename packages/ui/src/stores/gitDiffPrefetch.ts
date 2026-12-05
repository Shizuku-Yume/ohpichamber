import type { GitFileDiffResponse, GitSubmoduleState } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';

const runtimeDirectoryKey = (runtimeKey: string, directory: string) =>
  JSON.stringify([runtimeKey, directory.trim()]);

type InFlightDiffFetch = { controller: AbortController; settled: boolean };
const inFlightDiffFetchesByDirectory = new Map<string, Map<string, InFlightDiffFetch>>();
const diffFetchGenerationByDirectory = new Map<string, number>();

export const getDiffFetchGeneration = (directory: string): number =>
  diffFetchGenerationByDirectory.get(runtimeDirectoryKey(getRuntimeKey(), directory)) ?? 0;

export const bumpDiffFetchGeneration = (directory: string): number => {
  const next = getDiffFetchGeneration(directory) + 1;
  diffFetchGenerationByDirectory.set(runtimeDirectoryKey(getRuntimeKey(), directory), next);
  return next;
};

export const getInFlightDiffs = (directory: string): Map<string, InFlightDiffFetch> => {
  const key = runtimeDirectoryKey(getRuntimeKey(), directory);
  const existing = inFlightDiffFetchesByDirectory.get(key);
  if (existing) {
    return existing;
  }
  const created = new Map<string, InFlightDiffFetch>();
  inFlightDiffFetchesByDirectory.set(key, created);
  return created;
};

export const countReservedDiffSlots = (fetches: Map<string, InFlightDiffFetch>): number => {
  let count = 0;
  for (const fetch of fetches.values()) {
    if (!fetch.settled && !fetch.controller.signal.aborted) count += 1;
  }
  return count;
};

export const abortAllInFlightDiffFetches = (): void => {
  for (const fetches of inFlightDiffFetchesByDirectory.values()) {
    for (const fetch of fetches.values()) fetch.controller.abort();
  }
  inFlightDiffFetchesByDirectory.clear();
  diffFetchGenerationByDirectory.clear();
};

export type PrefetchedDiff = {
  original: string;
  modified: string;
  isBinary?: boolean;
  submodule: GitSubmoduleState | null;
};

type GitFileDiffFetcher = (
  directory: string,
  options: { path: string; staged?: boolean; previousPath?: string; signal?: AbortSignal },
) => Promise<GitFileDiffResponse>;

export const fetchDiffWithTimeout = async (
  fetcher: GitFileDiffFetcher,
  directory: string,
  filePath: string,
  previousPath: string | undefined,
  inFlight: Map<string, InFlightDiffFetch>,
  timeoutMs: number,
): Promise<{ path: string; diff: PrefetchedDiff }> => {
  const record: InFlightDiffFetch = { controller: new AbortController(), settled: false };
  inFlight.set(filePath, record);
  const fetchPromise = (async () => {
    try {
      return await fetcher(directory, { path: filePath, previousPath, signal: record.controller.signal });
    } finally {
      record.settled = true;
      if (inFlight.get(filePath) === record) inFlight.delete(filePath);
    }
  })();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  const abortPromise = new Promise<never>((_, reject) => {
    if (record.controller.signal.aborted) {
      reject(new Error('Diff prefetch aborted'));
      return;
    }
    record.controller.signal.addEventListener('abort', () => reject(new Error('Diff prefetch aborted')), { once: true });
  });
  try {
    const response = await Promise.race([fetchPromise, timeoutPromise, abortPromise]);
    return {
      path: filePath,
      diff: { original: response.original ?? '', modified: response.modified ?? '', isBinary: response.isBinary, submodule: response.submodule },
    };
  } finally {
    clearTimeout(timeout);
  }
};
