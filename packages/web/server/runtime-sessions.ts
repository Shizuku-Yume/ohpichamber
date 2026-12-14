import { createRuntimeHostAgent } from './runtime-agent-assembly.js';
import { z } from 'zod';
import type { JsonValue } from './lib/shared/json-values.js';
import type { HostActionRequest, HostAuthorizationScope } from '@ohpichamber/agent-service/private-protocol';
import type { WorktreeLeaseControl } from './lib/git/service-contracts.js';
import { createTTSService } from './lib/tts/service.js';
import type { createGlobalMessageStreamHub } from './lib/event-stream/index.js';
import { createSessionRuntime } from './lib/host/session-runtime.js';
import { createUnregisteredSessionWorktreeMoveBridge } from './lib/ohpichamber-sessions/worktree-move-bridge.js';
import { createChatsScope } from './lib/scheduled-tasks/chats-scope.js';
import { createPromptQueueStore } from './lib/message-queue/runtime.js';
import { worktreeSetupOf } from './lib/projects/worktree-setup.js';
import { resolveWorktreeTopLevel } from './lib/git/repository-reads.js';
import { validateWorktreeDirectory, getWorktrees } from './lib/git/worktree-observation.js';
import type { createEnvironmentRuntime } from './lib/environment/runtime.js';
import { createCanonicalSessionService } from './lib/ohpichamber-sessions/canonical-session-service.js';
import { createHostSessionState } from './lib/host/session-state.js';
import { createHostAgentScopeRuntime } from './lib/host/agent-scope-runtime.js';
import { createLegacyAttachmentImporter } from './lib/host/legacy-attachment-importer.js';
import type { createHostPromptDeliveryRuntime } from './lib/host/prompt-delivery-runtime.js';
import {
 createSelectedCredentialResolver, createSelectedCredentialHandoff, createCatalogCredentialSelections,
} from './lib/host/private-credential.js';
import { createNativeUsageReader } from './lib/quota/native.js';
import type { createOhPiChamberControlService } from './lib/ohpichamber-control/service.js';
import { resolveHostToolsFromSettings } from './lib/ohpichamber-control/host-tools.js';
import { isWorkflowFeatureAvailable } from './lib/workflows/routes.js';
import { createSessionObservation, type SessionObservation } from './lib/event-stream/session-observation.js';
import type { RuntimeFoundation } from './runtime-foundation.js';

const errorDetailsSchema = z.object({
 code: z.string().optional(),
 message: z.string().optional(),
});
const worktreeLeaseProblemSchema = z.object({
 code: z.string().optional(),
 detail: z.string().optional(),
 status: z.number().optional(),
 details: z.object({ leaseId: z.string().optional() }).optional(),
});

type MetadataStore = ReturnType<typeof createHostSessionState>['sessionMetadataStore'];

interface SessionCallbacks {
 getEnvironment: () => ReturnType<typeof createEnvironmentRuntime>;
 getControlService: () => ReturnType<typeof createOhPiChamberControlService>;
 getStreamHub: () => ReturnType<typeof createGlobalMessageStreamHub>;
 getPromptDelivery: () => ReturnType<typeof createHostPromptDeliveryRuntime>;
}

export interface RuntimeSessions {
 hostSessionState: ReturnType<typeof createHostSessionState>;
 scheduledChatsScope: ReturnType<typeof createChatsScope>;
 agentScopeRuntime: ReturnType<typeof createHostAgentScopeRuntime>;
 resolveHostTools: () => Promise<Record<string, boolean>>;
 hostAgentRuntime: ReturnType<typeof createRuntimeHostAgent>;
 worktreeLeaseControl: WorktreeLeaseControl;
 promptQueueStore: ReturnType<typeof createPromptQueueStore>;
 resolveCredential: ReturnType<typeof createSelectedCredentialResolver>;
 resolveCredentialHandoff: ReturnType<typeof createSelectedCredentialHandoff>;
 resolveQuotaSelection: ReturnType<typeof createCatalogCredentialSelections>['resolveQuotaSelection'];
 listQuotaSelections: ReturnType<typeof createCatalogCredentialSelections>['listQuotaSelections'];
 resolveTtsSelection: ReturnType<typeof createCatalogCredentialSelections>['resolveTtsSelection'];
 readNativeReports: ReturnType<typeof createNativeUsageReader>;
 ttsService: ReturnType<typeof createTTSService>;
 resolveAttachments: ReturnType<typeof createHostSessionState>['attachmentStore']['resolveAttachments'];
 importLegacyAttachment: ReturnType<typeof createLegacyAttachmentImporter>;
 listWorkspaceScopes: () => Promise<{ items: { workspaceId: string }[]; errors: Awaited<ReturnType<RuntimeSessions['agentScopeRuntime']['listWorkspaces']>>['errors'] }>;
 listQueueScopes: () => Promise<{ items: { sessionId: string; projectId: string; workspaceId: string }[]; errors: { code: string }[] }>;
 readStoredSessionMetadata: MetadataStore['get'];
 persistSessionMetadataPatch: (sessionID: string, patch: Parameters<MetadataStore['setSessionMetadata']>[1], options?: { directory?: string }) => ReturnType<MetadataStore['setSessionMetadata']>;
 updateSessionMetadataWith: (sessionID: string, decide: Parameters<MetadataStore['updateSessionMetadata']>[1], options?: { directory?: string }) => ReturnType<MetadataStore['updateSessionMetadata']>;
 sessionWorktreeMoveBridge: ReturnType<typeof createUnregisteredSessionWorktreeMoveBridge>;
 ohPiChamberSessionService: ReturnType<typeof createCanonicalSessionService>;
 sessionRuntime: ReturnType<typeof createSessionRuntime>;
}

