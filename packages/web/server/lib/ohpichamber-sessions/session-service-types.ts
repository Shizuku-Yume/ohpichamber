import { z } from 'zod';
import { CapturedSendOptionsSchema, EntityIdSchema } from '@ohpichamber/agent-contract';
import type {
  FollowUpAck,
  PromptRequest,
  Run,
  RuntimeSession,
  SessionDeleteAck,
  SessionMetadata,
  SteerAck,
} from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import type { WorktreeArchiveOwnerKey } from '../ohpichamber-control/error.js';
import type { SettingsDocument } from '../settings/settings-helpers.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import type { WorktreeSetupInput } from '../projects/contracts.js';
import type { RestoreFingerprint } from '../git/service-contracts.js';
import type { ArchiveStore, createArchiveStore } from './archive-store.js';
import type { SessionMetadataMutationResult, createSessionMetadataStore } from './session-metadata-store.js';
import { createSessionWorktreeMover } from './worktree-move.js';
import type {
  WorktreeMoverDependencies,
  WorktreeSetupResult,
} from './worktree-move.js';

export interface HostWorkspaceScope {
  projectId: string;
  hostProjectId?: string;
  projectDirectory?: string;
  workspaceId: string;
  cwd: string;
  agentDirectoryId: string;
  agentDirectory: string;
  name?: string;
  displayPath?: string | null;
  env?: Record<string, string>;
  hostTools?: Record<string, boolean>;
  checkoutRemoved?: boolean;
}

export interface HostSessionScope extends HostWorkspaceScope {
  sessionId: string;
  rootSessionId: string;
  parentSessionId?: string;
}

export interface AgentServiceClient {
  request: (pathname: string, init?: RequestInit) => Promise<globalThis.Response>;
  getState: () => { phase: string };
}


export interface SessionRelocationIntent {
  rootSessionId: string;
  transactionId: string;
  sourceWorkspaceId: string;
  destinationWorkspaceId: string;
}

export interface WorktreeArchiveSessionBinding {
  sessionId: string;
  rootSessionId: string;
  workspaceId: string;
  agentDirectoryId: string;
  originalArchiveRevision: string | null;
  originalArchivedAt: number | null;
  expectedArchiveRevision: string | null;
  targetWorkspaceId: string | null;
  progress: string;
  deleteOperationId: string | null;
}

export interface WorktreeArchiveBinding {
  hostProjectId: string;
  archiveId: string;
  archiveRef: string;
  snapshotCommit: string;
  projectId: string;
  anchorWorkspaceId: string;
  anchorDirectory?: string;
  phase: string;
  revision: number;
  claimId: string | null;
  claimGeneration: string | null;
  targetWorkspaceId: string | null;
  preapplyHead?: string | null;
  preapplyFingerprint?: string | null;
  expectedFingerprint?: string | null;
  applyAttempted?: number;
  branchName?: string;
  branchOid?: string | null;
  deleteBranchRequested?: number;
  deleteCasCompleted?: number;
  restoreCasStarted?: number;
  restoreCasCompleted?: number;
  sessions: WorktreeArchiveSessionBinding[];
}

export interface WorktreeArchiveDeleteOwner {
  key: WorktreeArchiveOwnerKey;
  binding: WorktreeArchiveBinding;
  recoveringRemoval: boolean;
}

export interface ClaimedWorktreeArchiveDeleteOwner extends WorktreeArchiveDeleteOwner {
  claimId: string;
}

export interface WorktreeArchiveRestoreOwner {
  key: WorktreeArchiveOwnerKey;
  claimId: string;
  binding: WorktreeArchiveBinding;
  targetWorkspaceId: string;
  recovering: boolean;
  recoveringRemoval: boolean;
  previousTargetDirectory: string | undefined;
}

export interface WorktreeArchiveRestoreFingerprints {
  preapplyHead: string;
  preapplyFingerprint: RestoreFingerprint;
  expectedFingerprint: RestoreFingerprint;
}

