import { assembleScheduledTasks, createLegacyQueueConverter } from './runtime-scheduling.js';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import type { createTerminalRuntime } from './lib/terminal/runtime.js';
import { createSelectedUsageQuota } from './lib/quota/selected-usage.js';
import { resolveProjectContextId } from './lib/projects/project-context-id.js';
import { resolvePrimaryWorktreeRoot } from './lib/git/repository-reads.js';
import { isWorktreeDirectoryPinned } from './lib/git/worktree-metadata.js';
import { createBrowserControlBroker } from './lib/browser-control/broker.js';
import { createBrowserClientEvents } from './lib/browser-control/client-events.js';
import { createUploadStore } from './lib/browser-control/uploads.js';
import { createHostPromptDeliveryRuntime } from './lib/host/prompt-delivery-runtime.js';
import { createBehaviorPromptSource } from './lib/host/behavior-prompt.js';
import { readMergedSettingsSync } from './lib/host/settings-files.js';
import { createScheduledTaskService } from './lib/scheduled-tasks/service.js';
import { createOhPiChamberControlService } from './lib/ohpichamber-control/service.js';
import { resolveHostToolsFromSettings } from './lib/ohpichamber-control/host-tools.js';
import { isWorkflowFeatureAvailable } from './lib/workflows/routes.js';
import { createPluginNotificationEmitter } from './lib/notifications/emit-route.js';
import { OhPiChamberControlError } from './lib/ohpichamber-control/error.js';
import { createSessionLinker } from './lib/ohpichamber-sessions/session-link.js';
import { createFileOpenRequester } from './lib/ohpichamber-control/file-open.js';
import type { RuntimeFoundation } from './runtime-foundation.js';
import type { RuntimeSessions } from './runtime-sessions.js';
import type { RuntimeSessionServices } from './runtime-session-services.js';

export interface RuntimeControls {
 scheduledWorktreeBridge: ReturnType<typeof assembleScheduledTasks>['scheduledWorktreeBridge'];
 scheduledTasksRuntime: ReturnType<typeof assembleScheduledTasks>['scheduledTasksRuntime'];
 hostPromptDeliveryRuntime: ReturnType<typeof createHostPromptDeliveryRuntime>;
 convertLegacyQueue: ReturnType<typeof createLegacyQueueConverter>;
 scheduledTaskService: ReturnType<typeof createScheduledTaskService>;
 browserClientEvents: ReturnType<typeof createBrowserClientEvents>;
 browserControlBroker: ReturnType<typeof createBrowserControlBroker>;
 pluginNotificationEmitter: ReturnType<typeof createPluginNotificationEmitter>;
 browserUploads: ReturnType<typeof createUploadStore>;
 ohPiChamberControlService: ReturnType<typeof createOhPiChamberControlService>;
}

