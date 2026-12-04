import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  SessionCreateAckSchema,
  SessionCreateRequestSchema,
  RuntimeSessionSchema,
  SessionSchema,
  CapturedSendOptionsSchema,
  SessionTitleRequestSchema,
  EntityIdSchema,
  ProblemCodeSchema,
} from '@ohpichamber/agent-contract';
import type {
  RuntimeSession,
  Session,
  SessionCreateAck,
  SessionCreateRequest,
} from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import { resolveHostToolsFromSettings } from '../ohpichamber-control/host-tools.js';
import { asNonEmptyString } from '../shared/guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import type { SessionMetadataMutationResult } from './session-metadata-store.js';
import { normalizeRetiredAutoSendOptions } from '../host/auto-sentinel.js';
import { assertWritableScope, parseCommand } from './session-service-types.js';
import type {
  AgentScopeStore,
  HostSessionScope,
  HostWorkspaceScope,
  OhPiChamberSessionServiceDependencies,
  SessionArchiveStorePort,
  SessionMetadataStorePort,
  SessionBootstrapPayload,
  DirectCommandAdmissionStore,
  SessionUiEvent,
} from './session-service-types.js';
import { createSessionListing } from './session-listing.js';
import { createSessionPromptDelivery } from './session-prompt-delivery.js';
import { createSessionMetadataSurface } from './session-metadata-surface.js';
import { createSessionOperations } from './session-operations.js';
import { createSessionQueries } from './session-queries.js';

const SessionForkAckSchema = z.strictObject({
  sessionId: z.string().min(1),
  rootSessionId: z.string().min(1),
  sessionFile: z.string().min(1),
  sourceSessionId: z.string().min(1),
  entryId: z.string().min(1).nullable(),
  mode: z.enum(['selected', 'full']),
});

const SessionForkRequestSchema = z.strictObject({
  messageId: EntityIdSchema.optional(),
  mode: z.enum(['selected', 'full']),
}).refine(
  (input) => (input.mode === 'selected' ? input.messageId !== undefined : input.messageId === undefined),
  { message: 'Selected forks require a public message ID; full forks do not accept one' },
);

const SessionReopenScopeSchema = z.strictObject({
  rootSessionId: z.string().min(1),
  projectId: z.string().min(1),
  workspaceId: z.string().min(1),
  cwd: z.string().min(1),
  agentDirectory: z.string().min(1),
  agentDirectoryId: z.string().min(1),
  displayPath: z.string().min(1),
  env: z.record(z.string(), z.string()).optional(),
  hostTools: z.record(z.string(), z.boolean()).optional(),
});

const NativeSessionListSchema = z.strictObject({
  items: z.array(RuntimeSessionSchema),
  errors: z.array(z.strictObject({ sessionId: z.string().min(1), code: ProblemCodeSchema })),
});

const WorkspaceDisplaySchema = z.looseObject({
  displayPath: z.string().nullable().optional(),
  env: z.record(z.string(), z.string()).optional(),
});

const PreparePayloadSchema = z.object({
  projectId: z.string().min(1),
  workspaceId: z.string().min(1),
});

const DiscardPreparedPayloadSchema = z.object({
  workspaceId: z.string().min(1).optional(),
});

const ResolveDirectoryPayloadSchema = z.object({
  workspaceId: z.string().min(1),
});

const NativeEntryResponseSchema = z.object({
  entryId: z.string().optional(),
});


export interface SpeculativeSessionEntry {
  promise: Promise<RuntimeSession>;
  timer: ReturnType<typeof setTimeout>;
  sessionId: string | null;
}

interface SpeculativeEntryRef {
  current?: SpeculativeSessionEntry;
}

