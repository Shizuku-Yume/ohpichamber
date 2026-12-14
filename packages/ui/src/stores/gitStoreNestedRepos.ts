import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { GitDirectoriesUnsupportedError, listGitDirectories } from '@/lib/gitApiHttp';
import type { NestedRepoDiscovery, GitStoreSlice } from './gitStoreModel';
import { inFlightNestedRepoDiscovery, gitRuntimeGeneration, runtimeDirectoryKey } from './gitStoreRequests';

const GIT_NESTED_REPO_SELECTION_KEY = 'oc.gitNestedRepoSelection.v1';
const MAX_NESTED_REPO_RUNTIMES = 8;
const MAX_NESTED_REPO_ROOTS = 50;
type NestedRepoSelectionEnvelope = {
  version: 2;
  runtimes: Record<string, { updatedAt: number; roots: Record<string, string> }>;
};

const emptyNestedRepoSelection = (): NestedRepoSelectionEnvelope => ({ version: 2, runtimes: {} });

const readNestedRepoSelectionEnvelope = (): NestedRepoSelectionEnvelope => {
  try {
    const storage = getDeferredSafeStorage();
    const raw = storage.getItem(GIT_NESTED_REPO_SELECTION_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<NestedRepoSelectionEnvelope> : emptyNestedRepoSelection();
    return parsed?.version === 2 && parsed.runtimes && typeof parsed.runtimes === 'object'
      ? { version: 2, runtimes: parsed.runtimes }
      : emptyNestedRepoSelection();
  } catch {
    return emptyNestedRepoSelection();
  }
};

const writeCachedNestedRepoSelection = (runtimeKey: string, roots: Record<string, string>): void => {
  try {
    const envelope = readNestedRepoSelectionEnvelope();
    const now = Date.now();
    const boundedRoots = Object.fromEntries(
      Object.entries(roots).slice(0, MAX_NESTED_REPO_ROOTS)
    );
    envelope.runtimes[runtimeKey] = { updatedAt: now, roots: boundedRoots };
    envelope.runtimes = Object.fromEntries(
      Object.entries(envelope.runtimes).sort(([, left], [, right]) => right.updatedAt - left.updatedAt).slice(0, MAX_NESTED_REPO_RUNTIMES),
    );
    getDeferredSafeStorage().setItem(GIT_NESTED_REPO_SELECTION_KEY, JSON.stringify(envelope));
  } catch {
    // quota / serialization — ignore; the selection still lives in memory
  }
};

export const seedNestedRepoSelection = (runtimeKey: string): Map<string, string> => {
  const roots = readNestedRepoSelectionEnvelope().runtimes[runtimeKey]?.roots ?? {};
  return new Map(Object.entries(roots).filter(([root, repository]) => root && repository));
};

export const createNestedRepoActions: GitStoreSlice<
  | 'ensureNestedRepos'
  | 'selectNestedRepo'
  | 'clearNestedRepoSelection'
> = (set, get) => ({
  ensureNestedRepos: async (root, options = {}) => {
    if (!root) return;
    const { force = false } = options;
    const runtimeKey = getRuntimeKey();
    const runtimeGeneration = gitRuntimeGeneration;
    const key = runtimeDirectoryKey(runtimeKey, root);
    const current = get().nestedReposByRoot.get(root);
    if (!force && (current !== undefined || inFlightNestedRepoDiscovery.has(key))) {
      return;
    }

    const existing = inFlightNestedRepoDiscovery.get(key);
    if (existing) {
      await existing;
      return;
    }

    const discovery = (async () => {
      let repositories: string[] | null = null;
      let unsupported = false;
      try {
        repositories = await listGitDirectories(root);
      } catch (error) {
        if (error instanceof GitDirectoriesUnsupportedError) {
          unsupported = true;
        } else {
          console.error('Failed to discover nested git repositories:', error);
        }
        repositories = null;
      }

      if (runtimeKey !== getRuntimeKey() || runtimeGeneration !== gitRuntimeGeneration) return;

      const previous = get().nestedReposByRoot.get(root);
      const nextValue: NestedRepoDiscovery = unsupported
        ? (previous ?? 'unsupported')
        : (repositories ?? previous ?? null);
      const next = new Map(get().nestedReposByRoot);
      next.set(root, nextValue);
      set({ nestedReposByRoot: next });
    })();

    inFlightNestedRepoDiscovery.set(key, discovery);
    try {
      await discovery;
    } finally {
      if (inFlightNestedRepoDiscovery.get(key) === discovery) {
        inFlightNestedRepoDiscovery.delete(key);
      }
    }
  },

  selectNestedRepo: (root, repository, options = {}) => {
    if (!root || !repository) return;
    const { persist = true } = options;
    const next = new Map(get().nestedRepoSelection);
    const nextAuto = new Set(get().autoNestedRepoSelections);
    if (repository === root) {
      next.delete(root);
      nextAuto.delete(root);
    } else {
      next.set(root, repository);
      if (persist) nextAuto.delete(root);
      else nextAuto.add(root);
    }
    set({ nestedRepoSelection: next, autoNestedRepoSelections: nextAuto });
    if (persist) writeCachedNestedRepoSelection(getRuntimeKey(), Object.fromEntries([...next].filter(([key]) => !nextAuto.has(key))));
  },

  clearNestedRepoSelection: (root) => {
    if (!root) return;
    const cleared = get().nestedRepoSelection.get(root);
    if (cleared === undefined) return;
    const next = new Map(get().nestedRepoSelection);
    next.delete(root);
    const nextAuto = new Set(get().autoNestedRepoSelections);
    nextAuto.delete(root);
    set({ nestedRepoSelection: next, autoNestedRepoSelections: nextAuto });
    const nextStale = new Map(get().staleClearedSelections);
    const forRoot = new Set(nextStale.get(root));
    forRoot.add(cleared);
    nextStale.set(root, forRoot);
    set({ staleClearedSelections: nextStale });
    writeCachedNestedRepoSelection(getRuntimeKey(), Object.fromEntries([...next].filter(([key]) => !nextAuto.has(key))));
  },
});