export interface AgentScopeStore {
  getWorkspace: (workspaceId: string) => Promise<HostWorkspaceScope | null>;
  getSession: (sessionId: string) => Promise<HostSessionScope | null>;
  listSessionFamily: (rootSessionId: string) => Promise<HostSessionScope[]>;
  rebindSessionRoot: (sessionId: string, rootSessionId: string) => Promise<HostSessionScope | null>;
  removeSessionFamily: (rootSessionId: string) => Promise<number>;
  getRelocation: (rootSessionId: string) => Promise<SessionRelocationIntent | null>;
  createRelocation: (intent: SessionRelocationIntent, claimId?: string) => Promise<SessionRelocationIntent>;
  rebindSessionFamily: (intent: SessionRelocationIntent, claimId?: string) => Promise<HostSessionScope[]>;
  rollbackSessionFamily: (intent: SessionRelocationIntent, claimId?: string) => Promise<HostSessionScope[]>;
  clearRelocation: (intent: SessionRelocationIntent) => Promise<void>;
  checkWorktreeScope: (directory: string, claimId?: string) => Promise<void>;
  listPriorSessionAdmissions: (workspaceId: string) => Promise<{ id: string; workspaceId: string; rootSessionId: string }[]>;
  reserveSessionAdmission: (
    workspaceId: string,
    operation: 'create' | 'fork' | 'reopen' | 'discovery',
    rootSessionId: string,
  ) => Promise<string>;
  releaseSessionAdmission: (admissionId: string) => Promise<void>;
  markSessionAdmissionUncertain: (admissionId: string, answered?: boolean) => void;
  reserveSessionDelete: (sessionId: string) => Promise<string>;
  releaseSessionDelete: (rootSessionId: string) => void;
  createWorktreeArchive: (input: {
    hostProjectId: string;
    archiveId: string;
    archiveRef: string;
    snapshotCommit: string;
    anchorWorkspaceId: string;
    claimId: string;
    claimGeneration: string;
    branchName: string;
    branchOid: string | null;
  }) => Promise<WorktreeArchiveBinding | null>;
  getWorktreeArchive: (key: WorktreeArchiveOwnerKey) => Promise<WorktreeArchiveBinding | null>;
  claimWorktreeArchive: (
    key: WorktreeArchiveOwnerKey,
    input: { claimId: string; claimGeneration: string; revision: number; phase: 'restoring' | 'deleting' },
  ) => Promise<WorktreeArchiveBinding | null>;
  pinWorktreeRestore: (
    key: WorktreeArchiveOwnerKey,
    input: {
      claimId: string;
      revision: number;
      targetWorkspaceId: string;
      preapplyHead: string;
      preapplyFingerprint: RestoreFingerprint;
      expectedFingerprint: RestoreFingerprint;
      recovery?: boolean;
    },
  ) => Promise<WorktreeArchiveBinding | null>;
  markWorktreeRestoreAttempted: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    revision: number,
  ) => Promise<WorktreeArchiveBinding | null>;
  releaseWorktreeArchiveClaim: (key: WorktreeArchiveOwnerKey, claimId: string) => Promise<WorktreeArchiveBinding | null>;
  markWorktreeRestoreMove: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    rootSessionId: string,
  ) => Promise<WorktreeArchiveBinding | null>;
  completeWorktreeRestoreFamily: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    rootSessionId: string,
  ) => Promise<WorktreeArchiveBinding | null>;
  reserveWorktreeArchiveDeleteFamily: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    rootSessionId: string,
  ) => Promise<{ action: 'delete' | 'done' | 'skip'; binding: WorktreeArchiveBinding | null; operationId?: string | null }>;
  completeWorktreeArchiveDeleteFamily: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    rootSessionId: string,
    deletedIds: string[],
  ) => Promise<WorktreeArchiveBinding | null>;
  recheckWorktreeArchive: (key: WorktreeArchiveOwnerKey, claimId: string) => Promise<WorktreeArchiveBinding>;
  setWorktreeArchivePhase: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    revision: number,
    phase: string,
  ) => Promise<WorktreeArchiveBinding | null>;
  archiveWorktreeSessions: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    archivedAt: number,
  ) => Promise<WorktreeArchiveBinding | null>;
  rollbackWorktreeSessions: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    partial: boolean,
  ) => Promise<WorktreeArchiveBinding | null>;
  finishWorktreeArchive: (key: WorktreeArchiveOwnerKey, claimId: string) => Promise<WorktreeArchiveBinding | null>;
  markWorktreeArchiveDeleteFinalizing: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    revision: number,
    deleteBranch: boolean,
  ) => Promise<WorktreeArchiveBinding | null>;
  markWorktreeArchiveDeleteCasCompleted: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    revision: number,
  ) => Promise<WorktreeArchiveBinding | null>;
  markWorktreeArchiveRestoreCasStarted: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    revision: number,
  ) => Promise<WorktreeArchiveBinding | null>;
  markWorktreeArchiveRestoreCasCompleted: (
    key: WorktreeArchiveOwnerKey,
    claimId: string,
    revision: number,
  ) => Promise<WorktreeArchiveBinding | null>;
  discardWorktreeArchive: (key: WorktreeArchiveOwnerKey) => Promise<void>;
}

