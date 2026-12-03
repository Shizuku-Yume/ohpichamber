import type { Questions } from '@oh-my-pi/pi-ai';
import { resolveJudge } from '@oh-my-pi/pi-coding-agent/judgment';
import { JudgmentResponseBodySchema, type JudgmentAnswer } from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import type { JudgmentOperation, JudgmentResult } from '../judgment/protocol.ts';
import type { NativeWorkerRuntime } from './native-runtime.ts';

/**
 * Stateless typed judgments: the workspace worker holds no session, so the
 * judge role chain resolves from the workspace settings and model registry
 * alone — no session model fallback, no session ledger, no cost gate. The
 * chain itself falls back through the configured `judge`/`smol`/`tiny` roles
 * exactly as the session goal check does; a judgment with no resolvable or
 * answering candidate is a failure, never an empty success.
 */
export class WorkerJudgment {
  constructor(private readonly runtime: Pick<NativeWorkerRuntime, 'settings' | 'modelRegistry'>) { }
  async operation(operation: JudgmentOperation): Promise<JudgmentResult> {
    const { purpose, state, questions } = operation.request;
    // The wire schema already excluded box questions; questions is a plain
    // string-keyed record, which is OMP's `Questions` shape verbatim.
    const judge = resolveJudge({
      settings: this.runtime.settings,
      registry: this.runtime.modelRegistry,
      purpose,
    });
    try {
      const result = await judge.judge({ state, questions: questions as Questions });
      // Box questions cannot be asked over this wire, so a box answer means the
      // backend answered outside its questions — an invalid judgment, not a
      // success with some answers dropped.
      const parsed = JudgmentResponseBodySchema.safeParse({ answers: result.answers });
      if (!parsed.success) throw new ProjectionError(503, 'MODEL_UNAVAILABLE', 'The judge answered outside the requested question shapes');
      return { type: 'judgment.result', result: parsed.data };
    } catch (error) {
      if (error instanceof ProjectionError) throw error;
      const detail = error instanceof Error && error.message.trim() ? error.message : 'The judge failed without a reported cause';
      throw new ProjectionError(503, 'MODEL_UNAVAILABLE', detail);
    }
  }
}