export function createRuntimeSessions(
 foundation: RuntimeFoundation,
 { getEnvironment, getControlService, getStreamHub, getPromptDelivery }: SessionCallbacks,
): RuntimeSessions {
 const { fsPromises, settingsRuntime, broadcastGlobalUiEvent, broadcastOhPiChamberUiEvent } = foundation;
 const { OHPICHAMBER_CHATS_DIR, OHPICHAMBER_DATA_DIR } = foundation.config;
 const { sanitizeProjects } = foundation.settingsNormalizationRuntime;
 const { validateDirectoryPath } = foundation.projectDirectoryRuntime;
 const { readSettingsFromDiskMigrated, readSettingsFromDiskStrict } = foundation.settingsRuntime;

 const hostSessionState = createHostSessionState({ dataDir: OHPICHAMBER_DATA_DIR });
 const { sessionMetadataStore, archiveStore, agentScopeStore, attachmentStore } = hostSessionState;
 const scheduledChatsScope = createChatsScope(OHPICHAMBER_CHATS_DIR);
 const agentScopeRuntime = createHostAgentScopeRuntime({
  store: agentScopeStore,
  readSettings: readSettingsFromDiskStrict,
  sanitizeProjects,
  validateDirectoryPath,
  getWorktrees,
  managedChatsScope: scheduledChatsScope,
  fsPromises,
 });
 const resolveHostTools = async (): Promise<Record<string, boolean>> => {
  const { settings } = settingsRuntime.readValidSettingsSnapshot();
  return { ...resolveHostToolsFromSettings(settings, { workflowAvailable: isWorkflowFeatureAvailable() }) };
 };
 const hostAgentRuntime = createRuntimeHostAgent({
  dataDir: OHPICHAMBER_DATA_DIR,
  scopeRuntime: agentScopeRuntime,
  resolveHostTools,
  getEnvironmentForDirectory: (directory) => getEnvironment().forDirectory(directory),
  readSettingsFromDiskMigrated,
  invokeHostAction: (scope: HostAuthorizationScope, request: HostActionRequest, signal: AbortSignal) => getControlService().invokeHostAction(scope, request, signal),
 });
 const worktreeLeaseControl: WorktreeLeaseControl = {
  async acquire(directory, leaseId) {
   hostAgentRuntime.service.holdRestarts();
   let response;
   try {
    response = await hostAgentRuntime.service.request('/internal/worktree-leases', {
     method: 'POST',
     headers: { 'content-type': 'application/json' },
     body: JSON.stringify({ leaseId, directory }),
    });
   } catch (error) {
    throw Object.assign(
     new Error(`The Agent Service cannot release the worktree's workers: ${error instanceof Error ? error.message : String(error)}`),
     { status: 503, code: 'SERVICE_UNAVAILABLE' },
    );
   }
   if (!response.ok) {
    const rawProblem: unknown = await response.json().catch(() => null);
    const parsed = worktreeLeaseProblemSchema.safeParse(rawProblem);
    const problem = parsed.success ? parsed.data : undefined;
    const details = problem?.details;
    if (problem?.code === 'COMMAND_IN_FLIGHT' && details?.leaseId === leaseId) {
     hostAgentRuntime.service.resumeRestarts();
     throw Object.assign(
      new Error(problem.detail || 'The worktree lease id is already held'),
      { status: 409, code: problem.code, details, releaseNotNeeded: true },
     );
    }
    throw Object.assign(
     new Error(problem?.detail || 'The worktree lease was refused'),
     {
      status: problem?.status !== undefined && Number.isInteger(problem.status) ? problem.status : response.status,
      code: problem?.code,
      details,
     },
    );
   }
   const ack: JsonValue = await response.json();
   return ack;
  },
  async release(leaseId) {
   try {
    await hostAgentRuntime.service.request(`/internal/worktree-leases/${encodeURIComponent(leaseId)}`, { method: 'DELETE' });
   } catch {
    void 0;
   } finally {
    hostAgentRuntime.service.resumeRestarts();
   }
  },
 };
 const promptQueueStore = createPromptQueueStore({ dataDir: OHPICHAMBER_DATA_DIR });
 const resolveCredential = createSelectedCredentialResolver({
  service: hostAgentRuntime.service,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
 });
 const resolveCredentialHandoff = createSelectedCredentialHandoff({
  service: hostAgentRuntime.service,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
 });
 const { resolveQuotaSelection, listQuotaSelections, resolveTtsSelection } = createCatalogCredentialSelections({
  service: hostAgentRuntime.service,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
  getQuotaProviders: () => import('./lib/quota/index.js'),
 });
 const readNativeReports = createNativeUsageReader({
  service: hostAgentRuntime.service,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
 });
 const ttsService = createTTSService({ resolveCredential });
 const resolveAttachments = (...args: Parameters<typeof attachmentStore.resolveAttachments>) => attachmentStore.resolveAttachments(...args);
 const importLegacyAttachment = createLegacyAttachmentImporter({
  store: attachmentStore,
  resolveWorkspaceScope: agentScopeRuntime.resolveWorkspaceScope,
  maxBytes: 20 * 1024 * 1024,
 });
 const listWorkspaceScopes = async () => {
  const listed = await agentScopeRuntime.listWorkspaces();
  return { items: listed.items.map(({ workspaceId }) => ({ workspaceId })), errors: listed.errors };
 };
 const listQueueScopes = async () => {
  const stored = await promptQueueStore.list();
  const items: { sessionId: string; projectId: string; workspaceId: string }[] = [];
  const errors: { code: string }[] = [...stored.errors];
  for (const entry of stored.items) {
   try {
    const scope = await hostAgentRuntime.resolveHostSessionScope(entry.scope.sessionId);
    if (!scope || scope.projectId !== entry.scope.projectId || scope.workspaceId !== entry.scope.workspaceId) {
     errors.push({ code: 'SESSION_NOT_FOUND' });
     continue;
    }
    items.push({ sessionId: scope.sessionId, projectId: scope.projectId, workspaceId: scope.workspaceId });
   } catch (error) {
    errors.push({ code: errorDetailsSchema.safeParse(error).data?.code ?? 'METADATA_READ_FAILED' });
   }
  }
  return { items, errors };
 };

 const readStoredSessionMetadata = (sessionID: string) => sessionMetadataStore.get(sessionID);

 const persistSessionMetadataPatch = async (
  sessionID: string,
  patch: Parameters<typeof sessionMetadataStore.setSessionMetadata>[1],
  { directory: _directory = '' } = {},
 ) => {
  const result = await sessionMetadataStore.setSessionMetadata(sessionID, patch);
  if (result.changed) {
   broadcastOhPiChamberUiEvent({
    type: 'ohpichamber:session-metadata',
    properties: { sessionId: sessionID, sessionID, metadata: result.metadata, revision: result.revision },
   });
  }
  return result;
 };

 const updateSessionMetadataWith = async (
  sessionID: string,
  decide: Parameters<typeof sessionMetadataStore.updateSessionMetadata>[1],
  { directory: _directory = '' } = {},
 ) => {
  const result = await sessionMetadataStore.updateSessionMetadata(sessionID, decide);
  if (result.changed) {
   broadcastOhPiChamberUiEvent({
    type: 'ohpichamber:session-metadata',
    properties: { sessionId: sessionID, sessionID, metadata: result.metadata, revision: result.revision },
   });
  }
  return result;
 };
 let sessionLifecycleObservation: SessionObservation | null = null;
 const getSessionLifecycleObservation = () => {
  if (sessionLifecycleObservation === null) {
   sessionLifecycleObservation = createSessionObservation({
    hub: getStreamHub(),
    controlService: getControlService(),
    agentScopeStore,
   });
  }
  return sessionLifecycleObservation;
 };
 const sessionWorktreeMoveBridge = createUnregisteredSessionWorktreeMoveBridge();
 const ohPiChamberSessionService = createCanonicalSessionService({
  service: hostAgentRuntime.service,
  worktreeMove: {
   get createWorktree() { return sessionWorktreeMoveBridge.createWorktree ?? undefined; },
   get removeWorktree() { return sessionWorktreeMoveBridge.removeWorktree ?? undefined; },
   get hydrateCheckout() { return sessionWorktreeMoveBridge.hydrateCheckout ?? undefined; },
   get waitForWorktreeReady() { return sessionWorktreeMoveBridge.waitForWorktreeReady ?? undefined; },
   get bootstrapStore() { return sessionWorktreeMoveBridge.bootstrapStore ?? undefined; },
   get stashPush() { return sessionWorktreeMoveBridge.stashPush ?? undefined; },
   get getPathsWithoutChanges() { return sessionWorktreeMoveBridge.getPathsWithoutChanges ?? undefined; },
   get stashApply() { return sessionWorktreeMoveBridge.stashApply ?? undefined; },
   get stashDrop() { return sessionWorktreeMoveBridge.stashDrop ?? undefined; },
   get listStashes() { return sessionWorktreeMoveBridge.listStashes ?? undefined; },
   get getBranches() { return sessionWorktreeMoveBridge.getBranches ?? undefined; },
   get resolvePrimaryWorktreeRoot() { return sessionWorktreeMoveBridge.resolvePrimaryWorktreeRoot ?? undefined; },
   warn: (message, error) => console.warn(message, error instanceof Error ? error.message : String(error)),
  },
  readSettings: readSettingsFromDiskMigrated,
  resolveWorkspaceScope: hostAgentRuntime.resolveWorkspaceScope,
  resolveWorkspaceDirectory: agentScopeRuntime.resolveWorkspaceDirectory,
  resolveHostWorkspaceScope: agentScopeRuntime.resolveWorkspaceScope,
  resolveSessionScope: hostAgentRuntime.resolveSessionScope,
  resolveHostSessionScope: hostAgentRuntime.resolveHostSessionScope,
  resolveHostRelocationScope: hostAgentRuntime.resolveHostRelocationScope,
  resolveWorktreeTopLevel,
  validateWorktreeDirectory: (directory, worktreeRoot) => validateWorktreeDirectory(directory, worktreeRoot),
  resolveProjectDirectory: async (directory) => {
   const resolved = await agentScopeRuntime.resolveWorkspaceDirectory(directory);
   return resolved ? { projectId: resolved.projectId } : null;
  },
  worktreeSetupOf: (setup, directory) => worktreeSetupOf(setup, directory),
  agentScopeStore,
  listWorkspaceScopes,
  registerSessionScope: async (session) => Boolean(await agentScopeRuntime.registerSessionScope(session)),
  resolveAttachments,
  capturePrompt: (scope, request) => getPromptDelivery().capturePrompt(scope, request),
  beforeDispatch: (scope, capture) => getPromptDelivery().beforeDispatch(scope, capture.request),
  onPromptAccepted: async (scope, capture, receipt) => {
   const observation = getSessionLifecycleObservation();
   const result = await getPromptDelivery().onPromptAccepted(scope, capture.request, receipt);
   await observation.observeAcceptedRun(scope.sessionId);
   return result;
  },
  publishSessionEvent: (event) => {
   getSessionLifecycleObservation().publishSessionEvent(event);
  },
  sessionMetadataStore,
  directCommandAdmissionStore: hostSessionState.directCommandAdmissionStore,
  archiveStore,
  persistSessionMetadata: persistSessionMetadataPatch,
  updateSessionMetadata: updateSessionMetadataWith,
  broadcastGlobalUiEvent: broadcastOhPiChamberUiEvent,
  onArchiveDeleted: (scope, ack) => getSessionLifecycleObservation().onArchiveDeleted(scope, ack),
  onSessionsRetired: (sessionIds) => getSessionLifecycleObservation().onSessionsRetired(sessionIds),
 });

 const sessionRuntime = createSessionRuntime({
  broadcastEvent: broadcastGlobalUiEvent,
 });

 return {
  hostSessionState, scheduledChatsScope, agentScopeRuntime, resolveHostTools, hostAgentRuntime,
  worktreeLeaseControl, promptQueueStore, resolveCredential, resolveCredentialHandoff,
  resolveQuotaSelection, listQuotaSelections, resolveTtsSelection, readNativeReports, ttsService,
  resolveAttachments, importLegacyAttachment, listWorkspaceScopes, listQueueScopes,
  readStoredSessionMetadata, persistSessionMetadataPatch, updateSessionMetadataWith,
  sessionWorktreeMoveBridge, ohPiChamberSessionService, sessionRuntime,
 };
}
