import { controlErrorFields } from '../ohpichamber-control/error.js';
import type { ScheduledTask, ScheduledTaskStatePatch, ScheduledTaskStateResult, ScheduledTaskStatus } from '../projects/contracts.js';
import type { createExistingSessionTasks, ScheduledTaskRunEvent } from './existing-session.js';
import { TASK_DUE_SLACK_MS, computeNextRunAt, sameSchedule } from './next-run.js';
import type { QueuedTaskRunItem, ScheduledTaskRunOutcome, ScheduledTasksRuntimeDependencies, ScheduledWorktreeResult } from './runtime.js';
import { safeErrorMessage } from './runtime-errors.js';
import type { createSessionDispatch } from './session-dispatch.js';
import type { TaskStore } from './task-store.js';

interface IsolationRef {
  current: ScheduledWorktreeResult | null;
}

interface TaskStateHolder {
  task: ScheduledTask | null;
  updated?: boolean;
}

interface TaskRunControls {
  acquireSlot: (projectID: string, taskID: string) => (() => void) | null;
  armFolderWait: (projectID: string, taskID: string, due: number) => void;
  scheduleFutureRun: (projectID: string, taskID: string, nextRunAt: number | null | undefined, fromMs?: number) => boolean;
  rearmFromTaskOrCompute: (projectID: string, taskID: string, fallbackTask: ScheduledTask, fromMs: number) => void;
}

interface TaskRunnerContext {
  store: Pick<TaskStore, 'folderWait' | 'getTask' | 'updateInMemoryTask'>;
  dispatch: ReturnType<typeof createSessionDispatch>;
  runExisting: ReturnType<typeof createExistingSessionTasks>['run'];
  maxRunDurationMs: number;
}

const prepareOccurrenceClaim = (task: ScheduledTask, scheduledFor: number, runStartedAt: number) => {
  const nextAfterClaim = computeNextRunAt(task, Math.max(runStartedAt, scheduledFor + 1));
  const claimPatch: ScheduledTaskStatePatch = {
    lastScheduledFor: Math.round(scheduledFor),
    lastRunAt: runStartedAt,
    lastStatus: 'running',
    waitingForFolder: undefined,
    lastError: undefined,
    lastSessionId: undefined,
    updatedAt: runStartedAt,
    nextRunAt: nextAfterClaim !== null && Number.isFinite(nextAfterClaim) ? nextAfterClaim : undefined,
  };

  const unclaimed = (candidate: ScheduledTask): boolean => {
    const lastScheduledFor = candidate.state?.lastScheduledFor;
    return lastScheduledFor === undefined || !Number.isFinite(lastScheduledFor)
      || Math.abs(lastScheduledFor - scheduledFor) > TASK_DUE_SLACK_MS;
  };

  const canClaimOccurrence = (candidate: ScheduledTask): boolean => {
    if (!candidate?.enabled) return false;
    if (task.schedule.kind === 'once' && (!sameSchedule(candidate, task) || candidate.targetSessionId !== task.targetSessionId)) return false;
    return unclaimed(candidate);
  };

  return { claimPatch, canClaimOccurrence, unclaimed };
};

