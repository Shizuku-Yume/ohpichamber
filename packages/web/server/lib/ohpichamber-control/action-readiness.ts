import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import type { TerminalRead } from '../terminal/runtime.js';
import { OhPiChamberControlError } from './error.js';

export interface ReadinessWait {
  limitMs: number;
  pollMs: number;
  now?: () => number;
  pause?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

export const READY_WAIT: ReadinessWait = { limitMs: 105_000, pollMs: 1_000 };

const cancelled = () => new OhPiChamberControlError(
  'actions.run was cancelled while waiting for readiness; the run was not stopped', 499,
);

const readyLines = [
  /^(?:(?:dev|development|web|http|https|express|vite)\s+)?(?:server|app)\s+(?:is\s+)?(?:ready|running|started|listening)\b/i,
  /^ready(?:[.!]?$|\s+(?:on|at|to accept)\b|\s+in\s+\d)/i,
  /^(?:listening\s+(?:on|at)|serving\s+http\s+on)\b/i,
  /^(?:local|loopback):\s*https?:\/\/[^\s/]+/i,
  /^(?:vite|astro|nuxt)\b.{0,80}\bready\s+in\s+\d/i,
];
const stopped = /\b(?:failed|not ready|error|restarting|shutting down|stopped|exited|eaddrinuse)\b/i;

export const reportsReady = (text: string) => {
  const lines = stripVTControlCharacters(text).split(/[\r\n]/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    if (stopped.test(line)) return false;
    const message = line.replace(/^(?:(?:\[[^\]\n]{1,80}\]|[➜✓✔▶→-])\s*)+/, '');
    if (readyLines.some((pattern) => pattern.test(message))) return true;
  }
  return false;
};

export const waitForRun = async (
  read: () => TerminalRead | null,
  waitForExit: boolean,
  signal?: AbortSignal,
  { limitMs, pollMs, now = Date.now, pause = (ms, abort) => delay(ms, undefined, { signal: abort }) }: ReadinessWait = READY_WAIT,
) => {
  const deadline = now() + limitMs;
  for (;;) {
    if (signal?.aborted) throw cancelled();
    const run = read();
    if (!run) throw new OhPiChamberControlError('The action terminal is no longer available', 409);
    if (run.status === 'exited') {
      const code = run.exitCode === null ? 'without an exit code' : 'with exit code ' + run.exitCode;
      return { ready: false, state: 'exited', exitCode: run.exitCode, note: 'The command ended ' + code + '. Read actions.logs for output.' };
    }
    if (reportsReady(run.text)) {
      return { ready: true, state: 'ready', readinessSource: 'terminal', note: 'The running app reported readiness in its terminal. No HTTP check was made.' };
    }
    if (!waitForExit) return { ready: false, state: 'running', note: 'No readiness announcement yet. Read actions.logs.' };
    const remaining = deadline - now();
    if (remaining <= 0) {
      return { ready: false, state: 'timeout', note: 'The command is still running without a readiness announcement. Read actions.logs or call actions.run again to keep waiting.' };
    }
    try {
      await pause(Math.min(remaining, pollMs), signal);
    } catch (error) {
      if (signal?.aborted) throw cancelled();
      throw error;
    }
  }
};
