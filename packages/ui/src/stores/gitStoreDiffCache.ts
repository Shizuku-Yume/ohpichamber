import {
  bumpDiffFetchGeneration,
  countReservedDiffSlots,
  fetchDiffWithTimeout,
  getDiffFetchGeneration,
  getInFlightDiffs,
} from '@/stores/gitDiffPrefetch';
import type { CachedGitDiff, CachedGitDiffEntry, DirectoryGitState, GitStoreSlice } from './gitStoreModel';
import { createEmptyDirectoryState } from './gitStoreModel';
import { startRequest, isRequestCurrent } from './gitStoreRequests';

const DIFF_PREFETCH_MAX_FILES = 25;
const DIFF_PREFETCH_FOCUS_MAX_FILES = 40;
const DIFF_PREFETCH_CONCURRENCY = 2;
const DIFF_PREFETCH_TIMEOUT_MS = 15000;
const DIFF_PREFETCH_LARGE_FILE_THRESHOLD = 500;

const DIFF_CACHE_MAX_ENTRIES = 30;
const DIFF_CACHE_MAX_TOTAL_SIZE_BYTES = 20 * 1024 * 1024;
const DIFF_CACHE_MAX_GLOBAL_ENTRIES = 200;

const evictDiffCacheIfNeeded = (
  diffCache: Map<string, CachedGitDiffEntry>,
  maxEntries: number = DIFF_CACHE_MAX_ENTRIES,
  maxTotalSize: number = DIFF_CACHE_MAX_TOTAL_SIZE_BYTES
): Map<string, CachedGitDiffEntry> => {
  let totalSize = 0;
  for (const entry of diffCache.values()) {
    totalSize += entry.sizeBytes;
  }

  if (diffCache.size <= maxEntries && totalSize <= maxTotalSize) {
    return diffCache;
  }

  const entries = Array.from(diffCache.entries())
    .sort((a, b) => a[1].fetchedAt - b[1].fetchedAt);

  const newCache = new Map<string, CachedGitDiffEntry>();
  let newTotalSize = 0;

  for (let i = entries.length - 1; i >= 0; i--) {
    const [path, entry] = entries[i];

    if (newCache.size >= maxEntries) break;
    if (newTotalSize + entry.sizeBytes > maxTotalSize) continue;

    newCache.set(path, entry);
    newTotalSize += entry.sizeBytes;
  }

  return newCache;
};

const diffEntrySize = (entry: { original: string; modified: string }): number => {
  const encoder = new TextEncoder();
  return encoder.encode(entry.original ?? '').byteLength + encoder.encode(entry.modified ?? '').byteLength;
};

const evictGlobalDiffCachesIfNeeded = (directories: Map<string, DirectoryGitState>): Map<string, DirectoryGitState> => {
  const entries: Array<{ directory: string; path: string; fetchedAt: number; size: number }> = [];
  let totalSize = 0;
  for (const [directory, state] of directories) {
    for (const [path, entry] of state.diffCache) {
      entries.push({ directory, path, fetchedAt: entry.fetchedAt, size: entry.sizeBytes });
      totalSize += entry.sizeBytes;
    }
  }
  if (entries.length <= DIFF_CACHE_MAX_GLOBAL_ENTRIES && totalSize <= DIFF_CACHE_MAX_TOTAL_SIZE_BYTES) return directories;

  const next = new Map(directories);
  entries.sort((left, right) => left.fetchedAt - right.fetchedAt);
  let count = entries.length;
  for (const entry of entries) {
    if (count <= DIFF_CACHE_MAX_GLOBAL_ENTRIES && totalSize <= DIFF_CACHE_MAX_TOTAL_SIZE_BYTES) break;
    const state = next.get(entry.directory);
    if (!state?.diffCache.has(entry.path)) continue;
    const diffCache = new Map(state.diffCache);
    diffCache.delete(entry.path);
    next.set(entry.directory, { ...state, diffCache });
    count -= 1;
    totalSize -= entry.size;
  }
  return next;
};

export const createGitDiffActions: GitStoreSlice<
  | 'getDiff'
  | 'setDiff'
  | 'clearDiffCache'
  | 'fetchAllDiffs'
  | 'prefetchDiffs'
