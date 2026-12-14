import type { promises as fsPromises } from 'node:fs';
import { z } from 'zod';
import type { createHostAgentRuntime } from './lib/host/agent-runtime.js';
import type { createHostAgentScopeRuntime } from './lib/host/agent-scope-runtime.js';
import type { createLegacyAttachmentImporter } from './lib/host/legacy-attachment-importer.js';
import type { createCanonicalQueueRuntime, createPromptQueueStore } from './lib/message-queue/runtime.js';
import type { ArchiveStore } from './lib/ohpichamber-sessions/archive-store.js';
import type { createNotificationEmitterRuntime } from './lib/notifications/emitter-runtime.js';
import { OhPiChamberControlError } from './lib/ohpichamber-control/error.js';
import type { createCanonicalSessionService } from './lib/ohpichamber-sessions/canonical-session-service.js';
import type { createPermissionAutoAcceptRuntime } from './lib/permission-auto-accept/runtime.js';
import type { createProjectConfigRuntime } from './lib/projects/project-config.js';
import type { createChatsScope } from './lib/scheduled-tasks/chats-scope.js';
import { createScheduledTaskContext } from './lib/scheduled-tasks/existing-session.js';
import type { ScheduledTaskEventClient } from './lib/scheduled-tasks/routes.js';
import { createScheduledTasksRuntime } from './lib/scheduled-tasks/runtime.js';
import { resolveScheduledTaskOptions, resolveSessionDefaults } from './lib/scheduled-tasks/session-defaults.js';
import type { ScheduledTaskServiceDependencies } from './lib/scheduled-tasks/service.js';
import { createUnregisteredScheduledWorktreeBridge } from './lib/scheduled-tasks/worktree-bridge.js';
import type { createSettingsNormalizationRuntime } from './lib/settings/settings-normalization-runtime.js';

type TaskRuntimeInputs = Parameters<typeof createScheduledTasksRuntime>[0];

type ScheduledTaskRanProperties = {
 projectId: string;
 taskId: string;
 ranAt: number;
 status: string;
 sessionId?: string;
};

interface ScheduledTasksAssembly {
 projectConfigRuntime: ReturnType<typeof createProjectConfigRuntime>;
 scheduledChatsScope: ReturnType<typeof createChatsScope>;
 ohPiChamberSessionService: ReturnType<typeof createCanonicalSessionService>;
 hostAgentRuntime: Pick<ReturnType<typeof createHostAgentRuntime>, 'service' | 'resolveWorkspaceScope' | 'resolveSessionScope'>;
 listWorkspaceScopes: NonNullable<TaskRuntimeInputs['listWorkspaceScopes']>;
 agentScopeRuntime: Pick<ReturnType<typeof createHostAgentScopeRuntime>, 'createChatWorkspace'>;
 messageQueueRuntime: ReturnType<typeof createCanonicalQueueRuntime>;
 archiveStore: Pick<ArchiveStore, 'isArchived'>;
 readSettingsFromDiskMigrated: ScheduledTaskServiceDependencies['readSettingsFromDiskMigrated'];
 sanitizeProjects: ReturnType<typeof createSettingsNormalizationRuntime>['sanitizeProjects'];
 permissionAutoAcceptRuntime: Pick<ReturnType<typeof createPermissionAutoAcceptRuntime>, 'setSessionPolicy'>;
 uiOhPiChamberEventClients: Set<ScheduledTaskEventClient>;
 writeSseEvent: ReturnType<typeof createNotificationEmitterRuntime>['writeSseEvent'];
}