export const createTaskRunner = (
  { projectConfigRuntime, emitTaskRunEvent, logger = console }: Pick<ScheduledTasksRuntimeDependencies,
    'projectConfigRuntime' | 'emitTaskRunEvent' | 'logger'
  >,
  { store, dispatch, runExisting, maxRunDurationMs }: TaskRunnerContext,
) => {
  const { getTask, updateInMemoryTask, folderWait } = store;

  return async (
    { projectID, taskID, reason, scheduledFor }: QueuedTaskRunItem,
    { acquireSlot, armFolderWait, scheduleFutureRun, rearmFromTaskOrCompute }: TaskRunControls,
  ): Promise<ScheduledTaskRunOutcome> => {
    const task = getTask(projectID, taskID);
    if (!task || (reason !== 'manual' && !task.enabled)) {
      return { ok: false, skipped: true };
    }

    const waitForFolder = async (due: number, claimed = false): Promise<ScheduledTaskRunOutcome> => {
      const waited = await folderWait.wait(projectID, task, due, { claimed });
      if (!waited.task || !waited.updated) return { ok: false, skipped: true };
      updateInMemoryTask(projectID, waited.task);
      armFolderWait(projectID, task.id, due);
      emitTaskRunEvent?.({ projectID, taskID: task.id, ranAt: Date.now(), status: 'queued' });
      const outcome: ScheduledTaskRunOutcome = { ok: false, statusCode: 503, task: waited.task };
      if (waited.task.state.lastError !== undefined) outcome.error = waited.task.state.lastError;
      return outcome;
    };

    const pending = folderWait.pendingFor(task);
    const onceDue = reason === 'scheduled' && task.schedule.kind === 'once' && scheduledFor !== undefined && Number.isFinite(scheduledFor)
      ? scheduledFor
      : null;
    const waitDue = pending ?? onceDue;
    if (task.schedule.kind === 'once' && waitDue !== null && (reason === 'scheduled' || pending !== null)) {
      if (reason === 'scheduled') {
        if (onceDue !== null && pending === null && computeNextRunAt(task, 0) !== onceDue) {
          return { ok: false, skipped: true };
        }
        const current = getTask(projectID, taskID);
        if (!current || !sameSchedule(current, task)) {
          return { ok: false, skipped: true };
        }
      }
      if (await folderWait.offlineFolder(projectID)) {
        return waitForFolder(waitDue);
      }
      if (pending !== null && reason === 'manual') {
        const cleared = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, {
          waitingForFolder: undefined,
          lastStatus: 'idle',
          lastError: undefined,
          updatedAt: Date.now(),
        });
        if (cleared.task) updateInMemoryTask(projectID, cleared.task);
      }
    }

    if (task.targetSessionId) {
      const nextRunAt = computeNextRunAt(task, Math.max(Date.now(), (scheduledFor ?? 0) + 1));
      const result = await runExisting(projectID, task, reason, scheduledFor, nextRunAt);
      if (reason === 'scheduled') {
        if (onceDue !== null && !result.ok && result.delivery === 'rejected') {
          if (result.task) updateInMemoryTask(projectID, result.task);
          if (!result.queued && await folderWait.offlineFolder(projectID)) return waitForFolder(onceDue, true);
          const retryAt = result.task?.state.onceDelivery?.retryAt;
          if (retryAt) scheduleFutureRun(projectID, taskID, retryAt, 0);
        } else if (onceDue === null) {
          scheduleFutureRun(projectID, taskID, nextRunAt);
        }
      }
      return result;
    }

    const release = acquireSlot(projectID, taskID);
    if (!release) return { ok: false, running: true };

    try {
      const runStartedAt = Date.now();

      if (reason === 'scheduled') {
        if (scheduledFor === undefined || !Number.isFinite(scheduledFor)) {
          return { ok: false, skipped: true, reason: 'missing-scheduled-for' };
        }

        const { claimPatch, canClaimOccurrence, unclaimed } = prepareOccurrenceClaim(task, scheduledFor, runStartedAt);
        let claimResult: ScheduledTaskStateResult;
        try {
          claimResult = await projectConfigRuntime.updateScheduledTaskStateIf(projectID, taskID, canClaimOccurrence, claimPatch);
        } catch (claimError) {
          const message = safeErrorMessage(claimError);
          logger.warn?.('[ScheduledTasks] occurrence claim failed', {
            projectID,
            taskID,
            error: message,
          });
          rearmFromTaskOrCompute(projectID, taskID, task, Math.max(runStartedAt, scheduledFor + 1));

          const claimFailurePatch = {
            lastStatus: 'error' as const,
            lastError: `Scheduled claim failed: ${message}`,
            updatedAt: Date.now(),
          };
          try {
            const recorded = await projectConfigRuntime.updateScheduledTaskStateIf(
              projectID,
              taskID,
              unclaimed,
              claimFailurePatch,
            );
            if (recorded.task) updateInMemoryTask(projectID, recorded.task);
          } catch {
            updateInMemoryTask(projectID, {
              ...task,
              state: {
                ...(task.state || {}),
                ...claimFailurePatch,
              },
            });
          }

          return { ok: false, skipped: true, reason: 'claim-failed', error: message };
        }

        if (!claimResult?.updated) {
          if (claimResult?.task) {
            updateInMemoryTask(projectID, claimResult.task);
            rearmFromTaskOrCompute(
              projectID,
              taskID,
              claimResult.task,
              Math.max(Date.now(), scheduledFor + 1),
            );
          }
          return { ok: false, skipped: true, reason: 'occurrence-claimed' };
        }

        if (claimResult.task) {
          updateInMemoryTask(projectID, claimResult.task);
        }
      } else {
        try {
          const startResult = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, {
            lastRunAt: runStartedAt,
            lastStatus: 'running',
            lastError: undefined,
            lastSessionId: undefined,
            updatedAt: runStartedAt,
          });
          if (startResult.task) {
            updateInMemoryTask(projectID, startResult.task);
          }
        } catch (startError) {
          const message = safeErrorMessage(startError);
          logger.warn?.('[ScheduledTasks] manual start state write failed', {
            projectID,
            taskID,
            error: message,
          });
          return { ok: false, error: message, reason: 'start-state-failed' };
        }
      }

      let status: ScheduledTaskStatus = 'success';
      let sessionID: string | undefined;
      let sessionDirectory: string | undefined;
      let durationMs = 0;
      let errorMessage: string | undefined;
      let createdSessionID: string | undefined;
      let timedOut = false;
      let submitting = false;
      let superseded = false;
      const ownsDirectRun = (candidate: ScheduledTask): boolean => candidate.enabled && sameSchedule(task, candidate)
        && !candidate.targetSessionId && candidate.state.lastScheduledFor === onceDue && candidate.state.lastRunAt === runStartedAt;
      const writeRunState = (patch: ScheduledTaskStatePatch) => onceDue === null
        ? projectConfigRuntime.updateScheduledTaskState(projectID, taskID, patch)
        : projectConfigRuntime.updateScheduledTaskStateIf(projectID, taskID, ownsDirectRun, patch);
      const runIsolationRef: IsolationRef = { current: null };
      const recordCreatedSession = async (id: string, isolation: ScheduledWorktreeResult | null): Promise<void> => {
        createdSessionID = id;
        runIsolationRef.current = isolation ?? null;
        try {
          const recorded = await writeRunState({
            lastSessionId: id,
            lastRunIsolated: isolation ? true : undefined,
            lastRunBranch: isolation && task.cleanupWorktree === false && isolation.branch
              ? String(isolation.branch)
              : undefined,
          });
          if (onceDue !== null && !recorded.updated) superseded = true;
          if (recorded.task) {
            updateInMemoryTask(projectID, recorded.task);
          }
        } catch (error) {
          logger.warn?.('[ScheduledTasks] failed to record the run session', {
            projectID,
            taskID,
            error: safeErrorMessage(error),
          });
        }
      };

      try {
        const runPromise = dispatch(projectID, task, recordCreatedSession, () => {
          if (superseded) throw new Error('Scheduled occurrence changed');
          if (timedOut) throw new Error('scheduled task run timed out');
          submitting = true;
        });
        let timeoutID: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
          timeoutID = setTimeout(() => {
            timedOut = true;
            reject(new Error('scheduled task run timed out'));
          }, maxRunDurationMs);
        });

        const result = await Promise.race([runPromise, timeoutPromise]).finally(() => {
          clearTimeout(timeoutID);
        });
        sessionID = result.sessionID;
        sessionDirectory = result.directory;
        durationMs = result.durationMs;
        status = 'success';
        logger.info?.(
          '[ScheduledTasks] run completed',
          { projectID, taskID, status, reason, sessionID, durationMs },
        );
      } catch (error) {
        if (onceDue !== null && !timedOut && !createdSessionID && await folderWait.offlineFolder(projectID)) {
          return await waitForFolder(onceDue, true);
        }
        status = 'error';
        const refusal = controlErrorFields(error);
        const rejected = refusal?.refusalVerified === true && refusal.code !== 'COMMAND_IN_FLIGHT';
        errorMessage = onceDue !== null && submitting && !rejected
          ? `Delivery unconfirmed: ${safeErrorMessage(error)}`
          : safeErrorMessage(error);
        logger.warn?.('[ScheduledTasks] run failed', {
          projectID,
          taskID,
          reason,
          status,
          error: errorMessage,
        });
      }

      const finishedAt = Date.now();
      if (!durationMs) {
        durationMs = Math.max(0, finishedAt - runStartedAt);
      }
      const latestTask = getTask(projectID, taskID) || task;
      const nextRunAt = computeNextRunAt(latestTask, finishedAt);

      const statePatch: ScheduledTaskStatePatch = {
        lastStatus: status,
        lastDurationMs: durationMs,
        lastError: status === 'error' ? errorMessage : undefined,
        lastSessionId: sessionID ?? createdSessionID,
        lastRunIsolated: runIsolationRef.current ? true : undefined,
        lastRunBranch: runIsolationRef.current && task.cleanupWorktree === false && runIsolationRef.current.branch
          ? String(runIsolationRef.current.branch)
          : undefined,
        nextRunAt: nextRunAt !== null && Number.isFinite(nextRunAt) ? nextRunAt : undefined,
        updatedAt: finishedAt,
      };

      if (onceDue !== null && status === 'success') statePatch.completeOnce = true;
      let stateResult: TaskStateHolder = { task: null };
      try {
        stateResult = await writeRunState(statePatch);
        if (stateResult.task) {
          updateInMemoryTask(projectID, stateResult.task);
          if (stateResult.task.enabled) {
            scheduleFutureRun(
              projectID,
              taskID,
              stateResult.task.state?.nextRunAt,
              finishedAt,
            );
          }
        }
      } catch (persistError) {
        const message = safeErrorMessage(persistError);
        logger.warn?.('[ScheduledTasks] run completion state write failed', {
          projectID,
          taskID,
          reason,
          error: message,
        });

        const recoveredTask: ScheduledTask = {
          ...latestTask,
          state: {
            ...(latestTask.state || {}),
            lastStatus: status,
            lastDurationMs: durationMs,
            lastError: status === 'error' ? errorMessage : undefined,
            lastSessionId: sessionID ?? createdSessionID,
            nextRunAt: nextRunAt !== null && Number.isFinite(nextRunAt) ? nextRunAt : undefined,
            updatedAt: finishedAt,
          },
        };
        updateInMemoryTask(projectID, recoveredTask);

        try {
          const retry = await writeRunState(statePatch);
          if (retry.task) {
            updateInMemoryTask(projectID, retry.task);
            stateResult = retry;
            if (retry.task.enabled) {
              scheduleFutureRun(projectID, taskID, retry.task.state?.nextRunAt, finishedAt);
            }
          }
        } catch (retryError) {
          logger.warn?.('[ScheduledTasks] run completion state retry failed', {
            projectID,
            taskID,
            reason,
            error: safeErrorMessage(retryError),
          });
          stateResult = { task: recoveredTask };
          rearmFromTaskOrCompute(projectID, taskID, recoveredTask, finishedAt);
        }

        const failedOutcome: ScheduledTaskRunOutcome = {
          ok: status === 'success',
          status,
          task: stateResult.task || recoveredTask,
          persistError: message,
          reason: 'completion-state-failed',
        };
        if (sessionID !== undefined) failedOutcome.sessionID = sessionID;
        if (sessionDirectory !== undefined) failedOutcome.directory = sessionDirectory;
        if (status === 'error' && errorMessage !== undefined) failedOutcome.error = errorMessage;
        return failedOutcome;
      }

      if (onceDue !== null && stateResult.updated === false) {
        return { ok: false, skipped: true, reason: 'occurrence-changed' };
      }
      try {
        const event: ScheduledTaskRunEvent = {
          projectID,
          taskID,
          ranAt: finishedAt,
          status,
        };
        if (sessionID) event.sessionID = sessionID;
        emitTaskRunEvent?.(event);
      } catch {
        void 0;
      }

      const outcome: ScheduledTaskRunOutcome = {
        ok: status === 'success',
        status,
        task: stateResult.task || null,
      };
      if (sessionID !== undefined) outcome.sessionID = sessionID;
      if (sessionDirectory !== undefined) outcome.directory = sessionDirectory;
      if (errorMessage !== undefined) outcome.error = errorMessage;
      return outcome;
    } finally {
      release();
    }
  };
};
