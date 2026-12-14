import { isString } from './lib/shared/object-guards.js';
import type { JsonValue } from './lib/shared/json-values.js';
import type { ArchiveSnapshot } from './lib/message-search/store.js';
import path from 'path';
import crypto from 'crypto';
import { RuntimeSessionSchema } from '@ohpichamber/agent-contract';
import { prepareNotificationLastMessage } from './lib/notifications/index.js';
import { createGlobalMessageStreamHub } from './lib/event-stream/index.js';
import { createHostEventPipeline } from './lib/host/event-pipeline.js';
import { configureAgentService } from './lib/small-model/client.js';
import { createSessionAssistRuntime } from './lib/session-assist/runtime.js';
import { createChatDirectoryCleanupRuntime } from './lib/chat-directories/runtime.js';
import { createContextObligatoryRuntime } from './lib/context-obligatory/runtime.js';
import { createSessionKnowledgeRuntime } from './lib/session-knowledge/runtime.js';
import { createMessageSearchRuntime } from './lib/message-search/runtime.js';
import type { createScheduledTasksRuntime } from './lib/scheduled-tasks/runtime.js';
import { createNotificationTriggerRuntime } from './lib/notifications/runtime.js';
import { createPushTagsStore } from './lib/notifications/push-tags-store.js';
import { createNotificationTemplateRuntime } from './lib/notifications/template-runtime.js';
import { createCanonicalQueueRuntime } from './lib/message-queue/runtime.js';
import { createDispatchResultsRuntime } from './lib/dispatch-results/runtime.js';
import { registerHostPermissionRuntime } from './lib/permission-auto-accept/host-channel.js';
import { createPermissionAutoAcceptRuntime } from './lib/permission-auto-accept/runtime.js';
import { createHostJudge } from './lib/host/judgment.js';
import { createSessionWorkRuntime } from './lib/session-work/runtime.js';
import { createCanonicalActivityProbe } from './lib/session-work/activity-probe.js';
import { createSessionLineage } from './lib/session-lineage.js';
import { createProjectConfigRuntime } from './lib/projects/project-config.js';
import { createProjectContextRuntime } from './lib/project-context/runtime.js';
import { resolveProjectContextId } from './lib/projects/project-context-id.js';
import { isWorktreeDirectoryPinned } from './lib/git/worktree-metadata.js';
import { configureProjectWorktreeDirectory } from './lib/git/git-exec.js';
import type { createHostPromptDeliveryRuntime } from './lib/host/prompt-delivery-runtime.js';
import { resolveHostToolsFromSettings } from './lib/ohpichamber-control/host-tools.js';
import { createLaterPages } from './lib/ohpichamber-control/later-pages.js';
import { createSyntheticDelivery } from './lib/ohpichamber-control/synthetic-delivery.js';
import { createSharePagesRuntime } from './lib/share-pages/runtime.js';
import { createSharePageStore } from './lib/share-pages/store.js';
import {
 createRelayShareSigner, createShareRelayClient, createShareViewerClient, resolveShareRelayBase,
} from './lib/share-pages/relay-client.js';
import { allowedReceiveBases } from './lib/share-pages/received-link.js';
import { createReceivedPagesRuntime } from './lib/share-pages/received-runtime.js';
import { createReceivedPageStore } from './lib/share-pages/received-store.js';
import { createWorkflowsModule } from './lib/workflows/routes.js';
import { createTurnDurationRecorder } from './lib/ohpichamber-sessions/turn-duration.js';
import { createAutoReviewRuntime } from './lib/auto-review/runtime.js';
import { createPrWatchRuntime } from './lib/pr-watch/runtime.js';
import { createWaitsRuntime } from './lib/waits/runtime.js';
import type { RuntimeFoundation } from './runtime-foundation.js';
import type { RuntimeSessions } from './runtime-sessions.js';

type QueueFailureProperties = { code: string; sessionId?: string };

interface ServiceCallbacks {
 getIsShuttingDown: () => boolean;
 getPromptDelivery: () => ReturnType<typeof createHostPromptDeliveryRuntime>;
 getScheduledTasks: () => ReturnType<typeof createScheduledTasksRuntime>;
 setClearPendingPushBadge: (clear: () => void) => void;
}