export type DirectCommandAcknowledgment = { run: Run } | SteerAck | FollowUpAck;

export type DirectCommandClaim =
  | { state: 'claimed'; claimId: string }
  | { state: 'accepted'; acknowledgment: DirectCommandAcknowledgment };

export interface DirectCommandAdmissionStore {
  claim: (
    scope: HostSessionScope,
    commandId: string,
    operation: 'send' | 'steer' | 'followUp',
    request: PromptRequest,
  ) => Promise<DirectCommandClaim>;
  accept: (
    scope: HostSessionScope,
    commandId: string,
    claimId: string,
    acknowledgment: DirectCommandAcknowledgment,
  ) => Promise<DirectCommandAcknowledgment>;
  release: (scope: HostSessionScope, commandId: string) => Promise<void>;
}

export interface ResolvedPromptAttachment {
  attachmentId: string;
  path: string;
}

export interface DeliveryIdentity {
  deliveryRunId: string;
  runId?: string;
  commandId?: string;
}

export interface PromptDeliveryCapture extends DeliveryIdentity {
  request: PromptRequest;
}

export type PromptAcceptanceReceipt =
  | { runId: string; deliveryRunId: string; run: Run }
  | { runId: string; deliveryRunId: string; ack: SteerAck }
  | { deliveryRunId: string; followUpId: string; ack: FollowUpAck };

export interface PromptAcceptanceCapture extends PromptDeliveryCapture {
  attachments: ResolvedPromptAttachment[];
  receipt: PromptAcceptanceReceipt;
}

export interface SessionUiEvent {
  type: string;
  properties: JsonObject;
}

export interface SessionMetadataBroadcastDependencies {
  directory?: string;
}

export type SessionArchiveResult = Awaited<ReturnType<ArchiveStore['archive']>>;
export type SessionUnarchiveResult = Awaited<ReturnType<ArchiveStore['unarchive']>>;

export type SessionArchiveStorePort = Pick<
  ReturnType<typeof createArchiveStore>,
  'getState' | 'getStates' | 'archive' | 'unarchive'
> & Partial<Pick<ReturnType<typeof createArchiveStore>, 'listAll'>>;
export type SessionMetadataStorePort = Pick<
  ReturnType<typeof createSessionMetadataStore>,
  'getState' | 'getStates' | 'setSessionMetadata' | 'updateSessionMetadata'
>;

