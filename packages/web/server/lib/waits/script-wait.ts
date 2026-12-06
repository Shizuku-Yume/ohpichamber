import { Worker } from 'node:worker_threads';

import { z } from 'zod';

import { JsonValueSchema } from '../shared/json-values.js';
import type { JsonValue } from '../shared/json-values.js';

export const SCRIPT_SOURCE = 'script';
export const SCRIPT_CODE_MAX = 8_000;
export const MINUTES_MAX = 24 * 60;
export const HOURS_DEFAULT = 24;
export const HOURS_MAX = 7 * 24;
export const RUN_TIMEOUT_MS = 30_000;
export const STATE_MAX_CHARS = 8_192;
const REASON_MAX = 500;
const WORKER_HEAP_MB = 128;

export const SCRIPT = {
  source: SCRIPT_SOURCE,
  extension: 'OhPiChamber',
  title: 'Script',
  description: [
    'Runs a JavaScript script every few minutes without a model and wakes the session when it says so.',
    'The script reads `state`: what it returned as { state } last time, null at first.',
    'Return a non-empty string, or { wake: "..." }, to wake this session with that text; return nothing, or { state }, to keep waiting.',
    'A run that throws ends the wait with its error, so catch the errors you expect.',
  ].join(' '),
  params: {
    code: { type: 'string', description: `The script, at most ${SCRIPT_CODE_MAX} characters`, required: true },
    minutes: { type: 'number', description: `Whole minutes between runs, 1 to ${MINUTES_MAX}`, required: true },
    hours: { type: 'number', description: `How long to keep checking, 1 to ${HOURS_MAX} whole hours; ${HOURS_DEFAULT} when left out` },
  },
} as const;

const wholeNumber = (name: string, min: number, max: number) => z.number({ error: `${name} must be a number` })
  .int(`${name} must be a whole number from ${min} to ${max}`)
  .min(min, `${name} must be a whole number from ${min} to ${max}`)
  .max(max, `${name} must be a whole number from ${min} to ${max}`);

const scriptArgsSchema = z.strictObject({
  code: z.string({ error: 'code is required' }).trim().min(1, 'code is required')
    .max(SCRIPT_CODE_MAX, `code is longer than ${SCRIPT_CODE_MAX} characters`),
  minutes: wholeNumber('minutes', 1, MINUTES_MAX),
  hours: wholeNumber('hours', 1, HOURS_MAX).optional(),
}, { error: (issue) => (issue.code === 'unrecognized_keys' ? `Unknown argument "${issue.keys[0]}"; a script takes code, minutes and hours` : 'args must be an object') });

export type ScriptArgs = { code: string; minutes: number; hours: number };
export type ScriptArgsInput = Parameters<typeof scriptArgsSchema.safeParse>[0];

export const parseScriptArgs = (given: ScriptArgsInput): { ok: true; args: ScriptArgs } | { ok: false; error: string } => {
  const parsed = scriptArgsSchema.safeParse(given ?? {});
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'args do not match the script\'s params' };
  return { ok: true, args: { ...parsed.data, hours: parsed.data.hours ?? HOURS_DEFAULT } };
};

export const wrapScript = (code: string) => [
  'let __ohpichamberResult;',
  'try {',
  '  __ohpichamberResult = await (async (state) => {',
  code,
  '  })(globalThis.__ohpichamberState ?? null);',
  '} catch (__ohpichamberError) {',
  '  throw __ohpichamberError;',
  '}',
  'const __ohpichamberIsObject = __ohpichamberResult !== null && typeof __ohpichamberResult === "object";',
  'const __ohpichamberHasState = __ohpichamberIsObject && "state" in __ohpichamberResult;',
  'const __ohpichamberWake = typeof __ohpichamberResult === "string" ? __ohpichamberResult : (__ohpichamberIsObject ? __ohpichamberResult.wake : undefined);',
  'const __ohpichamberState = __ohpichamberHasState ? __ohpichamberResult.state : undefined;',
  'if (typeof __ohpichamberWake === "string" && __ohpichamberWake.trim()) return { kind: "wake", wake: __ohpichamberWake.trim(), state: __ohpichamberState };',
  'return { kind: "continue", state: __ohpichamberState };',
].join('\n');

const WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads');
const vm = require('node:vm');

const describeError = (error) => {
  if (error && typeof error.stack === 'string' && error.stack) return error.stack;
  if (error && typeof error.message === 'string' && error.message) return error.message;
  const text = String(error);
  return text || 'it threw an empty value';
};

const stateLiteral = (stateJson) => JSON.stringify(typeof stateJson === 'string' ? stateJson : 'null').replace(/</g, '\\\\u003c');

