import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

import { TIMER, TIMER_MINUTES_MAX, TIMER_SOURCE, createBuiltInWaits } from './builtin-waits.js';
import { SCRIPT_SOURCE } from './script-wait.js';

import { retainSessions } from '../canonical-session-state.js';
import { controlErrorFields } from '../ohpichamber-control/error.js';
import { controlErrorProblem } from '../shared/http-problem.js';
import { JsonValueSchema } from '../shared/json-values.js';
import { isString } from '../shared/guards.js';
import { waitArgsSchema, type WaitParam } from './wait-args.js';
import { buildWakeMessage, type WaitArgs, type WakingWait } from './wake-message.js';
import type { CanonicalEvent, PromptRequest } from '@ohpichamber/agent-contract';
import type { GlobalMessageStreamHub } from '../event-stream/global-hub.js';
import type { createCanonicalSessionService } from '../ohpichamber-sessions/canonical-session-service.js';
import type { Application, Response } from '../shared/http-contracts.js';

const FILE_NAME = 'extension-waits.json';
const FILE_VERSION = 1;
const MAX_WAITS = 200;
const MAX_WAITS_PER_SESSION = 20;
const QUIET_MS = 500;
const RETRY_BASE_DELAY_MS = 2_000;
const RETRY_MAX_DELAY_MS = 60_000;
const MAX_DELIVERY_FAILURES = 8;
const BUSY_RECHECK_MS = 5_000;
const KEEP_SESSION_MODEL: PromptRequest['options'] = { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null };
const CHECK_FAILURE_LIMIT_MS = 6 * 60 * 60_000;

const sessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{4,128}$/);
const argsSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
const waitSchema = z.object({
  id: z.string().regex(/^wait_[A-Za-z0-9-]{8,64}$/),
  sessionID: sessionIdSchema,
  directory: z.string().min(1).nullable(),
  guestId: z.string().min(1).nullable(),
  extensionName: z.string().min(1).nullable().catch(null),
  type: z.string().min(1),
  title: z.string().min(1),
  label: z.string().min(1).nullable(),
  args: argsSchema,
  state: JsonValueSchema,
  startedAt: z.number().finite().nonnegative(),
  nextCheckAt: z.number().finite().nonnegative(),
  failingSince: z.number().finite().nonnegative().nullable().catch(null),
  wake: z.object({
    outcome: z.enum(['fired', 'ended']),
    summary: z.string().min(1),
    messageID: z.string().nullable(),
  }).nullable(),
});
const storedFileSchema = z.object({ revision: z.number().int().nonnegative().optional(), waits: z.array(z.unknown()) });
const errorCodeSchema = z.object({ code: z.string() });
const runActiveRefusalSchema = z.object({ code: z.literal('RUN_ACTIVE'), refusalVerified: z.literal(true) });

export type Wait = Omit<z.output<typeof waitSchema>, 'args'> & { args: WaitArgs };
type WaitTimer = ReturnType<typeof setTimeout>;
type Release = () => void;
type WaitEventHub = Pick<GlobalMessageStreamHub, 'subscribeEvent' | 'subscribeStatus' | 'retainSession'>;

export interface PublicWait {
  waitId: string;
  sessionID: string;
  directory: string | null;
  source: string;
  extension: string;
  title: string;
  label: string | null;
  args: WaitArgs;
  startedAt: number;
  status: 'waking' | 'waiting';
}

export interface PublicWaitSource {
  source: string;
  extension: string;
  title: string;
  description: string;
  params: Record<string, WaitParam>;
}

export interface WaitsSnapshot {
  revision: number;
  waits: PublicWait[];
}

export interface StartWaitInput {
  sessionID: unknown;
  directory: string | null | undefined;
  source: unknown;
  args: unknown;
}

export interface StopWaitInput {
  sessionID: unknown;
  waitId?: unknown;
}