export interface RuntimeSessionServices {
 projectConfigRuntime: ReturnType<typeof createProjectConfigRuntime>;
 projectContextRuntime: ReturnType<typeof createProjectContextRuntime>;
 notificationTriggerRuntime: ReturnType<typeof createNotificationTriggerRuntime>;
 autoReviewRuntime: ReturnType<typeof createAutoReviewRuntime>;
 prWatchRuntime: ReturnType<typeof createPrWatchRuntime>;
 sessionAssistRuntime: ReturnType<typeof createSessionAssistRuntime>;
 sessionKnowledgeRuntime: ReturnType<typeof createSessionKnowledgeRuntime>;
 contextObligatoryRuntime: ReturnType<typeof createContextObligatoryRuntime>;
 globalMessageStreamHub: ReturnType<typeof createGlobalMessageStreamHub>;
 chatDirectoryCleanupRuntime: ReturnType<typeof createChatDirectoryCleanupRuntime>;
 waitsRuntime: ReturnType<typeof createWaitsRuntime>;
 laterPagesRuntime: ReturnType<typeof createLaterPages>;
 sharePagesRuntime: ReturnType<typeof createSharePagesRuntime>;
 receivedPagesRuntime: ReturnType<typeof createReceivedPagesRuntime>;
 permissionAutoAcceptRuntime: ReturnType<typeof createPermissionAutoAcceptRuntime>;
 sessionWorkRuntime: ReturnType<typeof createSessionWorkRuntime>;
 messageQueueRuntime: ReturnType<typeof createCanonicalQueueRuntime>;
 dispatchResultsRuntime: ReturnType<typeof createDispatchResultsRuntime>;
 workflowsModule: ReturnType<typeof createWorkflowsModule>;
 messageSearchRuntime: ReturnType<typeof createMessageSearchRuntime>;
}

