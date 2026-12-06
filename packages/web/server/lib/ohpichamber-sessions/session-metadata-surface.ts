import { z } from 'zod';
import {
  RuntimeSessionSchema,
  SessionSchema,
  SessionMetadataStateSchema,
  SessionMetadataPatchSchema,
  SessionTitleRequestSchema,
  projectSessionMetadataForRead,
} from '@ohpichamber/agent-contract';
import type {
  Session,
  SessionMetadata,
  SessionMetadataState,
} from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import { asNonEmptyString } from '../shared/guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import { buildLinkedIssuesPatch, parseLinkOperation } from './session-linked-issues.js';
import type { SessionMetadataMutationResult } from './session-metadata-store.js';
import { assertWritableScope, parseArchiveRequest, parseIdBatch } from './session-service-types.js';
import type {
  HostSessionScope,
  OhPiChamberSessionServiceDependencies,
  SessionArchiveResult,
  SessionArchiveStorePort,
  SessionMetadataStorePort,
  SessionUnarchiveResult,
} from './session-service-types.js';

export interface SessionMetadataSurfaceDependencies {
  hostScopeFor: (sessionId: string) => Promise<HostSessionScope>;
  metadata: {
    set: (id: string, patch: JsonObject, directory?: string) => Promise<SessionMetadataMutationResult>;
    update: (
      id: string,
      decide: (current: JsonObject, revision: string) => JsonObject | null,
      directory?: string,
    ) => Promise<SessionMetadataMutationResult>;
  };
  updateSessionMetadata: OhPiChamberSessionServiceDependencies['updateSessionMetadata'];
  broadcastGlobalUiEvent: OhPiChamberSessionServiceDependencies['broadcastGlobalUiEvent'];
  sessionMetadataStore: SessionMetadataStorePort;
  archiveStore: SessionArchiveStorePort;
  request: (pathname: string, init?: RequestInit) => Promise<JsonValue | null>;
  onSessionsRetired: OhPiChamberSessionServiceDependencies['onSessionsRetired'];
  onSessionArchiveChanged: OhPiChamberSessionServiceDependencies['onSessionArchiveChanged'];
}

