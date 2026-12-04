import type { JudgmentAnswer } from '@ohpichamber/agent-contract';

export interface SessionWorkJudgeQuestion {
  type: 'noul';
  instructions: string;
  criteria?: {
    true: string;
    false: string;
  };
}

export interface SessionWorkJudgeRequest {
  state: unknown;
  questions: Record<string, SessionWorkJudgeQuestion>;
}

export type SessionWorkJudgeAnswers = Record<string, JudgmentAnswer>;

export type SessionWorkJudge = (
  workspaceId: string,
  request: SessionWorkJudgeRequest,
) => Promise<{ answers: SessionWorkJudgeAnswers } | null>;