export interface OhPiChamberSessionServiceDependencies {
  service: AgentServiceClient;
  agentScopeStore?: AgentScopeStore;
  resolveWorkspaceScope: (workspaceId: string, archiveClaimId?: string) => Promise<HostWorkspaceScope | null>;
  resolveWorkspaceDirectory?: (
    directory: string,
  ) => Promise<{ projectId: string; workspaceId: string; hostProjectId?: string; projectDirectory?: string } | null>;
  resolveHostWorkspaceScope?: (workspaceId: string) => Promise<HostWorkspaceScope | null>;
  resolveSessionScope: (sessionId: string) => Promise<HostSessionScope | null>;
  resolveHostSessionScope: (sessionId: string) => Promise<HostSessionScope | null>;
  resolveHostRelocationScope?: (sessionId: string) => Promise<HostSessionScope | null>;
  listWorkspaceScopes?: () => Promise<{ items: { workspaceId: string }[]; errors: Record<string, string> }>;
  registerSessionScope: (session: RuntimeSession) => Promise<boolean>;
  resolveAttachments: (scope: HostSessionScope, attachments: PromptRequest['input']['attachments']) => Promise<ResolvedPromptAttachment[]>;
  capturePrompt: (scope: HostSessionScope, request: PromptRequest) => Promise<PromptRequest>;
  beforeDispatch: (scope: HostSessionScope, capture: PromptDeliveryCapture) => Promise<JsonValue | object | void>;
  onPromptAccepted: (
    scope: HostSessionScope,
    capture: PromptAcceptanceCapture,
    receipt: PromptAcceptanceReceipt,
  ) => Promise<JsonValue | object | void>;
  directCommandAdmissionStore: DirectCommandAdmissionStore;
  publishSessionEvent?: (event: SessionUiEvent) => void;
  archiveStore: SessionArchiveStorePort;
  sessionMetadataStore: SessionMetadataStorePort;
  persistSessionMetadata?: (
    sessionId: string,
    patch: JsonObject,
    options?: SessionMetadataBroadcastDependencies,
  ) => Promise<SessionMetadataMutationResult>;
  updateSessionMetadata?: (
    sessionId: string,
    decide: (current: JsonObject, revision: string) => JsonObject | null,
    options?: SessionMetadataBroadcastDependencies,
  ) => Promise<SessionMetadataMutationResult>;
  broadcastGlobalUiEvent?: (event: SessionUiEvent) => void;
  onArchiveDeleted?: (scope: HostSessionScope, ack: SessionDeleteAck) => Promise<void> | void;
  onSessionsRetired?: (sessionIds: readonly string[]) => void;
  onSessionArchiveChanged?: (change: { archived: Array<{ id: string; archivedAt: number | null; directory: string | null }> }) => void;
  onSessionDeleted?: (deleted: { sessionIds: readonly string[]; directory: string | null }) => void;
  resolveHostTools?: () => Promise<Record<string, boolean> | undefined>;
  readSettings?: () => Promise<SettingsDocument | null>;
  worktreeMove?: { [Key in keyof Omit<WorktreeMoverDependencies, 'resolveStartDirectory' | 'moveSession' | 'resolveWorktreeSetup'>]?: WorktreeMoverDependencies[Key] | undefined };
  createSessionWorktreeMover?: typeof createSessionWorktreeMover;
  resolveWorktreeTopLevel?: (directory: string) => Promise<{ prefix?: string | undefined }>;
  validateWorktreeDirectory?: (
    directory: string,
    worktreeRoot: string,
  ) => Promise<{ valid: boolean; insideWorktreeRoot: boolean }>;
  readWorktreeSetup?: (projectId: string) => Promise<WorktreeSetupInput | null>;
  resolveProjectDirectory?: (directory: string) => Promise<{ projectId: string; projectDirectory?: string } | null>;
  worktreeSetupOf?: (setup: WorktreeSetupInput, directory: string) => WorktreeSetupResult;
}


export interface SessionBootstrapPayload {
  rootSessionId: string;
  projectId: string;
  workspaceId: string;
  cwd: string;
  agentDirectory: string;
  agentDirectoryId: string;
  displayPath: string;
  options: ReturnType<typeof CapturedSendOptionsSchema.parse>;
  deferred: boolean;
  hostTools?: Record<string, boolean>;
  parentSessionId?: string;
  env?: Record<string, string>;
}