export interface SessionServiceCoreDependencies {
  resolveWorkspaceScope: OhPiChamberSessionServiceDependencies['resolveWorkspaceScope'];
  resolveSessionScope: OhPiChamberSessionServiceDependencies['resolveSessionScope'];
  resolveHostSessionScope: OhPiChamberSessionServiceDependencies['resolveHostSessionScope'];
  listWorkspaceScopes: OhPiChamberSessionServiceDependencies['listWorkspaceScopes'];
  registerSessionScope: OhPiChamberSessionServiceDependencies['registerSessionScope'];
  resolveAttachments: OhPiChamberSessionServiceDependencies['resolveAttachments'];
  capturePrompt: OhPiChamberSessionServiceDependencies['capturePrompt'];
  beforeDispatch: OhPiChamberSessionServiceDependencies['beforeDispatch'];
  onPromptAccepted: OhPiChamberSessionServiceDependencies['onPromptAccepted'];
  directCommandAdmissionStore: DirectCommandAdmissionStore;
  publishSessionEvent: OhPiChamberSessionServiceDependencies['publishSessionEvent'];
  archiveStore: SessionArchiveStorePort;
  sessionMetadataStore: SessionMetadataStorePort;
  persistSessionMetadata: OhPiChamberSessionServiceDependencies['persistSessionMetadata'];
  updateSessionMetadata: OhPiChamberSessionServiceDependencies['updateSessionMetadata'];
  broadcastGlobalUiEvent: OhPiChamberSessionServiceDependencies['broadcastGlobalUiEvent'];
  onArchiveDeleted: OhPiChamberSessionServiceDependencies['onArchiveDeleted'];
  onSessionsRetired: OhPiChamberSessionServiceDependencies['onSessionsRetired'];
  onSessionArchiveChanged: OhPiChamberSessionServiceDependencies['onSessionArchiveChanged'];
  onSessionDeleted: OhPiChamberSessionServiceDependencies['onSessionDeleted'];
  agentScopeStore: AgentScopeStore | undefined;
  resolveHostRelocationScope: OhPiChamberSessionServiceDependencies['resolveHostRelocationScope'];
  resolveHostTools: OhPiChamberSessionServiceDependencies['resolveHostTools'];
  readSettings: OhPiChamberSessionServiceDependencies['readSettings'];
  request: (pathname: string, init?: RequestInit) => Promise<JsonValue | null>;
  recoverRelocation: (rootSessionId: string) => Promise<void>;
  relocationControls: Set<string>;
  liveRootSessions: Set<string>;
}

