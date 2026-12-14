import type { ScheduledTask, ScheduledTaskStatePatch, SessionProject } from '../projects/contracts.js';
import { createFolderWait } from './folder-wait.js';
import { readProjectLoops, type ScheduledTasksLoopLogger } from './loops.js';
import { computeNextRunAt, unstartedRunAt } from './next-run.js';
import type { ScheduledTasksRuntimeDependencies } from './runtime.js';
import { ErrorMessageSchema, safeErrorMessage } from './runtime-errors.js';

interface ScheduleTimers {
  clearTask: (projectID: string, taskID: string) => void;
  scheduleTask: (projectID: string, taskID: string, nextRunAt: number | undefined | null) => void;
  armFolderWait: (projectID: string, taskID: string, due: number, delayMs?: number) => void;
}

export const createTaskStore = ({
  projectConfigRuntime,
  listProjects,
  chatsScope = null,
  isFolderUnreachable,
  folderRecheckMs,
  logger = console,
}: Pick<ScheduledTasksRuntimeDependencies,
  'projectConfigRuntime' | 'listProjects' | 'chatsScope' | 'isFolderUnreachable' | 'folderRecheckMs' | 'logger'
>) => {
  const tasksByProject = new Map<string, Map<string, ScheduledTask>>();
  const projectPathByID = new Map<string, string>();

  const isChatsScope = (projectID: string): boolean => Boolean(chatsScope) && projectID === chatsScope?.id;

  const listScopes = async (): Promise<SessionProject[]> => {
    const projects = await listProjects();
    if (!chatsScope || projects.some((project) => project?.id === chatsScope.id)) {
      return projects;
    }
    return [...projects, { id: chatsScope.id, path: chatsScope.root }];
  };

  const ensureProjectPath = async (projectID: string): Promise<string | null> => {
    if (projectPathByID.has(projectID)) {
      return projectPathByID.get(projectID) || null;
    }

    try {
      const projects = await listScopes();
      const project = projects.find((item) => item?.id === projectID && item?.path);
      if (project?.path) {
        projectPathByID.set(projectID, project.path);
        return project.path;
      }
    } catch {
      void 0;
    }

    return null;
  };

  const migrateProjects = async (): Promise<void> => {
    const projects = await listScopes();
    let changed = 0;
    for (const project of projects) {
      if (!project?.id || !projectConfigRuntime.migrateProjectScheduledTasks) continue;
      try {
        changed += await projectConfigRuntime.migrateProjectScheduledTasks(project.id);
      } catch (error) {
        logger.warn?.('[scheduled-tasks] root agent migration failed', {
          projectId: project.id,
          error: safeErrorMessage(error),
        });
      }
    }
    logger.info?.(`[scheduled-tasks] root agent migration changed=${changed}`);
  };

  const getTask = (projectID: string, taskID: string) => tasksByProject.get(projectID)?.get(taskID);

  const countEnabled = (): number => {
    let enabledCount = 0;
    for (const taskMap of tasksByProject.values()) {
      for (const task of taskMap.values()) {
        if (task?.enabled) enabledCount += 1;
      }
    }
    return enabledCount;
  };

  const updateInMemoryTask = (projectID: string, nextTask: ScheduledTask | null | undefined): void => {
    if (!nextTask) return;
    const taskMap = tasksByProject.get(projectID);
    if (!taskMap) return;
    taskMap.set(nextTask.id, nextTask);
  };

  const consumeOneTimeTask = async (projectID: string, task: ScheduledTask): Promise<ScheduledTask> => {
    try {
      const consumed = await projectConfigRuntime.upsertScheduledTask(projectID, { ...task, enabled: false });
      updateInMemoryTask(projectID, consumed.task);
      return consumed.task || task;
    } catch (consumeError) {
      logger.warn?.('[ScheduledTasks] failed to consume one-time task', {
        projectID,
        taskID: task.id,
        error: safeErrorMessage(consumeError),
      });
      return task;
    }
  };

  const folderWait = createFolderWait({
    store: projectConfigRuntime,
    dueMsOf: (task) => computeNextRunAt(task, 0),
    folderOf: async (projectID) => (isChatsScope(projectID) ? null : ensureProjectPath(projectID)),
    isUnreachable: isFolderUnreachable,
    recheckMs: folderRecheckMs,
  });

  const clearProjectTimers = (projectID: string, timers: ScheduleTimers): void => {
    const tasks = tasksByProject.get(projectID);
    if (!tasks) return;
    for (const task of tasks.values()) timers.clearTask(projectID, task.id);
  };

  const syncTaskSchedule = async (
    projectID: string,
    task: ScheduledTask,
    live: boolean,
    timers: ScheduleTimers,
  ): Promise<void> => {
    if (!task) return;
    const nextRunAt = (live ? unstartedRunAt(task) : null) ?? computeNextRunAt(task, Date.now());
    const statePatch: ScheduledTaskStatePatch = {
      ...folderWait.staleWaitPatch(task),
      nextRunAt: nextRunAt !== null && Number.isFinite(nextRunAt) ? nextRunAt : undefined,
      updatedAt: Date.now(),
    };
    const result = await projectConfigRuntime.updateScheduledTaskState(projectID, task.id, statePatch);
    if (result.task) {
      updateInMemoryTask(projectID, result.task);
      const waitingFor = folderWait.pendingFor(result.task);
      if (waitingFor !== null) timers.armFolderWait(projectID, task.id, waitingFor, 0);
      else if (result.task.enabled && Number.isFinite(result.task.state?.nextRunAt)) {
        timers.scheduleTask(projectID, result.task.id, result.task.state.nextRunAt);
      }
    }
  };

  const syncProject = async (projectID: string, timers: ScheduleTimers): Promise<ScheduledTask[]> => {
    await ensureProjectPath(projectID);
    const projectPath = projectPathByID.get(projectID) || null;

    const loopLogger: ScheduledTasksLoopLogger = {
      warn: (message, meta) => {
        logger.warn?.(message, meta);
      },
    };
    const loops = projectPath && !isChatsScope(projectID) ? await readProjectLoops(projectPath, loopLogger) : null;
    let tasks: ScheduledTask[];
    if (loops) {
      tasks = await projectConfigRuntime.reconcileLoopTasks(projectID, loops);
    } else {
      tasks = await projectConfigRuntime.listScheduledTasks(projectID);
    }

    const live = tasksByProject.has(projectID);
    clearProjectTimers(projectID, timers);
    const taskMap = new Map<string, ScheduledTask>();
    for (const task of tasks) {
      taskMap.set(task.id, task);
    }
    tasksByProject.set(projectID, taskMap);

    for (const task of tasks) {
      await syncTaskSchedule(projectID, task, live, timers);
    }

    return tasks;
  };

  const syncAllProjects = async (timers: ScheduleTimers): Promise<void> => {
    const projects = await listScopes();
    const activeProjectIDs = new Set<string>();
    projectPathByID.clear();
    for (const project of projects) {
      if (!project?.id || !project?.path) continue;
      activeProjectIDs.add(project.id);
      projectPathByID.set(project.id, project.path);
    }

    for (const existingProjectID of Array.from(tasksByProject.keys())) {
      if (!activeProjectIDs.has(existingProjectID)) {
        clearProjectTimers(existingProjectID, timers);
        tasksByProject.delete(existingProjectID);
      }
    }

    for (const projectID of activeProjectIDs) {
      try {
        await syncProject(projectID, timers);
      } catch (error) {
        const parsedError = ErrorMessageSchema.safeParse(error);
        logger.warn?.('[ScheduledTasks] failed to sync project', {
          projectID,
          error: parsedError.success && parsedError.data.message ? parsedError.data.message : String(error),
        });
      }
    }
  };

  return {
    ensureProjectPath,
    isChatsScope,
    migrateProjects,
    getTask,
    countEnabled,
    updateInMemoryTask,
    consumeOneTimeTask,
    folderWait,
    syncProject,
    syncAllProjects,
  };
};

export type TaskStore = ReturnType<typeof createTaskStore>;
