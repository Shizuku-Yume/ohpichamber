import { z } from 'zod';
import {
  RunAbortRequestSchema,
  SessionDeleteAckSchema,
  SessionControlRequestSchema,
  SessionControlAckSchema,
  SessionBranchRequestSchema,
  SessionBranchResultSchema,
  RunSchema,
} from '@ohpichamber/agent-contract';
import type {
  Run,
  SessionBranchResult,
  SessionControlAck,
  SessionControlRequest,
  SessionDeleteAck,
} from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import type { JsonValue } from '../shared/json-values.js';
import { assertWritableScope, parseCommand } from './session-service-types.js';
import type {
  AgentScopeStore,
  HostSessionScope,
  OhPiChamberSessionServiceDependencies,
} from './session-service-types.js';

const AbortResponseSchema = z.object({
  run: RunSchema,
});

export interface SessionOperationsDependencies {
  scopeFor: (sessionId: string, adopt?: boolean) => Promise<HostSessionScope>;
  reopen: (scope: HostSessionScope) => Promise<void>;
  request: (pathname: string, init?: RequestInit) => Promise<JsonValue | null>;
  agentScopeStore: AgentScopeStore | undefined;
  forgetLive: (rootSessionId: string) => void;
  rememberLive: (rootSessionId: string) => void;
  onArchiveDeleted: OhPiChamberSessionServiceDependencies['onArchiveDeleted'];
  onSessionsRetired: OhPiChamberSessionServiceDependencies['onSessionsRetired'];
  onSessionDeleted: OhPiChamberSessionServiceDependencies['onSessionDeleted'];
}

export const createSessionOperations = (dependencies: SessionOperationsDependencies) => {
  const {
    scopeFor,
    reopen,
    request,
    agentScopeStore,
    forgetLive,
    rememberLive,
    onArchiveDeleted,
    onSessionsRetired,
    onSessionDeleted,
  } = dependencies;

  const selectBranch = async (
    sessionId: string,
    payload: JsonValue | undefined = {},
  ): Promise<SessionBranchResult> => {
    const input = parseCommand(SessionBranchRequestSchema, payload);
    const scope = await scopeFor(sessionId);
    assertWritableScope(scope);
    await reopen(scope);
    const result = SessionBranchResultSchema.parse(
      await request(`/internal/sessions/${encodeURIComponent(sessionId)}/branch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
    );
    if (result.sessionId !== sessionId
      || result.branch.branchId !== input.branchId
      || BigInt(result.branch.branchVersion) <= BigInt(input.branchVersion)
      || (input.action === 'revert' ? result.branch.revert?.messageId !== input.messageId : result.branch.revert !== undefined)) {
      throw new OhPiChamberControlError('Branch acknowledgement does not match its requested owner and selection', 502);
    }
    return result;
  };

  const control = async (
    sessionId: string,
    operation: JsonValue | SessionControlRequest | undefined = {},
  ): Promise<{ run: Run } | SessionControlAck> => {
    const scope = await scopeFor(sessionId);
    assertWritableScope(scope);
    const parsed = parseCommand(SessionControlRequestSchema, operation);
    if (parsed.type === 'abort') {
      const requestBody = RunAbortRequestSchema.parse({ sessionId, runId: parsed.runId });
      const body = AbortResponseSchema.parse(
        await request(
          `/api/agent/v1/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(requestBody.runId)}/abort`,
          { method: 'POST' },
        ),
      );
      return { run: body.run };
    }
    await reopen(scope);
    const body = await request(`/api/agent/v1/sessions/${encodeURIComponent(sessionId)}/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(parsed),
    });
    const ack = SessionControlAckSchema.parse(body);
    if (ack.type === 'btw.branch' && ack.sessionId !== undefined && ack.sessionId !== sessionId) {
      if (!agentScopeStore) throw new OhPiChamberControlError('Host session scope store is unavailable', 503);
      if (ack.rootSessionId !== undefined && ack.rootSessionId !== ack.sessionId) {
        throw new OhPiChamberControlError('A BTW branch must stay its own root', 502);
      }
      const rebound = await agentScopeStore.rebindSessionRoot(sessionId, ack.sessionId);
      if (!rebound || rebound.sessionId !== ack.sessionId) {
        throw new OhPiChamberControlError('Canonical session rekey was not persisted', 503);
      }
      forgetLive(sessionId);
      rememberLive(ack.sessionId);
    }
    return ack;
  };

  const remove = async (id: string, adopt = true): Promise<SessionDeleteAck> => {
    if (!agentScopeStore) throw new OhPiChamberControlError('Host session scope store is unavailable', 503);
    const scope = await scopeFor(id, adopt);
    const reservation = await agentScopeStore.reserveSessionDelete(id);
    try {
      forgetLive(scope.rootSessionId);
      const ack = SessionDeleteAckSchema.parse(
        await request(`/api/agent/v1/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      );
      if (ack.sessionId !== id) {
        throw new OhPiChamberControlError('Session deletion acknowledgement identified another session', 502);
      }
      if (scope.workspaceId.startsWith('archive_')) await onArchiveDeleted?.(scope, ack);
      else await agentScopeStore.removeSessionFamily(scope.rootSessionId);
      try {
        onSessionsRetired?.([id, ...(ack.deletedSessionIds ?? [])]);
      } catch { void 0; }
      try {
        onSessionDeleted?.({ sessionIds: [id, ...(ack.deletedSessionIds ?? [])], directory: scope.cwd || null });
      } catch { void 0; }
      return ack;
    } finally {
      forgetLive(scope.rootSessionId);
      agentScopeStore.releaseSessionDelete(reservation);
    }
  };

  return { selectBranch, control, remove };
};
