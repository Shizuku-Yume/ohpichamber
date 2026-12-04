import { z } from 'zod';

import { WAIT_SUMMARY_MAX } from 'ohpichamber-sdk';
import { waitArgsSchema } from 'ohpichamber-sdk/schemas';

import {
  SCRIPT,
  SCRIPT_SOURCE,
  parseScriptArgs,
  runScriptOnce,
  serializeStateCapped,
} from './script-wait.js';
import { JsonValueSchema } from '../shared/json-values.js';
import type { JsonValue } from '../shared/json-values.js';
import type { ScriptArgs, ScriptCheck } from './script-wait.js';
import type { Wait } from './runtime.js';

export const TIMER_SOURCE = 'timer';
export const TIMER_MINUTES_MAX = 24 * 60;
export const BUILT_IN_EXTENSION = 'OhPiChamber';
export const SCRIPT_RUN_CONCURRENCY = 2;
export const SCRIPTS_DISABLED_RECHECK_MS = 60_000;

const clipSummary = (text: string) => (text.length > WAIT_SUMMARY_MAX ? `${text.slice(0, WAIT_SUMMARY_MAX - 1)}…` : text);

export const TIMER = {
  source: TIMER_SOURCE,
  extension: BUILT_IN_EXTENSION,
  title: 'Timer',
  description: 'Wakes the session once the given number of minutes has passed',
  params: { minutes: { type: 'number', description: `Whole minutes, 1 to ${TIMER_MINUTES_MAX}`, required: true } },
} as const;

export const isBuiltIn = (wait: Pick<Wait, 'guestId'>) => wait.guestId === null;
export const isTimer = (wait: Pick<Wait, 'guestId' | 'type'>) => isBuiltIn(wait) && wait.type === TIMER_SOURCE;
export const isScript = (wait: Pick<Wait, 'guestId' | 'type'>) => isBuiltIn(wait) && wait.type === SCRIPT_SOURCE;

const httpError = (message: string, status: number) => Object.assign(new Error(message), { status });

const argsTextSchema = z.string();

const parseArgsInput = (rawArgs: StartInput['rawArgs']) => {
  const text = argsTextSchema.safeParse(rawArgs);
  if (!text.success) return rawArgs;
  try {
    return z.json().parse(JSON.parse(text.data));
  } catch {
    return rawArgs;
  }
};
const timerMinutesSchema = z.number().int().min(1).max(TIMER_MINUTES_MAX);

export interface PreparedWait {
  record: Wait;
  next: string;
}

export interface StartInput {
  sessionID: string;
  directory: string | null | undefined;
  rawArgs: unknown;
}

export interface BuiltInWaitsOptions {
  now: () => number;
  createId: () => string;
  endWait: (wait: Wait, reason: string) => void;
  failingReason: string;
  failureLimitMs: number;
  warn: (...args: unknown[]) => void;
  scriptsEnabled?: () => boolean;
}

const scriptStateSchema = z.object({
  expiresAt: z.number().finite().nonnegative(),
  scriptState: JsonValueSchema.optional(),
});

export type ScriptWaitState = z.infer<typeof scriptStateSchema>;

export const emptyScriptWaitState = (startedAt: number, hours: number): ScriptWaitState => ({
  expiresAt: startedAt + hours * 60 * 60_000,
  scriptState: undefined,
});

const readScriptWaitState = (state: JsonValue): ScriptWaitState | null => {
  const parsed = scriptStateSchema.safeParse(state);
  return parsed.success ? parsed.data : null;
};

const scriptWaitArgsSchema = z.object({ code: z.string(), minutes: z.number() }).passthrough();

export const checkScriptWait = async (wait: Wait, nowMs: number): Promise<ScriptCheck> => {
  const parsedArgs = scriptWaitArgsSchema.safeParse(wait.args);
  if (!parsedArgs.success) return { kind: 'ended', reason: 'its arguments could not be read' };
  const stored = readScriptWaitState(wait.state);
  if (!stored) return { kind: 'ended', reason: 'its state could not be read' };
  if (nowMs >= stored.expiresAt) return { kind: 'ended', reason: 'its time ran out without the script waking the session' };
  const code = parsedArgs.data.code;
  const outcome = await runScriptOnce(code, { state: stored.scriptState === undefined ? null : stored.scriptState });
  if (outcome.kind === 'threw') return { kind: 'ended', reason: outcome.error };
  wait.state = { ...stored, scriptState: serializeStateCapped(outcome.state).state };
  if (outcome.kind === 'wake') {
    const wake = outcome.wake.trim();
    if (wake) return { kind: 'fired', summary: clipSummary(wake) };
  }
  return { kind: 'waiting' };
};

const minutesText = (minutes: number) => (minutes === 1 ? '1 minute' : `${minutes} minutes`);

export const scriptPollMs = (args: Pick<ScriptArgs, 'minutes'>) => args.minutes * 60_000;

