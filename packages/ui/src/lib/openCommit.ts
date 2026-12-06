import type { GitAPI } from '@/lib/api/types';
import { openMobileWorkspace } from '@/lib/mobileWorkspaceTabs';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { commitSelectionKey, useCommitSelectionStore } from '@/stores/useCommitSelectionStore';
import { useGitStore } from '@/stores/useGitStore';
import { useUIStore } from '@/stores/useUIStore';

export const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;

export const isCommitSha = (value: string): boolean => COMMIT_SHA.test(value);

export type OpenCommitErrorCode =
  | 'HOST_UNAVAILABLE'
  | 'HOST_REJECTED'
  | 'NO_DIRECTORY'
  | 'NOT_FOUND'
  | 'UNSUPPORTED';

export type OpenCommitResult =
  | { ok: true }
  | { ok: false; code: OpenCommitErrorCode; message: string };

type OpenCommitOptions = {
  sha: string;
  directory: string | null;
  git: Pick<GitAPI, 'getGitLog'> | null;
  currentBranch: (directory: string) => Promise<string | null>;
  supported: boolean;
};

export const openCommit = async ({ sha, directory, git, currentBranch, supported }: OpenCommitOptions): Promise<OpenCommitResult> => {
  if (!supported) return { ok: false, code: 'UNSUPPORTED', message: 'This OhPiChamber surface has no Diff view.' };
  if (!isCommitSha(sha)) return { ok: false, code: 'HOST_REJECTED', message: 'Commit id must be 7 to 64 hex characters.' };
  if (!directory) return { ok: false, code: 'NO_DIRECTORY', message: 'No project is open.' };
  if (!git) return { ok: false, code: 'HOST_UNAVAILABLE', message: 'Git is not available yet.' };
  const runtimeKey = getRuntimeKey();
  let entry;
  if (!git.getGitLog) return { ok: false, code: 'HOST_UNAVAILABLE', message: 'Git log is not available yet.' };
  try {
    const log = await git.getGitLog(directory, { maxCount: 1, to: sha });
    entry = log.all[0];
  } catch {
    return { ok: false, code: 'NOT_FOUND', message: 'That commit is not in this project.' };
  }
  if (!entry || !entry.hash.toLowerCase().startsWith(sha.toLowerCase())) {
    return { ok: false, code: 'NOT_FOUND', message: 'That commit is not in this project.' };
  }
  const branch = await currentBranch(directory);
  if (getRuntimeKey() !== runtimeKey) return { ok: false, code: 'HOST_UNAVAILABLE', message: 'The connection changed.' };
  useCommitSelectionStore.getState().select(commitSelectionKey(directory, branch, useGitStore.getState().runtimeKey), entry);
  if (isMobileSurfaceRuntime()) {
    return openMobileWorkspace({ tab: 'changes', commit: { directory } })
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
