import type { JsonObject, JsonValue } from '../magic-prompts/runtime.js';
import { asNonEmptyString, hasProperties, isString } from '../shared/object-guards.js';
import type {
  DiscoveredLoop, LoopDefinition, ScheduledTask, ScheduledTaskInput, ScheduledTaskState, ScheduledTaskStatePatch,
} from './contracts.js';
import type { ProjectConfigDependencies } from './project-config.js';
import { isJsonArray, isJsonObject, type ProjectConfigStore } from './project-config-store.js';
import { hasStateFields, normalizeState, normalizeTaskForStorage } from './project-task-normalization.js';
import { assertTaskTextWithinLimits } from './task-text-limits.js';

const PROJECT_CONFIG_VERSION = 1;

interface StoredProjectTasks {
  rawTasksByID: Map<string, JsonValue>;
}

interface StoredTaskSelection {
  replacedIDs?: Set<string>;
  stateUpdatedID?: string | null;
  completeOnce?: boolean;
}

type ResolvedLoop = DiscoveredLoop & { definition: LoopDefinition };
type StoredTasks = { version: number; scheduledTasks: (ScheduledTask | JsonValue | { state: ScheduledTaskState })[] };

const isTaskFactory = (value: ProjectConfigDependencies['createTaskID']): value is () => string => typeof value === 'function';
const isTaskPredicate = (value: ((task: ScheduledTask) => boolean) | undefined): value is (task: ScheduledTask) => boolean => typeof value === 'function';
const hasRandomUUID = (value: Crypto | undefined): value is Crypto =>
  typeof value !== 'undefined' && typeof value.randomUUID === 'function';
const hasLoopDefinition = (loop: DiscoveredLoop): loop is ResolvedLoop =>
  Boolean(loop.definition) && typeof loop.definition === 'object';

const readLoopApprovals = (raw: JsonObject) => (
  isJsonObject(raw.loopApprovals)
    ? raw.loopApprovals
    : {}
);