> = (set, get) => ({
  getDiff: (directory, filePath) => {
    const dirState = get().directories.get(directory);
    return dirState?.diffCache.get(filePath) ?? null;
  },

  setDiff: (directory, filePath, diff, expectedRuntimeKey) => {
    if (expectedRuntimeKey && expectedRuntimeKey !== get().runtimeKey) return;
    const sizeBytes = diffEntrySize(diff);
    if (sizeBytes > DIFF_CACHE_MAX_TOTAL_SIZE_BYTES) return;
    const newDirectories = new Map(get().directories);
    const dirState = newDirectories.get(directory) ?? createEmptyDirectoryState();
    const newDiffCache = new Map(dirState.diffCache);
    newDiffCache.set(filePath, { ...diff, fetchedAt: Date.now(), sizeBytes });
    const evictedCache = evictDiffCacheIfNeeded(newDiffCache);
    newDirectories.set(directory, { ...dirState, diffCache: evictedCache });
    set({ directories: evictGlobalDiffCachesIfNeeded(newDirectories) });
  },

  clearDiffCache: (directory, filePaths) => {
    bumpDiffFetchGeneration(directory);
    startRequest(directory, 'diff');
    const newDirectories = new Map(get().directories);
    const dirState = newDirectories.get(directory);
    if (!dirState || dirState.diffCache.size === 0) return;

    const nextDiffCache = new Map(dirState.diffCache);
    if (filePaths) {
      for (const filePath of filePaths) {
        nextDiffCache.delete(filePath);
      }
    } else {
      nextDiffCache.clear();
    }
    if (nextDiffCache.size === dirState.diffCache.size) return;

    newDirectories.set(directory, { ...dirState, diffCache: nextDiffCache });
    set({ directories: newDirectories });
  },

  fetchAllDiffs: async (directory, git) => {
    const dirState = get().directories.get(directory);
    if (!dirState?.status?.files || dirState.status.files.length === 0) return;

    const limitedFilesToFetch = dirState.status.files
      .map((file) => file.path)
      .slice(0, DIFF_PREFETCH_MAX_FILES);
    await get().prefetchDiffs(directory, git, limitedFilesToFetch, { maxFiles: DIFF_PREFETCH_MAX_FILES });
  },

  prefetchDiffs: async (directory, git, filePaths, options = {}) => {
    const dirState = get().directories.get(directory);
    if (!dirState?.status?.files || dirState.status.files.length === 0 || filePaths.length === 0) return;
    if (!git.getGitFileDiff) return;

    const { maxFiles = DIFF_PREFETCH_FOCUS_MAX_FILES } = options;
    const availablePaths = new Set(dirState.status.files.map((file) => file.path));
    const previousPaths = new Map(dirState.status.files.flatMap((file) => (file.previousPath ? [[file.path, file.previousPath] as const] : [])));
    const diffStats = dirState.status.diffStats;
    const inFlight = getInFlightDiffs(directory);

    const dedupedPaths: string[] = [];
    const seen = new Set<string>();
    for (const filePath of filePaths) {
      if (!filePath || seen.has(filePath)) {
        continue;
      }
      seen.add(filePath);
      if (!availablePaths.has(filePath)) {
        continue;
      }
      if (dirState.diffCache.has(filePath)) {
        continue;
      }
      if (inFlight.has(filePath)) {
        continue;
      }
      const stagedStats = diffStats?.staged?.[filePath];
      const workingStats = diffStats?.working?.[filePath];
      const changedLineCount =
        (stagedStats?.insertions ?? 0) + (stagedStats?.deletions ?? 0)
        + (workingStats?.insertions ?? 0) + (workingStats?.deletions ?? 0);
      if (changedLineCount > DIFF_PREFETCH_LARGE_FILE_THRESHOLD) {
        continue;
      }
      dedupedPaths.push(filePath);
    }

    const limitedFilePaths = dedupedPaths.slice(0, Math.max(1, maxFiles));
    if (limitedFilePaths.length === 0 || countReservedDiffSlots(inFlight) >= DIFF_PREFETCH_CONCURRENCY) return;

    const generation = getDiffFetchGeneration(directory);

    if (typeof document !== 'undefined' && document.hidden) {
      return;
    }

    const token = startRequest(directory, 'diff');

    let nextIndex = 0;
    const results: Array<{ path: string; diff: CachedGitDiff }> = [];

    const takeNext = () => {
      const current = nextIndex;
      nextIndex += 1;
      return current < limitedFilePaths.length ? limitedFilePaths[current] : null;
    };

    const fetchWithTimeout = async (filePath: string) =>
      fetchDiffWithTimeout(git.getGitFileDiff!, directory, filePath, previousPaths.get(filePath), inFlight, DIFF_PREFETCH_TIMEOUT_MS);

    const worker = async () => {
      for (; ;) {
        if (generation !== getDiffFetchGeneration(directory) || !isRequestCurrent(token, directory)
          || countReservedDiffSlots(inFlight) >= DIFF_PREFETCH_CONCURRENCY) {
          return;
        }
        const next = takeNext();
        if (!next) return;
        if (inFlight.has(next)) continue;
        try {
          results.push(await fetchWithTimeout(next));
        } catch {
          // Ignore individual failures/timeouts during prefetch.
        }
      }
    };

    const workerCount = Math.min(DIFF_PREFETCH_CONCURRENCY, limitedFilePaths.length);
    await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));

    if (generation !== getDiffFetchGeneration(directory) || !isRequestCurrent(token, directory)) {
      return;
    }

    const newDirectories = new Map(get().directories);
    const currentDirState = newDirectories.get(directory);
    if (!currentDirState) return;

    const newDiffCache = new Map(currentDirState.diffCache);
    const now = Date.now();

    results.forEach((result) => {
      newDiffCache.set(result.path, {
        ...result.diff,
        fetchedAt: now,
        sizeBytes: diffEntrySize(result.diff),
      });
    });

    const evictedCache = evictDiffCacheIfNeeded(newDiffCache);
    newDirectories.set(directory, { ...currentDirState, diffCache: evictedCache });
    set({ directories: evictGlobalDiffCachesIfNeeded(newDirectories) });
  },
});
