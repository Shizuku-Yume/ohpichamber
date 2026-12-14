import type { GitStatus } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { notifyGitStatusInvalidated } from '@/lib/gitStatusInvalidation';
import { GitRepositoryUnreadableError } from '@/lib/gitRepositoryUnreadable';
import { getWorktreeBootstrapState } from '@/lib/worktrees/worktreeBootstrap';
import { bumpDiffFetchGeneration } from '@/stores/gitDiffPrefetch';
import type { GitStatusFetchMode, GitStatusRequestOptions, GitStoreSlice } from './gitStoreModel';
import { createEmptyDirectoryState } from './gitStoreModel';
import {
  inFlightStatusFetches,
  unreadableReadsInARow,
  runtimeDirectoryKey,
  getStatusFetchKey,
  startRequest,
  isRequestCurrent,
  bumpStatusMutationRevision,
  getStatusMutationRevision,
} from './gitStoreRequests';
import {
  hasStatusChanged,
  getChangedFilePaths,
  hasIndexStatusChanged,
  toStagedStatusFile,
  toUnstagedStatusFile,
  isCleanStatusFile,
  moveDiffStatsScope,
} from './gitStoreStatusChanges';

const REPO_CHECK_STALE_THRESHOLD = 60_000;

export const createGitStatusActions: GitStoreSlice<
  | 'fetchStatus'
  | 'moveStatusPathsOptimistically'
  | 'restoreStatus'
  | 'bumpIndexRevision'
  | 'recheckRepository'
