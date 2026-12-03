/**
 * Contract for the OMP judgment backing session-work, in the shape of OMP's
 * judge (pi-ai): a request is `{ state, questions }` with every question a
 * `noul` scored 0..1, and answers come back keyed by question id.
 *
 * These are plain JSON contract types defined locally: session-work never
 * imports the deleted fork classifier or the OMP SDK. The Host wires the
 * concrete client against the Agent Service's internal judgment operation.
 */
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

export type SessionWorkJudgeAnswers = Record<string, { type?: string; noul?: number } & Record<string, unknown>>;

/**
 * The single injected judgment dependency. Resolves workspace-specific judge
 * availability internally: returns `{ answers }` on success, or `null` when no
 * judge is available or the judgment fails, in which case the runtime writes
 * nothing and treats the evaluation as unknown.
 */
export type SessionWorkJudge = (
  workspaceId: string,
  request: SessionWorkJudgeRequest,
) => Promise<{ answers: SessionWorkJudgeAnswers } | null>;