export function createRuntimeControls(
 foundation: RuntimeFoundation,
 sessions: RuntimeSessions,
 services: RuntimeSessionServices,
 getTerminalRuntime: () => ReturnType<typeof createTerminalRuntime> | null,
): RuntimeControls {
 const { fsPromises, uiOhPiChamberEventClients, settingsRuntime, broadcastOhPiChamberUiEvent } = foundation;
 const { OHPICHAMBER_USER_CONFIG_ROOT, OHPICHAMBER_CHATS_DIR, SETTINGS_FILE_PATH } = foundation.config;
 const { sanitizeProjects } = foundation.settingsNormalizationRuntime;
 const { readSettingsFromDiskMigrated } = foundation.settingsRuntime;
 const { writeSseEvent, emitDesktopNotification, broadcastUiNotification } = foundation.notificationEmitterRuntime;
 const {
  scheduledChatsScope, agentScopeRuntime, hostAgentRuntime, promptQueueStore, resolveCredential,
  resolveQuotaSelection, listQuotaSelections, readNativeReports, importLegacyAttachment,
  listWorkspaceScopes, updateSessionMetadataWith, ohPiChamberSessionService, sessionRuntime,
 } = sessions;
 const { archiveStore } = sessions.hostSessionState;
 const {
  projectConfigRuntime, projectContextRuntime, notificationTriggerRuntime, prWatchRuntime,
  sessionKnowledgeRuntime, waitsRuntime, laterPagesRuntime, sharePagesRuntime, permissionAutoAcceptRuntime,
  messageQueueRuntime, dispatchResultsRuntime, workflowsModule,
 } = services;

 const { scheduledWorktreeBridge, scheduledTasksRuntime } = assembleScheduledTasks({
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
 });
 const hostPromptDeliveryRuntime = createHostPromptDeliveryRuntime({
  resolveSessionScope: hostAgentRuntime.resolveHostSessionScope,
  sessionKnowledgeRuntime,
  scheduledTasksRuntime,
  sessionRuntime,
  behaviorPromptSource: createBehaviorPromptSource({
   fsModule: fs,
   pathModule: path,
   settingsFilePath: SETTINGS_FILE_PATH,
   readMergedSettings: readMergedSettingsSync,
  }),
 });
 const convertLegacyQueue = createLegacyQueueConverter({
  promptQueueStore,
  hostAgentRuntime,
  fsPromises,
  importLegacyAttachment,
  projectConfigRuntime,
  scheduledTasksRuntime,
 });
 const scheduledTaskService = createScheduledTaskService({
  readSettingsFromDiskMigrated,
  sanitizeProjects: (projects) => sanitizeProjects(projects) ?? [],
  projectConfigRuntime,
  scheduledTasksRuntime,
  resolveWorkspaceScope: agentScopeRuntime.resolveWorkspaceScope,
  chatsScope: scheduledChatsScope,
 });
 const browserClientEvents = createBrowserClientEvents({ clients: uiOhPiChamberEventClients, writeEvent: (client, event) => writeSseEvent(client, event) });
 const browserControlBroker = createBrowserControlBroker({
  createId: () => `browser-${crypto.randomUUID()}`,
  emitRequest: browserClientEvents.emitRequest,
 });

 const fileOpenRequester = createFileOpenRequester({
  emit: (request) => {
   let delivered = 0;
   for (const client of uiOhPiChamberEventClients) {
    try {
     writeSseEvent(client, { type: 'ohpichamber:file-open-request', properties: request });
     delivered += 1;
    } catch {
     uiOhPiChamberEventClients.delete(client);
    }
   }
   return delivered;
  },
 });

 const pluginNotificationEmitter = createPluginNotificationEmitter({
  readSettingsFromDiskMigrated,
  emitDesktopNotification,
  broadcastUiNotification,
  pushPluginNotification: notificationTriggerRuntime.pushPluginNotification,
 });

 const browserUploads = createUploadStore();
 const ohPiChamberControlService = createOhPiChamberControlService({
  sessionFoldersStore: sessions.hostSessionState.sessionFoldersStore,
  onSessionFoldersChanged: (updatedAt) => broadcastOhPiChamberUiEvent({
   type: 'ohpichamber:session-folders-changed', properties: { updatedAt },
  }),
  updateSessionMetadata: updateSessionMetadataWith,
  isWorktreePinned: isWorktreeDirectoryPinned,
  chatRoots: [path.join(OHPICHAMBER_USER_CONFIG_ROOT, 'chats'), OHPICHAMBER_CHATS_DIR],
  loadQuota: createSelectedUsageQuota({ loadQuota: () => import('./lib/quota/index.js'), listQuotaSelections, resolveQuotaSelection, resolveCredential, readNativeReports }),
  readSettingsFromDiskMigrated,
  readHostToolEnablement: () => resolveHostToolsFromSettings(settingsRuntime.readValidSettingsSnapshot().settings, { workflowAvailable: isWorkflowFeatureAvailable() }),
  service: hostAgentRuntime.service,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  listWorkspaceScopes,
  listProjects: agentScopeRuntime.listProjects,
  sessionService: ohPiChamberSessionService,
  scheduledTaskService,
  browserControl: browserControlBroker,
  browserUploads,
  getTerminalRuntime,
  projectActions: {
   readSettings: () => readSettingsFromDiskMigrated(),
   projectPathFor: async (directory) => (await resolvePrimaryWorktreeRoot(directory).catch(() => null))?.root ?? directory,
   readProjectSetup: (projectId) => projectConfigRuntime.readProjectSetup(projectId),
  },
  fileOpen: fileOpenRequester,
  notifyUser: async (input) => {
   const settings = await readSettingsFromDiskMigrated().catch(() => null);
   if (settings?.agentNotifyToolEnabled !== true) {
    return { status: 403, problem: { detail: 'The notify tool is turned off in OhPiChamber settings' } };
   }
   return pluginNotificationEmitter.emit(input);
  },
  projectContextRuntime,
  resolveProjectContextId,
  isKnowledgeToolEnabled: async () => {
   const settings = await readSettingsFromDiskMigrated().catch(() => null);
   return settings?.agentKnowledgeToolEnabled !== false;
  },
  showPlan: (request) => {
   let delivered = 0;
   for (const client of uiOhPiChamberEventClients) {
    try {
     writeSseEvent(client, { type: 'ohpichamber:plan-open-request', properties: request });
     delivered += 1;
    } catch {
     uiOhPiChamberEventClients.delete(client);
    }
   }
   return delivered;
  },
  sessionLinks: createSessionLinker({
   updateMetadata: updateSessionMetadataWith,
   createError: (message, status) => new OhPiChamberControlError(message, status),
  }),
  isSecretToolEnabled: async () => (await readSettingsFromDiskMigrated())?.agentSecretToolEnabled !== false,
  onPageWaitChange: (change) => {
   sessionRuntime.trackWaitingPage(change);
   if (change.type === 'waiting') {
    broadcastOhPiChamberUiEvent({
     type: 'ohpichamber:page-waiting',
     properties: { sessionId: change.sessionId, page: { id: change.callId, title: change.title } },
    });
    return;
   }
   broadcastOhPiChamberUiEvent({
    type: 'ohpichamber:page-settled',
    properties: { sessionId: change.sessionId, pageId: change.callId },
   });
  },
  hasUnreadChat: async (sessionId) => {
   const scope = await hostAgentRuntime.resolveSessionScope(sessionId);
   if (!scope) throw new OhPiChamberControlError('Session scope is unavailable', 404);
   const queue = await promptQueueStore.getState({ sessionId, projectId: scope.projectId, workspaceId: scope.workspaceId });
   return queue.items.length > 0;
  },
  dispatchResults: dispatchResultsRuntime,
  prWatch: prWatchRuntime,
  waits: waitsRuntime,
  laterPages: process.env.OHPICHAMBER_SPACE_IDLE_STOP_FILE ? null : laterPagesRuntime,
  sharePages: sharePagesRuntime,
  archiveStore,
  workflowRuntime: workflowsModule.workflowRuntime,
 });

 return {
  scheduledWorktreeBridge, scheduledTasksRuntime, hostPromptDeliveryRuntime, convertLegacyQueue,
  scheduledTaskService, browserClientEvents, browserControlBroker, pluginNotificationEmitter,
  browserUploads, ohPiChamberControlService,
 };
}
