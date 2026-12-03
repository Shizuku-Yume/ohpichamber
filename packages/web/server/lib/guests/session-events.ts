import { randomUUID } from 'node:crypto';

import {
  SESSION_EVENTS_IDLE_MS,
  SESSION_EVENTS_PATH,
  SESSION_EVENTS_WIRE_VERSION,
  SESSION_EVENT_PENDING_MAX,
  SESSION_EVENT_REPLY_MAX,
  SESSION_EVENT_TIMEOUT_MS,
  isGuestApproved,
  requestedGuestCapabilities,
} from 'ohpichamber-sdk';
import { sessionEventResultSchema } from 'ohpichamber-sdk/schemas';
import { SessionSnapshotSchema } from '@openchamber/agent-contract';

import type { CanonicalEvent, SessionSnapshot } from '@openchamber/agent-contract';
import type {
  GuestSessionEventContent,
  GuestSessionEventRequest,
  GuestSessionEventType,
  GuestSessionLinkedItem,
  GuestFormField,
} from 'ohpichamber-sdk';
import type { GlobalMessageStreamHub } from '../event-stream/global-hub.js';
import type { GuestRecord } from './contracts.js';
import type { proxyGuestServiceRequest } from './service.js';
import type { createOpenChamberSessionService } from '../openchamber-sessions/routes.js';
import type { SessionMetadata } from '../openchamber-sessions/session-metadata-store.js';

/**
 * Session events for extension services (`contributes.sessionEvents`): the
 * server-side subscriber that turns the canonical Agent Service event stream
 * into one HTTP request per event per subscribed service, with no window
 * involved.
 *
 * The catalog is the authority, never an event: a guest receives an event
 * when, at delivery time, it is enabled, fully approved with an effective
 * `service` grant, and declares that event type; the text of the event
 * (`content`) goes only to a guest holding `transcript`. Which projects an
 * extension acts on is its own business: every project's events are sent,
 * each with its directory.
 *
 * Observation: the hub only reads a session's stream while something leases
 * it, so the runtime holds one lease (`session-events`) per observed session
 * — never counted per prompt. The lease attaches when a run is accepted at
 * the real dispatch boundary (`runAccepted`, wired in the direct send/create
 * path and in the queue's dispatch), with the hub's snapshot cursor taken
 * before the dispatch so a `run.started` that lands first is never lost; a
 * steer or follow-up rides the observed session's existing lease. The lease
 * is released from authoritative state, never from enumerated terminal
 * paths: a sweep (alive only while a lease or deferral exists) reads the
 * observed snapshots and releases a session whose snapshot is idle with no
 * deferred turn end, re-evaluating deferrals whose children are settled per
 * the workspace listing. Host-originated facts (creation, archive, deletion,
 * page waits) reach the runtime through the Host routes with their project
 * directory; only the canonical stream needs the lease.
 *
 * `turn-finished` means the session waits for nothing: no running subagent
 * (a canonical listing of the workspace), no open approval, question or page
 * (tracked here from the requested/resolved events), no goal driving the
 * session and no auto-review step. Its reply is the reply of the run that
 * completed — the turn bound to `run.completed`'s `runId`, including when the
 * announcement waited on detached children. One delivery per turn end, at
 * most once: a second terminal completion within
 * `SESSION_EVENT_IDLE_DEDUPE_MS` with no turn start (a `run.started`) between
 * them is dropped, `run.cancelled` (the user stopped the turn) announces
 * nothing and drops the turn's open asks, and a completion that announced
 * consumes the deferral, so a later terminal child frame cannot announce the
 * same turn end again.
 *
 * Delivery is per guest, in order, one request in flight, at most once, with
 * no persistence: a failure drops that guest's events for
 * `SESSION_EVENT_FAILURE_BACKOFF_MS` (they are time-sensitive, and a flood
 * after recovery would be stale), while a guest that is not eligible right
 * now (paused, removed, approval withdrawn, the host shutting down) drops its
 * queue with no log and no backoff. The one exception: a `NO_SERVICE` for a
 * guest the catalog still lists as a subscriber means its service entry is
 * missing or outside the package, and that is said once. Nothing here logs
 * event content.
 */

/** After a failed delivery a guest's events are dropped for this long. */
export const SESSION_EVENT_FAILURE_BACKOFF_MS = 30_000;
/** A second terminal completion of one session within this window is the same turn end. */
export const SESSION_EVENT_IDLE_DEDUPE_MS = 5_000;
/** A permission request is announced only when it is still open this long after it was asked. */
export const SESSION_EVENT_PERMISSION_DEBOUNCE_MS = 500;
/** A second archive of one session within this window, with no restore between, is the same archive. */
export const SESSION_EVENT_ARCHIVE_DEDUPE_MS = 5_000;

const TRACKED_SESSIONS_MAX = 2_000;
const DELIVERED_PERMISSIONS_MAX = 2_000;
const RESULT_MAX = 4_096;
/** One free-text field of event content never exceeds this (approval summaries are 200; the wire picks its own). */
export const SESSION_EVENT_TEXT_MAX = 2_000;
/** A preparation read that takes longer cannot stall the ordered flush; the event is prepared with what is known. */
export const SESSION_EVENT_PROBE_TIMEOUT_MS = 5_000;
/** Linked items per event, so metadata corruption cannot grow a request without bound. */
const SESSION_EVENT_LINKED_MAX = 32;
/** Proxy failures that mean "not a subscriber right now", never a broken service. */
const INELIGIBLE_CODES = new Set(['NO_SERVICE', 'DISABLED', 'CANCELLED']);
/** The hub lease key this runtime holds on an observed session (one per session, never counted per prompt). */
export const SESSION_EVENTS_LEASE_KEY = 'session-events';
/** How often the sweep re-reads observed sessions; alive only while a lease or deferral exists. */
export const SESSION_EVENT_SWEEP_INTERVAL_MS = 15_000;
/** Retained bookkeeping (deleted ids, announced ids) never grows past this; newest entries are never the victim. */
export const SESSION_EVENT_RETAINED_MAX = 1_000;

/**
 * `sessions.answerForm` (`service-host-schemas.ts`) bounds what a service can
 * write back: answer keys at 256 chars, each multiselect value at 1,000, at
 * most 100 selected values, and each single value at 64,000. An advertised
 * field or option outside these limits could never be answered, so it is
 * omitted from the announcement rather than truncated — truncating an
 * identifier would corrupt the answer written against it.
 */
export const SESSION_EVENT_FORM_KEY_MAX = 256;
export const SESSION_EVENT_FORM_OPTION_VALUE_MAX = 1_000;
export const SESSION_EVENT_FORM_OPTIONS_MAX = 100;

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * One line of at most `max` characters, control characters stripped: free
 * text crosses a process boundary into a service log or a notification, and a
 * newline in it would forge entries there.
 */
const capText = (value: string, max = SESSION_EVENT_TEXT_MAX): string => {
  // Filtered by code point rather than a control-character regex: intentional
  // and obvious, and the linter's control-regex guard does not apply.
  let clean = '';
  let lastWasSpace = false;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    const printable = code > 31 && code !== 127;
    if (printable && !(character === ' ' && lastWasSpace)) clean += character;
    else if (!printable && !lastWasSpace) clean += ' ';
    lastWasSpace = !printable || character === ' ';
  }
  clean = clean.trim();
  return clean.length > max ? clean.slice(0, max) : clean;
};

type SessionEventGuestRecord = GuestRecord & {
  sessionEvents: NonNullable<GuestRecord['sessionEvents']>;
  capabilityGrants: NonNullable<GuestRecord['capabilityGrants']>;
};

/** Whether a catalog row receives session events at all; the runtime asks again on every event. */
export const isSessionEventSubscriber = (guest: GuestRecord | null | undefined): guest is SessionEventGuestRecord => {
  const granted = Array.isArray(guest?.capabilityGrants) ? guest.capabilityGrants : [];
  return Boolean(guest)
    && guest?.enabled !== false
    && Array.isArray(guest?.sessionEvents?.events)
    && granted.includes('service')
    && isGuestApproved({ requested: requestedGuestCapabilities(guest ?? {}), granted });
};

type EventScope = { cwd?: string | undefined } | null | undefined;

type ProxyRequest = Omit<Parameters<typeof proxyGuestServiceRequest>[0], 'service'> & { service: GuestRecord['service'] };

export interface SessionEventsOptions {
  listGuests: () => Promise<GuestRecord[]>;
  proxyServiceRequest: (request: ProxyRequest) => ReturnType<typeof proxyGuestServiceRequest>;
  persistPath: string;
  sessionService: Pick<ReturnType<typeof createOpenChamberSessionService>, 'open' | 'list'>;
  fetchLastAssistantMessageText: (sessionId: string, messageId: string | undefined, maxLength: number) => Promise<string>;
  readSessionMetadata?: ((sessionId: string) => SessionMetadata | null | undefined | Promise<SessionMetadata | null | undefined>) | null;
  isPermissionAutoAnswered?: (sessionId: string, permissionId: string, directory: string | null) => Promise<boolean> | boolean;
  isInAutoReview?: (sessionId: string, turnEndedAt: number) => boolean;
  now?: () => number;
  timers?: { setTimeout: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>; clearTimeout: (timer: ReturnType<typeof setTimeout>) => void };
  createId?: () => string;
  warn?: (...args: unknown[]) => void;
}

export interface PreparedSessionEvent {
  guest: SessionEventGuestRecord;
  type: GuestSessionEventType;
  body: string;
  /** True when the serialized request carries `content` (transcript-gated text). */
  hasContent: boolean;
}

