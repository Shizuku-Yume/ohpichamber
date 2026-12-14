import type { ScheduledTask } from '../projects/contracts.js';
import { computeNextRunAt } from './next-run.js';
import type { QueuedTaskRunItem, ScheduledTaskRunOutcome, ScheduledTasksRuntimeDependencies } from './runtime.js';
import { safeErrorMessage } from './runtime-errors.js';
import type { createTaskRunner } from './task-runner.js';
import type { TaskStore } from './task-store.js';

const DEFAULT_GLOBAL_CONCURRENCY = 4;
const DEFAULT_PROJECT_CONCURRENCY = 2;
const JITTER_MAX_MS = 2_000;
const WALL_CLOCK_CHECK_MS = 60_000;

const buildTaskKey = (projectID: string, taskID: string): string => `${projectID}:${taskID}`;

export const createTaskScheduler = (
  {
    logger = console,
    maxGlobalConcurrency = DEFAULT_GLOBAL_CONCURRENCY,
    maxProjectConcurrency = DEFAULT_PROJECT_CONCURRENCY,
  }: Pick<ScheduledTasksRuntimeDependencies, 'logger' | 'maxGlobalConcurrency' | 'maxProjectConcurrency'>,
  store: TaskStore,
  runTask: ReturnType<typeof createTaskRunner>,
) => {
  const { getTask, folderWait } = store;
  let started = false;
  const timersByTaskKey = new Map<string, ReturnType<typeof setTimeout>>();
  const queuedTaskKeys = new Set<string>();
  const runningTaskKeys = new Set<string>();
  const runningCountByProject = new Map<string, number>();
  let runningGlobalCount = 0;
  const queue: QueuedTaskRunItem[] = [];

  const clearTimerForKey = (taskKey: string): void => {
    const timer = timersByTaskKey.get(taskKey);
    if (timer) {
      clearTimeout(timer);
      timersByTaskKey.delete(taskKey);
    }
  };

  const clearTask = (projectID: string, taskID: string): void => {
    const taskKey = buildTaskKey(projectID, taskID);
    clearTimerForKey(taskKey);
    queuedTaskKeys.delete(taskKey);
  };

  const scheduleTask = (projectID: string, taskID: string, nextRunAt: number | undefined | null): void => {
    const taskKey = buildTaskKey(projectID, taskID);
    clearTimerForKey(taskKey);

    if (!started) return;
    if (nextRunAt == null || !Number.isFinite(nextRunAt) || nextRunAt <= 0) return;

    const delayBase = Math.max(0, Math.round(nextRunAt - Date.now()));
    const jitter = delayBase === 0 ? 0 : Math.floor(Math.random() * (JITTER_MAX_MS + 1));
    const delay = delayBase + jitter;
    const boundedDelay = Math.min(delay, WALL_CLOCK_CHECK_MS);

    const timer = setTimeout(() => {
      if (!started || timersByTaskKey.get(taskKey) !== timer) return;
      if (Date.now() < nextRunAt) {
        scheduleTask(projectID, taskID, nextRunAt);
        return;
      }

      clearTimerForKey(taskKey);
      const task = getTask(projectID, taskID);
      if (!task || !task.enabled) return;
      const retry = task.state.onceDelivery;
      const scheduledFor = retry?.retryAt === nextRunAt ? retry.scheduledFor : nextRunAt;
      queueTaskRun(projectID, taskID, 'scheduled', scheduledFor);
      pumpQueue();
    }, boundedDelay);

    timersByTaskKey.set(taskKey, timer);
  };

  const queueTaskRun = (
    projectID: string,
    taskID: string,
    reason: 'scheduled' | 'manual',
    scheduledFor?: number,
  ): void => {
    const taskKey = buildTaskKey(projectID, taskID);
    if (queuedTaskKeys.has(taskKey) || runningTaskKeys.has(taskKey)) return;
    queuedTaskKeys.add(taskKey);
    const item: QueuedTaskRunItem = { projectID, taskID, reason };
    if (scheduledFor !== undefined && Number.isFinite(scheduledFor)) item.scheduledFor = scheduledFor;
    queue.push(item);
  };

  const canRunTask = (projectID: string): boolean => {
    if (runningGlobalCount >= maxGlobalConcurrency) return false;
    const projectRunning = runningCountByProject.get(projectID) || 0;
    return projectRunning < maxProjectConcurrency;
  };

  const releaseRunningSlot = (projectID: string, taskKey: string): void => {
    runningTaskKeys.delete(taskKey);
    runningGlobalCount = Math.max(0, runningGlobalCount - 1);
    const nextProjectCount = Math.max(0, (runningCountByProject.get(projectID) || 1) - 1);
    if (nextProjectCount === 0) {
      runningCountByProject.delete(projectID);
    } else {
      runningCountByProject.set(projectID, nextProjectCount);
    }
  };

  const acquireSlot = (projectID: string, taskID: string): (() => void) | null => {
    const taskKey = buildTaskKey(projectID, taskID);
    if (runningTaskKeys.has(taskKey)) return null;
    runningTaskKeys.add(taskKey);
    runningGlobalCount += 1;
    runningCountByProject.set(projectID, (runningCountByProject.get(projectID) || 0) + 1);
    return () => releaseRunningSlot(projectID, taskKey);
  };

  const scheduleFutureRun = (
    projectID: string,
    taskID: string,
    nextRunAt: number | null | undefined,
    fromMs = Date.now(),
  ): boolean => {
    if (nextRunAt == null || !Number.isFinite(nextRunAt)) return false;
    const base = Number.isFinite(fromMs) ? fromMs : Date.now();
    if (nextRunAt <= base) return false;
    scheduleTask(projectID, taskID, nextRunAt);
    return true;
  };

  const rearmFromTaskOrCompute = (
    projectID: string,
    taskID: string,
    fallbackTask: ScheduledTask,
    fromMs: number,
  ): void => {
    const latest = getTask(projectID, taskID) || fallbackTask;
    if (!latest?.enabled) return;
    const base = Number.isFinite(fromMs) ? fromMs : Date.now();
    const persistedNext = latest.state?.nextRunAt;
    if (scheduleFutureRun(projectID, taskID, persistedNext, base)) return;
    const computedNext = computeNextRunAt(latest, base);
    scheduleFutureRun(projectID, taskID, computedNext, base);
  };

  const armFolderWait = (projectID: string, taskID: string, due: number, delayMs = folderWait.recheckMs): void => {
    if (!started) return;
    const taskKey = buildTaskKey(projectID, taskID);
    clearTimerForKey(taskKey);
    timersByTaskKey.set(taskKey, setTimeout(() => {
      void (async () => {
        const task = getTask(projectID, taskID);
        if (!task || folderWait.pendingFor(task) !== due) return;
        const offline = await folderWait.offlineFolder(projectID);
        const current = getTask(projectID, taskID);
        if (!current || folderWait.pendingFor(current) !== due) return;
        if (offline || !canRunTask(projectID)) {
          armFolderWait(projectID, taskID, due);
          return;
        }
        queueTaskRun(projectID, taskID, 'scheduled', due);
        pumpQueue();
      })();
    }, delayMs));
  };

  const timers = { clearTask, scheduleTask, armFolderWait };
  const controls = { acquireSlot, armFolderWait, scheduleFutureRun, rearmFromTaskOrCompute };

  const pumpQueue = (): void => {
    if (!started) return;

    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index];
      if (!item || !canRunTask(item.projectID)) continue;

      queue.splice(index, 1);
      index -= 1;

      const taskKey = buildTaskKey(item.projectID, item.taskID);
      queuedTaskKeys.delete(taskKey);

      void runTask(item, controls)
        .catch((error) => {
          logger.warn?.('[ScheduledTasks] queued run rejected', {
            projectID: item.projectID,
            taskID: item.taskID,
            reason: item.reason,
            error: safeErrorMessage(error),
          });
        })
        .finally(() => {
          pumpQueue();
        });
    }
  };

  const runNow = async (projectID: string, taskID: string): Promise<ScheduledTaskRunOutcome> => {
    const taskKey = buildTaskKey(projectID, taskID);
    if (runningTaskKeys.has(taskKey)) {
      return {
        ok: false,
        running: true,
        error: 'task is already running',
      };
    }
    if (queuedTaskKeys.has(taskKey)) {
      return {
        ok: false,
        queued: true,
        error: 'task is already queued',
      };
    }

    return runTask({ projectID, taskID, reason: 'manual' }, controls);
  };

  const stop = (): void => {
    started = false;
    for (const timer of timersByTaskKey.values()) {
      clearTimeout(timer);
    }
    timersByTaskKey.clear();
    queuedTaskKeys.clear();
    queue.length = 0;
  };

  const getStatus = () => {
    const enabledCount = store.countEnabled();
    const runningCount = runningTaskKeys.size;
    return {
      hasEnabledScheduledTasks: enabledCount > 0,
      hasRunningScheduledTasks: runningCount > 0,
      enabledScheduledTasksCount: enabledCount,
      runningScheduledTasksCount: runningCount,
      queuedScheduledTasksCount: queuedTaskKeys.size,
    };
  };

  return {
    isStarted: () => started,
    start: () => { started = true; },
    stop,
    syncProject: (projectID: string) => store.syncProject(projectID, timers),
    syncAllProjects: () => store.syncAllProjects(timers),
    runNow,
    getStatus,
  };
};
