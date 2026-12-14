import type { GitAPI, GitLogEntry } from '@/lib/api/types';
import { openMobileWorkspace } from '@/lib/mobileWorkspaceTabs';
import { discoversNestedRepos } from '@/lib/nestedRepositories';
import { isFilePathWithinDirectory, normalizeFilePath } from '@/lib/path-utils';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { commitSelectionKey, useCommitSelectionStore } from '@/stores/useCommitSelectionStore';
import { useGitStore } from '@/stores/useGitStore';
import { useUIStore } from '@/stores/useUIStore';

const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;

const isCommitSha = (value: string): boolean => COMMIT_SHA.test(value);

type OpenCommitErrorCode =
  | 'HOST_UNAVAILABLE'
  | 'HOST_REJECTED'
  | 'NO_DIRECTORY'
  | 'NOT_FOUND'
  | 'UNSUPPORTED';

type OpenCommitResult =
  | { ok: true }
  | { ok: false; code: OpenCommitErrorCode; message: string };

type OpenCommitOptions = {
  sha: string;
  directory: string | null;
  git: Pick<GitAPI, 'getGitLog'> | null;
  currentBranch: (directory: string) => Promise<string | null>;
  nestedRepositories?: (root: string) => Promise<readonly string[]>;
  repositoryPrefix?: (directory: string) => Promise<string>;
  isCurrent?: () => boolean;
  supported: boolean;
};

export const listNestedRepositories = async (root: string): Promise<readonly string[]> => {
  if (!discoversNestedRepos(root, useDirectoryStore.getState().homeDirectory)) return [];
  await useGitStore.getState().ensureNestedRepos(root, { force: true });
  const repositories = useGitStore.getState().nestedReposByRoot.get(root);
  return Array.isArray(repositories) ? repositories : [];
};

export const openCommit = async ({
  sha, directory, git, currentBranch, nestedRepositories, repositoryPrefix, isCurrent, supported,
}: OpenCommitOptions): Promise<OpenCommitResult> => {
  if (!supported) return { ok: false, code: 'UNSUPPORTED', message: 'This OhPiChamber surface has no Diff view.' };
  if (!isCommitSha(sha)) return { ok: false, code: 'HOST_REJECTED', message: 'Commit id must be 7 to 64 hex characters.' };
  if (!directory) return { ok: false, code: 'NO_DIRECTORY', message: 'No project is open.' };
  if (!git) return { ok: false, code: 'HOST_UNAVAILABLE', message: 'Git is not available yet.' };
  if (!git.getGitLog) return { ok: false, code: 'HOST_UNAVAILABLE', message: 'Git log is not available yet.' };
  const runtimeCurrent = captureRuntimeInstance();
  const { runtimeKey, nestedRepoSelection } = useGitStore.getState();
  const selected = nestedRepoSelection.get(directory);
  const current = () => {
    const state = useGitStore.getState();
    return runtimeCurrent() && state.runtimeKey === runtimeKey && (isCurrent?.() ?? true)
      && (state.nestedRepoSelection.get(directory) === selected || state.autoNestedRepoSelections.has(directory));
  };
  const changed = { ok: false, code: 'HOST_UNAVAILABLE', message: 'The active project changed.' } as const;
  const tried = new Set<string>();
  const lookup = async (folders: readonly (string | undefined)[]): Promise<{ repository: string; entry: GitLogEntry } | null> => {
    for (const repository of folders) {
      if (!current()) return null;
      if (!repository || tried.has(repository) || !isFilePathWithinDirectory(repository, directory)
        || normalizeFilePath(repository).split('/').includes('..')) continue;
      tried.add(repository);
      try {
        const entry = (await git.getGitLog(repository, { maxCount: 1, to: sha })).all[0];
        if (!entry || !entry.hash.toLowerCase().startsWith(sha.toLowerCase())) continue;
        if (!current()) return null;
        if (repository !== directory && repositoryPrefix && await repositoryPrefix(repository) !== '') continue;
        return { repository, entry };
      } catch {
        continue;
      }
    }
    return null;
  };
  let found = await lookup([selected, directory]);
  if (!found && current() && nestedRepositories) {
    found = await lookup(await nestedRepositories(directory).catch(() => []));
  }
  if (!current()) return changed;
  if (!found) return { ok: false, code: 'NOT_FOUND', message: 'That commit is not in this project.' };
  const { repository, entry } = found;
  const branch = await currentBranch(repository);
  if (!current()) return changed;
  const state = useGitStore.getState();
  if (repository !== (state.nestedRepoSelection.get(directory) ?? directory) || state.autoNestedRepoSelections.has(directory)) {
    state.selectNestedRepo(directory, repository);
  }
  useCommitSelectionStore.getState().select(commitSelectionKey(repository, branch, runtimeKey), entry);
  if (isMobileSurfaceRuntime()) {
    return openMobileWorkspace({ tab: 'changes', commit: { directory: repository } })
      ? { ok: true }
      : { ok: false, code: 'UNSUPPORTED', message: 'This OhPiChamber surface has no Diff view.' };
  }
  useUIStore.getState().openContextPanelTab(directory, { mode: 'diff', diffScope: 'commit' });
  return { ok: true };
};

export const readCurrentBranch = async (git: GitAPI, directory: string): Promise<string | null> => {
  await useGitStore.getState().ensureStatus(directory, git).catch(() => undefined);
  return useGitStore.getState().directories.get(directory)?.status?.current ?? null;
};
