import { stat } from 'node:fs/promises';
import { z } from 'zod';
import type { ScheduledTask, ScheduledWorktreeCleanup } from '../projects/contracts.js';
import { readProcessInstance } from './process-instance.js';
import type { ScheduledTasksRuntimeDependencies, ScheduledWorktreeResult } from './runtime.js';
import { ErrorMessageSchema, safeErrorMessage } from './runtime-errors.js';
import type { RemoveScheduledWorktreeInput } from './worktree-bridge.js';

const PENDING_CLEANUP_POLL_MS = 1_000;

const FsErrorCodeSchema = z.object({
  code: z.string().optional(),
});

const readDirectoryIdentity = async (directory: string): Promise<string | null> => {
  try {
    const info = await stat(directory, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}` : null;
  } catch (error) {
    const parsed = FsErrorCodeSchema.safeParse(error);
    if (parsed.success && (parsed.data.code === 'ENOENT' || parsed.data.code === 'ENOTDIR')) return null;
    throw error;
  }
};

export const createWorktreeCleanup = ({
  projectConfigRuntime,
  sessionService,
  removeTaskWorktree = null,
  readWorktreeIdentity = readDirectoryIdentity,
  readProcessIdentity = readProcessInstance,
  logger = console,
}: Pick<ScheduledTasksRuntimeDependencies,
  'projectConfigRuntime' | 'sessionService' | 'removeTaskWorktree' | 'readWorktreeIdentity' | 'readProcessIdentity' | 'logger'
>, maxRunDurationMs: number) => {
  const waitForRunSettled = async (sessionID: string, signal: AbortSignal): Promise<boolean> => {
    if (!sessionService?.open) return false;
    for (; ;) {
      signal.throwIfAborted();
      try {
        const snapshot = await sessionService.open(sessionID);
        const runtimeStatus = snapshot?.session?.runtimeStatus;
        if (runtimeStatus === 'idle') return true;
        if (runtimeStatus === 'unavailable') return false;
      } catch (error) {
        const parsedError = ErrorMessageSchema.safeParse(error);
        if (parsedError.success && (parsedError.data.statusCode === 404 || parsedError.data.status === 404)) {
          return true;
        }
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, PENDING_CLEANUP_POLL_MS));
    }
  };

  const pendingCleanups = new Map<string, AbortController>();
  const launchWorktreeCleanup = (record: ScheduledWorktreeCleanup): void => {
    if (!removeTaskWorktree || !projectConfigRuntime.finishScheduledWorktreeCleanup) return;
    const finishCleanup = projectConfigRuntime.finishScheduledWorktreeCleanup;
    if (pendingCleanups.has(record.sessionID)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(maxRunDurationMs)]);
    pendingCleanups.set(record.sessionID, controller);
    void (async () => {
      try {
        let remove = record.phase === 'removing';
        if (!remove && await readWorktreeIdentity(record.worktreeDirectory) === record.directoryIdentity) {
          remove = await waitForRunSettled(record.sessionID, signal);
        }
        signal.throwIfAborted();
        await finishCleanup(
          record.projectID,
          record.sessionID,
          remove
            ? async (current, resumingRemoval) => {
              const matching = await readWorktreeIdentity(current.worktreeDirectory) === current.directoryIdentity;
              signal.throwIfAborted();
              if (!matching && !resumingRemoval) return;
              const input: RemoveScheduledWorktreeInput = {
                projectDirectory: current.projectDirectory,
                worktreeDirectory: current.worktreeDirectory,
                branch: current.branch,
                deleteLocalBranch: true,
              };
              if (!matching) input.removeDirectory = false;
              return removeTaskWorktree(input);
            }
            : null,
          { signal },
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        try {
          if (await readWorktreeIdentity(record.worktreeDirectory) !== record.directoryIdentity) {
            const discarded = await finishCleanup(record.projectID, record.sessionID, null, { signal });
            if (discarded) return;
          }
        } catch {
          void 0;
        }
        logger.warn?.('[ScheduledTasks] failed to clean up the isolated worktree', {
          projectID: record.projectID,
          sessionID: record.sessionID,
          worktree: record.worktreeDirectory,
          reason: signal.aborted ? 'cleanup-wait-budget-exceeded' : 'cleanup-failed',
          error: safeErrorMessage(error),
        });
      } finally {
        if (pendingCleanups.get(record.sessionID) === controller) pendingCleanups.delete(record.sessionID);
      }
    })();
  };

  const recordWorktreeCleanup = async (
    projectID: string,
    task: ScheduledTask,
    projectPath: string,
    isolation: ScheduledWorktreeResult | null,
    sessionID: string,
    startedAt: number,
  ): Promise<ScheduledWorktreeCleanup | null> => {
    if (!isolation || task.cleanupWorktree === false) return null;
    if (!projectConfigRuntime.saveScheduledWorktreeCleanup) return null;
    const worktreeDirectory = isolation.directory ?? isolation.path;
    if (!worktreeDirectory) throw new Error('Run worktree path is unavailable');
    const directoryIdentity = await readWorktreeIdentity(worktreeDirectory);
    if (!directoryIdentity) throw new Error('Run worktree no longer exists');
    const ownerInstance = await readProcessIdentity(process.pid);
    if (!ownerInstance) throw new Error('Cannot identify the worktree cleanup owner');
    const record = await projectConfigRuntime.saveScheduledWorktreeCleanup(projectID, {
      projectDirectory: projectPath,
      worktreeDirectory,
      sessionID,
      branch: isolation.branch ?? null,
      startedAt,
      directoryIdentity,
      ownerPID: process.pid,
      ownerInstance,
      phase: 'waiting',
    });
    launchWorktreeCleanup(record);
    return record;
  };

  const discard = async (projectID: string, sessionID: string): Promise<void> => {
    pendingCleanups.get(sessionID)?.abort();
    pendingCleanups.delete(sessionID);
    try {
      await projectConfigRuntime.finishScheduledWorktreeCleanup?.(projectID, sessionID, null);
    } catch (discardError) {
      logger.warn?.('[ScheduledTasks] failed to discard the failed run cleanup record', {
        projectID,
        sessionID,
        error: safeErrorMessage(discardError),
      });
    }
  };

  const ownsCleanup = async (record: ScheduledWorktreeCleanup): Promise<boolean> => {
    if (record.ownerPID === 0 || !record.ownerInstance) return false;
    try {
      return await readProcessIdentity(record.ownerPID) === record.ownerInstance;
    } catch {
      return false;
    }
  };

  const reconcileWorktreeCleanups = async (): Promise<void> => {
    if (!projectConfigRuntime.listScheduledWorktreeCleanups) return;
    let records: ScheduledWorktreeCleanup[];
    try {
      records = await projectConfigRuntime.listScheduledWorktreeCleanups();
    } catch (error) {
      logger.warn?.('[ScheduledTasks] failed to read worktree cleanup records', { error: safeErrorMessage(error) });
      return;
    }
    for (const record of records) {
      if (pendingCleanups.has(record.sessionID)) continue;
      if (record.phase === 'removing' && await ownsCleanup(record)) continue;
      launchWorktreeCleanup(record);
    }
  };

  const stop = (): void => {
    for (const controller of pendingCleanups.values()) controller.abort();
    pendingCleanups.clear();
  };

  return { record: recordWorktreeCleanup, discard, reconcile: reconcileWorktreeCleanups, stop };
};
