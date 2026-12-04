import { z } from 'zod';
import {
  SessionSnapshotSchema,
  HistoryPageSchema,
  EntityIdSchema,
  PromptReceiptResultSchema,
} from '@ohpichamber/agent-contract';
import type {
  HistoryPage,
  PromptReceiptResult,
  SessionSnapshot,
} from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import type { JsonValue } from '../shared/json-values.js';
import type { HostSessionScope } from './session-service-types.js';

const ScopeTagSchema = z.object({
  projectId: z.string().optional(),
});

export interface SessionQueriesDependencies {
  scopeFor: (sessionId: string, adopt?: boolean) => Promise<HostSessionScope>;
  request: (pathname: string, init?: RequestInit) => Promise<JsonValue | null>;
}

export const createSessionQueries = (dependencies: SessionQueriesDependencies) => {
  const { scopeFor, request } = dependencies;

  const open = async (id: string, { signal }: { signal?: AbortSignal } = {}): Promise<SessionSnapshot> => {
    const scope = await scopeFor(id);
    const init: RequestInit = {};
    if (signal !== undefined) init.signal = signal;
    const snapshot = SessionSnapshotSchema.parse(
      await request(`/api/agent/v1/sessions/${encodeURIComponent(id)}/snapshot`, init),
    );
    if (snapshot.session.sessionId !== id
      || snapshot.session.projectId !== scope.projectId
      || snapshot.session.workspaceId !== scope.workspaceId) {
      throw new OhPiChamberControlError('Session snapshot is outside the authorized scope', 502);
    }
    return snapshot;
  };

  const history = async (id: string, query = ''): Promise<HistoryPage> => {
    const scope = await scopeFor(id);
    const page = HistoryPageSchema.parse(
      await request(`/api/agent/v1/sessions/${encodeURIComponent(id)}/history${query ? `?${query}` : ''}`),
    );
    if (page.sessionId !== id
      || page.turns.some((turn) => {
        const parsedProjectId = ScopeTagSchema.safeParse(turn);
        return parsedProjectId.success && parsedProjectId.data.projectId !== undefined && parsedProjectId.data.projectId !== scope.projectId;
      })
      || page.messages.some((message) => {
        const parsedProjectId = ScopeTagSchema.safeParse(message);
        return parsedProjectId.success && parsedProjectId.data.projectId !== undefined && parsedProjectId.data.projectId !== scope.projectId;
      })) {
      throw new OhPiChamberControlError('Session history is outside the authorized scope', 502);
    }
    return page;
  };

  const promptReceipt = async (id: string, correlationId: string): Promise<PromptReceiptResult> => {
    await scopeFor(id);
    if (!EntityIdSchema.safeParse(correlationId).success) {
      throw new OhPiChamberControlError('Prompt receipt correlation id is invalid', 400, { code: 'INVALID_REQUEST' });
    }
    const result = PromptReceiptResultSchema.parse(
      await request(`/api/agent/v1/sessions/${encodeURIComponent(id)}/prompt-receipts/${encodeURIComponent(correlationId)}`),
    );
    const echoed = result.status === 'unknown' ? result : result.receipt;
    if (echoed.sessionId !== id || echoed.correlationId !== correlationId) {
      throw new OhPiChamberControlError('Prompt receipt is outside the authorized scope', 502);
    }
    return result;
  };

  return { open, history, promptReceipt };
};