export interface WaitsOptions {
  sessionService: Pick<ReturnType<typeof createCanonicalSessionService>, 'send'> & Partial<Pick<ReturnType<typeof createCanonicalSessionService>, 'open' | 'steer'>>;
  persistPath?: string;
  dataDir: string;
  broadcastUiEvent?: ((event: {
    type: 'ohpichamber:extension-waits.updated';
    properties: WaitsSnapshot & { sessionID: string };
  }) => void) | null;
  isSessionArchived?: (sessionID: string) => boolean | Promise<boolean>;
  now?: () => number;
  createId?: () => string;
  timers?: { setTimeout: (callback: () => void, delay: number) => WaitTimer; clearTimeout: (timer: WaitTimer) => void };
  quietMs?: number;
  retryDelayMs?: (failures: number) => number;
  warn?: (...args: unknown[]) => void;
  scriptWaitsEnabled?: () => boolean | Promise<boolean>;
}

const failureMessage = (cause: Parameters<typeof controlErrorFields>[0]) => {
  const message = controlErrorFields(cause)?.message;
  return isString(message) ? message : undefined;
};
const failureStatus = (cause: Parameters<typeof controlErrorFields>[0]) => {
  const fields = controlErrorFields(cause);
  return fields?.statusCode ?? fields?.status;
};
const isWakingWait = (wait: Wait): wait is Wait & WakingWait => Boolean(wait.wake);

const parse = <S extends z.ZodType>(schema: S, value: Parameters<S['safeParse']>[0]): z.output<S> | null => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const parseJson = (text: string) => {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
};

const httpError = (message: string, status: number) => Object.assign(new Error(message), { status });

const retryDelay = (failures: number) => Math.min(RETRY_BASE_DELAY_MS * 2 ** Math.max(failures - 1, 0), RETRY_MAX_DELAY_MS);

const minutesText = (minutes: WaitArgs[string]) => (minutes === 1 ? '1 minute' : `${minutes} minutes`);

const toPublicWait = (wait: Wait): PublicWait => ({
  waitId: wait.id,
  sessionID: wait.sessionID,
  directory: wait.directory,
  source: wait.type,
  extension: wait.extensionName ?? TIMER.extension,
  title: wait.title,
  label: wait.label,
  args: { ...wait.args },
  startedAt: wait.startedAt,
  status: wait.wake ? 'waking' : 'waiting',
});

