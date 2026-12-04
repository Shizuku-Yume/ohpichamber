import type { AgentServiceSupervisor } from './agent-service-supervisor.js';
import { JudgmentResponseBodySchema, type JudgmentAnswer } from '@ohpichamber/agent-contract';

export type SessionWorkJudgeAnswers = Record<string, JudgmentAnswer>;
export interface SessionWorkJudgeRequest {
  state: unknown;
  questions: unknown;
}

export type HostJudge = (workspaceId: string, request: SessionWorkJudgeRequest) => Promise<{ answers: SessionWorkJudgeAnswers } | null>;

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