parentPort.on('message', (message) => {
  if (!message || message.type !== 'run') return;
  const context = vm.createContext(Object.create(null));
  const prelude = 'globalThis.__ohpichamberState = JSON.parse(' + stateLiteral(message.stateJson) + ');';
  const wrapped = '(async () => {\\n' + message.wrapped + '\\n})()';
  let running;
  try {
    vm.runInContext(prelude, context, { filename: 'script-wait-state.js' });
    running = vm.runInContext(wrapped, context, { filename: 'script-wait.js' });
  } catch (error) {
    parentPort.postMessage({ type: 'threw', error: describeError(error) });
    return;
  }
  Promise.resolve(running).then(
    (outcome) => {
      let json;
      try {
        json = JSON.stringify(outcome === undefined ? null : outcome);
      } catch {
        json = undefined;
      }
      parentPort.postMessage({ type: 'done', json: json === undefined ? null : json });
    },
    (error) => parentPort.postMessage({ type: 'threw', error: describeError(error) }),
  );
});
`;

const replySchema = z.union([
  z.object({ type: z.literal('done'), json: z.string().nullable() }),
  z.object({ type: z.literal('threw'), error: z.string() }),
]);

type WorkerReplyInput = z.input<typeof replySchema>;

const outcomeSchema = z.object({
  kind: z.enum(['wake', 'continue']),
  wake: z.string().optional(),
  state: JsonValueSchema.optional(),
});

export type ScriptRunOutcome =
  | { kind: 'wake'; wake: string; state: JsonValue }
  | { kind: 'continue'; state: JsonValue }
  | { kind: 'threw'; error: string };

export interface ScriptRunOptions {
  state?: JsonValue;
  timeoutMs?: number;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const parseOutcomeJson = (json: string | null) => {
  if (json === null) return null;
  try {
    return JsonValueSchema.parse(JSON.parse(json));
  } catch {
    return undefined;
  }
};

const serializeStateJson = (state: JsonValue | undefined): string => {
  if (state === undefined || state === null) return 'null';
  try {
    const text = JSON.stringify(state);
    if (text === undefined) return 'null';
    return text.length > STATE_MAX_CHARS ? 'null' : text;
  } catch {
    return 'null';
  }
};

export const runScriptOnce = (code: string, options: ScriptRunOptions = {}): Promise<ScriptRunOutcome> => {
  const timeoutMs = options.timeoutMs ?? RUN_TIMEOUT_MS;
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
  });
  let resolvePromise!: (outcome: ScriptRunOutcome) => void;
  const promise = new Promise<ScriptRunOutcome>((resolve) => { resolvePromise = resolve; });
  let settled = false;
  const settle = (outcome: ScriptRunOutcome) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    void worker.terminate();
    resolvePromise(outcome);
  };
  worker.on('message', (raw: WorkerReplyInput) => {
    const reply = replySchema.safeParse(raw);
    if (!reply.success) {
      settle({ kind: 'threw', error: 'the script answered in a shape OhPiChamber could not read' });
      return;
    }
    if (reply.data.type === 'threw') {
      settle({ kind: 'threw', error: clip(reply.data.error, REASON_MAX) });
      return;
    }
    const outcome = outcomeSchema.safeParse(parseOutcomeJson(reply.data.json));
    if (!outcome.success) {
      settle({ kind: 'continue', state: null });
      return;
    }
    const state = outcome.data.state === undefined ? null : outcome.data.state;
    if (outcome.data.kind === 'wake' && outcome.data.wake !== undefined) {
      settle({ kind: 'wake', wake: outcome.data.wake, state });
      return;
    }
    settle({ kind: 'continue', state });
  });
  worker.on('error', (error: Error) => settle({ kind: 'threw', error: clip(error.message || String(error), REASON_MAX) }));
  worker.on('exit', () => settle({ kind: 'threw', error: 'the script ended without a result' }));
  const timer = setTimeout(() => {
    settle({ kind: 'threw', error: `the script did not finish within ${Math.round(timeoutMs / 1000)} seconds` });
  }, timeoutMs);
  timer.unref?.();
  worker.postMessage({ type: 'run', wrapped: wrapScript(code), stateJson: serializeStateJson(options.state) });
  return promise;
};

export interface SerializedState {
  state: JsonValue;
  capped: boolean;
}

export const serializeStateCapped = (state: JsonValue): SerializedState => {
  if (state === undefined || state === null) return { state: null, capped: false };
  try {
    const text = JSON.stringify(state);
    if (text === undefined) return { state: null, capped: true };
    if (text.length > STATE_MAX_CHARS) return { state: null, capped: true };
    return { state: JsonValueSchema.parse(JSON.parse(text)), capped: false };
  } catch {
    return { state: null, capped: true };
  }
};

export type ScriptCheck = { kind: 'waiting' } | { kind: 'fired'; summary: string } | { kind: 'ended'; reason: string };
