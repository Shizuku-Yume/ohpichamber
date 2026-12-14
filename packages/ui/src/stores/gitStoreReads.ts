import { writeCachedBranches } from '@/lib/git-status/branch-cache';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { GitStoreSlice } from './gitStoreModel';
import { createEmptyDirectoryState } from './gitStoreModel';
import {
  inFlightEnsureAllByDirectory,
  directoriesAskingRemotes,
  runtimeDirectoryKey,
  startRequest,
  isRequestCurrent,
} from './gitStoreRequests';

const LOG_STALE_THRESHOLD = 10000;
const STATUS_STALE_THRESHOLD = 5_000;
const BRANCHES_STALE_THRESHOLD = 30_000;
const IDENTITY_STALE_THRESHOLD = 60_000;

export const createGitReadActions: GitStoreSlice<
  | 'fetchBranches'
  | 'isAskingRemotes'
  | 'fetchLog'
  | 'fetchIdentity'
  | 'fetchAll'
  | 'setLogMaxCount'
  | 'ensureStatus'
  | 'ensureAll'
  | 'refresh'
> = (set, get) => ({
  fetchBranches: async (directory, git, options) => {
    const live = options?.remote === 'live';
    const liveKey = runtimeDirectoryKey(getRuntimeKey(), directory);
    const token = startRequest(directory, 'branches');
    {
      const newDirectories = new Map(get().directories);
      const d = newDirectories.get(directory) ?? createEmptyDirectoryState();
      newDirectories.set(directory, { ...d, isLoadingBranches: true });
      set({ directories: newDirectories });
    }

    if (live) directoriesAskingRemotes.add(liveKey);
    try {
      const answer = await git.getGitBranches(directory, { remote: live ? 'live' : 'local' });
      const askedRemoteOnly = answer.all.filter((name) => name.startsWith('remotes/') && !answer.branches[name]);
      if (!isRequestCurrent(token, directory)) {
        const current = get().directories.get(directory);
        if (live && current && token.runtimeKey === getRuntimeKey()) {
          const newDirectories = new Map(get().directories);
          const branches = current.branches && { ...current.branches, all: [...new Set([...current.branches.all, ...askedRemoteOnly])] };
          newDirectories.set(directory, { ...current, branches, askedRemoteOnlyBranches: askedRemoteOnly });
          set({ directories: newDirectories });
        }
        return;
      }
      const newDirectories = new Map(get().directories);
      const dirState = newDirectories.get(directory) ?? createEmptyDirectoryState();
      const askedRemoteOnlyBranches = live ? askedRemoteOnly : dirState.askedRemoteOnlyBranches;
      const branches = live
        ? answer
        : { ...answer, all: [...new Set([...answer.all, ...askedRemoteOnlyBranches])] };
      newDirectories.set(directory, { ...dirState, branches, askedRemoteOnlyBranches, isLoadingBranches: false, lastBranchesFetch: Date.now() });
      set({ directories: newDirectories });
      writeCachedBranches(token.runtimeKey, directory, branches);
    } catch (error) {
      console.error('Failed to fetch git branches:', error);
      if (!isRequestCurrent(token, directory)) return;
      const newDirectories = new Map(get().directories);
      const d = newDirectories.get(directory) ?? createEmptyDirectoryState();
      newDirectories.set(directory, { ...d, isLoadingBranches: false });
      set({ directories: newDirectories });
    } finally {
      if (live) directoriesAskingRemotes.delete(liveKey);
    }
  },

  isAskingRemotes: (directory) => directoriesAskingRemotes.has(runtimeDirectoryKey(getRuntimeKey(), directory)),

  fetchLog: async (directory, git, maxCount) => {
    const token = startRequest(directory, 'log');
    const { directories } = get();
    const dirState = directories.get(directory);
    const effectiveMaxCount = maxCount ?? dirState?.logMaxCount ?? 25;

    {
      const newDirectories = new Map(get().directories);
      const d = newDirectories.get(directory) ?? createEmptyDirectoryState();
      newDirectories.set(directory, { ...d, isLoadingLog: true });
      set({ directories: newDirectories });
    }

    try {
      const log = git.getGitLog ? await git.getGitLog(directory, { maxCount: effectiveMaxCount }) : null;
      if (!isRequestCurrent(token, directory)) return;
      const newDirectories = new Map(get().directories);
      const currentDirState = newDirectories.get(directory) ?? createEmptyDirectoryState();
      newDirectories.set(directory, {
        ...currentDirState,
        log,
        isLoadingLog: false,
        lastLogFetch: Date.now(),
        logMaxCount: effectiveMaxCount,
      });
      set({ directories: newDirectories });
    } catch (error) {
      console.error('Failed to fetch git log:', error);
      if (!isRequestCurrent(token, directory)) return;
      const newDirectories = new Map(get().directories);
      const d = newDirectories.get(directory) ?? createEmptyDirectoryState();
      newDirectories.set(directory, { ...d, isLoadingLog: false });
      set({ directories: newDirectories });
    }
  },

  fetchIdentity: async (directory, git) => {
    const token = startRequest(directory, 'identity');
    {
      const newDirectories = new Map(get().directories);
      const d = newDirectories.get(directory) ?? createEmptyDirectoryState();
      newDirectories.set(directory, { ...d, isLoadingIdentity: true });
      set({ directories: newDirectories });
    }

    try {
      const identity = git.getCurrentGitIdentity ? await git.getCurrentGitIdentity(directory) : null;
      if (!isRequestCurrent(token, directory)) return;
      const newDirectories = new Map(get().directories);
      const dirState = newDirectories.get(directory) ?? createEmptyDirectoryState();
      newDirectories.set(directory, { ...dirState, identity, isLoadingIdentity: false, lastIdentityFetch: Date.now() });
      set({ directories: newDirectories });
    } catch (error) {
      console.error('Failed to fetch git identity:', error);
      if (!isRequestCurrent(token, directory)) return;
      const newDirectories = new Map(get().directories);
      const d = newDirectories.get(directory) ?? createEmptyDirectoryState();
      newDirectories.set(directory, { ...d, isLoadingIdentity: false });
      set({ directories: newDirectories });
    }
  },

  fetchAll: async (directory, git, options = {}) => {
    const { directories } = get();
    let dirState = directories.get(directory);

    if (!dirState) {
      dirState = createEmptyDirectoryState();
      const newDirectories = new Map(directories);
      newDirectories.set(directory, dirState);
      set({ directories: newDirectories });
    }

    const { force = false, silentIfCached = false } = options;
    const now = Date.now();

    await get().fetchStatus(directory, git, {
      silent: silentIfCached && Boolean(dirState?.status),
      force,
    });

    const updatedDirState = get().directories.get(directory);
    if (!updatedDirState?.isGitRepo) return;

    await get().fetchBranches(directory, git);

    const logAge = now - (updatedDirState.lastLogFetch || 0);
    if (force || logAge > LOG_STALE_THRESHOLD || !updatedDirState.log) {
      await get().fetchLog(directory, git);
    }

    await get().fetchIdentity(directory, git);

  },

  setLogMaxCount: (directory, maxCount) => {
    const newDirectories = new Map(get().directories);
    const dirState = newDirectories.get(directory) ?? createEmptyDirectoryState();
    newDirectories.set(directory, { ...dirState, logMaxCount: maxCount });
    set({ directories: newDirectories });
  },

  ensureStatus: async (directory, git) => {
    const dirState = get().directories.get(directory);
    const now = Date.now();
    if (dirState?.status && now - dirState.lastStatusFetch < STATUS_STALE_THRESHOLD) {
      return;
    }
    await get().fetchStatus(directory, git, { silent: Boolean(dirState?.status) });
  },

  ensureAll: (directory, git) => {
    const ensureKey = runtimeDirectoryKey(getRuntimeKey(), directory);
    const existing = inFlightEnsureAllByDirectory.get(ensureKey);
    if (existing) return existing;

    const promise = (async () => {
      const dirState = get().directories.get(directory);
      const now = Date.now();
      const needsFullStatus = !dirState?.status || dirState.status.diffStats === undefined;

      if (needsFullStatus || now - (dirState?.lastStatusFetch ?? 0) >= STATUS_STALE_THRESHOLD) {
        await get().fetchStatus(directory, git, { silent: Boolean(dirState?.status) });
      }

      const updatedState = get().directories.get(directory);
      if (!updatedState?.isGitRepo) return;

      const fetches: Promise<void>[] = [];

      if (!updatedState.branches || now - updatedState.lastBranchesFetch >= BRANCHES_STALE_THRESHOLD) {
        fetches.push(get().fetchBranches(directory, git));
      }
      if (!updatedState.log || now - updatedState.lastLogFetch >= LOG_STALE_THRESHOLD) {
        fetches.push(get().fetchLog(directory, git));
      }
      if (!updatedState.identity || now - updatedState.lastIdentityFetch >= IDENTITY_STALE_THRESHOLD) {
        fetches.push(get().fetchIdentity(directory, git));
      }

      if (fetches.length > 0) await Promise.all(fetches);
    })();

    inFlightEnsureAllByDirectory.set(ensureKey, promise);
    promise.finally(() => {
      if (inFlightEnsureAllByDirectory.get(ensureKey) === promise) {
        inFlightEnsureAllByDirectory.delete(ensureKey);
      }
    });

    return promise;
  },

  refresh: async (git, options = {}) => {
    const { activeDirectory } = get();
    if (!activeDirectory) return;
    await get().fetchAll(activeDirectory, git, options);
  },
});