> = (set, get) => ({
  fetchStatus: async (directory, git, options = {}) => {
    if (getWorktreeBootstrapState(directory)?.status === 'pending') {
      return false;
    }
    const statusFetchMode: GitStatusFetchMode = options.mode ?? 'full';
    const runtimeKey = getRuntimeKey();
    const statusFetchKey = getStatusFetchKey(runtimeKey, directory, statusFetchMode);
    const statusMutationRevision = getStatusMutationRevision(runtimeKey, directory);
    if (!options.force) {
      const existing = inFlightStatusFetches.get(statusFetchKey)
        ?? (statusFetchMode === 'light' ? inFlightStatusFetches.get(getStatusFetchKey(runtimeKey, directory, 'full')) : undefined);
      if (existing && existing.statusMutationRevision === statusMutationRevision) {
        return existing.promise;
      }
    }

    const token = startRequest(directory, 'status', true);
    const fetchPromise = (async () => {
      const { silent = false } = options;
      const { directories } = get();
      let dirState = directories.get(directory);

      if (!dirState) {
        dirState = createEmptyDirectoryState();
      }

      if (!silent) {
        const newDirectories = new Map(get().directories);
        const d = newDirectories.get(directory) ?? createEmptyDirectoryState();
        newDirectories.set(directory, { ...d, isLoadingStatus: true });
        set({ directories: newDirectories });
      }

      let statusChanged = false;

      try {
        const now = Date.now();
        const shouldProbeRepository =
          dirState.isGitRepo === null ||
          dirState.isGitRepo === undefined ||
          now - (dirState.lastRepoCheckAt || 0) > REPO_CHECK_STALE_THRESHOLD;

        let isRepo = dirState.isGitRepo === true;
        if (shouldProbeRepository) {
          isRepo = await git.checkIsGitRepository(directory);
          if (!isRequestCurrent(token, directory)) return false;
        }

        if (!isRepo) {
          unreadableReadsInARow.delete(runtimeDirectoryKey(getRuntimeKey(), directory));
          const newDirectories = new Map(get().directories);
          const currentDirState = newDirectories.get(directory) ?? dirState;
          newDirectories.set(directory, {
            ...currentDirState,
            isGitRepo: false,
            repoUnreadable: null,
            status: null,
            isLoadingStatus: false,
            lastRepoCheckAt: now,
            lastStatusFetch: now,
          });
          set({ directories: newDirectories });
          return false;
        }

        let statusOptions: GitStatusRequestOptions | undefined;
        if (options.mode || options.force) {
          statusOptions = {};
          if (options.mode) statusOptions.mode = options.mode;
          if (options.force) statusOptions.fresh = true;
        }
        const newStatus = await git.getGitStatus(directory, statusOptions);
        unreadableReadsInARow.delete(runtimeDirectoryKey(getRuntimeKey(), directory));
        if (!isRequestCurrent(token, directory)) return false;
        if (getWorktreeBootstrapState(directory)?.status === 'pending') return false;

        const latestState = get().directories.get(directory) ?? createEmptyDirectoryState();
        if (hasStatusChanged(latestState.status, newStatus)) {
          statusChanged = true;
          const newDirectories = new Map(get().directories);
          const currentDirState = newDirectories.get(directory) ?? createEmptyDirectoryState();

          const changedPaths = getChangedFilePaths(currentDirState.status, newStatus);
          const indexStatusChanged = hasIndexStatusChanged(currentDirState.status, newStatus);

          const oldPaths = new Set((currentDirState.status?.files ?? []).map((f) => f.path));
          const newPaths = new Set((newStatus.files ?? []).map((f) => f.path));

          const nextDiffCache = new Map(currentDirState.diffCache);

          for (const oldPath of oldPaths) {
            if (!newPaths.has(oldPath)) {
              nextDiffCache.delete(oldPath);
            }
          }

          for (const filePath of changedPaths) {
            nextDiffCache.delete(filePath);
          }

          const hasFileContentChange = changedPaths.size > 0;
          if (hasFileContentChange) {
            bumpDiffFetchGeneration(directory);
          }

          const mergedStatus = {
            ...newStatus,
            diffStats:
              newStatus.diffStats === undefined && currentDirState.status?.diffStats !== undefined
                ? currentDirState.status.diffStats
                : newStatus.diffStats,
            upstreamComparison:
              newStatus.upstreamComparison === undefined
                ? currentDirState.status?.upstreamComparison
                : newStatus.upstreamComparison,
          };

          newDirectories.set(directory, {
            ...currentDirState,
            isGitRepo: true,
            repoUnreadable: null,
            status: mergedStatus,
            diffCache: nextDiffCache,
            indexRevision: indexStatusChanged ? currentDirState.indexRevision + 1 : currentDirState.indexRevision,
            lastRepoCheckAt: shouldProbeRepository ? now : currentDirState.lastRepoCheckAt,
            lastStatusFetch: Date.now(),
            lastStatusChange: hasFileContentChange ? Date.now() : currentDirState.lastStatusChange,
          });
          set({ directories: newDirectories });
        } else {

          const newDirectories = new Map(get().directories);
          const currentDirState = newDirectories.get(directory) ?? createEmptyDirectoryState();
          newDirectories.set(directory, {
            ...currentDirState,
            isGitRepo: true,
            repoUnreadable: null,
            lastRepoCheckAt: shouldProbeRepository ? now : currentDirState.lastRepoCheckAt,
            lastStatusFetch: Date.now(),
            lastStatusChange: currentDirState.lastStatusChange,
          });
          set({ directories: newDirectories });
        }
      } catch (error) {
        console.error('Failed to fetch git status:', error);
        const unreadable = error instanceof GitRepositoryUnreadableError ? error.message : null;
        if (unreadable !== null && isRequestCurrent(token, directory)) {
          const strikeKey = runtimeDirectoryKey(getRuntimeKey(), directory);
          const readsInARow = (unreadableReadsInARow.get(strikeKey) ?? 0) + 1;
          unreadableReadsInARow.set(strikeKey, readsInARow);
          const currentDirState = get().directories.get(directory) ?? createEmptyDirectoryState();
          if (currentDirState.isGitRepo !== true || !currentDirState.status || readsInARow > 1) {
            const newDirectories = new Map(get().directories);
            newDirectories.set(directory, { ...currentDirState, isGitRepo: null, repoUnreadable: unreadable, status: null });
            set({ directories: newDirectories });
          }
        }
        if (options.throwOnError) {
          throw error;
        }
      } finally {
        if (!silent && isRequestCurrent(token, directory)) {
          const newDirectories = new Map(get().directories);
          const d = newDirectories.get(directory) ?? createEmptyDirectoryState();
          newDirectories.set(directory, { ...d, isLoadingStatus: false });
          set({ directories: newDirectories });
        }
      }

      return statusChanged;
    })();

    inFlightStatusFetches.set(statusFetchKey, { promise: fetchPromise, statusMutationRevision });

    try {
      return await fetchPromise;
    } finally {
      if (inFlightStatusFetches.get(statusFetchKey)?.promise === fetchPromise) {
        inFlightStatusFetches.delete(statusFetchKey);
      }
    }
  },

  moveStatusPathsOptimistically: (directory, paths, direction) => {
    const normalizedPaths = new Set(paths.map((path) => path.trim()).filter(Boolean));
    if (normalizedPaths.size === 0) {
      return null;
    }

    const { directories } = get();
    const dirState = directories.get(directory);
    const previousStatus = dirState?.status ?? null;
    if (!dirState || !previousStatus) {
      return previousStatus;
    }

    let didChange = false;
    const nextFiles: GitStatus['files'] = [];

    for (const file of previousStatus.files) {
      if (!normalizedPaths.has(file.path)) {
        nextFiles.push(file);
        continue;
      }

      const nextFile = direction === 'stage'
        ? toStagedStatusFile(file)
        : toUnstagedStatusFile(file);

      if (nextFile !== file) {
        didChange = true;
      }

      if (!isCleanStatusFile(nextFile)) {
        nextFiles.push(nextFile);
      } else {
        didChange = true;
      }
    }

    if (!didChange) {
      return previousStatus;
    }

    bumpStatusMutationRevision(get().runtimeKey, directory);

    const nextDiffStats = previousStatus.diffStats
      ? moveDiffStatsScope(previousStatus.diffStats, normalizedPaths, direction)
      : previousStatus.diffStats;

    const nextDirectories = new Map(directories);
    nextDirectories.set(directory, {
      ...dirState,
      status: {
        ...previousStatus,
        files: nextFiles,
        isClean: nextFiles.length === 0,
        diffStats: nextDiffStats,
      },
      indexRevision: dirState.indexRevision + 1,
      lastStatusChange: Date.now(),
    });
    set({ directories: nextDirectories });

    return previousStatus;
  },

  restoreStatus: (directory, status) => {
    const { directories } = get();
    const dirState = directories.get(directory);
    if (!dirState) {
      return;
    }

    bumpStatusMutationRevision(get().runtimeKey, directory);

    const nextDirectories = new Map(directories);
    nextDirectories.set(directory, {
      ...dirState,
      status,
      indexRevision: dirState.indexRevision + 1,
      lastStatusChange: Date.now(),
    });
    set({ directories: nextDirectories });
  },

  bumpIndexRevision: (directory) => {
    const { directories } = get();
    const dirState = directories.get(directory);
    if (!dirState) {
      return;
    }

    bumpStatusMutationRevision(get().runtimeKey, directory);

    const nextDirectories = new Map(directories);
    nextDirectories.set(directory, {
      ...dirState,
      indexRevision: dirState.indexRevision + 1,
    });
    set({ directories: nextDirectories });
  },

  recheckRepository: async (directory, git) => {
    notifyGitStatusInvalidated(directory);
    const newDirectories = new Map(get().directories);
    const dirState = newDirectories.get(directory) ?? createEmptyDirectoryState();
    newDirectories.set(directory, { ...dirState, lastRepoCheckAt: 0 });
    set({ directories: newDirectories });
    await get().fetchStatus(directory, git, { force: true });
    return get().directories.get(directory)?.isGitRepo === true;
  },
});
