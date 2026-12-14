import React from 'react';
import { create } from 'zustand';
import { GitWorktreeRequestError, type GitWorktreeArchive } from '@/lib/api/types';
import { isConflictedStatusFile } from '@/components/views/git/changeStatus';
import { canArchiveWorktrees, getGitStatus, git } from '@/lib/gitApi';
import type { Session } from '@ohpichamber/agent-contract';
import { normalizePath } from '@/lib/pathNormalization';
import { captureRuntimeInstance, getRuntimeKey, getRuntimeSwitchRevision, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { resolveWorktreeSetupCommandsOrCancel } from '@/lib/sharedTrustConfirmation';
import {
  archiveProjectWorktree,
  createWorktree,
  listProjectWorktrees,
  removeProjectWorktree,
  resolveWorktreeTeardownCommand,
  type ProjectRef,
} from '@/lib/worktrees/worktreeManager';
import { clearWorktreeRemoval, markWorktreeRemoving } from '@/lib/worktrees/worktreeRemovalState';
import { getSafeStorage } from '@/stores/utils/safeStorage';
import { z } from 'zod';
import { refreshGlobalSessions, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { deleteSessions, moveSessionToDirectory } from '@/sync/session-lifecycle';
import { unarchiveSessions } from '@/sync/session-archive';
import type { WorktreeMetadata } from '@/types/worktree';

type ProjectArchives =
  | { status: 'loading'; archives: GitWorktreeArchive[] }
  | { status: 'ready'; archives: GitWorktreeArchive[] }
  | { status: 'error'; archives: GitWorktreeArchive[]; error: string };

type WorktreeArchivesState = { byProject: ReadonlyMap<string, ProjectArchives> };

const useWorktreeArchivesStore = create<WorktreeArchivesState>(() => ({ byProject: new Map() }));

const setProjectArchives = (projectPath: string, value: ProjectArchives): void => {
  const next = new Map(useWorktreeArchivesStore.getState().byProject);
  next.set(projectPath, value);
  useWorktreeArchivesStore.setState({ byProject: next });
};

const latestListing = new Map<string, number>();
let listingSequence = 0;

export async function loadWorktreeArchives(projectPath: string): Promise<GitWorktreeArchive[]> {
  const key = normalizePath(projectPath);
  if (!key || !canArchiveWorktrees()) return [];
  const runtime = getRuntimeKey();
  const request = ++listingSequence;
  latestListing.set(key, request);
  const isLatest = () => getRuntimeKey() === runtime && latestListing.get(key) === request;
  const previous = useWorktreeArchivesStore.getState().byProject.get(key)?.archives ?? [];
  setProjectArchives(key, { status: 'loading', archives: previous });
  try {
    const archives = await git.worktree.listArchives(key);
    if (isLatest()) setProjectArchives(key, { status: 'ready', archives });
    return archives;
  } catch (error) {
    if (isLatest()) {
      setProjectArchives(key, { status: 'error', archives: previous, error: error instanceof Error ? error.message : String(error) });
    }
    throw error;
  }
}

const EMPTY: ProjectArchives = { status: 'ready', archives: [] };

export const useProjectWorktreeArchives = (projectPath: string | null | undefined): ProjectArchives => {
  const key = normalizePath(projectPath ?? null);
  React.useEffect(() => {
    if (key) void loadWorktreeArchives(key).catch(() => undefined);
  }, [key]);
  return useWorktreeArchivesStore((state) => (key ? state.byProject.get(key) : undefined) ?? EMPTY);
};

export const useWorktreeArchivesByProject = (): ReadonlyMap<string, ProjectArchives> => useWorktreeArchivesStore((state) => state.byProject);

subscribeRuntimeEndpointChanged(() => {
  if (useWorktreeArchivesStore.getState().byProject.size > 0) useWorktreeArchivesStore.setState({ byProject: new Map() });
});

const newArchiveId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export async function archiveWorktreeWork(input: {
  project: ProjectRef;
  worktree: WorktreeMetadata;
  sessions: readonly Session[];
  title?: string;
  askForTrust?: boolean;
}): Promise<void> {
  const isCurrent = captureRuntimeInstance();
  const sessionIds = input.sessions.map((session) => session.sessionId);
  let sessionsChanged = false;
  markWorktreeRemoving(input.worktree.path);
  try {
    const teardownCommand = await resolveWorktreeTeardownCommand(input.project, input.worktree, { ask: input.askForTrust });
    if (!isCurrent()) throw new Error('Runtime changed');
    if (teardownCommand) {
      await git.worktree.teardown(normalizePath(input.project.path) ?? input.project.path, { directory: input.worktree.path, teardownCommand });
    }
    if (!isCurrent()) throw new Error('Runtime changed');
    await archiveProjectWorktree(input.project, input.worktree, { id: newArchiveId(), sessionIds, title: input.title });
    sessionsChanged = true;
  } catch (error) {
    sessionsChanged = error instanceof GitWorktreeRequestError && error.code === 'WORKTREE_ARCHIVE_PARTIAL';
    throw error;
  } finally {
    if (isCurrent()) {
      clearWorktreeRemoval(input.worktree.path);
      void loadWorktreeArchives(input.project.path).catch(() => undefined);
      if (sessionsChanged) await refreshGlobalSessions();
    }
  }
}

export const archivedWorktreeLabel = (archive: GitWorktreeArchive): string => (
  archive.title || archive.branch || archive.path.split('/').filter(Boolean).pop() || archive.path
);

const lastSegment = (path: string): string => normalizePath(path)?.split('/').filter(Boolean).pop() ?? '';

export type WorktreeArchiveRestore =
  | { outcome: 'restored'; worktree: WorktreeMetadata; conflicts: boolean; sessionsFailed: number }
  | { outcome: 'cancelled' };

const restoresInFlight = new Map<string, Promise<WorktreeArchiveRestore>>();

export function restoreArchivedWorktree(input: {
  project: ProjectRef;
  archive: GitWorktreeArchive;
  /** Set when an earlier restore was ambiguous: the Host resumes that attempt. */
  recovery?: { head: string; revision: number };
}): Promise<WorktreeArchiveRestore> {
  const key = JSON.stringify([getRuntimeKey(), getRuntimeSwitchRevision(), normalizePath(input.project.path), input.archive.id]);
  const running = restoresInFlight.get(key);
  if (running) return running;
  const restore = restoreArchivedWorktreeOnce(input).finally(() => restoresInFlight.delete(key));
  restoresInFlight.set(key, restore);
  return restore;
}

async function restoreArchivedWorktreeOnce(input: {
  project: ProjectRef;
  archive: GitWorktreeArchive;
  recovery?: { head: string; revision: number };
}): Promise<WorktreeArchiveRestore> {
  const isCurrent = captureRuntimeInstance();
  const { project, archive } = input;
  const setupCommands = await resolveWorktreeSetupCommandsOrCancel(project);
  if (setupCommands === null || !isCurrent()) return { outcome: 'cancelled' };

  const worktreeName = lastSegment(archive.path);
  const worktree = archive.branchExists
    ? await createWorktree(project, { mode: 'existing', existingBranch: archive.branch, worktreeName, setupCommands })
    : await createWorktree(project, {
      mode: 'new',
      branchName: archive.branch || worktreeName,
      startRef: archive.head,
      worktreeName,
      setupCommands,
    });
  if (!isCurrent()) return { outcome: 'cancelled' };
  let conflicts: boolean;
  try {
    const { recovery } = input;
    ({ conflicts } = await git.worktree.restoreArchive(worktree.path, archive.id, recovery
      ? { mode: 'same_target', revision: recovery.revision }
      : undefined));
  } catch (error) {
    if (!isCurrent()) throw error;
    // A dropped reply can mean the Host already consumed the archive. Only
    // a refusal before application permits deleting a fresh checkout. A
    // recovery can target an earlier attempt, so never clean it up here.
    const refused = !input.recovery && error instanceof GitWorktreeRequestError
      && (error.code === 'WORKTREE_ARCHIVE_NOT_APPLIED' || error.code === 'WORKTREE_ARCHIVE_NOT_FOUND'
        || error.code === 'WORKTREE_BOOTSTRAP_FAILED');
    try {
      if (refused) {
        await removeProjectWorktree(project, worktree, { deleteLocalBranch: !archive.branchExists });
        if (isCurrent()) void loadWorktreeArchives(project.path).catch(() => undefined);
        throw error;
      }
      if (!canArchiveWorktrees() || !normalizePath(project.path)) throw error;
      const listing = await loadWorktreeArchives(project.path).catch(() => null);
      if (!isCurrent() || !listing || listing.some((entry) => entry.id === archive.id)) throw error;
      const status = await getGitStatus(worktree.path, { fresh: true });
      conflicts = status.files.some(isConflictedStatusFile);
    } finally {
      if (isCurrent()) await refreshGlobalSessions();
    }
    if (!isCurrent()) return { outcome: 'cancelled' };
    // Host restore finalizes session moves before consuming the ref. Do not
    // replay writes from the pre-restore client snapshot after a lost reply.
    noteRestoredWorktree(worktree.path);
    void listProjectWorktrees(project, { force: true }).catch(() => undefined);
    return { outcome: 'restored', worktree, conflicts, sessionsFailed: 0 };
  }
  if (!isCurrent()) return { outcome: 'cancelled' };
  noteRestoredWorktree(worktree.path);

  const from = normalizePath(archive.path);
  const to = normalizePath(worktree.path);
  const { entityById } = useGlobalSessionsStore.getState();
  const sessions = (archive.sessionIds ?? []).flatMap((id) => {
    const session = entityById.get(id);
    return session ? [session] : [];
  });
  let sessionsFailed = 0;
  if (from && to && from !== to) {
    for (const session of sessions) {
      if (!isCurrent()) return { outcome: 'cancelled' };
      const directory = normalizePath(session.displayPath);
      if (!directory || (directory !== from && !directory.startsWith(`${from}/`))) continue;
      await moveSessionToDirectory(session, directory, `${to}${directory.slice(from.length)}`).catch(() => { sessionsFailed += 1; });
    }
  }
  if (!isCurrent()) return { outcome: 'cancelled' };
  const archived = sessions.filter((session) => session.archivedAt !== undefined).map((session) => session.sessionId);
  if (archived.length > 0) {
    const { failedIds } = await unarchiveSessions(archived, { undo: true });
    sessionsFailed += failedIds.length;
  }

  if (isCurrent()) {
    void listProjectWorktrees(project, { force: true }).catch(() => undefined);
    void loadWorktreeArchives(project.path).catch(() => undefined);
    await refreshGlobalSessions();
  }
  return { outcome: 'restored', worktree, conflicts, sessionsFailed };
}

/**
 * Deletes an archive for good: its sessions still in the archive, its
 * snapshot and its local branch (unless a checkout uses that branch again). A
 * session that came back to work (an archive kept after a restore with
 * conflicts) is not the archive's to delete. Sessions go first: one that will
 * not delete stops it, so the archive that explains it stays.
 */
export async function deleteArchivedWorktree(input: {
  project: ProjectRef;
  archive: GitWorktreeArchive;
  /** The local branch too, when the user asked; a branch a checkout uses again stays. */
  deleteBranch?: boolean;
}): Promise<void> {
  const { entityById } = useGlobalSessionsStore.getState();
  const others = useWorktreeArchivesStore.getState().byProject.get(normalizePath(input.project.path) ?? '')?.archives ?? [];
  const elsewhere = new Set(others.filter((archive) => archive.id !== input.archive.id).flatMap((archive) => archive.sessionIds ?? []));
  const sessionIds = (input.archive.sessionIds ?? []).filter((id) => entityById.get(id)?.archivedAt !== undefined && !elsewhere.has(id));
  if (sessionIds.length > 0) {
    const { failedIds } = await deleteSessions(sessionIds);
    if (failedIds.length > 0) throw new Error(`Could not delete ${failedIds.length} session(s)`);
  }
  try {
    await git.worktree.deleteArchive(normalizePath(input.project.path) ?? input.project.path, {
      id: input.archive.id,
      deleteBranch: input.deleteBranch === true,
    });
  } finally {
    void loadWorktreeArchives(input.project.path).catch(() => undefined);
  }
}

// Worktrees restored here, for the merged-PR cleanup: restoring one whose PR
// is merged is the user taking it back, and the cleanup would otherwise
// archive it again on its next pass.
const RESTORED_STORAGE_KEY = 'ohpichamber.mergedWorktreeCleanup.restored';
const RESTORED_LIMIT = 100;
const restoredSchema = z.array(z.string()).catch([]);

const readRestored = (): string[] => {
  try {
    return restoredSchema.parse(JSON.parse(getSafeStorage().getItem(RESTORED_STORAGE_KEY) ?? '[]'));
  } catch {
    return [];
  }
};

const writeRestored = (paths: string[]): void => {
  getSafeStorage().setItem(RESTORED_STORAGE_KEY, JSON.stringify(paths.slice(-RESTORED_LIMIT)));
};

const noteRestoredWorktree = (path: string): void => {
  const key = normalizePath(path);
  if (key) writeRestored([...readRestored().filter((entry) => entry !== key), key]);
};

export const takeRestoredWorktree = (path: string): boolean => {
  const key = normalizePath(path);
  const restored = readRestored();
  if (!key || !restored.includes(key)) return false;
  writeRestored(restored.filter((entry) => entry !== key));
  return true;
};