export function createBuiltInWaits({ now, createId, endWait, failingReason, failureLimitMs, warn, scriptsEnabled }: BuiltInWaitsOptions) {
  const sources = () => {
    const builtIns: Array<typeof TIMER | typeof SCRIPT> = [TIMER, SCRIPT];
    return builtIns.map((source) => ({ ...source, params: { ...source.params } }));
  };

  const recordOf = (input: StartInput, fields: Pick<Wait, 'type' | 'title' | 'label' | 'args' | 'state'> & { firstCheckInMs: number }): Wait => {
    const startedAt = now();
    const { firstCheckInMs, ...rest } = fields;
    return {
      id: `wait_${createId()}`,
      sessionID: input.sessionID,
      directory: input.directory || null,
      guestId: null,
      extensionName: null,
      ...rest,
      startedAt,
      nextCheckAt: startedAt + firstCheckInMs,
      failingSince: null,
      wake: null,
    };
  };

  const prepareTimer = (input: StartInput): PreparedWait => {
    const parsed = waitArgsSchema(TIMER.params).safeParse(parseArgsInput(input.rawArgs) ?? {});
    if (!parsed.success) throw httpError(parsed.error.issues[0]?.message ?? 'args do not match the wait\'s params', 400);
    const checked = timerMinutesSchema.safeParse(parsed.data.minutes);
    if (!checked.success) throw httpError(`minutes must be a whole number from 1 to ${TIMER_MINUTES_MAX}`, 400);
    const minutes = checked.data;
    return {
      record: recordOf(input, { type: TIMER_SOURCE, title: TIMER.title, label: `${minutes} min`, args: parsed.data, state: null, firstCheckInMs: minutes * 60_000 }),
      next: `A message arrives in this session in ${minutesText(minutes)}. One wake ends the wait: call wait.start again to keep waiting. End your turn now if you have nothing else to do; never wait with a sleep loop.`,
    };
  };

  const prepareScript = (input: StartInput): PreparedWait => {
    const parsed = parseScriptArgs(parseArgsInput(input.rawArgs));
    if (!parsed.ok) throw httpError(parsed.error, 400);
    const { args } = parsed;
    return {
      record: recordOf(input, {
        type: SCRIPT_SOURCE,
        title: SCRIPT.title,
        label: `every ${minutesText(args.minutes)}`,
        args,
        state: emptyScriptWaitState(now(), args.hours),
        firstCheckInMs: scriptPollMs(args),
      }),
      next: `The script runs every ${minutesText(args.minutes)} for up to ${args.hours} h, and a message arrives in this session when it returns a wake. One wake ends the wait. End your turn now if you have nothing else to do; never wait with a sleep loop.`,
    };
  };

  const prepare = (name: string, input: StartInput): (() => PreparedWait) | undefined => {
    if (name === TIMER_SOURCE) return () => prepareTimer(input);
    if (name === SCRIPT_SOURCE) return () => prepareScript(input);
    return undefined;
  };

  const scriptMinutesOf = (wait: Wait): Pick<ScriptArgs, 'minutes'> => {
    return { minutes: z.number().catch(1).parse(wait.args.minutes) };
  };

  const scriptsOn = () => (scriptsEnabled ? scriptsEnabled() : true);

  const recheckInMs = (wait: Wait) => (scriptsOn() ? scriptPollMs(scriptMinutesOf(wait)) : SCRIPTS_DISABLED_RECHECK_MS);

  const checkScript = async (wait: Wait) => {
    if (!scriptsOn()) {
      wait.nextCheckAt = now() + SCRIPTS_DISABLED_RECHECK_MS;
      return;
    }
    if (scriptSlots > 0) scriptSlots -= 1;
    else await new Promise<void>((resolve) => { scriptSlotWaiters.push(resolve); });
    const release = () => {
      const next = scriptSlotWaiters.shift();
      if (next) next();
      else scriptSlots += 1;
    };
    try {
      const check = await checkScriptWait(wait, now());
      wait.failingSince = null;
      if (check.kind === 'fired') wait.wake = { outcome: 'fired', summary: check.summary, messageID: null };
      else if (check.kind === 'ended') endWait(wait, check.reason);
      else wait.nextCheckAt = now() + recheckInMs(wait);
    } catch (error) {
      warn(`[extension-waits] a script wait could not be checked: ${error instanceof Error ? error.message : String(error)}`);
      wait.failingSince ??= now();
      if (now() - wait.failingSince >= failureLimitMs) endWait(wait, failingReason);
      else wait.nextCheckAt = now() + recheckInMs(wait);
    } finally {
      release();
    }
  };

  let scriptSlots = SCRIPT_RUN_CONCURRENCY;
  const scriptSlotWaiters: Array<() => void> = [];

  const markTimers = (due: Wait[]) => {
    for (const wait of due) {
      if (isTimer(wait)) {
        const minutes = z.number().safeParse(wait.args.minutes).data ?? 0;
        wait.wake = { outcome: 'fired', summary: `${minutesText(minutes)} passed.`, messageID: null };
      }
    }
  };

  const checkScripts = async (due: Wait[]) => {
    await Promise.all(due.filter(isScript).map((wait) => checkScript(wait)));
  };

  return { sources, prepare, markTimers, checkScripts };
}

export type BuiltInWaits = ReturnType<typeof createBuiltInWaits>;