export const createSessionMetadataSurface = (dependencies: SessionMetadataSurfaceDependencies) => {
  const {
    hostScopeFor,
    metadata,
    updateSessionMetadata,
    broadcastGlobalUiEvent,
    sessionMetadataStore,
    archiveStore,
    request,
    onSessionsRetired,
    onSessionArchiveChanged,
  } = dependencies;

  const archive = async (payload: JsonValue | undefined = {}): Promise<SessionArchiveResult> => {
    const parsed = parseArchiveRequest(payload);
    if (!parsed.ok) throw new OhPiChamberControlError(parsed.error, 400);
    const scopes = await Promise.all(parsed.ids.map((id) => hostScopeFor(id)));
    scopes.forEach(assertWritableScope);
    const archived = await archiveStore.archive(parsed.ids, parsed.archivedAt);
    try {
      onSessionsRetired?.(parsed.ids);
    } catch { void 0; }
    try {
      if (archived.archived.length > 0) {
        const directoryBySession = new Map(parsed.ids.map((id, index) => [id, scopes[index]?.cwd || null] as const));
        onSessionArchiveChanged?.({ archived: archived.archived.map((entry) => ({ id: entry.id, archivedAt: entry.archivedAt, directory: directoryBySession.get(entry.id) ?? null })) });
      }
    } catch { void 0; }
    return archived;
  };

  const unarchive = async (payload: JsonValue | undefined = {}): Promise<SessionUnarchiveResult> => {
    const parsed = parseIdBatch(payload);
    if (!parsed.ok) throw new OhPiChamberControlError(parsed.error, 400);
    const scopes = await Promise.all(parsed.ids.map((id) => hostScopeFor(id)));
    scopes.forEach(assertWritableScope);
    const restored = await archiveStore.unarchive(parsed.ids);
    try {
      if (restored.restored.length > 0) {
        const directoryBySession = new Map(parsed.ids.map((id, index) => [id, scopes[index]?.cwd || null] as const));
        onSessionArchiveChanged?.({ archived: restored.restored.map((entry) => ({ id: entry.id, archivedAt: null, directory: directoryBySession.get(entry.id) ?? null })) });
      }
    } catch { void 0; }
    return restored;
  };

  const getMetadata = async (id: string): Promise<SessionMetadataState> => {
    await hostScopeFor(id);
    const state = await sessionMetadataStore.getState(id);
    return SessionMetadataStateSchema.parse({
      sessionId: id,
      revision: state?.revision ?? '0',
      metadata: state?.metadata == null ? null : projectSessionMetadataForRead(state.metadata),
    });
  };

  const setMetadata = async (id: string, payload: JsonValue | undefined = {}): Promise<SessionMetadataState> => {
    const scope = await hostScopeFor(id);
    assertWritableScope(scope);
    const parsed = SessionMetadataPatchSchema.safeParse(payload);
    if (!parsed.success) throw new OhPiChamberControlError('Session metadata patch is invalid', 400, { code: 'INVALID_REQUEST' });
    let conflict = false;
    const result = parsed.data.expectedRevision === undefined
      ? await metadata.set(id, parsed.data.changes, scope.cwd)
      : await metadata.update(id, (_current, revision) => {
        if (revision !== parsed.data.expectedRevision) {
          conflict = true;
          return null;
        }
        return parsed.data.changes;
      }, scope.cwd);
    if (conflict) {
      throw new OhPiChamberControlError('Session metadata changed before the update', 409, { code: 'METADATA_CONFLICT' });
    }
    return SessionMetadataStateSchema.parse({ sessionId: id, revision: result.revision, metadata: projectSessionMetadataForRead(result.metadata) });
  };

  const rename = async (id: string, payload: JsonValue | undefined = {}): Promise<Session> => {
    const input = SessionTitleRequestSchema.parse(payload);
    const scope = await hostScopeFor(id);
    assertWritableScope(scope);
    if (scope.workspaceId !== input.workspaceId) {
      throw new OhPiChamberControlError('Session title request is outside its Host scope', 403);
    }
    const runtime = RuntimeSessionSchema.parse(
      await request(`/api/agent/v1/sessions/${encodeURIComponent(id)}/title`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
    if (runtime.sessionId !== id
      || runtime.rootSessionId !== scope.rootSessionId
      || runtime.workspaceId !== scope.workspaceId
      || runtime.projectId !== scope.projectId) {
      throw new OhPiChamberControlError('Session title response was outside its Host scope', 502);
    }
    const [stored, archiveState] = await Promise.all([sessionMetadataStore.getState(id), archiveStore.getState(id)]);
    const projectedInput: z.input<typeof SessionSchema> = {
      ...runtime,
      metadata: stored?.metadata == null ? null : projectSessionMetadataForRead(stored.metadata),
      metadataRevision: stored?.revision ?? '0',
      archiveRevision: archiveState?.revision ?? '0',
    };
    if (archiveState?.archivedAt != null) projectedInput.archivedAt = archiveState.archivedAt;
    return SessionSchema.parse(projectedInput);
  };

  const updateMetadata = async (
    sessionID: string,
    decide: (current: JsonObject, revision: string) => JsonObject | null,
    directory = '',
  ): Promise<SessionMetadataMutationResult> => {
    if (updateSessionMetadata) {
      return updateSessionMetadata(sessionID, decide, { directory });
    }
    const result = await sessionMetadataStore.updateSessionMetadata(sessionID, decide);
    if (result.changed) {
      broadcastGlobalUiEvent?.({
        type: 'ohpichamber:session-metadata',
        properties: { sessionID, metadata: result.metadata, revision: result.revision },
      });
    }
    return result;
  };

  const setSessionLinks = async (
    sessionID: string,
    payload: JsonValue | undefined = {},
  ): Promise<{ metadata: SessionMetadata }> => {
    const id = asNonEmptyString(sessionID);
    if (!id) throw new OhPiChamberControlError('a session id is required', 400);
    const scope = await hostScopeFor(id);
    assertWritableScope(scope);
    const parsed = parseLinkOperation(z.json().optional().catch(undefined).parse(payload));
    if (!parsed.ok) throw new OhPiChamberControlError(parsed.error, 400);
    const { metadata: nextMetadata } = await updateMetadata(
      id,
      (current) => buildLinkedIssuesPatch(current, parsed.entries, parsed.linked),
      scope.cwd,
    );
    return { metadata: projectSessionMetadataForRead(nextMetadata) };
  };

  return { archive, unarchive, getMetadata, setMetadata, rename, setSessionLinks };
};
