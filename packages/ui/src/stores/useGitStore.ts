import React from 'react';
import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { bumpDiffFetchGeneration } from '@/stores/gitDiffPrefetch';
import type { DirectoryGitState, GitStore } from './gitStoreModel';
import { createEmptyDirectoryState, seedDirectoriesFromBranchCache } from './gitStoreModel';
import { initialGitRuntimeKey, resetGitRequests } from './gitStoreRequests';
import { createGitStatusActions } from './gitStoreStatus';
import { createGitReadActions } from './gitStoreReads';
import { createGitDiffActions } from './gitStoreDiffCache';
import { seedNestedRepoSelection, createNestedRepoActions } from './gitStoreNestedRepos';

export type { NestedRepoDiscovery } from './gitStoreModel';

export const useGitStore = create<GitStore>()(
  devtools(
    (set, get, store) => ({
      runtimeKey: initialGitRuntimeKey,
      directories: seedDirectoriesFromBranchCache(initialGitRuntimeKey),
      activeDirectory: null,
      nestedReposByRoot: new Map(),
      nestedRepoSelection: seedNestedRepoSelection(initialGitRuntimeKey),
      autoNestedRepoSelections: new Set(),
      staleClearedSelections: new Map(),

      resetForRuntimeSwitch: (runtimeKey) => {
        resetGitRequests(runtimeKey);
        set({
          runtimeKey,
          directories: seedDirectoriesFromBranchCache(runtimeKey),
          activeDirectory: null,
          nestedReposByRoot: new Map(),
          nestedRepoSelection: seedNestedRepoSelection(runtimeKey),
          autoNestedRepoSelections: new Set(),
          staleClearedSelections: new Map(),
        });
      },

      setActiveDirectory: (directory) => {
        const { activeDirectory, directories } = get();
        if (activeDirectory === directory) return;

        if (activeDirectory) {
          bumpDiffFetchGeneration(activeDirectory);
        }
        if (directory) {
          bumpDiffFetchGeneration(directory);
        }

        if (directory && !directories.has(directory)) {
          const newDirectories = new Map(directories);
          newDirectories.set(directory, createEmptyDirectoryState());
          set({ activeDirectory: directory, directories: newDirectories });
        } else {
          set({ activeDirectory: directory });
        }
      },

      getDirectoryState: (directory) => {
        return get().directories.get(directory) ?? null;
      },

      ...createGitStatusActions(set, get, store),
      ...createGitReadActions(set, get, store),
      ...createGitDiffActions(set, get, store),
      ...createNestedRepoActions(set, get, store),
    }),
    { name: 'git-store' }
  )
);

export const useGitStatus = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return null;
    return state.directories.get(directory)?.status ?? null;
  });
};

export const useGitBranches = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return null;
    return state.directories.get(directory)?.branches ?? null;
  });
};

export const useGitLog = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return null;
    return state.directories.get(directory)?.log ?? null;
  });
};

export const useGitIdentity = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return null;
    return state.directories.get(directory)?.identity ?? null;
  });
};

export const useGitRepoUnreadable = (directory: string | null) => {
  return useGitStore((state) => (directory ? state.directories.get(directory)?.repoUnreadable ?? null : null));
};

export const useIsGitRepo = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return null;
    return state.directories.get(directory)?.isGitRepo ?? null;
  });
};

const isUnbornRepository = (state: DirectoryGitState | undefined): boolean =>
  state?.isGitRepo === true && state.status?.unborn === true;

export const useIsUnbornGitRepo = (directory: string | null) => {
  return useGitStore((state) => (directory ? isUnbornRepository(state.directories.get(directory)) : false));
};

export const useEffectiveGitDirectory = (root: string | null) => {
  return useGitStore((state) => {
    if (!root) return null;
    return state.nestedRepoSelection.get(root) ?? root;
  });
};

export const useNestedRepos = (root: string | null) => {
  return useGitStore((state) => {
    if (!root) return undefined;
    return state.nestedReposByRoot.get(root);
  });
};

export const useNestedRepoSelection = (root: string | null) => {
  return useGitStore((state) => {
    if (!root) return null;
    return state.nestedRepoSelection.get(root) ?? null;
  });
};

export const useAutoNestedRepoSelection = (root: string | null) => {
  return useGitStore((state) => (root ? state.autoNestedRepoSelections.has(root) : false));
};

export const useStaleClearedSelections = (root: string | null) => {
  return useGitStore((state) => {
    if (!root) return null;
    return state.staleClearedSelections.get(root) ?? null;
  });
};

export const useGitBranchLabel = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return null;
    return state.directories.get(directory)?.status?.current?.trim() ?? null;
  });
};

const allBranchesCacheRef = { current: new Map<string, string | null>() };
const EMPTY_BRANCHES = new Map<string, string | null>();

export const useGitAllBranches = (enabled = true) => {
  const heldRef = React.useRef(EMPTY_BRANCHES);
  return useGitStore((state) => {
    if (!enabled) return heldRef.current;
    const prev = allBranchesCacheRef.current;
    let same = prev.size === state.directories.size;
    if (same) {
      for (const [dir, dirState] of state.directories) {
        if (prev.get(dir) !== (dirState.status?.current ?? null)) { same = false; break; }
      }
    }
    if (same) {
      heldRef.current = prev;
      return prev;
    }
    const result = new Map<string, string | null>();
    for (const [dir, dirState] of state.directories) {
      result.set(dir, dirState.status?.current ?? null);
    }
    allBranchesCacheRef.current = result;
    heldRef.current = result;
    return result;
  });
};

export const useGitRepoStatusMap = (directories: string[], enabled = true) => {
  const cacheRef = React.useRef<Map<string, { isGitRepo: boolean | null; branch: string | null }>>(new Map());
  return useGitStore((state) => {
    const prev = cacheRef.current;
    if (!enabled) return prev;
    let same = prev.size === directories.length;
    if (same) {
      for (const dir of directories) {
        const d = state.directories.get(dir);
        const pv = prev.get(dir);
        if (!pv || (d?.isGitRepo ?? null) !== pv.isGitRepo || (d?.status?.current ?? null) !== pv.branch) { same = false; break; }
      }
    }
    if (same) return prev;
    const result = new Map<string, { isGitRepo: boolean | null; branch: string | null }>();
    for (const dir of directories) {
      const d = state.directories.get(dir);
      result.set(dir, { isGitRepo: d?.isGitRepo ?? null, branch: d?.status?.current ?? null });
    }
    cacheRef.current = result;
    return result;
  });
};

export const useGitLoadingStatus = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return false;
    return state.directories.get(directory)?.isLoadingStatus ?? false;
  });
};

export const useGitBranchesFetchedAt = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return 0;
    return state.directories.get(directory)?.lastBranchesFetch ?? 0;
  });
};

export const useGitLoadingBranches = (directory: string | null) => {
  return useGitStore((state) => {
    if (!directory) return false;
    return state.directories.get(directory)?.isLoadingBranches ?? false;
  });
};
