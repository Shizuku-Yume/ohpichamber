import path from 'node:path';
import { DateTime } from 'luxon';
import { CapturedSendOptionsSchema, PromptRequestSchema, RunSchema, SessionCreateAckSchema } from '@ohpichamber/agent-contract';
import type { CapturedSendOptions, PromptRequest } from '@ohpichamber/agent-contract';
import type { ScheduledTask, ScheduledWorktreeCleanup } from '../projects/contracts.js';
import { createScheduledTaskContext, type ScheduledTaskSessionScope } from './existing-session.js';
import type { createScheduledPromptExpander } from './file-resource-prompt.js';
import type { ScheduledTasksRuntimeDependencies, ScheduledTitleTaskInput, ScheduledWorktreeResult } from './runtime.js';
import { safeErrorMessage } from './runtime-errors.js';
import type { TaskStore } from './task-store.js';
import type { CreateScheduledWorktreeInput } from './worktree-bridge.js';
import type { createWorktreeCleanup } from './worktree-cleanup.js';

const TASK_TITLE_MAX_LENGTH = 120;

export const formatScheduledSessionTitle = (task: ScheduledTitleTaskInput | null | undefined, nowMs = Date.now()): string => {
  const timezone = task?.schedule?.timezone && task.schedule.timezone.trim().length > 0
    ? task.schedule.timezone.trim()
    : DateTime.local().zoneName;
  const stamp = DateTime.fromMillis(nowMs, { zone: timezone }).toFormat('yyyy-LL-dd HH:mm');
  const taskName = task?.name && task.name.trim().length > 0
    ? task.name.trim()
    : 'Scheduled task';
  const suffix = ` ${stamp}`;
  const maxTaskNameLength = Math.max(1, TASK_TITLE_MAX_LENGTH - suffix.length);
  const trimmedName = taskName.length > maxTaskNameLength
    ? taskName.slice(0, maxTaskNameLength)
    : taskName;
  return `${trimmedName}${suffix}`;
};

interface DispatchContext {
  store: Pick<TaskStore, 'ensureProjectPath' | 'isChatsScope'>;
  cleanup: Pick<ReturnType<typeof createWorktreeCleanup>, 'record' | 'discard'>;
  expandPrompt: ReturnType<typeof createScheduledPromptExpander>;
}