export const createProjectScheduledTasks = (store: ProjectConfigStore, createTaskID: ProjectConfigDependencies['createTaskID']) => {
  const { withProjectWriteLock, readRawProjectConfigFromDisk, writeRawProjectConfigToDisk } = store;
  const taskIDFactory = isTaskFactory(createTaskID)
    ? createTaskID
    : (() => {
      if (hasRandomUUID(globalThis.crypto)) {
        return crypto.randomUUID();
      }
      return `task_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    });

  const migrateProjectScheduledTasks = async (projectID: string | undefined) => withProjectWriteLock(projectID, async () => {
    const document = await readRawProjectConfigFromDisk(projectID);
    if (!isJsonArray(document.scheduledTasks)) return 0;
    let changed = 0;
    const scheduledTasks = document.scheduledTasks.map((task) => {
      if (!isJsonObject(task) || !isJsonObject(task.execution) || task.execution.agent == null) return task;
      changed += 1;
      return { ...task, execution: { ...task.execution, agent: null } };
    });
    if (changed > 0) await writeRawProjectConfigToDisk(projectID, { ...document, scheduledTasks });
    return changed;
  });

  const readProjectConfigFromDisk = async (projectID: string) => {
    const parsed = await readRawProjectConfigFromDisk(projectID);
    const tasksRaw = isJsonArray(parsed.scheduledTasks) ? parsed.scheduledTasks : [];
    const now = Date.now();
    const scheduledTasks: ScheduledTask[] = [];
    const rawTasksByID = new Map<string, JsonValue>();
    for (const task of tasksRaw) {
      try {
        const normalized = normalizeTaskForStorage(task, {
          now,
          createId: taskIDFactory,
          existingTask: null,
          allowCreate: true,
          refreshUpdatedAt: false,
        });
        scheduledTasks.push(normalized);
        rawTasksByID.set(normalized.id, task);
      } catch {
        continue;
      }
    }
    return {
      version: PROJECT_CONFIG_VERSION,
      scheduledTasks,
      rawTasksByID,
    };
  };

  const toStoredTasks = (config: StoredProjectTasks, tasks: ScheduledTask[], { replacedIDs = new Set(), stateUpdatedID = null, completeOnce = false }: StoredTaskSelection = {}) => (
    tasks.map((task) => {
      if (replacedIDs.has(task.id)) return task;
      const stored = config.rawTasksByID.get(task.id);
      if (!isJsonObject(stored) && !isJsonArray(stored)) return task;
      if (task.id !== stateUpdatedID) return stored;
      if (completeOnce) return { ...stored, state: task.state, enabled: false };
      return { ...stored, state: task.state };
    })
  );

  const writeProjectConfigToDisk = async (projectID: string, config: StoredTasks) => {
    const existing = await readRawProjectConfigFromDisk(projectID);
    await writeRawProjectConfigToDisk(projectID, {
      ...existing,
      version: PROJECT_CONFIG_VERSION,
      scheduledTasks: Array.isArray(config?.scheduledTasks) ? config.scheduledTasks : [],
    });
  };

  const listScheduledTasks = async (projectID: string) => {
    const config = await readProjectConfigFromDisk(projectID);
    return config.scheduledTasks;
  };

  const upsertScheduledTask = async (projectID: string, taskInput: ScheduledTaskInput) => {
    return withProjectWriteLock(projectID, async () => {
      const now = Date.now();
      const current = await readProjectConfigFromDisk(projectID);
      const incomingID = asNonEmptyString(taskInput?.id);
      const existingIndex = incomingID
        ? current.scheduledTasks.findIndex((task) => task.id === incomingID)
        : -1;
      const existingTask = existingIndex >= 0 ? current.scheduledTasks[existingIndex] : null;

      const normalizedTask = normalizeTaskForStorage(assertTaskTextWithinLimits(taskInput), {
        now,
        createId: taskIDFactory,
        existingTask,
        allowCreate: true,
      });
      delete normalizedTask.state.onceDelivery;
      if (existingTask?.state.onceDelivery && normalizedTask.enabled
        && normalizedTask.targetSessionId === existingTask.targetSessionId
        && JSON.stringify(normalizedTask.schedule) === JSON.stringify(existingTask.schedule)) {
        normalizedTask.state = existingTask.state;
      } else if (existingTask?.state.onceDelivery) {
        normalizedTask.state.lastStatus = 'idle';
        delete normalizedTask.state.lastError;
        delete normalizedTask.state.nextRunAt;
      }
      if (existingTask?.state.waitingForFolder !== undefined) {
        normalizedTask.state.waitingForFolder = existingTask.state.waitingForFolder;
      }

      const nextTasks = current.scheduledTasks.slice();
      const created = !existingTask;
      if (existingIndex >= 0) {
        nextTasks[existingIndex] = normalizedTask;
      } else {
        nextTasks.push(normalizedTask);
      }

      const nextConfig = {
        version: PROJECT_CONFIG_VERSION,
        scheduledTasks: toStoredTasks(current, nextTasks, { replacedIDs: new Set([normalizedTask.id]) }),
      };
      await writeProjectConfigToDisk(projectID, nextConfig);

      return {
        task: normalizedTask,
        tasks: nextTasks,
        created,
      };
    });
  };

  const deleteScheduledTask = async (projectID: string, taskID: string) => {
    return withProjectWriteLock(projectID, async () => {
      const normalizedTaskID = asNonEmptyString(taskID);
      if (!normalizedTaskID) {
        throw new Error('taskId is required');
      }

      const current = await readProjectConfigFromDisk(projectID);
      const nextTasks = current.scheduledTasks.filter((task) => task.id !== normalizedTaskID);
      const deleted = nextTasks.length !== current.scheduledTasks.length;

      if (deleted) {
        await writeProjectConfigToDisk(projectID, {
          version: PROJECT_CONFIG_VERSION,
          scheduledTasks: toStoredTasks(current, nextTasks),
        });
      }

      return {
        deleted,
        tasks: nextTasks,
      };
    });
  };

  const updateScheduledTaskStateIf = async (projectID: string, taskID: string, predicate: (task: ScheduledTask) => boolean, statePatch: ScheduledTaskStatePatch) => {
    return withProjectWriteLock(projectID, async () => {
      const normalizedTaskID = asNonEmptyString(taskID);
      if (!normalizedTaskID) {
        throw new Error('taskId is required');
      }
      if (!isTaskPredicate(predicate)) {
        throw new Error('predicate is required');
      }

      const current = await readProjectConfigFromDisk(projectID);
      const taskIndex = current.scheduledTasks.findIndex((task) => task.id === normalizedTaskID);
      const currentTask = current.scheduledTasks[taskIndex];
      if (!currentTask) {
        return { task: null, tasks: current.scheduledTasks, updated: false };
      }

      if (!predicate(currentTask)) {
        return {
          task: currentTask,
          tasks: current.scheduledTasks,
          updated: false,
        };
      }

      const patchObject = hasStateFields(statePatch) ? statePatch : {};
      const nextTask: ScheduledTask = {
        ...currentTask,
        state: normalizeState(
          {
            ...currentTask.state,
            ...patchObject,
            updatedAt: Date.now(),
          },
          currentTask.state,
        ),
      };

      if (nextTask.state.onceDelivery && nextTask.enabled && nextTask.state.waitingForFolder === undefined) {
        nextTask.state.nextRunAt = nextTask.state.onceDelivery.retryAt;
      }
      const completeOnce = patchObject.completeOnce === true && currentTask.schedule.kind === 'once'
        && (patchObject.lastStatus === 'sent' || patchObject.lastStatus === 'success');
      if (completeOnce) {
        nextTask.enabled = false;
        delete nextTask.state.nextRunAt;
      }
      const nextTasks = current.scheduledTasks.slice();
      nextTasks[taskIndex] = nextTask;

      await writeProjectConfigToDisk(projectID, {
        version: PROJECT_CONFIG_VERSION,
        scheduledTasks: toStoredTasks(current, nextTasks, { stateUpdatedID: nextTask.id, completeOnce }),
      });

      return {
        task: nextTask,
        tasks: nextTasks,
        updated: true,
      };
    });
  };

  const updateScheduledTaskState = (projectID: string, taskID: string, statePatch: ScheduledTaskStatePatch) => (
    updateScheduledTaskStateIf(projectID, taskID, () => true, statePatch)
  );

  const reconcileLoopTasks = async (projectID: string, loops: DiscoveredLoop[]) => {
    return withProjectWriteLock(projectID, async () => {
      const now = Date.now();
      const current = await readProjectConfigFromDisk(projectID);
      const tasks = current.scheduledTasks;
      const approvals = readLoopApprovals(await readRawProjectConfigFromDisk(projectID));
      const heldBack = new Map<string, NonNullable<ScheduledTask['loopApproval']>>();
      loops = loops.map((loop): DiscoveredLoop => {
        if (loop.scope !== 'project' || !hasLoopDefinition(loop) || loop.definition.enabled !== true || approvals[loop.filePath] === loop.fingerprint) {
          return loop;
        }
        heldBack.set(loop.filePath, approvals[loop.filePath] ? 'outdated' : 'required');
        return { ...loop, definition: { ...loop.definition, enabled: false } };
      });

      const activeLoopFilePaths = new Set();
      const pendingLoops = new Map<string, ResolvedLoop>();
      const loopsByPath = new Map<string, ResolvedLoop>();
      for (const loop of loops) {
        if (!loop || !isString(loop.filePath) || !loop.filePath) {
          continue;
        }
        activeLoopFilePaths.add(loop.filePath);
        if (hasLoopDefinition(loop)) {
          pendingLoops.set(loop.definition.name, loop);
          loopsByPath.set(loop.filePath, loop);
        }
      }

      const consumedLoopPaths = new Set();
      const nextTasks = [];
      const replacedIDs = new Set<string>();
      for (const task of tasks) {
        if (task.loopFile && !activeLoopFilePaths.has(task.loopFile)) {
          continue;
        }

        const loop = task.loopFile
          ? loopsByPath.get(task.loopFile) || null
          : pendingLoops.get(task.name) || null;
        if (loop) {
          try {
            const adopted = normalizeTaskForStorage(
              {
                ...task,
                ...loop.definition,
                execution: { ...task.execution, ...loop.definition.execution },
                loopFile: loop.filePath,
              },
              {
                now,
                createId: taskIDFactory,
                existingTask: task,
                allowCreate: false,
                refreshUpdatedAt: false,
              },
            );
            nextTasks.push(adopted);
            replacedIDs.add(adopted.id);
            pendingLoops.delete(loop.definition.name);
            if (task.loopFile) {
              consumedLoopPaths.add(task.loopFile);
              loopsByPath.delete(task.loopFile);
            }
          } catch (error) {
            console.warn(`[scheduled-tasks] skipped loop ${loop.filePath} for task "${task.name}":`, (hasProperties(error) ? error.message : undefined) ?? error);
            nextTasks.push(task);
          }
          continue;
        }

        if (task.loopFile && consumedLoopPaths.has(task.loopFile)) {
          continue;
        }

        nextTasks.push(task);
      }

      for (const loop of pendingLoops.values()) {
        try {
          const id = `loop:${loop.scope}:${loop.definition.name}`;
          const created = normalizeTaskForStorage(
            { id, ...loop.definition, loopFile: loop.filePath },
            {
              now,
              createId: taskIDFactory,
              existingTask: null,
              allowCreate: true,
              refreshUpdatedAt: false,
            },
          );
          nextTasks.push(created);
          replacedIDs.add(created.id);
        } catch (error) {
          console.warn(`[scheduled-tasks] skipped loop ${loop.filePath}:`, (hasProperties(error) ? error.message : undefined) ?? error);
        }
      }

      await writeProjectConfigToDisk(projectID, {
        version: PROJECT_CONFIG_VERSION,
        scheduledTasks: toStoredTasks(current, nextTasks, { replacedIDs }),
      });

      return nextTasks.map((task) => {
        const loopApproval = task.loopFile ? heldBack.get(task.loopFile) : undefined;
        return loopApproval ? { ...task, loopApproval } : task;
      });
    });
  };

  const setLoopApproval = async (projectID: string, filePath: string, fingerprint: string | null) => withProjectWriteLock(projectID, async () => {
    const existing = await readRawProjectConfigFromDisk(projectID);
    const loopApprovals = { ...readLoopApprovals(existing) };
    if (fingerprint) {
      loopApprovals[filePath] = fingerprint;
    } else {
      delete loopApprovals[filePath];
    }
    await writeRawProjectConfigToDisk(projectID, { ...existing, version: PROJECT_CONFIG_VERSION, loopApprovals });
  });

  return {
    migrateProjectScheduledTasks,
    listScheduledTasks,
    upsertScheduledTask,
    deleteScheduledTask,
    updateScheduledTaskState,
    updateScheduledTaskStateIf,
    reconcileLoopTasks,
    setLoopApproval,
  };
};