export function assembleScheduledTasks({
 projectConfigRuntime,
 scheduledChatsScope,
 ohPiChamberSessionService,
 hostAgentRuntime,
 listWorkspaceScopes,
 agentScopeRuntime,
 messageQueueRuntime,
 archiveStore,
 readSettingsFromDiskMigrated,
 sanitizeProjects,
 permissionAutoAcceptRuntime,
 uiOhPiChamberEventClients,
 writeSseEvent,
}: ScheduledTasksAssembly) {
 const scheduledWorktreeBridge = createUnregisteredScheduledWorktreeBridge();
 const scheduledTasksRuntime = createScheduledTasksRuntime({
  projectConfigRuntime,
  chatsScope: scheduledChatsScope,
  sessionService: ohPiChamberSessionService,
  service: hostAgentRuntime.service,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  listWorkspaceScopes,
  createChatWorkspace: agentScopeRuntime.createChatWorkspace,
  messageQueueRuntime,
  isSessionArchived: (sessionID) => archiveStore.isArchived(sessionID),
  createTaskWorktree: (input) => {
   const create = scheduledWorktreeBridge.create;
   if (!create) {
    return Promise.reject(new Error('worktree creation is unavailable'));
   }
   return create(input);
  },
  removeTaskWorktree: (input) => scheduledWorktreeBridge.remove(input),
  isGitRepository: (projectDirectory) => scheduledWorktreeBridge.isGitRepository(projectDirectory),
  readSessionDefaults: async (projectID) => {
   const settings = await readSettingsFromDiskMigrated();
   const project = (sanitizeProjects(settings?.projects || []) ?? []).find((entry) => entry.id === projectID) ?? null;
   return resolveSessionDefaults({ settings, project });
  },
  readDefaultGoalTokenBudget: async () => {
   const settings = await readSettingsFromDiskMigrated();
   const parsedBudget = z.number().finite().safeParse(settings?.sessionGoalDefaultBudget);
   return settings?.sessionGoalDefaultBudgetEnabled === true && parsedBudget.success ? parsedBudget.data : null;
  },
  listProjects: async () => {
   const settings = await readSettingsFromDiskMigrated();
   return sanitizeProjects(settings?.projects || []) ?? [];
  },
  setSessionAutoAccept: async (sessionId, enabled, directory) => {
   await permissionAutoAcceptRuntime.setSessionPolicy(sessionId, enabled ? 'auto' : 'ask', directory);
  },
  emitTaskRunEvent: (event) => {
   const properties: ScheduledTaskRanProperties = {
    projectId: scheduledChatsScope.toPublicID(event.projectID),
    taskId: event.taskID,
    ranAt: event.ranAt,
    status: event.status,
   };
   if (event.sessionID) {
    properties.sessionId = event.sessionID;
   }
   for (const client of uiOhPiChamberEventClients) {
    try {
     writeSseEvent(client, {
      type: 'ohpichamber:scheduled-task-ran',
      properties,
     });
    } catch {
     uiOhPiChamberEventClients.delete(client);
    }
   }
  },
  logger: console,
 });
 return { scheduledWorktreeBridge, scheduledTasksRuntime };
}

interface LegacyQueueConversion {
 promptQueueStore: Pick<ReturnType<typeof createPromptQueueStore>, 'convertLegacy'>;
 hostAgentRuntime: Pick<ReturnType<typeof createHostAgentRuntime>, 'resolveHostSessionScope'>;
 fsPromises: Pick<typeof fsPromises, 'realpath'>;
 importLegacyAttachment: ReturnType<typeof createLegacyAttachmentImporter>;
 projectConfigRuntime: Pick<ReturnType<typeof createProjectConfigRuntime>, 'listScheduledTasks'>;
 scheduledTasksRuntime: Pick<ReturnType<typeof createScheduledTasksRuntime>, 'validateTarget'>;
}

export function createLegacyQueueConverter({
 promptQueueStore,
 hostAgentRuntime,
 fsPromises,
 importLegacyAttachment,
 projectConfigRuntime,
 scheduledTasksRuntime,
}: LegacyQueueConversion) {
 return async () => {
  const result = await promptQueueStore.convertLegacy({
   resolveScope: async (sessionId: string, directory: string) => {
    const scope = await hostAgentRuntime.resolveHostSessionScope(sessionId);
    if (!scope || await fsPromises.realpath(directory) !== scope.cwd) {
     throw new OhPiChamberControlError('Legacy queue session scope is unavailable', 404);
    }
    return { sessionId: scope.sessionId, projectId: scope.projectId, workspaceId: scope.workspaceId };
   },
   importAttachment: importLegacyAttachment,
   resolveScheduledTask: async (queuedScope: { sessionId: string; projectId: string; workspaceId: string }, hint: { projectId: string; taskId: string }) => {
    const scope = await hostAgentRuntime.resolveHostSessionScope(queuedScope.sessionId);
    if (!scope || scope.projectId !== queuedScope.projectId || scope.workspaceId !== queuedScope.workspaceId || scope.hostProjectId !== hint.projectId) {
     throw new OhPiChamberControlError('Legacy scheduled queue scope does not match', 409);
    }
    const task = (await projectConfigRuntime.listScheduledTasks(scope.hostProjectId)).find((entry) => entry.id === hint.taskId);
    if (!task || task.targetSessionId !== scope.sessionId) {
     throw new OhPiChamberControlError('Legacy scheduled queue target is unavailable', 409);
    }
    await scheduledTasksRuntime.validateTarget(scope.hostProjectId, scope.sessionId);
    const options = resolveScheduledTaskOptions(task.execution);
    return {
     options,
     context: [createScheduledTaskContext({
      projectId: scope.hostProjectId, taskId: task.id, sessionId: scope.sessionId,
      workspaceId: scope.workspaceId, mode: 'existing', triggeredAt: task.state?.lastRunAt ?? Date.now()
     })],
    };
   },
  });
  if (result.status === 'partial' || result.status === 'failed') {
   console.warn('[message-queue] legacy conversion incomplete:', result.status, result.storage ?? 'conversion_failed', result.errors.length);
  }
 };
}