export function createRuntimeSessionServices(
 foundation: RuntimeFoundation,
 sessions: RuntimeSessions,
 { getIsShuttingDown, getPromptDelivery, getScheduledTasks, setClearPendingPushBadge }: ServiceCallbacks,
): RuntimeSessionServices {
 const { fsPromises, settingsRuntime, relayKeyStore, apnsRuntime, broadcastOhPiChamberUiEvent } = foundation;
 const {
  OHPICHAMBER_DEFAULT_CONFIG_ROOT, OHPICHAMBER_USER_CONFIG_ROOT, OHPICHAMBER_PROJECTS_CONFIG_DIR,
  OHPICHAMBER_CHATS_DIR, OHPICHAMBER_DATA_DIR,
 } = foundation.config;
 const { readSettingsFromDiskMigrated, readSettingsFromDisk, persistSettings } = foundation.settingsRuntime;
 const { sendPushToAllUiSessions, isAnyUiVisible, isAnyInteractiveClientVisible } = foundation.pushRuntime;
 const { sendApnsToAllUiSessions } = foundation.apnsRuntime;
 const { emitDesktopNotification, broadcastUiNotification } = foundation.notificationEmitterRuntime;
 const {
  hostAgentRuntime, promptQueueStore, resolveAttachments, listWorkspaceScopes, readStoredSessionMetadata,
  persistSessionMetadataPatch, updateSessionMetadataWith, ohPiChamberSessionService, sessionRuntime,
 } = sessions;
 const { sessionMetadataStore, archiveStore } = sessions.hostSessionState;

 const projectConfigRuntime = createProjectConfigRuntime({
  fsPromises,
  path,
  projectsDirPath: OHPICHAMBER_PROJECTS_CONFIG_DIR,
  switchNotesTodosStorage: (...args: Parameters<typeof projectContextRuntime.switchNotesTodosStorage>) => projectContextRuntime.switchNotesTodosStorage(...args),
 });
 configureProjectWorktreeDirectory((projectConfigId) => projectConfigRuntime.readWorktreeDirectory(projectConfigId));

 const projectContextRuntime = createProjectContextRuntime({
  fsPromises,
  path,
  projectsDirPath: OHPICHAMBER_PROJECTS_CONFIG_DIR,
  resolveSharedPlansDir: (projectId) => projectConfigRuntime.resolveSharedPlansDir(projectId),
  resolveNotesTodosFile: (projectId) => projectConfigRuntime.resolveNotesTodosFile(projectId),
  onChanged: (projectId) => broadcastOhPiChamberUiEvent({
   type: 'ohpichamber:project-context-changed',
   properties: { projectId },
  }),
 });

 configureAgentService(hostAgentRuntime.service, {
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
 });

 const notificationTemplateRuntime = createNotificationTemplateRuntime({
  sessionService: ohPiChamberSessionService,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  readSettingsFromDisk,
 });
 const {
  resolveNotificationTemplate,
  shouldApplyResolvedTemplateMessage,
  fetchLastAssistantMessageText,
  buildTemplateVariables,
 } = notificationTemplateRuntime;

 const notificationTriggerRuntime = createNotificationTriggerRuntime({
  openPushTagsStore: createPushTagsStore(path.join(OHPICHAMBER_DATA_DIR, 'push-tags.json')),
  clearApnsNotifications: apnsRuntime.clearApnsNotifications,
  isAnyUiVisible,
  readSettingsFromDisk,
  prepareNotificationLastMessage,
  buildTemplateVariables,
  fetchLastAssistantMessageText,
  resolveNotificationTemplate,
  shouldApplyResolvedTemplateMessage,
  emitDesktopNotification,
  broadcastUiNotification,
  sendPushToAllUiSessions,
  sendApnsToAllUiSessions,
  isAnyInteractiveClientVisible,
  sessionService: ohPiChamberSessionService,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
 });

 setClearPendingPushBadge(() => notificationTriggerRuntime.clearPendingPushBadge());

 const sessionLineage = createSessionLineage();

 const sessionAssistRuntime = createSessionAssistRuntime({
  sessionService: ohPiChamberSessionService,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  lineage: sessionLineage,
  onTurnSettled: (sessionId) => {
   void globalMessageStreamHub.releaseSession(sessionId, 'run');
  },
 });
 const sessionKnowledgeRuntime = createSessionKnowledgeRuntime({
  projectContextRuntime,
  resolveProjectId: (directory) => resolveProjectContextId(directory),
  readSessionMetadata: readStoredSessionMetadata,
  persistSessionMetadata: async (sessionID, directory, patch) => { await persistSessionMetadataPatch(sessionID, patch, { directory }); },
 });

 const contextObligatoryRuntime = createContextObligatoryRuntime({
  sessionService: ohPiChamberSessionService,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  sessionKnowledgeRuntime,
  readSessionMetadata: readStoredSessionMetadata,
  persistContextCursor: async (sessionID, directory, patch) => { await persistSessionMetadataPatch(sessionID, patch, { directory }); },
 });
 const globalMessageStreamHub = createGlobalMessageStreamHub({
  service: hostAgentRuntime.service,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
 });

 const chatDirectoryCleanupRuntime = createChatDirectoryCleanupRuntime({
  roots: [OHPICHAMBER_CHATS_DIR, path.join(OHPICHAMBER_DEFAULT_CONFIG_ROOT, 'chats')],
  sessionService: ohPiChamberSessionService,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  getOwner: () => getIsShuttingDown() ? null : hostAgentRuntime,
  eventHub: globalMessageStreamHub,
 });

 const autoReviewRuntime = createAutoReviewRuntime({
  globalEventHub: globalMessageStreamHub,
  sessionService: ohPiChamberSessionService,
  broadcastUiEvent: broadcastOhPiChamberUiEvent,
  onRunEnded: (ended) => notificationTriggerRuntime.notifyAutoReviewEnded(ended),
  dataDir: OHPICHAMBER_DATA_DIR,
 });
 autoReviewRuntime.start();

 const prWatchRuntime = createPrWatchRuntime({
  sessionService: ohPiChamberSessionService,
  broadcastUiEvent: broadcastOhPiChamberUiEvent,
  dataDir: OHPICHAMBER_DATA_DIR,
  readCleanupOnMerge: async () => (await readSettingsFromDiskMigrated())?.mergedWorktreeCleanupEnabled === true,
  isSessionArchived: (sessionID) => archiveStore.isArchived(sessionID),
 });
 prWatchRuntime.start(globalMessageStreamHub);
 const waitsRuntime = createWaitsRuntime({
  sessionService: ohPiChamberSessionService,
  dataDir: OHPICHAMBER_DATA_DIR,
  broadcastUiEvent: broadcastOhPiChamberUiEvent,
  isSessionArchived: (sessionID) => archiveStore.isArchived(sessionID),
  scriptWaitsEnabled: async () => {
   const { settings } = settingsRuntime.readValidSettingsSnapshot();
   return resolveHostToolsFromSettings(settings).agentScriptWaitsEnabled;
  },
 });
 waitsRuntime.start(globalMessageStreamHub);
 const postSyntheticToSession = createSyntheticDelivery({ sessionService: ohPiChamberSessionService });
 const laterPagesRuntime = createLaterPages({
  dataDir: OHPICHAMBER_DATA_DIR,
  postSynthetic: postSyntheticToSession,
  broadcastUiEvent: broadcastOhPiChamberUiEvent,
  readArchiveState: async (sessionID) => (await archiveStore.isArchived(sessionID) ? 'archived' : 'active'),
 });
 laterPagesRuntime.start(globalMessageStreamHub);
 const sharePagesRuntime = createSharePagesRuntime({
  crypto,
  store: createSharePageStore({ fsPromises, path, dataDir: OHPICHAMBER_DATA_DIR }),
  relay: createShareRelayClient({ getSigner: createRelayShareSigner({ crypto, relayKeyStore }) }),
  postSynthetic: postSyntheticToSession,
  onAnswerDelivered: (answer) => notificationTriggerRuntime.notifyShareAnswer(answer),
  broadcast: (event) => broadcastOhPiChamberUiEvent(event),
  resolveRelayBase: async () => resolveShareRelayBase(await readSettingsFromDiskMigrated().catch(() => null)),
 });
 void sharePagesRuntime.start().catch((error) => {
  console.warn('[share-pages] failed to start:', error instanceof Error ? error.message : String(error));
 });
 globalMessageStreamHub.subscribeStatus((status) => {
  if (status?.type === 'connect') void sharePagesRuntime.poll();
 });
 const receivedPagesRuntime = createReceivedPagesRuntime({
  crypto,
  store: createReceivedPageStore({ fsPromises, path, dataDir: OHPICHAMBER_DATA_DIR }),
  relay: createShareViewerClient(),
  allowedBases: async () => allowedReceiveBases(await readSettingsFromDiskMigrated().catch(() => null)),
  broadcast: (event) => broadcastOhPiChamberUiEvent(event),
 });
 const permissionAutoAcceptRuntime = createPermissionAutoAcceptRuntime({
  readSettingsFromDiskMigrated,
  persistSettings: (changes) => persistSettings(changes),
  broadcastGlobalUiEvent: broadcastOhPiChamberUiEvent,
  resolveSessionParent: async (sessionId) => {
   try {
    const response = await hostAgentRuntime.service.request(`/api/agent/v1/sessions/${encodeURIComponent(sessionId)}`);
    if (!response.ok) return undefined;
    const parsed = RuntimeSessionSchema.safeParse(await response.json());
    if (!parsed.success) return undefined;
    const runtime = parsed.data;
    const parent = runtime.parentSessionId;
    return isString(parent) && parent && parent !== sessionId ? parent : null;
   } catch { return undefined; }
  },
  onSessionPolicyChanged: async (sessionId, mode) => {
   try {
    await hostAgentRuntime.service.request(`/internal/sessions/${encodeURIComponent(sessionId)}/permission-mode`, {
     method: 'POST',
     headers: { 'content-type': 'application/json' },
     body: JSON.stringify({ mode }),
    });
   } catch (error) {
    console.warn('[permission-auto-accept] mode push failed:', error instanceof Error ? error.message : String(error));
   }
  },
 });

 registerHostPermissionRuntime(permissionAutoAcceptRuntime);

 notificationTriggerRuntime.setGetIsSessionAutoAccepting(
  (sessionId, scope, approvalId) => permissionAutoAcceptRuntime.isPermissionAutoAnswered(sessionId, approvalId, scope?.cwd),
 );

 const sessionWorkRuntime = createSessionWorkRuntime({
  activityProbe: createCanonicalActivityProbe({ service: hostAgentRuntime.service }),
  sessionService: ohPiChamberSessionService,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  judge: createHostJudge(hostAgentRuntime.service, 'session-work'),
  readMetadata: (sessionID) => sessionMetadataStore.get(sessionID),
  updateMetadata: updateSessionMetadataWith,
  isSessionArchived: (sessionID) => archiveStore.isArchived(sessionID),
  isWorktreePinned: isWorktreeDirectoryPinned,
  chatRoots: [path.join(OHPICHAMBER_USER_CONFIG_ROOT, 'chats'), OHPICHAMBER_CHATS_DIR],
  lineage: sessionLineage,
 });

 const messageQueueRuntime = createCanonicalQueueRuntime({
  store: promptQueueStore,
  service: hostAgentRuntime.service,
  ensureSessionObserved: async (scope) => globalMessageStreamHub.subscribeSession(scope.sessionId),
  resolveAttachments: (scope, attachments) => resolveAttachments({
   projectId: scope.projectId,
   workspaceId: scope.workspaceId,
   agentDirectoryId: scope.agentDirectoryId ?? '',
  }, attachments),
  capturePrompt: (scope, request) => getPromptDelivery().capturePrompt({ sessionId: scope.sessionId, projectId: scope.projectId, workspaceId: scope.workspaceId, cwd: scope.cwd ?? '' }, request),
  beforeDispatch: (scope, capture) => getPromptDelivery().beforeDispatch({ sessionId: scope.sessionId, projectId: scope.projectId, workspaceId: scope.workspaceId, cwd: scope.cwd ?? '' }, capture.request),
  onPromptAccepted: (scope, capture) => {
   return getPromptDelivery().onPromptAccepted({ sessionId: scope.sessionId, projectId: scope.projectId, workspaceId: scope.workspaceId, cwd: scope.cwd ?? '' }, capture.request, { runId: capture.runId });
  },
  onScheduledTaskResult: async (...args: Parameters<ReturnType<typeof createScheduledTasksRuntime>['onScheduledTaskResult']>) => { await getScheduledTasks().onScheduledTaskResult(...args); },
  publishQueue: (properties: { sessionId: string; queue: JsonValue }) => broadcastOhPiChamberUiEvent({ type: 'ohpichamber:message-queue.updated', properties }),
  reportFailure: ({ sessionId, code }: { sessionId?: string; code: string }) => {
   const properties: QueueFailureProperties = { code };
   if (sessionId) properties.sessionId = sessionId;
   broadcastOhPiChamberUiEvent({ type: 'ohpichamber:message-queue.failed', properties });
  },
 });

 const dispatchResultsRuntime = createDispatchResultsRuntime({
  sessionService: ohPiChamberSessionService,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  dataDir: OHPICHAMBER_DATA_DIR,
  isSessionArchived: (sessionID) => archiveStore.isArchived(sessionID),
 });
 dispatchResultsRuntime.start();

 const workflowsModule = createWorkflowsModule({
  sessionService: ohPiChamberSessionService,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
  listWorkspaceScopes,
  dataDir: OHPICHAMBER_DATA_DIR,
  fsPromises,
  path,
  broadcast: (event) => broadcastOhPiChamberUiEvent(event),
 });

 const messageSearchRuntime = createMessageSearchRuntime({
  dataDir: OHPICHAMBER_DATA_DIR,
  sessionService: ohPiChamberSessionService,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  readArchiveStates: async () => {
   const listed = await archiveStore.listAll();
   const entries: Record<string, { archivedAt: number | null }> = {};
   for (const [id, state] of Object.entries(listed.entries)) {
    if (state) entries[id] = { archivedAt: state.archivedAt };
   }
   const errors: Record<string, string> = {};
   for (const [key, value] of Object.entries(listed.errors ?? {})) {
    errors[key] = String(value);
   }
   const snapshot: ArchiveSnapshot = {
    entries,
    errors,
   };
   if (listed.conversion.code !== undefined) snapshot.conversion = { code: listed.conversion.code };
   return snapshot;
  },
  globalEventHub: globalMessageStreamHub,
  readSettings: async () => {
   const settings = await readSettingsFromDisk();
   return { enabled: settings.messageSearchEnabled !== false, reasoning: settings.messageSearchReasoningEnabled === true };
  },
 });

 const turnDurationRuntime = createTurnDurationRecorder({
  persistSessionMetadataPatch,
  isChildSession: (sessionID) => sessionLineage.isChild(sessionID),
 });

 globalMessageStreamHub.subscribeSnapshot((snapshot, scope) => {
  sessionRuntime.applySnapshot(snapshot, scope);
 });
 const hostEventPipeline = createHostEventPipeline({
  unsubscribeSession: (sessionId) => globalMessageStreamHub.unsubscribeSession(sessionId),
  sessionRuntime,
  messageQueueRuntime,
  sessionLineage,
  permissionAutoAcceptRuntime,
  turnDurationRuntime,
  sessionAssistRuntime,
  sessionWorkRuntime,
  contextObligatoryRuntime,
  dispatchResultsRuntime,
  notificationTriggerRuntime,
 });
 globalMessageStreamHub.subscribeEvent(hostEventPipeline.processCanonicalEvent);

 return {
  projectConfigRuntime, projectContextRuntime, notificationTriggerRuntime, autoReviewRuntime,
  prWatchRuntime, sessionAssistRuntime, sessionKnowledgeRuntime, contextObligatoryRuntime,
  globalMessageStreamHub, chatDirectoryCleanupRuntime, waitsRuntime, laterPagesRuntime, sharePagesRuntime,
  receivedPagesRuntime, permissionAutoAcceptRuntime, sessionWorkRuntime, messageQueueRuntime,
  dispatchResultsRuntime, workflowsModule, messageSearchRuntime,
 };
}
