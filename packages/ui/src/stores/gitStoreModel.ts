import type { StateCreator } from 'zustand';
import type {
  GitStatus,
  GitBranch,
  GitBranchListOptions,
  GitLogResponse,
  GitIdentitySummary,
  GitFileDiffResponse,
  GitSubmoduleState,
} from '@/lib/api/types';
import { seedBranchCacheDirectories } from '@/lib/git-status/branch-cache';

export type GitStatusFetchMode = 'full' | 'light';
export type GitStatusRequestOptions = { mode?: 'light'; fresh?: boolean };

export type NestedRepoDiscovery = string[] | null | 'unsupported';

export type CachedGitDiff = {
  original: string;
  modified: string;
  isBinary?: boolean;
  submodule: GitSubmoduleState | null;
};

export type CachedGitDiffEntry = CachedGitDiff & { fetchedAt: number; sizeBytes: number };

export interface DirectoryGitState {
  isGitRepo: boolean | null;
  repoUnreadable: string | null;
  status: GitStatus | null;
  branches: GitBranch | null;
  log: GitLogResponse | null;
  identity: GitIdentitySummary | null;
  diffCache: Map<string, CachedGitDiffEntry>;
  indexRevision: number;
  lastRepoCheckAt: number;
  lastStatusFetch: number;
  lastStatusChange: number;
  lastLogFetch: number;
  lastBranchesFetch: number;
  lastIdentityFetch: number;
  logMaxCount: number;
  askedRemoteOnlyBranches: string[];
  isLoadingStatus: boolean;
  isLoadingLog: boolean;
  isLoadingBranches: boolean;
  isLoadingIdentity: boolean;
}

export interface GitStore {
  runtimeKey: string;
  directories: Map<string, DirectoryGitState>;

  activeDirectory: string | null;

  setActiveDirectory: (directory: string | null) => void;
  getDirectoryState: (directory: string) => DirectoryGitState | null;

  fetchStatus: (directory: string, git: GitAPI, options?: { silent?: boolean; mode?: 'light'; force?: boolean; throwOnError?: boolean }) => Promise<boolean>;
  fetchBranches: (directory: string, git: GitAPI, options?: { remote?: 'live' }) => Promise<void>;
  isAskingRemotes: (directory: string) => boolean;
  fetchLog: (directory: string, git: GitAPI, maxCount?: number) => Promise<void>;
  fetchIdentity: (directory: string, git: GitAPI) => Promise<void>;
  fetchAll: (directory: string, git: GitAPI, options?: { force?: boolean; silentIfCached?: boolean }) => Promise<void>;

  ensureStatus: (directory: string, git: GitAPI) => Promise<void>;
  ensureAll: (directory: string, git: GitAPI) => Promise<void>;
  moveStatusPathsOptimistically: (directory: string, paths: string[], direction: 'stage' | 'unstage') => GitStatus | null;
  restoreStatus: (directory: string, status: GitStatus | null) => void;
  bumpIndexRevision: (directory: string) => void;

  getDiff: (directory: string, filePath: string) => CachedGitDiff & { fetchedAt: number } | null;
  setDiff: (directory: string, filePath: string, diff: CachedGitDiff, expectedRuntimeKey?: string) => void;
  clearDiffCache: (directory: string, filePaths?: string[]) => void;
  fetchAllDiffs: (directory: string, git: GitAPI) => Promise<void>;
  prefetchDiffs: (directory: string, git: GitAPI, filePaths: string[], options?: { maxFiles?: number }) => Promise<void>;

  setLogMaxCount: (directory: string, maxCount: number) => void;

  nestedReposByRoot: Map<string, NestedRepoDiscovery>;
  nestedRepoSelection: Map<string, string>;
  autoNestedRepoSelections: Set<string>;
  staleClearedSelections: Map<string, Set<string>>;
  ensureNestedRepos: (root: string, options?: { force?: boolean }) => Promise<void>;
  selectNestedRepo: (root: string, repository: string, options?: { persist?: boolean }) => void;
  clearNestedRepoSelection: (root: string) => void;

  recheckRepository: (directory: string, git: GitAPI) => Promise<boolean>;

  refresh: (git: GitAPI, options?: { force?: boolean }) => Promise<void>;
  resetForRuntimeSwitch: (runtimeKey: string) => void;
}

interface GitAPI {
  checkIsGitRepository: (directory: string) => Promise<boolean>;
  getGitStatus: (directory: string, options?: GitStatusRequestOptions) => Promise<GitStatus>;
  getGitBranches: (directory: string, options?: GitBranchListOptions) => Promise<GitBranch>;
  getGitLog?: (directory: string, options?: { maxCount?: number }) => Promise<GitLogResponse>;
  getCurrentGitIdentity?: (directory: string) => Promise<GitIdentitySummary | null>;
  getGitFileDiff?: (directory: string, options: { path: string; staged?: boolean; previousPath?: string; signal?: AbortSignal }) => Promise<GitFileDiffResponse>;
}

export type GitStoreSlice<Keys extends keyof GitStore> = StateCreator<GitStore, [], [], Pick<GitStore, Keys>>;

export const createEmptyDirectoryState = (): DirectoryGitState => ({
  isGitRepo: null,
  repoUnreadable: null,
  status: null,
  branches: null,
  log: null,
  identity: null,
  diffCache: new Map(),
  indexRevision: 0,
  lastRepoCheckAt: 0,
  lastStatusFetch: 0,
  lastStatusChange: 0,
  lastLogFetch: 0,
  lastBranchesFetch: 0,
  lastIdentityFetch: 0,
  logMaxCount: 25,
  askedRemoteOnlyBranches: [],
  isLoadingStatus: false,
  isLoadingLog: false,
  isLoadingBranches: false,
  isLoadingIdentity: false,
});

export const seedDirectoriesFromBranchCache = (runtimeKey: string): Map<string, DirectoryGitState> => {
  const directories = new Map<string, DirectoryGitState>();
  for (const [directory, branches] of seedBranchCacheDirectories(runtimeKey)) {
    directories.set(directory, { ...createEmptyDirectoryState(), isGitRepo: true, branches });
  }
  return directories;
};
