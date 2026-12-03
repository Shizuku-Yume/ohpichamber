import type { AgentServiceSupervisor } from './agent-service-supervisor.js';
import { JudgmentResponseBodySchema } from '@ohpichamber/agent-contract';

/**
 * Thin Host client for the Agent Service's internal judgment operation
 * (`POST /internal/workspaces/:workspaceId/judgment`). Session work judges its
 * turn/send questions through OMP's `judge` model role there; the Host neither
 * resolves a model nor configures a classifier endpoint itself.
 *
 * The wire response is validated against the canonical judgment contract; the
 * answers travel on in the loose shape session-work re-parses per decision.
 */

export type SessionWorkJudgeAnswers = Record<string, { type?: string; noul?: number } & Record<string, unknown>>;
export interface SessionWorkJudgeRequest {
  state: unknown;
  questions: unknown;
}

export type HostJudge = (workspaceId: string, request: SessionWorkJudgeRequest) => Promise<{ answers: SessionWorkJudgeAnswers } | null>;

/**
 * A judgment failure is never a verdict: no judge resolving, the service being
 * down, an unreadable response and a judge error all return `null` so the
 * caller leaves state unchanged instead of guessing.
 */
export const createHostJudge = (service: Pick<AgentServiceSupervisor, 'request'>, purpose: string): HostJudge =>
  async (workspaceId, request) => {
    try {
      const response = await service.request(`/internal/workspaces/${encodeURIComponent(workspaceId)}/judgment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose, state: request.state, questions: request.questions }),
      });
      if (!response.ok) return null;
      const parsed = JudgmentResponseBodySchema.safeParse(await response.json());
      return parsed.success ? { answers: parsed.data.answers } : null;
    } catch {
      return null;
    }
  };