export const createSessionDispatch = (
  {
    projectConfigRuntime,
    sessionService,
    resolveWorkspaceScope,
    listWorkspaceScopes,
    createChatWorkspace,
    emitTaskRunEvent,
    setSessionAutoAccept,
    chatsScope = null,
    readSessionDefaults = null,
    readDefaultGoalTokenBudget = async () => null,
    createTaskWorktree = null,
    removeTaskWorktree = null,
    isGitRepository = null,
    logger = console,
  }: Pick<ScheduledTasksRuntimeDependencies,
    | 'projectConfigRuntime' | 'sessionService' | 'resolveWorkspaceScope' | 'listWorkspaceScopes' | 'createChatWorkspace'
    | 'emitTaskRunEvent' | 'setSessionAutoAccept' | 'chatsScope' | 'readSessionDefaults' | 'readDefaultGoalTokenBudget'
    | 'createTaskWorktree' | 'removeTaskWorktree' | 'isGitRepository' | 'logger'
  >,
  { store, cleanup, expandPrompt }: DispatchContext,
) => {
  const { ensureProjectPath, isChatsScope } = store;

  const resolveRunSelection = async (projectID: string, task: ScheduledTask): Promise<CapturedSendOptions> => {
    if (task.execution.useDefaults) {
      if (!readSessionDefaults) throw new Error('Session defaults are unavailable');
      return CapturedSendOptionsSchema.parse(await readSessionDefaults(projectID));
    }
    return CapturedSendOptionsSchema.parse({
      providerId: task.execution.providerID ?? null,
      modelId: task.execution.modelID ?? null,
      agentId: null,
      variant: task.execution.variant ?? null,
      reasoningEffort: null,
    });
  };

  const resolveProjectWorkspace = async (
    projectID: string,
    projectPath: string,
  ): Promise<Omit<ScheduledTaskSessionScope, 'sessionId'>> => {
    if (!listWorkspaceScopes || !resolveWorkspaceScope) {
      throw new Error('Workspace scope service is unavailable');
    }
    const page = await listWorkspaceScopes();
    if (!page || !Array.isArray(page.items) || !page.errors) {
      throw new Error('Workspace scope enumeration failed');
    }
    const scopes = await Promise.all(page.items.map(async ({ workspaceId }) => {
      try { return await resolveWorkspaceScope(workspaceId); }
      catch { return null; }
    }));
    const matches = scopes.filter((scope): scope is Omit<ScheduledTaskSessionScope, 'sessionId'> =>
      Boolean(scope && scope.hostProjectId === projectID && path.resolve(scope.cwd) === path.resolve(projectPath)));
    const match = matches[0];
    if (matches.length !== 1 || !match) {
      throw new Error('Scheduled project workspace is unavailable or ambiguous');
    }
    return match;
  };

  return async (
    projectID: string,
    task: ScheduledTask,
    onSessionCreated: (sessionID: string, isolation: ScheduledWorktreeResult | null) => Promise<void>,
    beforeSubmit: () => void,
  ): Promise<{
    sessionID: string;
    directory: string;
    durationMs: number;
  }> => {
    const startedAt = Date.now();
    const projectPath = await ensureProjectPath(projectID);
    if (!projectPath) throw new Error('Project path is unavailable');

    const chatsRun = isChatsScope(projectID);
    let isolation: ScheduledWorktreeResult | null = null;
    if (!chatsRun && task.runInWorktree === true) {
      if (task.cleanupWorktree !== false && !projectConfigRuntime.saveScheduledWorktreeCleanup) {
        throw new Error('Durable worktree cleanup is unavailable');
      }
      const create = createTaskWorktree;
      let gitLike: boolean | null = null;
      if (isGitRepository) {
        try {
          gitLike = await isGitRepository(projectPath);
        } catch (error) {
          throw new Error(`failed to check whether the project is a git repository: ${safeErrorMessage(error)}`);
        }
      }
      if (!create) {
        throw new Error('failed to create isolated worktree: worktree creation is unavailable');
      }
      if (gitLike !== false) {
        try {
          const createInput: CreateScheduledWorktreeInput = { projectDirectory: projectPath };
          if (task.baseBranch) createInput.baseBranch = task.baseBranch;
          isolation = await create(createInput);
        } catch (error) {
          throw new Error(`failed to create isolated worktree: ${safeErrorMessage(error)}`);
        }
      }
      if (!isolation) {
        logger.warn?.('[ScheduledTasks] isolated run fell back to the project directory', {
          projectID,
          taskID: task.id,
          reason: gitLike === false
            ? 'project is not a git repository'
            : 'worktree creation returned no worktree',
        });
      }
    }

    const runDirectory = isolation?.directory ?? isolation?.path ?? projectPath;
    const discardIsolation = async (): Promise<void> => {
      if (!isolation) return;
      const worktreeDirectory = isolation.directory ?? isolation.path;
      if (!worktreeDirectory) return;
      try {
        await removeTaskWorktree?.({
          projectDirectory: projectPath,
          worktreeDirectory,
          branch: isolation.branch ?? null,
          deleteLocalBranch: true,
        });
      } catch (error) {
        logger.warn?.("[ScheduledTasks] failed to clean up the failed run's worktree", {
          projectID,
          taskID: task.id,
          worktree: worktreeDirectory,
          error: safeErrorMessage(error),
        });
      }
    };

    let sessionID: string;
    let cleanupRecord: ScheduledWorktreeCleanup | null = null;
    let prompt: PromptRequest;
    try {
      if (!sessionService?.create || (task.execution.goalEnabled ? !sessionService.control : !sessionService.send)) {
        throw new Error('Canonical session service is unavailable');
      }

      const options = await resolveRunSelection(projectID, task);
      const workspace = chatsRun
        ? await (createChatWorkspace
          ? createChatWorkspace()
          : Promise.reject(new Error('Managed chat workspace service is unavailable')))
        : await resolveProjectWorkspace(projectID, runDirectory);
      if (!workspace?.workspaceId || !workspace.projectId || !workspace.cwd || workspace.hostProjectId !== projectID) {
        throw new Error('Scheduled workspace is not authorized');
      }

      try {
        prompt = await expandPrompt(
          workspace,
          PromptRequestSchema.parse({ input: { text: task.execution.prompt, attachments: [], context: [] }, options }),
        );
        const created = SessionCreateAckSchema.parse(await sessionService.create({
          projectId: workspace.projectId,
          workspaceId: workspace.workspaceId,
          options: prompt.options,
          title: formatScheduledSessionTitle(task, startedAt),
        }));
        sessionID = created.session.sessionId;
        if (created.session.projectId !== workspace.projectId || created.session.workspaceId !== workspace.workspaceId) {
          throw new Error('Scheduled session scope mismatch');
        }
      } catch (error) {
        if (chatsRun && workspace?.cwd) await chatsScope?.discardChatDirectory(workspace.cwd);
        throw error;
      }

      await onSessionCreated(sessionID, isolation);
      emitTaskRunEvent?.({ projectID, taskID: task.id, ranAt: startedAt, status: 'running', sessionID });
      cleanupRecord = await cleanup.record(projectID, task, projectPath, isolation, sessionID, startedAt);
      if (task.execution.permissionAutoAccept) {
        if (!setSessionAutoAccept) throw new Error('Permission policy service is unavailable');
        try {
          await setSessionAutoAccept(sessionID, true, workspace.cwd);
        } catch (error) {
          logger.warn?.(
            '[scheduled-tasks] permission auto-accept enrollment failed; approvals remain manual',
            sessionID,
            safeErrorMessage(error),
          );
        }
      }
      if (task.execution.goalEnabled && sessionService.control) {
        const tokenBudget = task.execution.goalTokenBudget ?? await readDefaultGoalTokenBudget(projectID);
        beforeSubmit();
        const result = await sessionService.control(sessionID, {
          type: 'goal',
          op: 'create',
          objective: prompt.input.text,
          tokenBudget: tokenBudget ?? null,
        });
        if (!('type' in result) || result.type !== 'goal' || result.mode.kind !== 'goal' || result.mode.status !== 'active') {
          throw new Error('Scheduled goal acknowledgement is invalid');
        }
      } else if (sessionService.send) {
        const context = [createScheduledTaskContext({
          projectId: projectID,
          taskId: task.id,
          sessionId: sessionID,
          workspaceId: workspace.workspaceId,
          mode: 'new',
          triggeredAt: startedAt,
        })];
        const request = PromptRequestSchema.parse({ input: { ...prompt.input, context }, options: prompt.options });
        beforeSubmit();
        const result = await sessionService.send(sessionID, request);
        const run = RunSchema.safeParse(result?.run);
        if (!run.success || run.data.sessionId !== sessionID) {
          throw new Error('Scheduled prompt acknowledgement is invalid');
        }
      }
      const finishedAt = Date.now();
      return {
        sessionID,
        directory: workspace.cwd,
        durationMs: Math.max(0, finishedAt - startedAt),
      };
    } catch (error) {
      if (cleanupRecord) await cleanup.discard(projectID, cleanupRecord.sessionID);
      await discardIsolation();
      throw error;
    }
  };
};