export function createWaitsRuntime({
  persistPath: _persistPath,
  sessionService,
  dataDir,
  broadcastUiEvent = null,
  isSessionArchived = () => false,
  now = Date.now,
  createId = () => randomUUID(),
  timers = { setTimeout, clearTimeout },
  quietMs = QUIET_MS,
  retryDelayMs = retryDelay,
  warn = (...args) => console.warn(...args),
  scriptWaitsEnabled = async () => false,
}: WaitsOptions) {
  const filePath = path.join(dataDir, FILE_NAME);
  const waits = new Map<string, Wait>();
  let revision = 0;
  const legacyWaits: unknown[] = [];
  let loadPromise: Promise<void> | null = null;
  let writePromise = Promise.resolve();
  let stopped = false;
  let checkTimer: WaitTimer | null = null;
  const checking = new Set<string>();
  const wakeTimers = new Map<string, WaitTimer>();
  const delivering = new Set<string>();
  const deferred = new Set<string>();
  const deliveryFailures = new Map<string, number>();
  const reservations = new Map<string, number>();
  const deletedSessions = new Set<string>();
  let reservedTotal = 0;
  let eventHub: WaitEventHub | null = null;
  let unsubscribeEvent: Release | undefined;
  let unsubscribeStatus: Release | undefined;
  const observed = new Map<string, Release>();
  const observing = new Set<string>();

  const waitsOf = (sessionID: string) => Array.from(waits.values()).filter((wait) => wait.sessionID === sessionID);
  const hasWake = (sessionID: string) => waitsOf(sessionID).some((wait) => wait.wake);
  const isCurrent = (wait: Wait) => !stopped && waits.get(wait.id) === wait;

  const unobserve = (sessionID: string) => {
    const release = observed.get(sessionID);
    observed.delete(sessionID);
    release?.();
  };

  const observe = (sessionID: string) => {
    if (!eventHub || stopped || observed.has(sessionID) || observing.has(sessionID)) return;
    observing.add(sessionID);
    void retainSessions(eventHub, `waits:${sessionID}`, [sessionID])
      .then((release) => {
        if (stopped || waitsOf(sessionID).length === 0) {
          void release();
          return;
        }
        observed.set(sessionID, release);
        arm(sessionID);
      })
      .catch((error) => warn('[waits] could not observe the session:', failureMessage(error) ?? error))
      .finally(() => observing.delete(sessionID));
  };

  const readFile = async () => {
    let raw;
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch (error) {
      if (parse(errorCodeSchema, error)?.code === 'ENOENT') return { waits: [], legacy: [], revision: 0 };
      throw error;
    }
    const stored = parse(storedFileSchema, parseJson(raw));
    if (!stored) {
      const backup = `${filePath}.corrupt-${now()}`;
      await fs.promises.rename(filePath, backup).catch(() => undefined);
      warn(`[waits] file was unreadable and moved to ${backup}`);
      return { waits: [], legacy: [], revision: 0 };
    }
    const restored: Wait[] = [];
    const legacy: unknown[] = [];
    for (const value of stored.waits) {
      const wait = parse(waitSchema, value);
      if (wait === null) continue;
      if (wait.guestId === null) restored.push(wait);
      else legacy.push(value);
    }
    return { waits: restored, legacy, revision: stored.revision ?? 0 };
  };

  const load = () => {
    if (!loadPromise) {
      loadPromise = readFile()
        .then((stored) => {
          for (const wait of stored.waits) if (!waits.has(wait.id)) waits.set(wait.id, wait);
          legacyWaits.push(...stored.legacy);
          revision = Math.max(revision, stored.revision, now());
        })
        .catch((error) => {
          loadPromise = null;
          throw error;
        });
    }
    return loadPromise;
  };

  const writeWaits = async () => {
    const payload = JSON.stringify({ version: FILE_VERSION, revision, waits: [...Array.from(waits.values()), ...legacyWaits] });
    await fs.promises.mkdir(dataDir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    await fs.promises.rename(tmpPath, filePath);
  };

  const enqueue = <T>(step: () => Promise<T>) => {
    const run = writePromise.then(step);
    writePromise = run.then(() => undefined, () => undefined);
    return run;
  };

  const persist = () => enqueue(writeWaits);

  const broadcast = (sessionIDs: string[]) => {
    for (const sessionID of new Set(sessionIDs)) {
      broadcastUiEvent?.({
        type: 'ohpichamber:extension-waits.updated',
        properties: { revision, sessionID, waits: waitsOf(sessionID).map(toPublicWait) },
      });
    }
  };

  const commit = async (...sessionIDs: string[]) => {
    revision += 1;
    try {
      await persist();
    } finally {
      broadcast(sessionIDs);
    }
  };

  const mutate = (apply: () => Release | null, sessionIDs: string[] = []) => enqueue(async () => {
    const undo = apply();
    if (!undo) return false;
    revision += 1;
    try {
      await writeWaits();
    } catch (error) {
      undo();
      revision += 1;
      broadcast(sessionIDs);
      throw error;
    }
    broadcast(sessionIDs);
    return true;
  });

  const snapshot = (): WaitsSnapshot => ({ revision, waits: Array.from(waits.values(), toPublicWait) });

  const scheduleChecks = () => {
    if (checkTimer) timers.clearTimeout(checkTimer);
    checkTimer = null;
    if (stopped) return;
    let next = Infinity;
    for (const wait of waits.values()) {
      if (!wait.wake && !checking.has(wait.id) && wait.nextCheckAt < next) next = wait.nextCheckAt;
    }
    if (next === Infinity) return;
    checkTimer = timers.setTimeout(() => {
      checkTimer = null;
      runChecks().catch((error) => warn('[waits] checks failed:', failureMessage(error) ?? error));
    }, Math.max(0, next - now()));
    checkTimer.unref?.();
  };

  const endWaits = (ending: Wait[], reason: string) => {
    for (const wait of ending) {
      if (!isCurrent(wait) || wait.wake) continue;
      wait.wake = { outcome: 'ended', summary: reason, messageID: null };
    }
  };

  async function runChecks() {
    if (stopped) return;
    await load();
    await refreshScriptsEnabled();
    const due = Array.from(waits.values()).filter((wait) => !wait.wake && wait.nextCheckAt <= now() && !checking.has(wait.id));
    for (const wait of due) checking.add(wait.id);
    try {
      if (due.length > 0) await checkDue(due);
    } finally {
      for (const wait of due) checking.delete(wait.id);
    }
    if (stopped) return;
    if (due.length > 0) {
      const waking = due.filter((wait) => isCurrent(wait) && wait.wake).map((wait) => wait.sessionID);
      await (waking.length > 0 ? commit(...waking) : persist()).catch((error) => {
        const count = due.filter((wait) => isCurrent(wait) && wait.wake).length;
        warn(`[waits] the outcome of ${count} wait(s) stays in memory until a later write saves it:`, failureMessage(error) ?? error);
      });
      for (const sessionID of waking) arm(sessionID, 0);
    }
    scheduleChecks();
  }

  let scriptsEnabledNow = false;
  const refreshScriptsEnabled = async () => {
    scriptsEnabledNow = await Promise.resolve(scriptWaitsEnabled()).catch(() => false) === true;
  };

  const builtIns = createBuiltInWaits({
    now,
    createId,
    endWait: (wait, reason) => endWaits([wait], reason),
    failingReason: 'every check of it failed for six hours',
    failureLimitMs: CHECK_FAILURE_LIMIT_MS,
    warn,
    scriptsEnabled: () => scriptsEnabledNow,
  });

  const checkDue = async (dueWaits: Wait[]) => {
    builtIns.markTimers(dueWaits);
    await builtIns.checkScripts(dueWaits);
  };

  const clearWakeTimer = (sessionID: string) => {
    const timer = wakeTimers.get(sessionID);
    if (timer) timers.clearTimeout(timer);
    wakeTimers.delete(sessionID);
  };

  const arm = (sessionID: string, delayMs = quietMs) => {
    if (stopped || !hasWake(sessionID)) return;
    clearWakeTimer(sessionID);
    const timer = timers.setTimeout(() => {
      wakeTimers.delete(sessionID);
      deliver(sessionID).catch((error) => warn('[waits] wake failed:', failureMessage(error) ?? error));
    }, Math.max(0, delayMs));
    timer.unref?.();
    wakeTimers.set(sessionID, timer);
  };

  const drop = async (...ending: Wait[]) => {
    const [first] = ending;
    if (!first) return;
    const { sessionID } = first;
    let removed;
    try {
      removed = await mutate(() => {
        const current = ending.filter(isCurrent);
        if (current.length === 0) return null;
        const before = Array.from(waits);
        for (const wait of current) waits.delete(wait.id);
        return () => {
          waits.clear();
          for (const [id, wait] of before) waits.set(id, wait);
        };
      }, [sessionID]);
    } catch (error) {
      scheduleChecks();
      if (hasWake(sessionID) && !wakeTimers.has(sessionID)) arm(sessionID);
      throw error;
    }
    if (!removed) return;
    for (const wait of ending) deliveryFailures.delete(wait.id);
    if (!hasWake(sessionID)) clearWakeTimer(sessionID);
    else if (!wakeTimers.has(sessionID)) arm(sessionID);
    if (waitsOf(sessionID).length === 0) {
      unobserve(sessionID);
      deletedSessions.delete(sessionID);
    }
    scheduleChecks();
  };

  const retry = (wait: Wait, cause: string): Promise<void> | undefined => {
    if (!isCurrent(wait)) return undefined;
    const count = (deliveryFailures.get(wait.id) ?? 0) + 1;
    deliveryFailures.set(wait.id, count);
    if (count >= MAX_DELIVERY_FAILURES) {
      warn(`[waits] giving up waking ${wait.sessionID}: ${cause}`);
      return drop(wait);
    }
    arm(wait.sessionID, retryDelayMs(count));
    return undefined;
  };

  const settle = (wait: Wait, ...ending: Wait[]) => drop(...ending).catch((error) => retry(wait, `the wait could not be removed: ${failureMessage(error) ?? error}`));

  async function deliver(sessionID: string) {
    if (delivering.has(sessionID)) {
      deferred.add(sessionID);
      return;
    }
    const wait = waitsOf(sessionID).find(isWakingWait);
    if (stopped || !wait) return;
    delivering.add(sessionID);
    try {
      await attemptWake(wait);
    } finally {
      delivering.delete(sessionID);
      if (deferred.delete(sessionID)) arm(sessionID);
    }
  }

  async function attemptWake(wait: Wait & WakingWait) {
    const { sessionID } = wait;
    observe(sessionID);
    const archived = await Promise.resolve(isSessionArchived(sessionID)).catch(() => false) === true;
    if (!isCurrent(wait)) return undefined;
    if (archived) return settle(wait, ...waitsOf(sessionID));
    if (!wait.wake.messageID) {
      const messageID = randomUUID();
      try {
        await mutate(() => {
          const { wake } = wait;
          if (!isCurrent(wait) || !wake || wake.messageID) return null;
          wake.messageID = messageID;
          return () => {
            if (wake.messageID === messageID) wake.messageID = null;
          };
        });
      } catch (error) {
        return retry(wait, `the wake could not be saved: ${failureMessage(error) ?? error}`);
      }
      if (!isCurrent(wait) || !wait.wake.messageID) return undefined;
    }
    const request: PromptRequest = {
      input: { text: '', attachments: [], context: [{ kind: 'synthetic', text: buildWakeMessage(wait).text }] },
      options: KEEP_SESSION_MODEL,
    };
    try {
      await sessionService.send(sessionID, request, wait.wake.messageID);
    } catch (error) {
      if (failureStatus(error) === 404) return settle(wait, ...waitsOf(sessionID));
      if (runActiveRefusalSchema.safeParse(error).success) {
        if (sessionService.steer) {
          const steerCommandId = createHash('sha256').update(`extension-wait-steer:${wait.wake.messageID}`).digest('hex');
          try {
            await sessionService.steer(sessionID, { request }, steerCommandId);
            return settle(wait, wait);
          } catch (steerError) {
            const steerStatus = failureStatus(steerError);
            const steerCode = parse(errorCodeSchema, steerError)?.code;
            if (steerStatus === 404 && steerCode !== 'RUN_NOT_FOUND') return settle(wait, ...waitsOf(sessionID));
            if (steerCode !== 'RUN_NOT_FOUND') return retry(wait, failureMessage(steerError) ?? String(steerError));
          }
        }
        try {
          await mutate(() => {
            if (!isCurrent(wait)) return null;
            const previous = wait.wake.messageID;
            wait.wake.messageID = null;
            return () => { wait.wake.messageID = previous; };
          });
        } catch (writeError) {
          return retry(wait, failureMessage(writeError) ?? String(writeError));
        }
        arm(sessionID, BUSY_RECHECK_MS);
        return undefined;
      }
      return retry(wait, failureMessage(error) ?? String(error));
    }
    return settle(wait, wait);
  }

  const requireSession = (rawSessionID: StartWaitInput['sessionID'], action: string) => {
    const sessionID = parse(sessionIdSchema, rawSessionID);
    if (!sessionID) throw httpError(`${action} must be called from a session`, 400);
    return sessionID;
  };

  const listWaits = async (rawSessionID: StartWaitInput['sessionID']) => {
    const sessionID = requireSession(rawSessionID, 'wait.list');
    await load();
    await refreshScriptsEnabled();
    const sources: PublicWaitSource[] = builtIns.sources().filter((entry) => entry.source !== SCRIPT_SOURCE || scriptsEnabledNow);
    return { waiting: waitsOf(sessionID).map(toPublicWait), sources };
  };

  const startWait = async ({ sessionID: rawSessionID, directory, source, args: rawArgs }: StartWaitInput) => {
    const sessionID = requireSession(rawSessionID, 'wait.start');
    const name = isString(source) ? source.trim() : '';
    if (name === SCRIPT_SOURCE) await refreshScriptsEnabled();
    if (name === SCRIPT_SOURCE && !scriptsEnabledNow) {
      throw httpError('Script waits are turned off. Tell the user: script waits run code the agent writes on this machine, so they stay off until the user turns them on in Settings > General > OhPiChamber Tools.', 403);
    }
    if (name === TIMER_SOURCE) return startTimer({ sessionID, directory, rawArgs });
    const builtInPrepare = builtIns.prepare(name, { sessionID, directory, rawArgs });
    if (builtInPrepare) {
      await load();
      const release = reserve(sessionID);
      try {
        const prepared = builtInPrepare();
        if (deletedSessions.has(sessionID)) throw httpError('The session was deleted while the wait was starting', 404);
        return await keepWait(prepared.record, release, prepared.next);
      } finally {
        release();
      }
    }
    throw httpError('source must be "timer" or "script" as wait.list names it', 400);
  };

  const parseArgs = (params: Parameters<typeof waitArgsSchema>[0], rawArgs: StartWaitInput['args']) => {
    const given = isString(rawArgs) ? parseJson(rawArgs) ?? rawArgs : rawArgs;
    const args = waitArgsSchema(params).safeParse(given ?? {});
    if (!args.success) throw httpError(args.error.issues[0]?.message ?? 'args do not match the wait\'s params', 400);
    return args.data;
  };

  const startTimer = async ({ sessionID, directory, rawArgs }: { sessionID: string; directory: StartWaitInput['directory']; rawArgs: unknown }) => {
    const args = parseArgs(TIMER.params, rawArgs);
    const minutes = z.number().int().min(1).max(TIMER_MINUTES_MAX).safeParse(args.minutes);
    if (!minutes.success) throw httpError(`minutes must be a whole number from 1 to ${TIMER_MINUTES_MAX}`, 400);
    await load();
    const release = reserve(sessionID);
    try {
      const startedAt = now();
      const record: Wait = {
        id: `wait_${createId()}`,
        sessionID,
        directory: directory || null,
        guestId: null,
        extensionName: null,
        type: TIMER_SOURCE,
        title: TIMER.title,
        label: `${minutes.data} min`,
        args,
        state: null,
        startedAt,
        nextCheckAt: startedAt + minutes.data * 60_000,
        failingSince: null,
        wake: null,
      };
      return await keepWait(record, release, `A message arrives in this session in ${minutesText(minutes.data)}. One wake ends the wait: call wait.start again to keep waiting. End your turn now if you have nothing else to do; never wait with a sleep loop.`);
    } finally {
      release();
    }
  };

  const reserve = (sessionID: string) => {
    const held = reservations.get(sessionID) ?? 0;
    if (waitsOf(sessionID).length + held >= MAX_WAITS_PER_SESSION) {
      throw httpError(`This session already waits on ${MAX_WAITS_PER_SESSION} things; stop one with wait.stop first`, 409);
    }
    if (waits.size + reservedTotal >= MAX_WAITS) throw httpError(`OhPiChamber already follows ${MAX_WAITS} waits; try again once some have ended`, 409);
    reservations.set(sessionID, held + 1);
    reservedTotal += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      reservedTotal -= 1;
      const left = (reservations.get(sessionID) ?? 1) - 1;
      if (left > 0) reservations.set(sessionID, left);
      else reservations.delete(sessionID);
    };
  };

  const keepWait = async (record: Wait, release: Release, next: string) => {
    try {
      await mutate(() => {
        release();
        waits.set(record.id, record);
        return () => {
          waits.delete(record.id);
        };
      }, [record.sessionID]);
    } catch (error) {
      throw httpError(`OhPiChamber could not save the wait, so it is not waiting: ${failureMessage(error) ?? error}`, 500);
    }
    observe(record.sessionID);
    scheduleChecks();
    return { waiting: toPublicWait(record), next };
  };

  const stopWaits = async (rawSessionID: StopWaitInput['sessionID'], waitId?: StopWaitInput['waitId']) => {
    const sessionID = requireSession(rawSessionID, 'wait.stop');
    await load();
    const every = waitId === undefined || waitId === null || waitId === '';
    const ending = waitsOf(sessionID).filter((wait) => every || wait.id === waitId);
    if (!every && ending.length === 0) throw httpError(`This session has no wait ${waitId}; wait.list names its waits`, 404);
    try {
      await drop(...ending);
    } catch (error) {
      throw httpError(`OhPiChamber could not save the stop, so the wait goes on: ${failureMessage(error) ?? error}`, 500);
    }
    return { waiting: waitsOf(sessionID).map(toPublicWait), stopped: ending.length };
  };

  const processCanonicalEvent = (event: CanonicalEvent) => {
    if (stopped) return;
    if (event.type === 'session.deleted') {
      for (const sessionID of event.deletedSessionIds) {
        deletedSessions.add(sessionID);
        void drop(...waitsOf(sessionID)).catch((error) => {
          warn('[waits] waits of the deleted session could not be removed:', failureMessage(error) ?? error);
        });
      }
      return;
    }
    if ((event.type === 'session.status' && event.runtimeStatus === 'idle')
      || event.type === 'run.completed' || event.type === 'run.failed' || event.type === 'run.cancelled') arm(event.sessionId);
  };

  const start = (globalEventHub: WaitEventHub) => {
    eventHub = globalEventHub;
    unsubscribeEvent = globalEventHub.subscribeEvent(processCanonicalEvent);
    unsubscribeStatus = globalEventHub.subscribeStatus((hubStatus: { type: string; sessionId: string }) => {
      if (hubStatus?.type !== 'connect') return;
      arm(hubStatus.sessionId);
    });
    void load()
      .then(() => {
        scheduleChecks();
        for (const sessionID of new Set(Array.from(waits.values(), (wait) => wait.sessionID))) {
          observe(sessionID);
          arm(sessionID);
        }
      })
      .catch((error) => warn('[waits] failed to load waits:', failureMessage(error) ?? error));
  };

  const stop = () => {
    stopped = true;
    unsubscribeEvent?.();
    unsubscribeStatus?.();
    for (const sessionID of observed.keys()) unobserve(sessionID);
    if (checkTimer) timers.clearTimeout(checkTimer);
    checkTimer = null;
    for (const timer of wakeTimers.values()) timers.clearTimeout(timer);
    wakeTimers.clear();
  };

  return {
    load,
    snapshot,
    listWaits,
    startWait,
    stopWaits,
    runChecks,
    start,
    stop,
    flush: () => writePromise,
  };
}

export function registerWaitsRoutes(app: Application, runtime: ReturnType<typeof createWaitsRuntime>) {
  const respondError = (res: Response, cause: Parameters<typeof controlErrorFields>[0], fallback: string) => {
    controlErrorProblem(res, cause, fallback);
  };

  app.get('/api/extension-waits', async (_req, res) => {
    try {
      await runtime.load();
      res.json(runtime.snapshot());
    } catch (error) {
      respondError(res, error, 'Failed to load waits');
    }
  });

  app.delete('/api/extension-waits/sessions/:sessionID', async (req, res) => {
    try {
      const waitId = isString(req.query.waitId) ? req.query.waitId : undefined;
      res.json(await runtime.stopWaits(req.params.sessionID, waitId));
    } catch (error) {
      respondError(res, error, 'Failed to stop waiting');
    }
  });
}