interface SessionEventQueue {
  guest: SessionEventGuestRecord;
  items: Array<{ type: GuestSessionEventType; body: string; hasContent: boolean }>;
  running: boolean;
  backoffUntil: number;
  warnedFull: boolean;
  warnedNoService: boolean;
}

interface SessionCacheEntry {
  at: number;
  pending?: Promise<SessionSnapshot | null>;
  parentId?: string | null;
  title?: string | null;
}

type SessionAsk = Extract<GuestSessionEventContent, { type: 'question-asked' }>['ask'];


const bound = <T>(map: Map<string, T>) => {
  if (map.size >= TRACKED_SESSIONS_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
};

/** Bounded insertion for the retained id sets: the oldest entry leaves first, the newest insertion is never the victim. */
const boundSet = <T>(set: Set<T>, max = SESSION_EVENT_RETAINED_MAX) => {
  while (set.size >= max) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
};

/** The stored link entries, identifiers and the link only; an entry without them is left out. */
const linkedItemsOf = (metadata: SessionMetadata | null | undefined): GuestSessionLinkedItem[] => {
  const openchamber = metadata?.openchamber;
  if (!openchamber || typeof openchamber !== 'object') return [];
  const linked = (openchamber as Record<string, unknown>).linked_issues;
  if (!Array.isArray(linked)) return [];
  const items: GuestSessionLinkedItem[] = [];
  for (const entry of linked) {
    if (items.length >= SESSION_EVENT_LINKED_MAX) break;
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (!isText(record.id) || !isText(record.kind) || !isText(record.url)) continue;
    const item: GuestSessionLinkedItem = { id: capText(record.id), kind: capText(record.kind), url: capText(record.url) };
    if (isText(record.provider)) item.provider = capText(record.provider);
    if (isText(record.identifier)) item.identifier = capText(record.identifier);
    if (Number.isSafeInteger(record.number)) item.number = record.number as number;
    items.push(item);
  }
  return items;
};

type AskControl = {
  id: string;
  question?: string | undefined;
  header?: string | undefined;
  context?: string | undefined;
  options: Array<{ label: string; displayLabel?: string | undefined; disabled?: boolean | undefined }>;
  multi?: boolean | undefined;
  required?: boolean | undefined;
  allowCustom?: boolean | undefined;
};

/**
 * What a service needs to ask a control elsewhere and answer it
 * (`GuestFormField`). OMP's ask controls map onto the form contract: a
 * multi-select control is a `multiselect`, any other control a `string`,
 * whose options carry the choices when it has them.
 *
 * `key` and the option value are the identifiers an answer is written
 * against — capping them would corrupt the answer, so they go out unchanged.
 * But they must stay answerable through `sessions.answerForm`: a key longer
 * than `SESSION_EVENT_FORM_KEY_MAX` or an option value longer than
 * `SESSION_EVENT_FORM_OPTION_VALUE_MAX` can never be written back, so the
 * field or the option is omitted rather than advertised as a dead end;
 * options beyond `SESSION_EVENT_FORM_OPTIONS_MAX` are omitted for the same
 * reason (the answer route accepts at most that many selections). Disabled
 * options are never advertised: they are presentation inert choices the
 * canonical answer validation rejects. Display text (`title`, `description`,
 * option `label`) is capped free text, never an identifier. The full control
 * always remains answerable in the session's UI.
 */
const formFieldOf = (control: AskControl): GuestFormField | null => {
  if (control.id.length > SESSION_EVENT_FORM_KEY_MAX) return null;
  const options: Array<{ value: string; label: string }> = [];
  for (const option of control.options) {
    if (options.length >= SESSION_EVENT_FORM_OPTIONS_MAX) break;
    if (!isText(option?.label)) continue;
    if (option.disabled === true) continue;
    if (option.label.length > SESSION_EVENT_FORM_OPTION_VALUE_MAX) continue;
    options.push({ value: option.label, label: capText(isText(option.displayLabel) ? option.displayLabel : option.label) });
  }
  // Canonical answer validation (`interaction/manager.ts`) treats a
  // single-choice control as required unless `required === false`; the
  // advertised default must match it, or a service that follows the event and
  // omits the field answers 400 against the session's real form.
  const required = control.multi === true ? control.required === true : control.required !== false;
  return {
    key: control.id,
    type: control.multi === true ? 'multiselect' : 'string',
    title: capText(isText(control.header) ? control.header : isText(control.question) ? control.question : ''),
    description: isText(control.context) ? capText(control.context) : null,
    required,
    ...(options.length > 0 ? { options } : {}),
    ...(control.multi === true && control.allowCustom === true ? { custom: true } : {}),
  };
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const errorFields = (cause: unknown): { code: string | undefined; message: string | undefined } => {
  if (!cause || typeof cause !== 'object') return { code: undefined, message: undefined };
  const record = cause as Record<string, unknown>;
  return {
    code: typeof record.code === 'string' ? record.code : undefined,
    message: typeof record.message === 'string' ? record.message : undefined,
  };
};

/**
 * @param deps `listGuests` is the catalog listing (cached by the server);
 * `sessionService` is the canonical session reader used for the turn-end
 * probes (running subagents, active goal) and for the session's title and
 * parent; `readSessionMetadata` is OpenChamber's own session metadata
 * (linked items); `isPermissionAutoAnswered` is the permission-auto-accept
 * runtime's predicate; `isInAutoReview` the auto-review runtime's.
 */
export const createExtensionSessionEvents = ({
  listGuests,
  proxyServiceRequest,
  persistPath,
  sessionService,
  fetchLastAssistantMessageText,
  readSessionMetadata = null,
  isPermissionAutoAnswered = async () => false,
  isInAutoReview = () => false,
  now = Date.now,
  timers = { setTimeout, clearTimeout },
  createId = () => randomUUID(),
  warn = (...args: unknown[]) => console.warn(...args),
}: SessionEventsOptions): ExtensionSessionEventsRuntime => {
  let stopped = false;
  let unsubscribeEvent: (() => boolean) | undefined;
  let eventHub: (Pick<GlobalMessageStreamHub, 'subscribeEvent' | 'retainSession' | 'releaseSession'>) | null = null;

  /** Per session: the asks (`permission:<id>`, `question:<id>`, `page:<id>`) the user has not answered. */
  const openAsks = new Map<string, Set<string>>();
  /** Per `<sessionId>:<requestId>`: the debounce timer of a permission request. */
  const permissionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** `<sessionId>:<requestId>` of every permission request announced or auto-answered, newest last. */
  const deliveredPermissions = new Set<string>();
  /** Per session: its current turn's terminal claim, captured before asynchronous preparation. */
  const lastTerminalAt = new Map<string, { at: number | undefined }>();
  /** Per session: cached snapshot fields (parent, title) for events that need them. */
  const sessionCache = new Map<string, SessionCacheEntry>();
  /**
   * Sessions whose running turn was announced, so a repeated start of one
   * turn is one event. The value is the generation of the mark: a sweep read
   * clears or releases only when no run was marked while it was reading.
   */
  const busySessions = new Map<string, number>();
  let busyGeneration = 0;
  /**
   * Deferred turn ends, keyed by the completing run's id: a run that finished
   * while a detached child still ran owes its announcement once the child
   * settles. Each entry is evaluated under its own in-flight claim and
   * announced at most once (`announcedRuns`); no session-wide slot a second
   * run can overwrite.
   */
  const deferredTurnEnds = new Map<string, { sessionId: string; runId: string; scope: EventScope; evaluating: boolean }>();
  const hasDeferral = (sessionId: string): boolean => {
    for (const deferral of deferredTurnEnds.values()) if (deferral.sessionId === sessionId) return true;
    return false;
  };
  /** Runs whose turn end already announced (bounded): a repeated completion or late settle never re-announces. */
  const announcedRuns = new Set<string>();
  /** Runs whose evaluation is in flight, so a repeated completion of one run never evaluates twice. */
  const evaluatingRuns = new Set<string>();
  /** Runs whose turn start was announced (bounded): whether it came from the accepted receipt or the canonical frame, it is one event per run. */
  const startedRuns = new Set<string>();
  /** Sessions this runtime observes (one lease each, boolean — never counted per prompt). */
  const observedSessions = new Map<string, { lease?: { release: () => Promise<void> | void } | undefined; retaining: boolean }>();
  /** The sweep timer, alive only while a lease or a deferral exists. */
  let sweepTimer: ReturnType<typeof setTimeout> | undefined;
  /** Per session: when its archive was announced, so a repeated archive signal is one event. */
  const archivedSessions = new Map<string, number>();
  /** Sessions already announced as created. */
  const createdSessions = new Map<string, true>();
  /** Sessions already announced as deleted: an id is never reused, so a second deletion report (the Host feed and a canonical frame both name it) is the same fact once. */
  const deletedSessions = new Set<string>();
  /** Per guest: its ordered queue and backoff. */
  const queues = new Map<string, SessionEventQueue>();

  const addAsk = (sessionId: string, key: string) => {
    let asks = openAsks.get(sessionId);
    if (!asks) {
      bound(openAsks);
      asks = new Set();
      openAsks.set(sessionId, asks);
    }
    asks.add(key);
  };

  const removeAsk = (sessionId: string, key: string) => {
    const asks = openAsks.get(sessionId);
    if (!asks) return;
    asks.delete(key);
    if (asks.size === 0) openAsks.delete(sessionId);
  };

  const hasAsk = (sessionId: string, key: string) => Boolean(openAsks.get(sessionId)?.has(key));

  const cancelPermissionTimer = (key: string) => {
    const timer = permissionTimers.get(key);
    if (timer === undefined) return;
    timers.clearTimeout(timer);
    permissionTimers.delete(key);
  };

  /** Every permission the session has open is answered or gone: nothing waits on it any more. */
  const clearPermissionAsks = (sessionId: string) => {
    const asks = openAsks.get(sessionId);
    if (asks) {
      for (const key of [...asks]) if (key.startsWith('permission:')) asks.delete(key);
      if (asks.size === 0) openAsks.delete(sessionId);
    }
    for (const key of [...permissionTimers.keys()]) {
      if (key.startsWith(`${sessionId}:`)) cancelPermissionTimer(key);
    }
  };

  /** Every ask of the session is gone with its turn: nothing waits on it any more. */
  const clearAllAsks = (sessionId: string) => {
    openAsks.delete(sessionId);
    clearPermissionAsks(sessionId);
  };

  /**
   * Drops tracked permissions and questions the session's snapshot no longer
   * lists as pending: their resolve frame never arrived. Page waits are
   * Host-tracked and settle through `pageSettled`, so they stay.
   */
  const reconcileAsks = (sessionId: string, snapshot: SessionSnapshot, known: ReadonlySet<string>) => {
    const asks = openAsks.get(sessionId);
    if (!asks) return;
    // Only asks tracked before the snapshot read began: one ingested while the
    // read was in flight may be missing from it without being resolved.
    for (const key of known) {
      if (key.startsWith('permission:') && !snapshot.approvals.some((approval) => `permission:${approval.approvalId}` === key)) asks.delete(key);
      if (key.startsWith('question:') && !snapshot.questions.some((question) => `question:${question.questionId}` === key)) asks.delete(key);
    }
    if (asks.size === 0) openAsks.delete(sessionId);
  };

  /**
   * Marks a session busy. At the bound, the oldest mark of a session this
   * runtime does not observe goes first; an observed session's mark is never
   * dropped (eviction and release read it), so with every mark observed the
   * unobserved newcomer goes unmarked.
   */
  const markBusy = (sessionId: string) => {
    if (!busySessions.has(sessionId) && busySessions.size >= TRACKED_SESSIONS_MAX) {
      let victim: string | undefined;
      for (const candidate of busySessions.keys()) {
        if (!observedSessions.has(candidate)) { victim = candidate; break; }
      }
      if (victim === undefined) return;
      busySessions.delete(victim);
    }
    busyGeneration += 1;
    busySessions.set(sessionId, busyGeneration);
  };

  const markPermissionDelivered = (key: string) => {
    if (deliveredPermissions.size >= DELIVERED_PERMISSIONS_MAX) {
      const oldest = deliveredPermissions.values().next().value;
      if (oldest !== undefined) deliveredPermissions.delete(oldest);
    }
    deliveredPermissions.add(key);
  };

  /**
   * A preparation read with a deadline: one hung read cannot stall the
   * ordered flush; the event is prepared with what is known (a missed probe
   * counts as its negative answer, exactly like a failed one).
   */
  const withDeadline = async <T, F>(read: Promise<T>, fallback: F): Promise<T | F> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Executor form: the resolver is captured where the timer is armed.
    const deadline = new Promise<F>((resolve) => {
      timer = timers.setTimeout(() => resolve(fallback), SESSION_EVENT_PROBE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([read, deadline]);
    } catch {
      return fallback;
    } finally {
      if (timer !== undefined) timers.clearTimeout(timer);
    }
  };

  /** The auto-answer probe, deadline-bound like every other preparation read: one hung lookup cannot stall the ordered flush. */
  const probePermissionAutoAnswered = (sessionId: string, permissionId: string, directory: string | null): Promise<boolean> =>
    withDeadline(Promise.resolve().then(() => isPermissionAutoAnswered(sessionId, permissionId, directory)), false);

  /**
   * This runtime's own stream observation — one lease per session, boolean.
   * The hub reads a session's stream only while something leases it; a UI,
   * session-assist or queue lease is none of this runtime's business, so a
   * session with a run accepted at the dispatch boundary is leased here under
   * `SESSION_EVENTS_LEASE_KEY` exactly once, and released when its snapshot
   * reads idle with no deferred turn end — from the authoritative snapshot,
   * never from enumerated terminal paths.
   */
  const observeSession = (sessionId: string): void => {
    if (stopped || !eventHub || typeof eventHub.retainSession !== 'function' || !isText(sessionId)) return;
    if (observedSessions.has(sessionId)) return;
    // At the bound, the oldest session with nothing pending is released
    // (through `releaseObservation`, so its hub lease ends too). A busy or
    // deferred session is never evicted: its owed turn end would be lost.
    // With every observed session pending, this run goes unobserved instead.
    if (observedSessions.size >= TRACKED_SESSIONS_MAX) {
      const deferred = new Set([...deferredTurnEnds.values()].map((deferral) => deferral.sessionId));
      let victim: string | undefined;
      for (const candidate of observedSessions.keys()) {
        if (!busySessions.has(candidate) && !deferred.has(candidate)) { victim = candidate; break; }
      }
      if (victim === undefined) return;
      releaseObservation(victim);
    }
    const entry: { lease?: { release: () => Promise<void> | void } | undefined; retaining: boolean } = { retaining: true };
    observedSessions.set(sessionId, entry);
    scheduleSweep();
    // The stream opens at the snapshot cursor the hub already has; frames
    // that landed before this attach replay through it, so a `run.started`
    // that landed before the lease resolved is still seen — and deduplicated
    // at ingestion (`busySessions`) because the direct ingestion path already
    // tracked it.
    void Promise.resolve()
      .then(() => eventHub?.retainSession(sessionId, SESSION_EVENTS_LEASE_KEY))
      .then((lease) => {
        entry.retaining = false;
        if (stopped || observedSessions.get(sessionId) !== entry) {
          void lease?.release?.().catch(() => { void 0; });
          return;
        }
        if (lease) entry.lease = lease;
      })
      .catch(() => {
        entry.retaining = false;
        // A failed retain holds nothing: the session is not observed, so the
        // next accepted run can try again rather than wait on a dead entry.
        if (observedSessions.get(sessionId) === entry) observedSessions.delete(sessionId);
      });
  };

  /** End one session's observation, releasing the hub lease behind it when it has landed. */
  const releaseObservation = (sessionId: string): void => {
    const entry = observedSessions.get(sessionId);
    if (!entry) return;
    observedSessions.delete(sessionId);
    if (entry.lease) void Promise.resolve(entry.lease.release()).catch(() => { void 0; });
  };

  /** True when anything still needs the sweep: an observed session or a pending deferral. */
  const sweepWanted = (): boolean => observedSessions.size > 0 || deferredTurnEnds.size > 0;

  const scheduleSweep = (): void => {
    if (stopped || sweepTimer !== undefined || !sweepWanted()) return;
    sweepTimer = timers.setTimeout(() => {
      sweepTimer = undefined;
      void sweep();
    }, SESSION_EVENT_SWEEP_INTERVAL_MS);
  };

  /**
   * The lease sweeper, alive only while a lease or deferral exists. It heals
   * what terminal bookkeeping cannot: a dropped admission, a completion
   * deduped inside its window, a settle that landed during the probe, two
   * completions while a child runs. Releases come from the authoritative
   * snapshot — idle, no deferred turn end — never from the events that were
   * or were not ingested, and never depend on whether an announcement was
   * admitted.
   */
  const sweep = async (): Promise<void> => {
    if (stopped) return;
    // Deferred turn ends whose children have all settled: re-evaluate once
    // each, keyed by run id.
    for (const [key, deferral] of [...deferredTurnEnds]) {
      if (stopped) break;
      if (deferral.evaluating) continue;
      const markBefore = busySessions.get(deferral.sessionId);
      const snapshot = await fetchSessionSnapshot(deferral.sessionId);
      if (stopped) return;
      // Only a snapshot that was read and parsed may clear the busy mark or
      // drive evaluation: a null read (timeout, error, schema) changes nothing.
      if (!snapshot) continue;
      // A run marked while the read was in flight is newer than the snapshot
      // and keeps its mark.
      if (busySessions.get(deferral.sessionId) !== markBefore) continue;
      const noRun = snapshot.session.activeRunId === null;
      // A read snapshot with no active run overrides a stale busy mark — the
      // same rule the observed loop applies — so a lost terminal frame cannot
      // wedge this deferral's evaluation either.
      if (noRun && markBefore !== undefined) busySessions.delete(deferral.sessionId);
      if (!noRun) continue;
      if (await hasWorkingChildren(deferral.sessionId, snapshot)) continue;
      prepareInOrder(async (admitted) => {
        // Not admitted announces nothing, but the evaluation still ran its
        // course: the claim lifecycle inside `evaluateDeferred` is unaffected.
        if (!admitted) return;
        return evaluateDeferred(deferral.sessionId, null, now(), deferral.runId, key);
      });
    }
    // Observed sessions: only a snapshot that was read and parsed is
    // authoritative. A null read (timeout, error, schema) changes nothing — a
    // busy session keeps its mark and its lease rather than being released
    // mid-run, and a deferred one keeps waiting. "No run" is
    // `activeRunId === null`, which the schema guarantees for both idle and
    // unavailable, so an unavailable snapshot releases too.
    for (const [sessionId] of [...observedSessions]) {
      if (stopped) break;
      const markBefore = busySessions.get(sessionId);
      const snapshot = await fetchSessionSnapshot(sessionId);
      if (stopped) return;
      if (!snapshot) continue;
      // A run marked while the read was in flight is newer than the snapshot:
      // neither its mark nor its lease may go on this read.
      if (busySessions.get(sessionId) !== markBefore) continue;
      const noRun = snapshot.session.activeRunId === null;
      // A read snapshot with no active run overrides a stale busy mark: a
      // terminal frame that never arrived must not pin the lease.
      if (noRun && markBefore !== undefined) busySessions.delete(sessionId);
      if (!noRun) continue;
      if (hasDeferral(sessionId)) continue;
      releaseObservation(sessionId);
    }
    if (sweepWanted()) scheduleSweep();
  };

  /** The session's own snapshot, or null when it could not be read. */
  const fetchSessionSnapshot = async (sessionId: string): Promise<SessionSnapshot | null> => {
    if (stopped) return null;
    try {
      const parsed = SessionSnapshotSchema.safeParse(await withDeadline(sessionService.open(sessionId), null));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };

  /**
   * The session's snapshot fields, cached briefly: a burst of events around a
   * turn end asks for the same record. A session update or deletion during
   * the read invalidates the entry, so a stale read never repopulates it.
   */
  const readSessionSnapshot = async (sessionId: string): Promise<SessionSnapshot | null> => {
    const cached = sessionCache.get(sessionId);
    if (cached?.pending) return cached.pending;
    const loading: SessionCacheEntry = { at: now(), pending: fetchSessionSnapshot(sessionId) };
    bound(sessionCache);
    sessionCache.set(sessionId, loading);
    const record = (await loading.pending) ?? null;
    if (sessionCache.get(sessionId) === loading) {
      if (record) {
        sessionCache.set(sessionId, {
          at: now(),
          parentId: record.session.parentSessionId ?? null,
          title: record.session.title ?? null,
        });
      } else {
        sessionCache.delete(sessionId);
      }
    }
    return record;
  };

  const readMetadata = async (sessionId: string): Promise<SessionMetadata | null> => {
    if (stopped || typeof readSessionMetadata !== 'function') return null;
    return (await withDeadline(Promise.resolve(readSessionMetadata(sessionId)), null)) ?? null;
  };

  const ACTIVE_STATUSES = new Set(['running', 'awaiting_approval', 'awaiting_input']);

  /** True when a subagent of the session still runs; a check that cannot be made counts as "no". */
  const hasWorkingChildren = async (sessionId: string, snapshot: SessionSnapshot | null): Promise<boolean> => {
    if (stopped || !snapshot) return false;
    try {
      const listed = await withDeadline(sessionService.list(snapshot.session.workspaceId), null);
      if (stopped || !listed || !Array.isArray(listed.items)) return false;
      const children = new Map<string, typeof listed.items>();
      for (const item of listed.items) {
        if (!item.parentSessionId) continue;
        children.set(item.parentSessionId, [...(children.get(item.parentSessionId) ?? []), item]);
      }
      const seen = new Set<string>([sessionId]);
      const pending: string[] = [sessionId];
      while (pending.length > 0) {
        const next = pending.shift();
        if (next === undefined) continue;
        for (const child of children.get(next) ?? []) {
          if (ACTIVE_STATUSES.has(child.runtimeStatus)) return true;
          if (seen.has(child.sessionId)) continue;
          seen.add(child.sessionId);
          pending.push(child.sessionId);
        }
      }
      return false;
    } catch {
      return false;
    }
  };

  /** The subscribers to one event type, or null when the catalog cannot be read — never an empty list for a failed read. */
  const readSubscribers = async (type: GuestSessionEventType): Promise<SessionEventGuestRecord[] | null> => {
    if (stopped) return [];
    let guests;
    try {
      guests = await listGuests();
    } catch (error) {
      warn('[session-events] the extension catalog could not be read:', errorFields(error).message ?? error);
      return null;
    }
    if (!Array.isArray(guests)) return [];
    return guests.filter((guest): guest is SessionEventGuestRecord => isSessionEventSubscriber(guest) && guest.sessionEvents.events.includes(type));
  };

  /** Announcements with nothing owed after them treat an unreadable catalog as no subscriber. */
  const subscribersFor = async (type: GuestSessionEventType): Promise<SessionEventGuestRecord[]> => (await readSubscribers(type)) ?? [];

  // `transcript` also covers `sessionControl.content`; this subscription asks on its own.
  const holdsTranscript = (guest: SessionEventGuestRecord) => guest.sessionEvents.content === true && guest.capabilityGrants.includes('transcript');

  interface AnnounceInput {
    type: GuestSessionEventType;
    sessionId: string;
    eventId: string;
    at: number;
    directory: string | null;
    subscribers: SessionEventGuestRecord[];
    permission?: { requestId: string };
    question?: { kind: 'form' | 'page'; id: string };
    snapshot?: SessionSnapshot | null;
    /** Builds the content once for every transcript-holding subscriber; null means the content could not be built whole. */
    contentOf: (snapshot: SessionSnapshot | null) => Promise<GuestSessionEventContent | null>;
  }

  /**
   * Builds the event once for every subscriber of `type` and queues one
   * request per subscriber; `content` is built once, only when a subscriber
   * holds `transcript`, from `contentOf(snapshot)`. When the content cannot
   * be built whole (a reply that cannot be read is not an empty reply), the
   * content-bearing requests are dropped — but subscribers that never asked
   * for content still receive their content-free event, since nothing they
   * were entitled to is missing.
   */
  const announce = async ({ type, sessionId, eventId, at, directory, subscribers, permission, question, snapshot, contentOf }: AnnounceInput): Promise<PreparedSessionEvent[]> => {
    if (stopped) return [];
    const wantsContent = subscribers.some(holdsTranscript);
    const record = snapshot !== undefined ? snapshot : (wantsContent || !sessionCache.get(sessionId)?.parentId) ? await readSessionSnapshot(sessionId) : null;
    if (stopped) return [];
    const parentId = record?.session.parentSessionId ?? sessionCache.get(sessionId)?.parentId ?? null;
    const linked = linkedItemsOf(await readMetadata(sessionId));
    if (stopped) return [];
    const event: GuestSessionEventRequest['event'] = {
      id: eventId,
      type,
      at,
      session: { id: sessionId, parentId },
      project: { directory },
      linked,
    };
    if (permission) event.permission = permission;
    if (question) event.question = question;
    const content = wantsContent ? await contentOf(record) : null;
    if (stopped) return [];
    if (content && typeof content.sessionTitle === 'string') content.sessionTitle = capText(content.sessionTitle);
    const prepared: PreparedSessionEvent[] = [];
    for (const guest of subscribers) {
      const request: GuestSessionEventRequest = { v: SESSION_EVENTS_WIRE_VERSION, requestId: createId(), event };
      const gated = content !== null && holdsTranscript(guest);
      if (content && gated) request.content = content;
      // Content was wanted but could not be built whole: a guest that would
      // receive it loses the event rather than a hole in it; a guest without
      // `transcript` never had a claim on the content and keeps the event.
      if (wantsContent && content === null && holdsTranscript(guest)) continue;
      prepared.push({ guest, type, body: JSON.stringify(request), hasContent: gated });
    }
    return prepared;
  };

  const queueOf = (guest: SessionEventGuestRecord): SessionEventQueue => {
    let queue = queues.get(guest.id);
    if (!queue) {
      queue = { guest, items: [], running: false, backoffUntil: 0, warnedFull: false, warnedNoService: false };
      queues.set(guest.id, queue);
    }
    // The prepared row only seeds a new queue; delivery re-reads the catalog,
    // so a stale preparation never replaces the fresher row delivery set.
    return queue;
  };

  const enqueue = (guest: SessionEventGuestRecord, type: GuestSessionEventType, body: string, hasContent: boolean) => {
    if (stopped) return;
    const queue = queueOf(guest);
    if (queue.backoffUntil > now()) return;
    if (queue.items.length >= SESSION_EVENT_PENDING_MAX) {
      if (!queue.warnedFull) {
        warn(`[session-events] ${guest.id}: more than ${SESSION_EVENT_PENDING_MAX} events are waiting for its service; newer ones are dropped until it catches up`);
        queue.warnedFull = true;
      }
      return;
    }
    queue.items.push({ type, body, hasContent });
    void pump(queue);
  };

  const fail = (queue: SessionEventQueue, type: GuestSessionEventType, reason: string) => {
    queue.items.length = 0;
    queue.backoffUntil = now() + SESSION_EVENT_FAILURE_BACKOFF_MS;
    warn(`[session-events] ${queue.guest.id}: delivering ${type} failed (${reason}); its events are dropped for the next ${SESSION_EVENT_FAILURE_BACKOFF_MS / 1000} s`);
  };

  /**
   * The proxy answers `NO_SERVICE` for a pause, a removal or a withdrawn
   * approval; when the catalog still lists the guest as a subscriber, the
   * service entry itself is the problem, and the user would otherwise never
   * learn why nothing arrives. Said once, until the catalog changes.
   */
  const explainNoService = async (queue: SessionEventQueue, error: unknown) => {
    if (queue.warnedNoService) return;
    let guests;
    try {
      guests = await listGuests();
    } catch {
      return;
    }
    if (!Array.isArray(guests) || !guests.some((guest) => guest.id === queue.guest.id && isSessionEventSubscriber(guest))) return;
    queue.warnedNoService = true;
    warn(`[session-events] ${queue.guest.id}: its service cannot be started (${errorFields(error).message ?? error}); no event reaches it until that is fixed`);
  };

  /**
   * The catalog is consulted again at delivery, never trusted from
   * preparation: an approval withdrawn, a pause, a removal or an enterprise
   * policy that started blocking the package while the event waited all take
   * effect before anything is sent. An event whose content the guest is no
   * longer approved to read is dropped with it — rebuilding it without the
   * content would announce half an event.
   */
  const deliver = async (queue: SessionEventQueue, { type, body, hasContent }: { type: GuestSessionEventType; body: string; hasContent: boolean }): Promise<'done' | 'pause'> => {
    if (stopped) return 'done';
    let fresh: GuestRecord | undefined;
    try {
      const guests = await listGuests();
      fresh = Array.isArray(guests) ? guests.find((entry) => entry.id === queue.guest.id) : undefined;
    } catch {
      // A catalog that cannot be read is not an empty catalog: the item goes
      // back and this pump ends, so a persistently unreadable catalog does
      // not spin; the next event or reconcile starts another pump.
      queue.items.unshift({ type, body, hasContent });
      return 'pause';
    }
    if (!isSessionEventSubscriber(fresh) || !fresh.sessionEvents.events.includes(type)) {
      queue.items.length = 0;
      queues.delete(queue.guest.id);
      return 'done';
    }
    if (hasContent && !holdsTranscript(fresh)) {
      // Content was prepared under a transcript grant that no longer holds.
      return 'done';
    }
    queue.guest = fresh;
    const guest = fresh;
    let answer;
    try {
      answer = await proxyServiceRequest({
        guestId: guest.id,
        guestName: guest.name,
        packageRoot: guest.packageRoot,
        service: guest.service,
        granted: guest.capabilityGrants,
        persistPath,
        method: 'POST',
        path: SESSION_EVENTS_PATH,
        body,
        timeoutMs: SESSION_EVENT_TIMEOUT_MS,
        idleStopMs: SESSION_EVENTS_IDLE_MS,
        responseMax: RESULT_MAX,
      });
    } catch (error) {
      // Paused, removed, approval withdrawn, the host shutting down, or our
      // own stop: not a subscriber right now, so nothing to log or to back off from.
      const { code } = errorFields(error);
      if (code !== undefined && INELIGIBLE_CODES.has(code)) {
        queue.items.length = 0;
        if (code === 'NO_SERVICE') await explainNoService(queue, error);
        return 'done';
      }
      fail(queue, type, code ?? 'error');
      return 'done';
    }
    const parsed = answer.status === 200 ? sessionEventResultSchema.safeParse(parseJson(answer.body)) : null;
    if (parsed?.success && parsed.data.ok) {
      queue.warnedNoService = false;
      return 'done';
    }
    fail(queue, type, parsed?.success && !parsed.data.ok ? 'the service reported the event as failed' : `HTTP ${answer.status} with an unexpected body`);
    return 'done';
  };

  const pump = async (queue: SessionEventQueue) => {
    if (queue.running) return;
    queue.running = true;
    try {
      while (queue.items.length > 0 && !stopped) {
        const item = queue.items.shift();
        if (!item) break;
        if ((await deliver(queue, item)) === 'pause') break;
      }
    } finally {
      queue.running = false;
      queue.warnedFull = false;
    }
  };

  const preparations: Array<{ items: PreparedSessionEvent[] | null }> = [];
  let warnedPreparationFull = false;
  // The oldest preparation can hold at most SESSION_EVENT_PENDING_MAX later ones.
  // Admission happens before reads; even a dropped announcement still tracks asks synchronously.
  const prepareInOrder = (prepare: (admitted: boolean) => Promise<PreparedSessionEvent[] | undefined | void> | undefined) => {
    if (stopped) return;
    if (preparations.length > SESSION_EVENT_PENDING_MAX) {
      if (!warnedPreparationFull) {
        warn(`[session-events] more than ${SESSION_EVENT_PENDING_MAX} events are waiting for preparation; newer announcements are dropped until it catches up`);
        warnedPreparationFull = true;
      }
      Promise.resolve(prepare(false)).catch(reportFailure);
      return;
    }
    const entry: { items: PreparedSessionEvent[] | null } = { items: null };
    preparations.push(entry);
    Promise.resolve()
      .then(() => prepare(true))
      .catch((error) => { reportFailure(error); return [] as PreparedSessionEvent[]; })
      .then((items) => {
        if (stopped) return;
        entry.items = items ?? [];
        while (preparations[0]?.items) {
          const head = preparations.shift();
          if (!head?.items) break;
          for (const item of head.items) enqueue(item.guest, item.type, item.body, item.hasContent);
          warnedPreparationFull = false;
        }
      })
      .catch(reportFailure);
  };

  const reportFailure = (error: unknown) => {
    warn('[session-events] an event could not be handled:', errorFields(error).message ?? error);
  };

  const directoryOfScope = (scope: EventScope): string | null => (isText(scope?.cwd) && scope.cwd !== 'global' ? scope.cwd : null);

  /**
   * The reply of one run: the turn bound to its run id names the assistant
   * messages, and the latest settled one is the reply. The snapshot already
   * in hand answers first; the dedicated reader is the fallback, keyed by the
   * turn's last assistant message so a later turn cannot leak into this run's
   * reply. A reply that cannot be read whole counts as unreadable (null),
   * never as an empty one.
   */
  const replyOfRun = async (sessionId: string, runId: string, snapshot: SessionSnapshot | null): Promise<string | null> => {
    const record = snapshot ?? await fetchSessionSnapshot(sessionId);
    if (stopped) return null;
    const turn = record?.turns.find((candidate) => candidate.runId === runId);
    const messageId = turn?.assistantMessageIds.at(-1);
    if (record && turn && isText(messageId)) {
      const settled = new Set(record.turns.filter((candidate) => ['completed', 'failed', 'cancelled'].includes(candidate.status)).map((candidate) => candidate.turnId));
      if (!settled.has(turn.turnId)) {
        // The completing turn is settled by definition of run.completed; an
        // unsettled projection means the snapshot is behind the event. Fall
        // through to the dedicated reader, which filters on settled turns.
      } else {
        const message = record.messages.find((candidate) => candidate.messageId === messageId && candidate.role === 'assistant');
        if (message) {
          const text = message.parts.filter((part) => part.type === 'text').map((part) => part.content).filter(Boolean).join('\n').trim();
          return text.slice(0, SESSION_EVENT_REPLY_MAX + 1);
        }
      }
    }
    // The dedicated reader is the fallback only when the run's message id is
    // known: it reads that message, never "the latest". An unresolvable
    // binding (the run aged out of the snapshot before its id was read) drops
    // the content rather than borrowing another run's reply.
    if (!isText(messageId)) return null;
    const raw = await withDeadline(fetchLastAssistantMessageText(sessionId, messageId, SESSION_EVENT_REPLY_MAX + 1), null);
    return typeof raw === 'string' ? raw : null;
  };

  /**
   * The turn-end probes and announcement, shared by a run completion and by
   * the re-evaluation when the last child settles after it. Returns the
   * prepared events, or undefined when the session still waits on something
   * (or nothing subscribes).
   */
  // Distinguishes "no subscriber remains" — nothing will ever be owed, so a
  // deferral may be dropped — from the transient waits (an open ask, an active
  // run, a goal, an auto-review), for which the turn end is still owed.
  const NO_SUBSCRIBER = 'no-subscriber';
  const evaluateTurnEnd = async (sessionId: string, scope: EventScope, finishedAt: number, turnEndedAt: number, runId: string): Promise<{ prepared: PreparedSessionEvent[]; waitingOnChildren: boolean } | typeof NO_SUBSCRIBER | undefined> => {
    // Cheapest gate first: without a subscriber nothing is ever owed, whatever
    // the session still waits on. An unreadable catalog is not "no
    // subscriber": the turn end stays owed for the next evaluation.
    const subscribers = await readSubscribers('turn-finished');
    if (subscribers === null) return undefined;
    if (subscribers.length === 0) return NO_SUBSCRIBER;
    const knownAsks = new Set(openAsks.get(sessionId) ?? []);
    const markBefore = busySessions.get(sessionId);
    const snapshot = await fetchSessionSnapshot(sessionId);
    if (stopped) return undefined;
    // "No run" is `activeRunId === null` — idle or unavailable, per the schema.
    // An unloaded or crashed parent whose run completed still owes its end.
    if (snapshot && snapshot.session.activeRunId !== null) return undefined;
    // The snapshot's pending approvals and questions are authoritative over
    // the ingested frames — unless a run was accepted or started after the
    // read began, whose new asks the snapshot may not show yet.
    // the ingested frames, for asks tracked before the read began — and only
    // while no run was accepted or started since, whose asks the snapshot may
    // not show yet.
    if (snapshot && markBefore === undefined && !busySessions.has(sessionId)) reconcileAsks(sessionId, snapshot, knownAsks);
    if (openAsks.has(sessionId)) return undefined;
    if (snapshot?.session.mode.kind === 'goal' && snapshot.session.mode.status === 'active') return undefined;
    if (await hasWorkingChildren(sessionId, snapshot)) return { prepared: [], waitingOnChildren: true };
    if (isInAutoReview(sessionId, turnEndedAt)) return undefined;
    const announced = await announce({
      type: 'turn-finished',
      sessionId,
      eventId: `oc-${createId()}`,
      at: finishedAt,
      directory: directoryOfScope(scope),
      subscribers,
      snapshot,
      contentOf: async (record) => {
        // A reply that cannot be read is not an empty reply: the content is
        // dropped rather than announced with a hole in it.
        const raw = await replyOfRun(sessionId, runId, record);
        if (typeof raw !== 'string') return null;
        const truncated = raw.length > SESSION_EVENT_REPLY_MAX;
        return {
          type: 'turn-finished',
          sessionTitle: record?.session.title ?? null,
          reply: truncated ? raw.slice(0, SESSION_EVENT_REPLY_MAX) : raw,
          replyTruncated: truncated,
        };
      },
    });
    return { prepared: announced, waitingOnChildren: false };
  };

  const onRunCompleted = async (event: CanonicalEvent & { type: 'run.completed' }, scope: EventScope, admitted: boolean) => {
    const sessionId = event.sessionId;
    if (!admitted) return;
    // Taken on arrival: an auto-review may settle meanwhile.
    const turnEndedAt = now();
    // One evaluation per run: a repeated completion of the same run (the
    // stream re-sent it) never evaluates twice, and two runs of one session
    // defer independently — keyed by run id, no session-wide slot to overwrite.
    if (evaluatingRuns.has(event.runId) || announcedRuns.has(event.runId)) return;
    evaluatingRuns.add(event.runId);
    let turn = lastTerminalAt.get(sessionId);
    if (!turn) {
      bound(lastTerminalAt);
      turn = { at: undefined };
      lastTerminalAt.set(sessionId, turn);
    }
    turn.at = turnEndedAt;
    try {
      const result = await evaluateTurnEnd(sessionId, scope, Number.isFinite(event.finishedAt) ? event.finishedAt : now(), turnEndedAt, event.runId);
      if (result === undefined || result === NO_SUBSCRIBER) {
        // The session still waits on something that is not a child (an open
        // ask, a goal, auto-review) or has no subscriber: no turn end is owed
        // here, and the sweeper ends the lease when the snapshot reads idle.
        return undefined;
      }
      if (result.waitingOnChildren) {
        // The turn end is owed once the last child settles — booked by run id
        // before this evaluation ends, so a settle arriving meanwhile is
        // never lost behind the probe.
        const key = `${sessionId}:${event.runId}`;
        if (!deferredTurnEnds.has(key)) {
          bound(deferredTurnEnds);
          deferredTurnEnds.set(key, { sessionId, runId: event.runId, scope, evaluating: false });
          scheduleSweep();
        }
        return undefined;
      }
      markRunAnnounced(event.runId);
      return result.prepared;
    } finally {
      evaluatingRuns.delete(event.runId);
      turn.at = undefined;
    }
  };

  /** A run's turn end is announced at most once, however many settles or replays follow. */
  const markRunAnnounced = (runId: string): void => {
    boundSet(announcedRuns);
    announcedRuns.add(runId);
    for (const [key, deferral] of [...deferredTurnEnds]) {
      if (deferral.runId === runId) deferredTurnEnds.delete(key);
    }
  };

  /**
   * The completing run's deferred turn end, evaluated once its children have
   * settled — by a terminal child frame or by the sweeper's authoritative
   * workspace listing. The reply stays bound to the run that completed; the
   * entry is consumed exactly once, when the turn end announces.
   */
  const evaluateDeferred = async (sessionId: string, scope: EventScope, turnEndedAt: number, runId: string, key: string): Promise<PreparedSessionEvent[] | undefined> => {
    // The deferral's in-flight claim is taken and released here, in one place,
    // so every early return — already announced, already evaluating, a busy
    // session — frees the sweeper to try again instead of skipping it forever.
    const claim = deferredTurnEnds.get(key);
    if (!claim || claim.runId !== runId) return undefined;
    if (claim.evaluating) return undefined;
    claim.evaluating = true;
    const releaseClaim = () => {
      const current = deferredTurnEnds.get(key);
      if (current) current.evaluating = false;
    };
    if (announcedRuns.has(runId) || evaluatingRuns.has(runId) || busySessions.has(sessionId)) {
      releaseClaim();
      return undefined;
    }
    evaluatingRuns.add(runId);
    let turn = lastTerminalAt.get(sessionId);
    if (!turn) {
      bound(lastTerminalAt);
      turn = { at: undefined };
      lastTerminalAt.set(sessionId, turn);
    }
    turn.at = turnEndedAt;
    try {
      // The sweep and ask resolution evaluate without a stream scope; the
      // scope of the completion that booked the deferral names the directory.
      const result = await evaluateTurnEnd(sessionId, scope ?? claim.scope, turnEndedAt, turnEndedAt, runId);
      if (result === NO_SUBSCRIBER) {
        // No subscriber remains, so nothing will ever be owed: the deferral is
        // spent. Every other cause — an open ask, a non-idle snapshot, a goal,
        // an auto-review, still-working children — is transient, and the turn
        // end stays owed, so the deferral is kept for the next evaluation.
        deferredTurnEnds.delete(key);
        return undefined;
      }
      if (result !== undefined && !result.waitingOnChildren) {
        markRunAnnounced(runId);
        return result.prepared;
      }
      // Transient wait or still-working children: the deferral stays.
      return undefined;
    } finally {
      releaseClaim();
      evaluatingRuns.delete(runId);
      turn.at = undefined;
    }
  };

  /**
   * A terminal child frame asks again for every deferred turn end of the
   * parent session — the same evaluation the sweeper runs, so a settle
   * arriving during the probe and a settle the frame stream dropped both end
   * in the same place.
   */
  const reevaluateTurnEnd = async (sessionId: string, scope: EventScope): Promise<PreparedSessionEvent[] | undefined> => {
    const prepared: PreparedSessionEvent[] = [];
    const turnEndedAt = now();
    for (const [key, deferral] of [...deferredTurnEnds]) {
      if (deferral.sessionId !== sessionId) continue;
      const items = await evaluateDeferred(sessionId, scope, turnEndedAt, deferral.runId, key);
      if (Array.isArray(items)) prepared.push(...items);
    }
    return prepared.length > 0 ? prepared : undefined;
  };

  const onRunFailed = async (event: CanonicalEvent & { type: 'run.failed' }, scope: EventScope, admitted: boolean) => {
    const sessionId = event.sessionId;
    if (!admitted) return;
    const subscribers = await subscribersFor('turn-failed');
    if (subscribers.length === 0) return;
    return announce({
      type: 'turn-failed',
      sessionId,
      eventId: `oc-${createId()}`,
      at: Number.isFinite(event.finishedAt) ? event.finishedAt : now(),
      directory: directoryOfScope(scope),
      subscribers,
      contentOf: async (record) => ({
        type: 'turn-failed',
        sessionTitle: record?.session.title ?? null,
        // The failing step ended without a reply: the error is the content.
        error: { type: 'Error', message: capText(typeof event.error === 'string' ? event.error : '') },
      }),
    });
  };

  const approvalResourcesOf = (details: Record<string, unknown> | undefined): string[] => {
    if (!details) return [];
    const resources: string[] = [];
    if (isText(details.command)) resources.push(capText(details.command));
    else if (isText(details.path)) resources.push(capText(details.path));
    if (Array.isArray(details.options)) {
      for (const option of details.options) if (typeof option === 'string' && !resources.includes(capText(option))) resources.push(capText(option));
    }
    return resources;
  };

  const onApprovalRequested = async (event: CanonicalEvent & { type: 'approval.requested' }, scope: EventScope, admitted: boolean) => {
    const sessionId = event.sessionId;
    const requestId = event.approval.approvalId;
    const askKey = `permission:${requestId}`;
    const key = `${sessionId}:${requestId}`;
    if (!admitted) return;
    if (deliveredPermissions.has(key) || permissionTimers.has(key)) return;
    const projectDirectory = directoryOfScope(scope);
    // The session (or an ancestor) answers permissions by itself: nothing for a
    // person to see. Checked before arming and again when the timer fires, as the
    // notification does, because the policy can decide a moment after the ask.
    if (await probePermissionAutoAnswered(sessionId, requestId, projectDirectory)) {
      markPermissionDelivered(key);
      return;
    }
    if (stopped || permissionTimers.has(key) || !hasAsk(sessionId, askKey)) return;
    const approval = event.approval;
    const timer = timers.setTimeout(() => {
      permissionTimers.delete(key);
      prepareInOrder(async (admittedInner) => {
        if (!admittedInner) return;
        // Answered while the timer ran: nothing waits any more.
        if (!hasAsk(sessionId, askKey) || deliveredPermissions.has(key)) return;
        if (await probePermissionAutoAnswered(sessionId, requestId, projectDirectory)) {
          markPermissionDelivered(key);
          return;
        }
        const subscribers = await subscribersFor('permission-asked');
        markPermissionDelivered(key);
        if (subscribers.length === 0) return;
        const details = approval.details as Record<string, unknown> | undefined;
        return announce({
          type: 'permission-asked',
          sessionId,
          eventId: `oc-${createId()}`,
          at: Number.isFinite(approval.requestedAt) ? approval.requestedAt : now(),
          directory: projectDirectory,
          subscribers,
          permission: { requestId },
          contentOf: async (record) => ({
            type: 'permission-asked',
            sessionTitle: record?.session.title ?? null,
            action: capText(isText(approval.actionType) ? approval.actionType : ''),
            resources: approvalResourcesOf(details),
            message: capText(isText(details?.reason) ? details.reason : isText(approval.commandSummary) ? approval.commandSummary : '') || null,
          }),
        });
      });
    }, SESSION_EVENT_PERMISSION_DEBOUNCE_MS);
    permissionTimers.set(key, timer);
  };

  /**
   * An ask resolving can be the last thing a deferred turn end waited on: the
   * deferral is re-evaluated now rather than at the next sweep tick, so its
   * `turn-finished` is not held for up to a sweep interval. Fire-and-forget —
   * `evaluateDeferred` owns its claim and dedupe, and the sweep remains the
   * backstop for anything dropped here. Runs only once the session has no open
   * ask left, since an evaluation during another open ask would wait anyway.
   */
  const reevaluateDeferralsAfterAsk = (sessionId: string): void => {
    if (openAsks.has(sessionId)) return;
    for (const [key, deferral] of [...deferredTurnEnds]) {
      if (deferral.sessionId !== sessionId || deferral.evaluating) continue;
      const runId = deferral.runId;
      const turnEndedAt = now();
      // Routed through prepareInOrder like every other announcement, so the
      // result joins the ordered delivery queue instead of jumping ahead of a
      // preparation already in flight.
      prepareInOrder(async (admitted) => {
        if (!admitted) return;
        return evaluateDeferred(sessionId, null, turnEndedAt, runId, key);
      });
    }
  };

  const onApprovalResolved = (event: CanonicalEvent & { type: 'approval.resolved' }) => {
    const sessionId = event.sessionId;
    removeAsk(sessionId, `permission:${event.approval.approvalId}`);
    cancelPermissionTimer(`${sessionId}:${event.approval.approvalId}`);
    reevaluateDeferralsAfterAsk(sessionId);
  };

  const questionAskOf = (question: Extract<CanonicalEvent, { type: 'question.requested' }>['question']): { askKey: string; ask: SessionAsk } => {
    const schema = question.schema as { type?: unknown; form?: unknown; questions?: unknown } | undefined;
    if (schema?.type === 'omp.ask' && Array.isArray(schema.questions)) {
      return {
        askKey: `question:${question.questionId}`,
        ask: {
          kind: 'form',
          id: question.questionId,
          title: capText(isText(question.prompt) ? question.prompt : ''),
          fields: (schema.questions as AskControl[])
            .filter((control) => control && isText(control.id))
            .map(formFieldOf)
            .filter((field): field is GuestFormField => field !== null),
        },
      };
    }
    // A question without an ask form (a plan review, a plain prompt) is still a
    // question the session waits on; it reaches services as a form without
    // fields, so they can point the user at the session.
    return {
      askKey: `question:${question.questionId}`,
      ask: { kind: 'form', id: question.questionId, title: capText(isText(question.prompt) ? question.prompt : ''), fields: [] },
    };
  };

  const onQuestionRequested = async (event: CanonicalEvent & { type: 'question.requested' }, scope: EventScope, admitted: boolean) => {
    const sessionId = event.sessionId;
    const question = event.question;
    const parsed = questionAskOf(question);
    if (!admitted) return;
    const subscribers = await subscribersFor('question-asked');
    if (subscribers.length === 0) return;
    return announce({
      type: 'question-asked',
      sessionId,
      eventId: `oc-${createId()}`,
      at: Number.isFinite(question.requestedAt) ? question.requestedAt : now(),
      directory: directoryOfScope(scope),
      subscribers,
      question: { kind: parsed.ask.kind, id: parsed.ask.id },
      contentOf: async (record) => ({ type: 'question-asked', sessionTitle: record?.session.title ?? null, ask: parsed.ask }),
    });
  };

  const onQuestionResolved = (event: CanonicalEvent & { type: 'question.resolved' }) => {
    removeAsk(event.sessionId, `question:${event.question.questionId}`);
    reevaluateDeferralsAfterAsk(event.sessionId);
  };

  /** One of the events with nothing to it but the session; content is its title. */
  const onLifecycle = async (
    type: GuestSessionEventType,
    sessionId: string,
    at: number,
    directory: string | null,
    admitted: boolean,
  ): Promise<PreparedSessionEvent[] | undefined> => {
    if (!admitted) return undefined;
    const subscribers = await subscribersFor(type);
    if (subscribers.length === 0) return undefined;
    return announce({
      type,
      sessionId,
      eventId: `oc-${createId()}`,
      at,
      directory,
      subscribers,
      contentOf: async (record) => ({ type, sessionTitle: record?.session.title ?? null } as GuestSessionEventContent),
    });
  };

  /**
   * One archive can be reported by the archive write and, close after, by a
   * projected session update. A window, so a restore lost between them cannot
   * silence the next archive for good.
   */
  const onArchived = (sessionId: string, archivedAt: number, directory: string | null, admitted: boolean) => {
    if (!admitted) return undefined;
    const at = now();
    const announcedAt = archivedSessions.get(sessionId);
    if (announcedAt !== undefined && at - announcedAt < SESSION_EVENT_ARCHIVE_DEDUPE_MS) return undefined;
    bound(archivedSessions);
    archivedSessions.set(sessionId, at);
    return onLifecycle('session-archived', sessionId, archivedAt, directory, admitted);
  };

  const dropSessionState = (sessionId: string) => {
    sessionCache.delete(sessionId);
    busySessions.delete(sessionId);
    archivedSessions.delete(sessionId);
    createdSessions.delete(sessionId);
    lastTerminalAt.delete(sessionId);
    openAsks.delete(sessionId);
    releaseObservation(sessionId);
    for (const [key, deferral] of [...deferredTurnEnds]) {
      if (deferral.sessionId === sessionId) deferredTurnEnds.delete(key);
    }
    for (const key of [...permissionTimers.keys()]) {
      if (key.startsWith(`${sessionId}:`)) cancelPermissionTimer(key);
    }
  };

  const handle = (event: CanonicalEvent, scope: EventScope, admitted: boolean): Promise<PreparedSessionEvent[] | undefined | void> | undefined => {
    const sessionId = event.sessionId;
    switch (event.type) {
      case 'run.started':
        // Busy/terminal state was already settled at ingestion; this only announces.
        return onLifecycle('turn-started', sessionId, Number.isFinite(event.createdAt) ? event.createdAt : now(), directoryOfScope(scope), admitted);
      case 'run.completed':
        return onRunCompleted(event, scope, admitted);
      case 'run.failed':
        return onRunFailed(event, scope, admitted);
      case 'approval.requested':
        return onApprovalRequested(event, scope, admitted);
      case 'question.requested':
        return onQuestionRequested(event, scope, admitted);
      case 'session.deleted':
        return (async () => {
          const prepared: PreparedSessionEvent[] = [];
          for (const id of event.deletedSessionIds) {
            if (deletedSessions.has(id)) continue;
            boundSet(deletedSessions);
            deletedSessions.add(id);
            const items = await onLifecycle('session-deleted', id, now(), directoryOfScope(scope), admitted);
            if (Array.isArray(items)) prepared.push(...items);
            dropSessionState(id);
          }
          return prepared;
        })();
      case 'session.updated':
        // A move, retitle or mode change invalidates the cached snapshot fields.
        sessionCache.delete(sessionId);
        if (event.archivedAt !== undefined && event.archivedAt !== null) {
          return onArchived(sessionId, event.archivedAt, directoryOfScope(scope), admitted);
        }
        return undefined;
      default:
        return undefined;
    }
  };

  const ANNOUNCEMENT_EVENTS = new Set([
    'run.started', 'run.completed', 'run.failed',
    'approval.requested', 'question.requested',
    'session.deleted', 'session.updated',
  ]);

  /**
   * One canonical event with the scope its stream named. Returns at once;
   * delivery runs on the queues.
   */
  const processCanonicalEvent = (event: CanonicalEvent, scope?: EventScope) => {
    if (stopped || !event || typeof event !== 'object') return;
    if (!isText(event.sessionId) && event.type !== 'session.deleted') return;
    // Terminal events settle the turn's asks and busy marker synchronously,
    // even when the announcement itself is dropped under backlog.
    if (event.type === 'run.completed' || event.type === 'run.failed' || event.type === 'run.cancelled') {
      busySessions.delete(event.sessionId);
    }
    if (event.type === 'run.failed' || event.type === 'run.cancelled') {
      // A turn that ends without completion owes no deferral; its lease ends
      // with the sweeper's idle read, not here.
      for (const [key, deferral] of [...deferredTurnEnds]) {
        if (deferral.sessionId === event.sessionId) deferredTurnEnds.delete(key);
      }
      clearAllAsks(event.sessionId);
    }
    if (event.type === 'run.cancelled') return;
    if (event.type === 'approval.resolved') { onApprovalResolved(event); return; }
    if (event.type === 'question.resolved') { onQuestionResolved(event); return; }
    if (event.type === 'approval.requested') {
      // Tracked at ingestion, before any preparation backlog: a resolution of
      // this ask can arrive before its announcement is prepared, and the turn
      // end gates on what the session still waits on.
      addAsk(event.sessionId, `permission:${event.approval.approvalId}`);
    }
    if (event.type === 'question.requested') {
      addAsk(event.sessionId, `question:${event.question.questionId}`);
    }
    if (event.type === 'run.started') {
      // A new turn started: its end is announced however soon it follows the
      // last one. The start is one event per run — whether the accepted
      // receipt already announced it or a replayed stream repeats it.
      lastTerminalAt.delete(event.sessionId);
      if (isText(event.runId) && startedRuns.has(event.runId)) return;
      if (busySessions.has(event.sessionId)) return;
      markBusy(event.sessionId);
      if (isText(event.runId)) { boundSet(startedRuns); startedRuns.add(event.runId); }
    }
    if (event.type === 'session.updated') {
      if (event.archivedAt === null) {
        // A restore frees the next archive announcement.
        archivedSessions.delete(event.sessionId);
        sessionCache.delete(event.sessionId);
        return;
      }
      if (event.archivedAt === undefined) {
        sessionCache.delete(event.sessionId);
        return;
      }
    }
    if (event.type === 'session.deleted') {
      for (const id of event.deletedSessionIds) clearAllAsks(id);
    }
    if (event.type === 'subagent.updated') {
      // A subagent's child session is created inside the Agent Service, so the
      // Host creation feed never sees it: the first canonical frame that names
      // it is its session-created. And when the child settles, the parent's
      // turn end is re-evaluated — its own run may have completed while the
      // child still ran, and nothing else will ask again.
      const childId = event.subagent.childSessionId;
      if (isText(childId) && !createdSessions.has(childId)) {
        bound(createdSessions);
        createdSessions.set(childId, true);
        bound(sessionCache);
        sessionCache.set(childId, { at: now(), parentId: event.subagent.parentSessionId ?? event.sessionId, title: null });
        const directory = directoryOfScope(scope);
        prepareInOrder((admitted) => onLifecycle('session-created', childId, now(), directory, admitted));
      }
      if (event.subagent.status === 'completed' || event.subagent.status === 'failed' || event.subagent.status === 'cancelled') {
        prepareInOrder(async (admitted) => {
          if (!admitted) return;
          return reevaluateTurnEnd(event.sessionId, scope);
        });
      }
    }
    if (ANNOUNCEMENT_EVENTS.has(event.type)) {
      prepareInOrder((admitted) => handle(event, scope, admitted));
    }
  };

  /** Host-side session creation, wired where the Host publishes `openchamber:session-created`. */
  const sessionCreated = ({ sessionId, directory, parentId }: { sessionId: string; directory?: string | null; parentId?: string | null }) => {
    if (stopped || !isText(sessionId) || createdSessions.has(sessionId)) return;
    bound(createdSessions);
    createdSessions.set(sessionId, true);
    if (parentId !== undefined) {
      const cached = sessionCache.get(sessionId);
      bound(sessionCache);
      sessionCache.set(sessionId, { at: cached?.at ?? now(), parentId: parentId ?? null, title: cached?.title ?? null });
    }
    prepareInOrder((admitted) => onLifecycle('session-created', sessionId, now(), isText(directory) ? directory : null, admitted));
  };

  /** Host-side archive write, wired where the Host applies `sessions/archive`. */
  const sessionArchived = ({ sessionId, archivedAt, directory }: { sessionId: string; archivedAt: number; directory?: string | null }) => {
    if (stopped || !isText(sessionId)) return;
    prepareInOrder((admitted) => onArchived(sessionId, archivedAt, isText(directory) ? directory : null, admitted));
  };

  /** Host-side restore, wired where the Host applies `sessions/unarchive`. */
  const sessionUnarchived = ({ sessionId }: { sessionId: string }) => {
    archivedSessions.delete(sessionId);
  };

  /**
   * Host-side deletion, wired where the Host delete succeeds — warm and cold
   * alike. The canonical stream never reliably reports deletion (the session's
   * own stream is torn down with it), so the fact is published from the
   * successful acknowledgement while the session's scope still names its
   * project directory. Every id the deletion retired is announced, and its
   * pending observation is dropped with the rest of its state.
   */
  const sessionDeleted = ({ sessionIds, directory }: { sessionIds: readonly string[]; directory?: string | null }) => {
    if (stopped) return;
    const ids = sessionIds.filter(isText);
    if (ids.length === 0) return;
    const projectDirectory = isText(directory) ? directory : null;
    prepareInOrder(async (admitted) => {
      const prepared: PreparedSessionEvent[] = [];
      for (const id of ids) {
        if (deletedSessions.has(id)) continue;
        boundSet(deletedSessions);
        deletedSessions.add(id);
        const items = await onLifecycle('session-deleted', id, now(), projectDirectory, admitted);
        if (Array.isArray(items)) prepared.push(...items);
        dropSessionState(id);
      }
      return prepared;
    });
  };

  /** Host-side page wait, wired where the render tool starts waiting (`openchamber:page-waiting`). */
  const pageWaiting = ({ sessionId, page, directory }: { sessionId: string; page: { id: string; title?: string }; directory?: string | null }) => {
    if (stopped || !isText(sessionId) || !isText(page?.id)) return;
    addAsk(sessionId, `page:${page.id}`);
    prepareInOrder(async (admitted) => {
      if (!admitted) return;
      const subscribers = await subscribersFor('question-asked');
      if (subscribers.length === 0) return;
      const ask: SessionAsk = { kind: 'page', id: page.id, title: capText(isText(page.title) ? page.title : '') };
      return announce({
        type: 'question-asked',
        sessionId,
        eventId: `oc-${createId()}`,
        at: now(),
        directory: isText(directory) ? directory : null,
        subscribers,
        question: { kind: 'page', id: page.id },
        contentOf: async (record) => ({ type: 'question-asked', sessionTitle: record?.session.title ?? null, ask }),
      });
    });
  };

  /** Host-side page settle, wired where the render tool stops waiting (`openchamber:page-settled`). */
  const pageSettled = ({ sessionId, pageId }: { sessionId: string; pageId: string }) => {
    if (!isText(sessionId) || !isText(pageId)) return;
    removeAsk(sessionId, `page:${pageId}`);
  };

  /**
   * A run was accepted at the dispatch boundary (Host feed, wired in the
   * direct send/create path and in the queue's dispatch — a steer or
   * follow-up rides the session's existing lease, a refused dispatch never
   * feeds this). Observation attaches here, once per session, before the
   * worker's first frame can pass: the hub replays what landed before the
   * lease resolved, and ingestion deduplicates the replay.
   */
  const runAccepted = ({ sessionId, runId, directory = null }: { sessionId: string; runId?: string | undefined; directory?: string | null }) => {
    if (stopped || !isText(sessionId)) return;
    observeSession(sessionId);
    // The stream attaches after dispatch and opens at a cursor past the
    // start frame: the accepted receipt is the authoritative proof the turn
    // started, announced here and deduplicated by run id against the frame a
    // stream may still deliver. The directory comes from the dispatch scope —
    // the stream is not open yet to name it.
    // Keyed by run id, never blocked by the session's busy marker: a prior
    // turn whose terminal frame never arrived must not swallow this run's
    // start. Each accepted run is its own turn.
    if (isText(runId) && !startedRuns.has(runId)) {
      boundSet(startedRuns);
      startedRuns.add(runId);
      markBusy(sessionId);
      prepareInOrder((admitted) => onLifecycle('turn-started', sessionId, now(), isText(directory) ? directory : null, admitted));
    }
  };

  /**
   * The catalog changed (approval, enable, install, update, pause, removal):
   * drop what waits for a guest that is no longer a subscriber, and let a
   * guest that is one deliver again at once.
   */
  const reconcile = async () => {
    let guests;
    try {
      guests = await listGuests();
    } catch {
      // A catalog that cannot be read changes nothing: it is not an empty catalog.
      return;
    }
    const subscribers = new Map((Array.isArray(guests) ? guests : []).filter(isSessionEventSubscriber).map((guest) => [guest.id, guest]));
    for (const [id, queue] of queues) {
      const guest = subscribers.get(id);
      if (guest) {
        queue.guest = guest as SessionEventGuestRecord;
        queue.backoffUntil = 0;
        queue.warnedNoService = false;
        // A pump that paused on an unreadable catalog starts again now that
        // the catalog answered.
        if (queue.items.length > 0) void pump(queue);
      } else {
        queue.items.length = 0;
        queues.delete(id);
      }
    }
  };

  const start = (globalEventHub: Pick<GlobalMessageStreamHub, 'subscribeEvent' | 'retainSession' | 'releaseSession'>) => {
    if (unsubscribeEvent) return;
    eventHub = globalEventHub;
    unsubscribeEvent = globalEventHub.subscribeEvent((event, scope) => {
      processCanonicalEvent(event, scope);
    });
  };

  /** Host shutdown: in-flight deliveries end as `CANCELLED` and are dropped; nothing is sent afterwards. */
  const stop = () => {
    stopped = true;
    unsubscribeEvent?.();
    unsubscribeEvent = undefined;
    for (const timer of permissionTimers.values()) timers.clearTimeout(timer);
    permissionTimers.clear();
    for (const queue of queues.values()) queue.items.length = 0;
    queues.clear();
    preparations.length = 0;
    sessionCache.clear();
    openAsks.clear();
    if (sweepTimer !== undefined) { timers.clearTimeout(sweepTimer); sweepTimer = undefined; }
    for (const sessionId of [...observedSessions.keys()]) releaseObservation(sessionId);
    deferredTurnEnds.clear();
    announcedRuns.clear();
    evaluatingRuns.clear();
    startedRuns.clear();
    deletedSessions.clear();
    createdSessions.clear();
    busySessions.clear();
    archivedSessions.clear();
    lastTerminalAt.clear();
    deliveredPermissions.clear();
    eventHub = null;
  };

  return {
    processCanonicalEvent,
    sessionCreated,
    sessionArchived,
    sessionUnarchived,
    sessionDeleted,
    pageWaiting,
    pageSettled,
    runAccepted,
    reconcile,
    start,
    stop,
  };
};

export interface ExtensionSessionEventsRuntime {
  processCanonicalEvent: (event: CanonicalEvent, scope?: EventScope) => void;
  sessionCreated: (created: { sessionId: string; directory?: string | null; parentId?: string | null }) => void;
  sessionArchived: (archived: { sessionId: string; archivedAt: number; directory?: string | null }) => void;
  sessionUnarchived: (restored: { sessionId: string }) => void;
  sessionDeleted: (deleted: { sessionIds: readonly string[]; directory?: string | null }) => void;
  pageWaiting: (waiting: { sessionId: string; page: { id: string; title?: string }; directory?: string | null }) => void;
  pageSettled: (settled: { sessionId: string; pageId: string }) => void;
  runAccepted: (accepted: { sessionId: string; runId?: string | undefined; directory?: string | null }) => void;
  reconcile: () => Promise<void>;
  start: (globalEventHub: Pick<GlobalMessageStreamHub, 'subscribeEvent' | 'retainSession' | 'releaseSession'>) => void;
  stop: () => void;
}
