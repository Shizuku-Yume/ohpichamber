import { evaluateLoopCondition, describeLoopCondition } from '@oh-my-pi/pi-coding-agent/modes/loop-condition';
import { parseLoopArgs } from '@oh-my-pi/pi-coding-agent/modes/loop-limit';
import type { LoopState, NoticePart } from '@ohpichamber/agent-contract';
import type { ProjectionInput } from '../projection/protocol.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type LoopNoticeInput = DistributiveOmit<NoticePart, 'partId'>;

export type LoopRuntimeState = {
  state: LoopState;
  condition?: { command: string; until: boolean };
  durationMs?: number;
  startedAtMs?: number;
  generation: number;
};

type Emit = (inputs: ProjectionInput[]) => void;

const emitLoopState = (loop: LoopRuntimeState, emit: Emit): void => {
  emit([{ timestamp: Date.now(), event: { type: 'session.updated', loop: loop.state } }]);
};

const disarmLoop = (loop: LoopRuntimeState): void => {
  loop.condition = undefined;
  loop.durationMs = undefined;
  loop.startedAtMs = undefined;
};

const publishLoopFailedNotice = (
  loop: LoopRuntimeState,
  cause: unknown,
  sanitizeProviderError: (text: string) => string,
  publishNotice: (notice: LoopNoticeInput, timestamp: number) => void,
  emit: Emit,
  title = 'Loop stopped: iteration prompt failed',
): void => {
  const iteration = loop.state.iteration;
  loop.state = { ...loop.state, active: false };
  disarmLoop(loop);
  const timestamp = Date.now();
  emit([{ timestamp, event: { type: 'session.updated', loop: loop.state } }]);
  const message = sanitizeProviderError(cause instanceof Error ? cause.message : String(cause));
  publishNotice({
    type: 'notice',
    noticeType: 'loop_failed',
    level: 'error',
    title,
    message,
    details: { iteration, error: message },
  }, timestamp);
};

export class WorkerLoopController {
  private readonly runtime: LoopRuntimeState = { state: { active: false, iteration: 0 }, generation: 0 };

  private timer?: ReturnType<typeof setTimeout>;
  private evaluation?: AbortController;

  constructor(
    private readonly hooks: {
      emit: Emit;
      closed: () => boolean;
      cwd: () => string;
      sessionId: () => string;
      prompt: (text: string) => Promise<boolean>;
      evaluateCondition?: typeof evaluateLoopCondition;
      publishNotice: (notice: LoopNoticeInput, timestamp: number) => void;
      sanitizeProviderError: (text: string) => string;
    },
  ) { }

  get active(): boolean { return this.runtime.state.active; }

  state(): LoopState | undefined {
    return this.runtime.state.active ? { ...this.runtime.state } : undefined;
  }

  private current(generation: number, iteration: number): boolean {
    return !this.hooks.closed() && this.active && this.runtime.generation === generation && this.runtime.state.iteration === iteration;
  }

  private cancelPending(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.evaluation?.abort();
    this.evaluation = undefined;
  }

  private scheduleIterationPrompt(text: string, generation: number, delayMs: number): void {
    const iteration = this.runtime.state.iteration;
    if (!this.current(generation, iteration) || this.timer !== undefined) return;
    const timer = setTimeout(async () => {
      if (this.timer !== timer) return;
      this.timer = undefined;
      if (!this.current(generation, iteration)) return;
      try { await this.hooks.prompt(text); }
      catch (error) {
        if (!this.current(generation, iteration)) return;
        publishLoopFailedNotice(this.runtime, error, this.hooks.sanitizeProviderError, this.hooks.publishNotice, this.hooks.emit);
      }
    }, delayMs);
    this.timer = timer;
  }

  stop(): void {
    this.cancelPending();
    this.runtime.state = { active: false, iteration: 0 };
    disarmLoop(this.runtime);
    this.runtime.generation += 1;
    emitLoopState(this.runtime, this.hooks.emit);
  }

  applyCommand(args: string): string {
    if (this.runtime.state.active && !args.trim()) {
      this.stop();
      return 'Loop mode disabled.';
    }
    const loopArgs = parseLoopArgs(args);
    if (typeof loopArgs === 'string') throw new Error(loopArgs);
    const maxIterations = loopArgs.limit?.kind === 'iterations' ? loopArgs.limit.iterations : undefined;
    const durationMs = loopArgs.limit?.kind === 'duration' ? loopArgs.limit.durationMs : undefined;
    this.cancelPending();
    this.runtime.condition = loopArgs.condition;
    this.runtime.durationMs = durationMs;
    this.runtime.startedAtMs = Date.now();
    this.runtime.generation += 1;
    const generation = this.runtime.generation;
    const conditionDesc = loopArgs.condition ? describeLoopCondition(loopArgs.condition) : undefined;
    this.runtime.state = {
      active: true,
      iteration: 1,
      maxIterations,
      condition: conditionDesc,
      prompt: loopArgs.prompt,
    };
    emitLoopState(this.runtime, this.hooks.emit);
    if (loopArgs.prompt) this.scheduleIterationPrompt(loopArgs.prompt, generation, 10);
    const desc = [
      loopArgs.limit ? (loopArgs.limit.kind === 'iterations' ? `${loopArgs.limit.iterations} iterations` : `${loopArgs.limit.durationMs / 1000}s`) : undefined,
      conditionDesc,
    ].filter(Boolean).join(', ');
    return `Loop mode enabled${desc ? ` (${desc})` : ''}.`;
  }

  private endLoop(): void {
    this.cancelPending();
    this.runtime.state = { ...this.runtime.state, active: false };
    disarmLoop(this.runtime);
    emitLoopState(this.runtime, this.hooks.emit);
  }

  async handleTurnEnd(): Promise<void> {
    const { generation, state: { iteration } } = this.runtime;
    if (!this.current(generation, iteration) || this.timer !== undefined || this.evaluation) return;
    if (this.runtime.state.maxIterations && this.runtime.state.iteration >= this.runtime.state.maxIterations) {
      this.endLoop();
      return;
    }
    if (this.runtime.durationMs && this.runtime.startedAtMs && (Date.now() - this.runtime.startedAtMs >= this.runtime.durationMs)) {
      this.endLoop();
      return;
    }
    if (this.runtime.condition) {
      const evaluation = new AbortController();
      this.evaluation = evaluation;
      try {
        const verdict = await (this.hooks.evaluateCondition ?? evaluateLoopCondition)(this.runtime.condition, {
          cwd: this.hooks.cwd(),
          timeoutMs: 30000,
          sessionId: this.hooks.sessionId(),
          signal: evaluation.signal,
        });
        if (!this.current(generation, iteration)) return;
        if (verdict.kind === 'error') throw new Error(verdict.message);
        if (verdict.kind !== 'continue') {
          this.endLoop();
          return;
        }
      } catch (error) {
        if (this.current(generation, iteration)) {
          publishLoopFailedNotice(this.runtime, error, this.hooks.sanitizeProviderError, this.hooks.publishNotice, this.hooks.emit, 'Loop stopped: condition failed');
        }
        return;
      } finally {
        if (this.evaluation === evaluation) this.evaluation = undefined;
      }
    }
    if (!this.current(generation, iteration)) return;
    this.runtime.state = { ...this.runtime.state, iteration: this.runtime.state.iteration + 1 };
    emitLoopState(this.runtime, this.hooks.emit);
    if (this.runtime.state.prompt) this.scheduleIterationPrompt(this.runtime.state.prompt, generation, 50);
  }
}