export interface DestinationRelocationScope {
  rootSessionId: string;
  projectId: string;
  workspaceId: string;
  cwd: string;
  agentDirectory: string;
  agentDirectoryId: string;
  displayPath: string;
  env?: Record<string, string>;
}

export interface DispatchRequestBody {
  type?: 'prompt';
  runId?: string;
  request: PromptRequest;
  attachments: ResolvedPromptAttachment[];
  correlationId?: string;
}

export interface MoveToWorktreeOptions {
  contextSessionId?: string | null | undefined;
}

export interface ArchivedWorktreeSessionsQuery {
  projectDirectory: string;
  archiveId: string;
}

export interface ArchivedWorktreeSessionSummary {
  sessionId: string;
  rootSessionId: string;
  workspaceId: string;
  metadata: SessionMetadata | null;
  archivedAt: number | null;
  progress: string;
}

export const MoveToWorktreeEnvelopeSchema = z.object({
  worktree: z.object({
    name: z.unknown().optional(),
    existingBranch: z.unknown().optional(),
    branchName: z.unknown().optional(),
    startRef: z.unknown().optional(),
  }).optional(),
  carry: z.unknown().optional(),
});

export const RecoverySchema = z.strictObject({
  mode: z.literal('new_checkout'),
  revision: z.number().int().positive(),
});

export const ArchiveDeleteAckSchema = z.strictObject({
  operationId: EntityIdSchema,
  sessionId: EntityIdSchema,
  deletedSessionIds: z.array(EntityIdSchema),
});

export const parseCommand = <T>(schema: z.ZodType<T>, payload: JsonValue | undefined): T => {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new OhPiChamberControlError('Session command is invalid', 400);
  return parsed.data;
};

export const MAX_ARCHIVE_BATCH = 500;

export const BatchIdsInputSchema = z.object({
  ids: z.array(z.unknown()),
  archivedAt: z.unknown().optional(),
});

export type IdBatchParseResult =
  | { ok: true; ids: string[] }
  | { ok: false; error: string };

export type ArchiveParseResult =
  | { ok: true; ids: string[]; archivedAt: number }
  | { ok: false; error: string };

export const parseIdBatch = (payload: JsonValue | undefined): IdBatchParseResult => {
  const container = BatchIdsInputSchema.safeParse(payload);
  if (!container.success || container.data.ids.length === 0) {
    return { ok: false, error: 'ids must be a non-empty array of session ids' };
  }
  const rawIds = container.data.ids;
  if (rawIds.length > MAX_ARCHIVE_BATCH) {
    return { ok: false, error: `ids must contain at most ${MAX_ARCHIVE_BATCH} session ids` };
  }

  const ids: string[] = [];
  for (const value of rawIds) {
    const parsed = EntityIdSchema.safeParse(value);
    if (!parsed.success) return { ok: false, error: 'ids must contain valid session ids' };
    ids.push(parsed.data);
  }
  return { ok: true, ids };
};

export const parseArchiveRequest = (payload: JsonValue | undefined): ArchiveParseResult => {
  const parsed = parseIdBatch(payload);
  if (!parsed.ok) return parsed;

  const container = BatchIdsInputSchema.safeParse(payload);
  const rawArchivedAt = container.success ? container.data.archivedAt : undefined;
  if (rawArchivedAt === undefined) {
    return { ok: true, ids: parsed.ids, archivedAt: Date.now() };
  }
  const archivedAtParsed = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).safeParse(rawArchivedAt);
  if (!archivedAtParsed.success) {
    return { ok: false, error: 'archivedAt must be a positive integer timestamp' };
  }

  return { ok: true, ids: parsed.ids, archivedAt: archivedAtParsed.data };
};

export const assertWritableScope = (scope: HostWorkspaceScope): void => {
  if (scope.workspaceId.startsWith('archive_')) {
    throw new OhPiChamberControlError('Deleted-space sessions are permanently read-only', 409, {
      code: 'SESSION_READ_ONLY',
      retryable: false,
    });
  }
};