export const createSessionServiceCore = (dependencies: SessionServiceCoreDependencies) => {
  const {
    resolveWorkspaceScope,
    resolveSessionScope,
    resolveHostSessionScope,
    listWorkspaceScopes,
    registerSessionScope,
    resolveAttachments,
    capturePrompt,
    beforeDispatch,
    onPromptAccepted,
    directCommandAdmissionStore,
    publishSessionEvent,
    archiveStore,
    sessionMetadataStore,
    persistSessionMetadata,
    updateSessionMetadata,
    broadcastGlobalUiEvent,
    onArchiveDeleted,
    onSessionsRetired,
    onSessionArchiveChanged,
    onSessionDeleted,
    agentScopeStore,
    resolveHostRelocationScope,
    request,
    recoverRelocation,
    relocationControls,
    liveRootSessions,
  } = dependencies;

  const rememberLive = (rootSessionId: string): void => { liveRootSessions.add(rootSessionId); };
  const forgetLive = (rootSessionId: string): void => { liveRootSessions.delete(rootSessionId); };
  const subagentSessions = new Map<string, string>();

  const resolveHostTools = dependencies.resolveHostTools
    ? dependencies.resolveHostTools
    : async (): Promise<Record<string, boolean> | undefined> => {
      const settings = dependencies.readSettings
        ? await dependencies.readSettings().catch(() => null)
        : null;
      if (!settings) return undefined;
      return { ...resolveHostToolsFromSettings(settings) };
    };

  const scopeFor = async (sessionId: string, adopt = true): Promise<HostSessionScope> => {
    const owner = resolveHostRelocationScope ? await resolveHostRelocationScope(sessionId) : null;
    if (owner && agentScopeStore && await agentScopeStore.getRelocation(owner.rootSessionId)) {
      if (relocationControls.has(owner.rootSessionId)) {
        throw new OhPiChamberControlError('Session relocation is in progress', 409, { code: 'COMMAND_IN_FLIGHT' });
      }
      relocationControls.add(owner.rootSessionId);
      try {
        await recoverRelocation(owner.rootSessionId);
      } finally {
        relocationControls.delete(owner.rootSessionId);
      }
    }
    const resolved = await resolveSessionScope(sessionId);
    if (!resolved || resolved.sessionId !== sessionId) {
      throw new OhPiChamberControlError('Session scope was not found', 404);
    }
    if (adopt) adoptPrepared(resolved);
    const parentId = subagentSessions.get(sessionId);
    const scope: HostSessionScope = parentId !== undefined && resolved.parentSessionId === undefined
      ? { ...resolved, parentSessionId: parentId }
      : resolved;
    return scope;
  };

  const hostScopeFor = async (sessionId: string): Promise<HostSessionScope> => {
    const scope = await resolveHostSessionScope(sessionId);
    if (!scope || scope.sessionId !== sessionId) {
      throw new OhPiChamberControlError('Session scope was not found', 404);
    }
    adoptPrepared(scope);
    return scope;
  };

  const emit = (event: SessionUiEvent): void => {
    try { publishSessionEvent?.(event); } catch { void 0; }
    try { broadcastGlobalUiEvent?.(event); } catch { void 0; }
  };

  const metadata = {
    getState: (id: string) => sessionMetadataStore.getState(id),
    set: async (id: string, patch: JsonObject, directory = ''): Promise<SessionMetadataMutationResult> => {
      if (persistSessionMetadata) return persistSessionMetadata(id, patch, { directory });
      const result = await sessionMetadataStore.setSessionMetadata(id, patch);
      if (result.changed) {
        try {
          broadcastGlobalUiEvent?.({
            type: 'ohpichamber:session-metadata',
            properties: { sessionId: id, sessionID: id, metadata: result.metadata, revision: result.revision },
          });
        } catch { void 0; }
      }
      return result;
    },
    update: async (
      id: string,
      decide: (current: JsonObject, revision: string) => JsonObject | null,
      directory = '',
    ): Promise<SessionMetadataMutationResult> => {
      if (updateSessionMetadata) return updateSessionMetadata(id, decide, { directory });
      const result = await sessionMetadataStore.updateSessionMetadata(id, decide);
      if (result.changed) {
        try {
          broadcastGlobalUiEvent?.({
            type: 'ohpichamber:session-metadata',
            properties: { sessionId: id, sessionID: id, metadata: result.metadata, revision: result.revision },
          });
        } catch { void 0; }
      }
      return result;
    },
  };

  const admissionRecoveries = new Map<string, Promise<void>>();
  const recoverPriorSessionAdmissions = (scope: HostWorkspaceScope): Promise<void> => {
    const running = admissionRecoveries.get(scope.workspaceId);
    if (running) return running;
    const recovery = (async () => {
      if (!agentScopeStore) return;
      for (const admission of await agentScopeStore.listPriorSessionAdmissions(scope.workspaceId)) {
        const owner = await resolveWorkspaceScope(admission.workspaceId);
        if (!owner) continue;
        const listed = NativeSessionListSchema.safeParse(
          await request(`/api/agent/v1/sessions?workspaceId=${encodeURIComponent(owner.workspaceId)}`).catch(() => null),
        );
        if (!listed.success || listed.data.errors.length) continue;
        const roots = listed.data.items.filter((session) => session.rootSessionId === admission.rootSessionId);
        if (roots.some((session) => session.projectId !== owner.projectId || session.workspaceId !== owner.workspaceId)) continue;
        if (!(await Promise.all(roots.map(registerSessionScope))).every(Boolean)) continue;
        await agentScopeStore.releaseSessionAdmission(admission.id);
      }
    })().catch(() => { }).finally(() => { admissionRecoveries.delete(scope.workspaceId); });
    admissionRecoveries.set(scope.workspaceId, recovery);
    return recovery;
  };

  const withSessionAdmission = async <T>(
    scope: HostWorkspaceScope,
    operation: 'create' | 'fork' | 'reopen' | 'discovery',
    rootSessionId: string,
    work: (settled: () => void) => Promise<T>,
    readOnly = false,
  ): Promise<T> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host session admission authority is unavailable', 503);
    if (scope.checkoutRemoved && !readOnly) {
      throw new OhPiChamberControlError("This chat's worktree was deleted, so it is read-only", 409, { code: 'SESSION_READ_ONLY' });
    }
    await recoverPriorSessionAdmissions(scope);
    const admission = await agentScopeStore.reserveSessionAdmission(scope.workspaceId, operation, rootSessionId);
    let complete = false;
    let answered = false;
    try {
      const result = await work(() => { complete = true; });
      complete = true;
      return result;
    } catch (error) {
      answered = error instanceof OhPiChamberControlError && error.refusalVerified === true;
      const status = error instanceof OhPiChamberControlError ? Number(error.statusCode) : NaN;
      if ((Number.isFinite(status) && status >= 400 && status < 500) || (answered && operation === 'reopen')) {
        complete = true;
      }
      if (!complete && !readOnly) {
        throw new OhPiChamberControlError(
          'Native session admission outcome is uncertain; the worktree archive remains blocked until the admission is reconciled',
          409,
          { code: 'COMMAND_IN_FLIGHT', retryable: false, cause: error },
        );
      }
      throw error;
    } finally {
      if (complete || readOnly) await agentScopeStore.releaseSessionAdmission(admission);
      else agentScopeStore.markSessionAdmissionUncertain(admission, answered);
    }
  };

  const speculativeSessions = new Map<string, SpeculativeSessionEntry>();
  const discardingPrepared = new Set<string>();

  const takePrepared = (workspaceId: string, entry: SpeculativeSessionEntry): boolean => {
    if (speculativeSessions.get(workspaceId) !== entry) return false;
    speculativeSessions.delete(workspaceId);
    clearTimeout(entry.timer);
    return true;
  };

  const adoptPrepared = (scope: HostSessionScope): void => {
    if (discardingPrepared.has(scope.rootSessionId)) {
      throw new OhPiChamberControlError('Prepared session cleanup is in progress', 409, {
        code: 'COMMAND_IN_FLIGHT',
        retryable: true,
      });
    }
    const entry = speculativeSessions.get(scope.workspaceId);
    if (entry?.sessionId === scope.rootSessionId) takePrepared(scope.workspaceId, entry);
  };

  const discardPrepared = async (
    payload: JsonValue | undefined = {},
    expected?: SpeculativeSessionEntry,
  ): Promise<{ ok: boolean }> => {
    const parsed = DiscardPreparedPayloadSchema.safeParse(payload ?? {});
    const workspaceId = parsed.success ? parsed.data.workspaceId : undefined;
    if (!workspaceId) return { ok: false };
    const existing = speculativeSessions.get(workspaceId);
    const target = expected === undefined ? existing : expected;
    if (!existing || existing !== target) return { ok: true };
    try {
      const session = await existing.promise;
      if (!takePrepared(workspaceId, existing)) return { ok: true };
      discardingPrepared.add(session.sessionId);
      try {
        await remove(session.sessionId, false);
      } finally {
        discardingPrepared.delete(session.sessionId);
      }
    } catch { void 0; }
    return { ok: true };
  };

  const prepare = async (payload: JsonValue | undefined = {}): Promise<{ ok: true; sessionId: string }> => {
    const parsed = PreparePayloadSchema.safeParse(payload ?? {});
    if (!parsed.success) throw new OhPiChamberControlError('Project and workspace identity required', 400);
    const { projectId, workspaceId } = parsed.data;
    const existing = speculativeSessions.get(workspaceId);
    if (existing) {
      const session = await existing.promise;
      return { ok: true, sessionId: session.sessionId };
    }
    const entryRef: SpeculativeEntryRef = {};
    const timer = setTimeout(() => { void discardPrepared({ workspaceId }, entryRef.current); }, 5 * 60 * 1000);
    timer.unref?.();
    const preparePromise = (async (): Promise<RuntimeSession> => {
      const workspace = await resolveWorkspaceScope(workspaceId);
      if (!workspace || workspace.projectId !== projectId) {
        throw new OhPiChamberControlError('Workspace does not belong to project', 404);
      }
      assertWritableScope(workspace);
      const rootSessionId = randomUUID();
      if (entryRef.current) entryRef.current.sessionId = rootSessionId;
      const workspaceDisplay = WorkspaceDisplaySchema.parse(workspace);
      const displayPath = workspaceDisplay.displayPath
        && !workspaceDisplay.displayPath.startsWith('/')
        && !workspaceDisplay.displayPath.startsWith('\\')
        && !/^[A-Za-z]:/.test(workspaceDisplay.displayPath)
        ? workspaceDisplay.displayPath
        : 'workspace';
      const hostTools = await resolveHostTools();
      const defaultOptions = CapturedSendOptionsSchema.parse({
        providerId: null,
        modelId: null,
        agentId: null,
        variant: null,
        reasoningEffort: null,
      });
      const sessionBootstrap: SessionBootstrapPayload = {
        rootSessionId,
        projectId,
        workspaceId,
        cwd: workspace.cwd,
        agentDirectory: workspace.agentDirectory,
        agentDirectoryId: workspace.agentDirectoryId,
        displayPath,
        options: defaultOptions,
        deferred: false,
      };
      if (hostTools) sessionBootstrap.hostTools = hostTools;
      if (workspaceDisplay.env) sessionBootstrap.env = workspaceDisplay.env;
      return await withSessionAdmission(workspace, 'create', rootSessionId, async (settled) => {
        const body = await request('/internal/sessions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(sessionBootstrap),
        });
        const runtime = RuntimeSessionSchema.parse(body);
        if (runtime.projectId !== projectId || runtime.workspaceId !== workspaceId || runtime.rootSessionId !== rootSessionId) {
          throw new OhPiChamberControlError('Agent service returned an out-of-scope session', 502);
        }
        if (!await registerSessionScope(runtime)) {
          throw new OhPiChamberControlError('Session scope registration failed', 500);
        }
        settled();
        rememberLive(runtime.sessionId);
        return runtime;
      });
    })();
    const entry: SpeculativeSessionEntry = { promise: preparePromise, timer, sessionId: null };
    entryRef.current = entry;
    speculativeSessions.set(workspaceId, entry);
    try {
      const session = await preparePromise;
      return { ok: true, sessionId: session.sessionId };
    } catch (err) {
      if (speculativeSessions.get(workspaceId)?.promise === preparePromise) {
        speculativeSessions.delete(workspaceId);
        clearTimeout(timer);
      }
      throw err;
    }
  };

  const create = async (payload: JsonValue | SessionCreateRequest | undefined = {}): Promise<SessionCreateAck> => {
    const parsed = SessionCreateRequestSchema.safeParse(payload);
    if (!parsed.success) throw new OhPiChamberControlError('Session create request is invalid', 400);
    const { projectId, workspaceId, metadata: requestedMetadata, parentSessionId } = parsed.data;
    const options = normalizeRetiredAutoSendOptions(CapturedSendOptionsSchema.parse(parsed.data.options));
    const workspace = await resolveWorkspaceScope(workspaceId);
    if (!workspace || workspace.projectId !== projectId) {
      throw new OhPiChamberControlError('Workspace does not belong to project', 404);
    }
    assertWritableScope(workspace);
    if (parentSessionId !== undefined) {
      const parentScope = await resolveSessionScope(parentSessionId);
      if (!parentScope) throw new OhPiChamberControlError('Parent session was not found', 404);
      if (parentScope.workspaceId !== workspaceId || parentScope.projectId !== projectId) {
        throw new OhPiChamberControlError('Parent session is outside the authorized workspace and project', 403);
      }
      assertWritableScope(parentScope);
    }
    const speculative = parentSessionId === undefined ? speculativeSessions.get(workspaceId) : undefined;
    let session: RuntimeSession | null = null;
    if (speculative) {
      takePrepared(workspaceId, speculative);
      try {
        session = await speculative.promise;
      } catch {
        session = null;
      }
    }
    if (session) {
      rememberLive(session.sessionId);
      if (parsed.data.title) {
        const renamed = RuntimeSessionSchema.parse(await request(`/api/agent/v1/sessions/${encodeURIComponent(session.sessionId)}/title`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(SessionTitleRequestSchema.parse({ workspaceId, title: parsed.data.title })),
        }));
        if (renamed.sessionId !== session.sessionId || renamed.workspaceId !== workspaceId) {
          throw new OhPiChamberControlError('Session title response was out of scope', 502);
        }
        Object.assign(session, renamed);
      }
    } else {
      const rootSessionId = randomUUID();
      const workspaceDisplay = WorkspaceDisplaySchema.parse(workspace);
      const displayPath = workspaceDisplay.displayPath
        && !workspaceDisplay.displayPath.startsWith('/')
        && !workspaceDisplay.displayPath.startsWith('\\')
        && !/^[A-Za-z]:/.test(workspaceDisplay.displayPath)
        ? workspaceDisplay.displayPath
        : 'workspace';
      const hostTools = await resolveHostTools();
      const sessionBootstrap: SessionBootstrapPayload = {
        rootSessionId,
        projectId,
        workspaceId,
        cwd: workspace.cwd,
        agentDirectory: workspace.agentDirectory,
        agentDirectoryId: workspace.agentDirectoryId,
        displayPath,
        options,
        deferred: true,
      };
      if (hostTools) sessionBootstrap.hostTools = hostTools;
      if (parentSessionId !== undefined) sessionBootstrap.parentSessionId = parentSessionId;
      if (workspaceDisplay.env) sessionBootstrap.env = workspaceDisplay.env;
      session = await withSessionAdmission(workspace, 'create', rootSessionId, async (settled) => {
        const body = await request('/internal/sessions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(sessionBootstrap),
        });
        const runtime = RuntimeSessionSchema.parse(body);
        if (runtime.projectId !== projectId || runtime.workspaceId !== workspaceId || runtime.rootSessionId !== rootSessionId) {
          throw new OhPiChamberControlError('Agent service returned an out-of-scope session', 502);
        }
        if (parentSessionId !== undefined && runtime.parentSessionId !== parentSessionId) {
          throw new OhPiChamberControlError('Agent service returned an out-of-scope parent linkage', 502);
        }
        if (!await registerSessionScope(runtime)) {
          throw new OhPiChamberControlError('Session scope registration failed', 500);
        }
        if (parentSessionId !== undefined) subagentSessions.set(runtime.sessionId, parentSessionId);
        if (parsed.data.title) {
          const renamed = RuntimeSessionSchema.parse(await request(`/api/agent/v1/sessions/${encodeURIComponent(runtime.sessionId)}/title`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(SessionTitleRequestSchema.parse({ workspaceId, title: parsed.data.title })),
          }));
          if (renamed.sessionId !== runtime.sessionId || renamed.workspaceId !== workspaceId) {
            throw new OhPiChamberControlError('Session title response was out of scope', 502);
          }
          Object.assign(runtime, renamed);
        }
        settled();
        rememberLive(runtime.sessionId);
        return runtime;
      });
    }
    if (requestedMetadata) await metadata.set(session.sessionId, requestedMetadata, workspace.cwd);
    const stored = await sessionMetadataStore.getState(session.sessionId);
    const result = SessionCreateAckSchema.parse({
      session: SessionSchema.parse({
        ...session,
        metadata: stored?.metadata ?? null,
        metadataRevision: stored?.revision ?? '0',
        archiveRevision: '0',
      }),
    });
    emit({
      type: 'ohpichamber:session-created',
      properties: { sessionId: session.sessionId, projectId, workspaceId, directory: workspace.cwd },
    });
    return result;
  };

  const fork = async (sessionId: string, payload: JsonValue | { messageId?: string; mode?: 'selected' | 'full' } | undefined = {}): Promise<SessionCreateAck> => {
    const source = await scopeFor(sessionId);
    assertWritableScope(source);
    const input = parseCommand(SessionForkRequestSchema, payload);
    const child = await withSessionAdmission(source, 'fork', source.rootSessionId, async (settled) => {
      await reopenNative(source);
      let entryId: string | null = null;
      if (input.mode === 'selected') {
        const messageId = input.messageId;
        if (messageId === undefined) {
          settled();
          throw new OhPiChamberControlError('Selected message is unavailable', 409);
        }
        const nativeEntry = NativeEntryResponseSchema.safeParse(
          await request(`/internal/sessions/${encodeURIComponent(sessionId)}/native-entry/${encodeURIComponent(messageId)}`),
        );
        entryId = nativeEntry.success ? asNonEmptyString(nativeEntry.data.entryId) : null;
        if (!entryId) {
          settled();
          throw new OhPiChamberControlError('Selected message is unavailable', 409);
        }
      }
      const body = await request(`/internal/sessions/${encodeURIComponent(sessionId)}/fork`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceSessionId: sessionId, entryId, mode: input.mode }),
      });
      const ack = SessionForkAckSchema.parse(body);
      if (ack.sourceSessionId !== sessionId || ack.entryId !== entryId || ack.mode !== input.mode) {
        throw new OhPiChamberControlError('Fork acknowledgement does not match the requested source', 502);
      }
      const runtime = RuntimeSessionSchema.parse(await request(`/api/agent/v1/sessions/${encodeURIComponent(ack.sessionId)}`));
      if (runtime.sessionId !== ack.sessionId
        || runtime.rootSessionId !== ack.rootSessionId
        || runtime.projectId !== source.projectId
        || runtime.workspaceId !== source.workspaceId) {
        throw new OhPiChamberControlError('Fork acknowledgement is outside the source scope', 502);
      }
      if (!await registerSessionScope(runtime)) {
        throw new OhPiChamberControlError('Forked session scope registration failed', 500);
      }
      settled();
      return runtime;
    });
    const stored = await sessionMetadataStore.getState(child.sessionId);
    const archiveState = await archiveStore.getState(child.sessionId);
    const projectedInput: z.input<typeof SessionSchema> = {
      ...child,
      metadata: stored?.metadata ?? null,
      metadataRevision: stored?.revision ?? '0',
      archiveRevision: archiveState?.revision ?? '0',
    };
    if (archiveState?.archivedAt != null) projectedInput.archivedAt = archiveState.archivedAt;
    const projected: Session = SessionSchema.parse(projectedInput);
    return SessionCreateAckSchema.parse({ session: projected });
  };

  const reopenNative = async (scope: HostSessionScope): Promise<void> => {
    const hostTools = scope.hostTools ?? (resolveHostTools ? await resolveHostTools().catch(() => null) : null);
    const privateScope: z.input<typeof SessionReopenScopeSchema> = {
      rootSessionId: scope.rootSessionId,
      projectId: scope.projectId,
      workspaceId: scope.workspaceId,
      cwd: scope.cwd,
      agentDirectory: scope.agentDirectory,
      agentDirectoryId: scope.agentDirectoryId,
      displayPath: scope.displayPath ?? 'workspace',
    };
    if (hostTools) privateScope.hostTools = hostTools;
    if (scope.env) privateScope.env = scope.env;
    const bootstrap = SessionReopenScopeSchema.parse(privateScope);
    const runtime = RuntimeSessionSchema.parse(
      await request(`/internal/sessions/${encodeURIComponent(bootstrap.rootSessionId)}/reopen`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(bootstrap),
      }),
    );
    if (runtime.sessionId !== bootstrap.rootSessionId
      || runtime.rootSessionId !== bootstrap.rootSessionId
      || runtime.projectId !== bootstrap.projectId
      || runtime.workspaceId !== bootstrap.workspaceId) {
      throw new OhPiChamberControlError('Session restore acknowledgement is outside the authorized scope', 502);
    }
  };

  const reopen = async (scope: HostSessionScope): Promise<void> => {
    try {
      await withSessionAdmission(scope, 'reopen', scope.rootSessionId, () => reopenNative(scope));
      rememberLive(scope.rootSessionId);
    } catch (error) {
      forgetLive(scope.rootSessionId);
      throw error;
    }
  };

  const unloadWorker = async (id: string): Promise<void> => {
    forgetLive(id);
    try {
      await request(`/internal/workers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch { void 0; }
  };

  const close = async (): Promise<void> => {
    for (const [workspaceId, entry] of speculativeSessions.entries()) {
      await discardPrepared({ workspaceId }, entry);
    }
  };

  const resolveDirectory = async (payload: JsonValue | { workspaceId?: string; projectId?: string } | undefined = {}): Promise<string> => {
    const parsed = ResolveDirectoryPayloadSchema.safeParse(payload);
    if (!parsed.success) throw new OhPiChamberControlError('Workspace was not found', 404);
    const scope = await resolveWorkspaceScope(parsed.data.workspaceId);
    if (!scope) throw new OhPiChamberControlError('Workspace was not found', 404);
    return scope.cwd;
  };

  const list = createSessionListing({
    resolveWorkspaceScope,
    listWorkspaceScopes,
    registerSessionScope,
    sessionMetadataStore,
    archiveStore,
    request,
    speculativeSessions,
    withSessionAdmission,
  });

  const { send, steer, followUp } = createSessionPromptDelivery({
    resolveAttachments,
    capturePrompt,
    beforeDispatch,
    onPromptAccepted,
    directCommandAdmissionStore,
    request,
    scopeFor,
    reopen,
    liveRootSessions,
    rememberLive,
    forgetLive,
  });

  const { archive, unarchive, getMetadata, setMetadata, rename, setSessionLinks } = createSessionMetadataSurface({
    hostScopeFor,
    metadata,
    updateSessionMetadata,
    broadcastGlobalUiEvent,
    sessionMetadataStore,
    archiveStore,
    request,
    onSessionsRetired,
    onSessionArchiveChanged,
  });

  const { selectBranch, control, remove } = createSessionOperations({
    scopeFor,
    reopen,
    request,
    agentScopeStore,
    forgetLive,
    rememberLive,
    onArchiveDeleted,
    onSessionsRetired,
    onSessionDeleted,
  });

  const { open, history, promptReceipt } = createSessionQueries({ scopeFor, request });

  return {
    create,
    prepare,
    discardPrepared,
    close,
    send,
    steer,
    followUp,
    fork,
    selectBranch,
    delete: remove,
    open,
    history,
    promptReceipt,
    list,
    control,
    rename,
    resolveDirectory,
    archive,
    unarchive,
    getMetadata,
    setMetadata,
    setSessionLinks,
    unloadWorker,
  };
};
