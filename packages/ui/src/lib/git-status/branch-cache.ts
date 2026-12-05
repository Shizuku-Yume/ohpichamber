import { HostGitBranchListSchema } from '@ohpichamber/agent-contract';
import type { GitBranch } from '../api/types';
import { getDeferredSafeStorage, listStorageKeys } from '@/stores/utils/safeStorage';

const GIT_BRANCH_CACHE_INDEX_KEY = 'oc.gitBranchCache.v3';
const GIT_BRANCH_CACHE_ENTRY_PREFIX = 'oc.gitBranchCache.v3:';
const RETIRED_BRANCH_CACHE_KEYS = ['oc.gitBranchCache', 'oc.gitBranchCache.v2'];
const MAX_BRANCH_CACHE_RUNTIMES = 8;
const MAX_BRANCH_CACHE_DIRECTORIES = 50;
type BranchCacheIndex = {
  version: 3;
  runtimes: Record<string, { updatedAt: number; directories: Record<string, number> }>;
};

const branchCacheEntryKey = (runtimeKey: string, directory: string): string =>
  `${GIT_BRANCH_CACHE_ENTRY_PREFIX}${JSON.stringify([runtimeKey, directory])}`;

const newestFirst = <T>(entries: Record<string, T>, updatedAt: (value: T) => number, limit: number) => {
  const sorted = Object.entries(entries).sort(([, left], [, right]) => updatedAt(right) - updatedAt(left));
  return { kept: Object.fromEntries(sorted.slice(0, limit)), dropped: sorted.slice(limit) };
};

const readBranchCacheIndex = (): BranchCacheIndex => {
  const storage = getDeferredSafeStorage();
  for (const key of RETIRED_BRANCH_CACHE_KEYS) {
    if (storage.getItem(key) !== null) storage.removeItem(key);
  }
  try {
    const raw = storage.getItem(GIT_BRANCH_CACHE_INDEX_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<BranchCacheIndex> : null;
    if (parsed?.version === 3 && parsed.runtimes && typeof parsed.runtimes === 'object') {
      return { version: 3, runtimes: parsed.runtimes };
    }
  } catch {
    // An unreadable index starts over; a directory cached again overwrites its old entry.
  }
  return { version: 3, runtimes: {} };
};

const localBranchesOnly = (branches: GitBranch): GitBranch => {
  const isLocal = (name: string) => !name.startsWith('remotes/');
  return {
    ...branches,
    all: branches.all.filter(isLocal),
    branches: Object.fromEntries(Object.entries(branches.branches ?? {}).filter(([name]) => isLocal(name))),
  };
};

export const writeCachedBranches = (runtimeKey: string, directory: string, branches: GitBranch): void => {
  if (!directory || !branches) return;
  try {
    const storage = getDeferredSafeStorage();
    const index = readBranchCacheIndex();
    const now = Date.now();
    const directories = newestFirst(
      { ...index.runtimes[runtimeKey]?.directories, [directory]: now },
      (updatedAt) => updatedAt,
      MAX_BRANCH_CACHE_DIRECTORIES,
    );
    index.runtimes[runtimeKey] = { updatedAt: now, directories: directories.kept };
    const runtimes = newestFirst(index.runtimes, (runtime) => runtime.updatedAt, MAX_BRANCH_CACHE_RUNTIMES);
    index.runtimes = runtimes.kept;

    storage.setItem(branchCacheEntryKey(runtimeKey, directory), JSON.stringify(localBranchesOnly(branches)));
    storage.setItem(GIT_BRANCH_CACHE_INDEX_KEY, JSON.stringify(index));
    for (const [dropped] of directories.dropped) storage.removeItem(branchCacheEntryKey(runtimeKey, dropped));
    for (const [droppedRuntime, runtime] of runtimes.dropped) {
      for (const dropped of Object.keys(runtime.directories)) storage.removeItem(branchCacheEntryKey(droppedRuntime, dropped));
    }
  } catch {
    // quota / serialization — ignore; live fetch still refreshes the store
  }
};

const readCachedBranches = (runtimeKey: string, directory: string): GitBranch | null => {
  try {
    const raw = getDeferredSafeStorage().getItem(branchCacheEntryKey(runtimeKey, directory));
    if (!raw) return null;
    const parsed = HostGitBranchListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

const removeUnindexedBranchCacheEntries = (index: BranchCacheIndex): void => {
  try {
    const storage = getDeferredSafeStorage();
    const indexed = new Set<string>();
    for (const [runtime, { directories }] of Object.entries(index.runtimes)) {
      for (const directory of Object.keys(directories)) indexed.add(branchCacheEntryKey(runtime, directory));
    }
    for (const key of listStorageKeys(storage)) {
      if (key.startsWith(GIT_BRANCH_CACHE_ENTRY_PREFIX) && !indexed.has(key)) storage.removeItem(key);
    }
  } catch {
    // Storage that cannot be listed keeps its entries; the next seed tries again.
  }
};

export const seedBranchCacheDirectories = (runtimeKey: string): Map<string, GitBranch> => {
  const branches = new Map<string, GitBranch>();
  const index = readBranchCacheIndex();
  removeUnindexedBranchCacheEntries(index);
  const cached = index.runtimes[runtimeKey]?.directories ?? {};
  for (const directory of Object.keys(cached)) {
    const cachedBranches = directory ? readCachedBranches(runtimeKey, directory) : null;
    if (!directory || !cachedBranches || !Array.isArray(cachedBranches.all)) continue;
    branches.set(directory, cachedBranches);
  }
  return branches;
};
