import type { CapturedSendOptions, PromptRequest, SessionControlAck, SessionCreateAck, SessionSnapshot, Run } from '@ohpichamber/agent-contract';
import type { JsonValue } from '../shared/json-values.js';
import type {
  DiscoveredLoop,
  ScheduledTask,
  ScheduledTaskInput,
  ScheduledTaskStatePatch,
  ScheduledTaskStateResult,
  ScheduledTaskStatus,
  ScheduledWorktreeCleanup,
  SessionProject,
} from '../projects/contracts.js';
import type { ScheduledChatsScope } from './chats-scope.js';
import { createExistingSessionTasks } from './existing-session.js';
import type {
  ExistingSessionMessageQueuePort,
  ScheduledTaskProvenance,
  ScheduledTaskRunEvent,
  ScheduledTaskSessionScope,
} from './existing-session.js';
import { createScheduledPromptExpander } from './file-resource-prompt.js';
import { createTaskScheduler } from './scheduler.js';
import { createSessionDispatch } from './session-dispatch.js';
import { createTaskRunner } from './task-runner.js';
import { createTaskStore } from './task-store.js';
import type { CreateScheduledWorktreeInput, RemoveScheduledWorktreeInput } from './worktree-bridge.js';
import { createWorktreeCleanup } from './worktree-cleanup.js';

const DEFAULT_MAX_RUN_MS = 30 * 60 * 1000;

export interface ScheduledWorktreeResult {
  directory?: string;
  path?: string;
  branch?: string | null;
  name?: string | null;
}

export interface ScheduledTasksLogger {
  info?: (message: string, meta?: JsonValue | Record<string, JsonValue | undefined>) => void;
  warn?: (message: string, meta?: JsonValue | Record<string, JsonValue | undefined>, extra?: JsonValue) => void;
  error?: (message: string, meta?: JsonValue | Record<string, JsonValue | undefined>) => void;
}

export interface ScheduledTaskProjectConfigPort {
  listScheduledTasks: (projectID: string) => Promise<ScheduledTask[]>;
  updateScheduledTaskState: (projectID: string, taskID: string, patch: ScheduledTaskStatePatch) => Promise<ScheduledTaskStateResult>;
  updateScheduledTaskStateIf: (
    projectID: string,
    taskID: string,
    predicate: (task: ScheduledTask) => boolean,
    patch: ScheduledTaskStatePatch,
  ) => Promise<ScheduledTaskStateResult>;
  upsertScheduledTask: (projectID: string, input: ScheduledTaskInput) => Promise<{ task: ScheduledTask; tasks?: ScheduledTask[]; created?: boolean }>;
  reconcileLoopTasks: (projectID: string, loops: DiscoveredLoop[]) => Promise<ScheduledTask[]>;
  listScheduledWorktreeCleanups?: () => Promise<ScheduledWorktreeCleanup[]>;
  saveScheduledWorktreeCleanup?: (projectID: string, record: Omit<ScheduledWorktreeCleanup, 'projectID'>) => Promise<ScheduledWorktreeCleanup>;
  finishScheduledWorktreeCleanup?: (
    projectID: string,
    sessionID: string,
    remove: ((record: ScheduledWorktreeCleanup, resumingRemoval: boolean) => Promise<void>) | null,
    options?: { signal: AbortSignal },
  ) => Promise<boolean>;
  migrateProjectScheduledTasks?: (projectID: string) => Promise<number>;
}

export interface ScheduledTaskSessionServicePort {
  create?: (payload: JsonValue) => Promise<SessionCreateAck>;
  open?: (sessionId: string) => Promise<SessionSnapshot>;
  control?: (sessionId: string, operation: JsonValue) => Promise<{ run: Run } | SessionControlAck>;
  send?: (sessionId: string, payload: JsonValue) => Promise<{ run: Run }>;
}

export interface ScheduledTasksRuntimeDependencies {
  projectConfigRuntime: ScheduledTaskProjectConfigPort;
  listProjects: () => Promise<SessionProject[]>;
  sessionService?: ScheduledTaskSessionServicePort;
  service?: {
    request: (pathname: string, init?: RequestInit) => Promise<globalThis.Response>;
  };
  resolveWorkspaceScope?: (workspaceId: string) => Promise<Omit<ScheduledTaskSessionScope, 'sessionId'> | null>;
  resolveSessionScope?: (sessionId: string) => Promise<ScheduledTaskSessionScope | null>;
  listWorkspaceScopes?: () => Promise<{ items: { workspaceId: string }[]; errors: Record<string, string> }>;
  createChatWorkspace?: () => Promise<Omit<ScheduledTaskSessionScope, 'sessionId'>>;
  emitTaskRunEvent?: (event: ScheduledTaskRunEvent) => void;
  setSessionAutoAccept?: (sessionId: string, enabled: boolean, directory: string) => Promise<void>;
  chatsScope?: Pick<ScheduledChatsScope, 'id' | 'root' | 'discardChatDirectory'> | null;
  readSessionDefaults?: ((projectID: string) => Promise<CapturedSendOptions>) | null;
  messageQueueRuntime?: ExistingSessionMessageQueuePort;
  readDefaultGoalTokenBudget?: (projectID: string) => Promise<number | null>;
  isSessionArchived?: (sessionID: string) => Promise<boolean>;
  createTaskWorktree?: ((input: CreateScheduledWorktreeInput) => Promise<ScheduledWorktreeResult | null>) | null;
  removeTaskWorktree?: ((input: RemoveScheduledWorktreeInput) => Promise<void>) | null;
  isGitRepository?: ((directory: string) => boolean | Promise<boolean>) | null;
  isFolderUnreachable?: (directory: string) => Promise<boolean>;
  folderRecheckMs?: number;
  readWorktreeIdentity?: (directory: string) => Promise<string | null>;
  readProcessIdentity?: (pid: number) => Promise<string | null>;
  logger?: ScheduledTasksLogger;
  maxGlobalConcurrency?: number;
  maxProjectConcurrency?: number;
  maxRunDurationMs?: number;
}

export type { ScheduleCalculationInput } from './next-run.js';

export interface ScheduledTitleTaskInput {
  name?: string;
  schedule?: {
    timezone?: string;
  } | null;
}

export interface QueuedTaskRunItem {
  projectID: string;
  taskID: string;
  reason: 'scheduled' | 'manual';
  scheduledFor?: number;
}

export interface ScheduledTaskRunOutcome {
  ok: boolean;
  status?: ScheduledTaskStatus;
  sessionID?: string;
  directory?: string;
  task?: ScheduledTask | null;
  error?: string;
  persistError?: string;
  reason?: string;
  skipped?: boolean;
  running?: boolean;
  queued?: boolean;
  statusCode?: number;
}

export { computeNextRunAt } from './next-run.js';
export { formatScheduledSessionTitle } from './session-dispatch.js';

export const createScheduledTasksRuntime = (deps: ScheduledTasksRuntimeDependencies) => {
  const { maxRunDurationMs = DEFAULT_MAX_RUN_MS } = deps;
  const store = createTaskStore(deps);
  const cleanup = createWorktreeCleanup(deps, maxRunDurationMs);
  const expandPrompt = createScheduledPromptExpander(deps);
  const existingSessionTasks = createExistingSessionTasks({
    projectConfigRuntime: deps.projectConfigRuntime,
    messageQueueRuntime: deps.messageQueueRuntime,
    sessionService: deps.sessionService,
    resolveSessionScope: deps.resolveSessionScope,
    isSessionArchived: deps.isSessionArchived,
    emitTaskRunEvent: deps.emitTaskRunEvent,
    expandPrompt,
  });
  const dispatch = createSessionDispatch(deps, { store, cleanup, expandPrompt });
  const runTask = createTaskRunner(deps, { store, dispatch, runExisting: existingSessionTasks.run, maxRunDurationMs });
  const scheduler = createTaskScheduler(deps, store, runTask);

  const start = async (): Promise<void> => {
    if (scheduler.isStarted()) return;
    await store.migrateProjects();
    scheduler.start();
    await cleanup.reconcile();
    await scheduler.syncAllProjects();
  };

  const stop = async (): Promise<void> => {
    if (!scheduler.isStarted()) return;
    scheduler.stop();
    cleanup.stop();
  };

  return {
    start,
    stop,
    syncAllProjects: scheduler.syncAllProjects,
    syncProject: scheduler.syncProject,
    runNow: scheduler.runNow,
    getStatus: scheduler.getStatus,
    validateTarget: (projectID: string, sessionID: string) => existingSessionTasks.validateTarget(projectID, sessionID),
    listEligibleTargets: (projectID: string, candidates: readonly JsonValue[] | undefined) =>
      existingSessionTasks.listEligibleTargets(projectID, candidates),
    beforeScheduledTaskSend: (scope: ScheduledTaskSessionScope, capture: { request?: PromptRequest }) =>
      existingSessionTasks.beforeSend(scope, capture),
    onScheduledTaskResult: async (provenance: ScheduledTaskProvenance, status: ScheduledTaskStatus | 'unknown', error?: string, receiptId?: string) => {
      const task = await existingSessionTasks.result(provenance, status, error, receiptId);
      if (task) store.updateInMemoryTask(provenance.projectId, task);
      return task;
    },
    cancelWaitingPrompt: (projectID: string, taskID: string) => existingSessionTasks.cancel(projectID, taskID),
  };
};

export type ScheduledTasksRuntime = ReturnType<typeof createScheduledTasksRuntime>;
