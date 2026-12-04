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
import { SessionSnapshotSchema } from '@ohpichamber/agent-contract';

import type { CanonicalEvent, SessionSnapshot } from '@ohpichamber/agent-contract';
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
import type { createOhPiChamberSessionService } from '../ohpichamber-sessions/routes.js';
import type { SessionMetadata } from '../ohpichamber-sessions/session-metadata-store.js';

export const SESSION_EVENT_FAILURE_BACKOFF_MS = 30_000;
export const SESSION_EVENT_IDLE_DEDUPE_MS = 5_000;
export const SESSION_EVENT_PERMISSION_DEBOUNCE_MS = 500;
export const SESSION_EVENT_ARCHIVE_DEDUPE_MS = 5_000;

const TRACKED_SESSIONS_MAX = 2_000;
const DELIVERED_PERMISSIONS_MAX = 2_000;
const RESULT_MAX = 4_096;
export const SESSION_EVENT_TEXT_MAX = 2_000;
export const SESSION_EVENT_PROBE_TIMEOUT_MS = 5_000;
const SESSION_EVENT_LINKED_MAX = 32;
const INELIGIBLE_CODES = new Set(['NO_SERVICE', 'DISABLED', 'CANCELLED']);
export const SESSION_EVENTS_LEASE_KEY = 'session-events';
export const SESSION_EVENT_SWEEP_INTERVAL_MS = 15_000;
export const SESSION_EVENT_RETAINED_MAX = 1_000;

export const SESSION_EVENT_FORM_KEY_MAX = 256;
export const SESSION_EVENT_FORM_OPTION_VALUE_MAX = 1_000;
export const SESSION_EVENT_FORM_OPTIONS_MAX = 100;

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

const capText = (value: string, max = SESSION_EVENT_TEXT_MAX): string => {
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
  sessionService: Pick<ReturnType<typeof createOhPiChamberSessionService>, 'open' | 'list'>;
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

const boundSet = <T>(set: Set<T>, max = SESSION_EVENT_RETAINED_MAX) => {
  while (set.size >= max) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
};

const linkedItemsOf = (metadata: SessionMetadata | null | undefined): GuestSessionLinkedItem[] => {
  const ohpichamber = metadata?.ohpichamber;
  if (!ohpichamber || typeof ohpichamber !== 'object') return [];
  const linked = (ohpichamber as Record<string, unknown>).linked_issues;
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

  const openAsks = new Map<string, Set<string>>();
  const permissionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const deliveredPermissions = new Set<string>();
  const lastTerminalAt = new Map<string, { at: number | undefined }>();
  const sessionCache = new Map<string, SessionCacheEntry>();
  const busySessions = new Map<string, number>();
  let busyGeneration = 0;
  const deferredTurnEnds = new Map<string, { sessionId: string; runId: string; scope: EventScope; evaluating: boolean }>();
  const hasDeferral = (sessionId: string): boolean => {
    for (const deferral of deferredTurnEnds.values()) if (deferral.sessionId === sessionId) return true;
    return false;
  };
  const announcedRuns = new Set<string>();
  const evaluatingRuns = new Set<string>();
  const startedRuns = new Set<string>();
  const observedSessions = new Map<string, { lease?: { release: () => Promise<void> | void } | undefined; retaining: boolean }>();
  let sweepTimer: ReturnType<typeof setTimeout> | undefined;
  const archivedSessions = new Map<string, number>();
  const createdSessions = new Map<string, true>();
  const deletedSessions = new Set<string>();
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

  const clearAllAsks = (sessionId: string) => {
    openAsks.delete(sessionId);
    clearPermissionAsks(sessionId);
  };

  const reconcileAsks = (sessionId: string, snapshot: SessionSnapshot, known: ReadonlySet<string>) => {
    const asks = openAsks.get(sessionId);
    if (!asks) return;
    for (const key of known) {
      if (key.startsWith('permission:') && !snapshot.approvals.some((approval) => `permission:${approval.approvalId}` === key)) asks.delete(key);
      if (key.startsWith('question:') && !snapshot.questions.some((question) => `question:${question.questionId}` === key)) asks.delete(key);
    }
    if (asks.size === 0) openAsks.delete(sessionId);
  };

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

  const withDeadline = async <T, F>(read: Promise<T>, fallback: F): Promise<T | F> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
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

  const probePermissionAutoAnswered = (sessionId: string, permissionId: string, directory: string | null): Promise<boolean> =>
    withDeadline(Promise.resolve().then(() => isPermissionAutoAnswered(sessionId, permissionId, directory)), false);

  const observeSession = (sessionId: string): void => {
    if (stopped || !eventHub || typeof eventHub.retainSession !== 'function' || !isText(sessionId)) return;
    if (observedSessions.has(sessionId)) return;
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
        if (observedSessions.get(sessionId) === entry) observedSessions.delete(sessionId);
      });
  };

  const releaseObservation = (sessionId: string): void => {
    const entry = observedSessions.get(sessionId);
    if (!entry) return;
    observedSessions.delete(sessionId);
    if (entry.lease) void Promise.resolve(entry.lease.release()).catch(() => { void 0; });
  };

  const sweepWanted = (): boolean => observedSessions.size > 0 || deferredTurnEnds.size > 0;

  const scheduleSweep = (): void => {
    if (stopped || sweepTimer !== undefined || !sweepWanted()) return;
    sweepTimer = timers.setTimeout(() => {
      sweepTimer = undefined;
      void sweep();
    }, SESSION_EVENT_SWEEP_INTERVAL_MS);
  };

  const sweep = async (): Promise<void> => {
    if (stopped) return;
    for (const [key, deferral] of [...deferredTurnEnds]) {
      if (stopped) break;
      if (deferral.evaluating) continue;
      const markBefore = busySessions.get(deferral.sessionId);
      const snapshot = await fetchSessionSnapshot(deferral.sessionId);
      if (stopped) return;
      if (!snapshot) continue;
      if (busySessions.get(deferral.sessionId) !== markBefore) continue;
      const noRun = snapshot.session.activeRunId === null;
      if (noRun && markBefore !== undefined) busySessions.delete(deferral.sessionId);
      if (!noRun) continue;
      if (await hasWorkingChildren(deferral.sessionId, snapshot)) continue;
      prepareInOrder(async (admitted) => {
        if (!admitted) return;
        return evaluateDeferred(deferral.sessionId, null, now(), deferral.runId, key);
      });
    }
    for (const [sessionId] of [...observedSessions]) {
      if (stopped) break;
      const markBefore = busySessions.get(sessionId);
      const snapshot = await fetchSessionSnapshot(sessionId);
      if (stopped) return;
      if (!snapshot) continue;
      if (busySessions.get(sessionId) !== markBefore) continue;
      const noRun = snapshot.session.activeRunId === null;
      if (noRun && markBefore !== undefined) busySessions.delete(sessionId);
      if (!noRun) continue;
      if (hasDeferral(sessionId)) continue;
      releaseObservation(sessionId);
    }
    if (sweepWanted()) scheduleSweep();
  };

  const fetchSessionSnapshot = async (sessionId: string): Promise<SessionSnapshot | null> => {
    if (stopped) return null;
    try {
      const parsed = SessionSnapshotSchema.safeParse(await withDeadline(sessionService.open(sessionId), null));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };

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

  const subscribersFor = async (type: GuestSessionEventType): Promise<SessionEventGuestRecord[]> => (await readSubscribers(type)) ?? [];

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
    contentOf: (snapshot: SessionSnapshot | null) => Promise<GuestSessionEventContent | null>;
  }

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

  const deliver = async (queue: SessionEventQueue, { type, body, hasContent }: { type: GuestSessionEventType; body: string; hasContent: boolean }): Promise<'done' | 'pause'> => {
    if (stopped) return 'done';
    let fresh: GuestRecord | undefined;
    try {
      const guests = await listGuests();
      fresh = Array.isArray(guests) ? guests.find((entry) => entry.id === queue.guest.id) : undefined;
    } catch {
      queue.items.unshift({ type, body, hasContent });
      return 'pause';
    }
    if (!isSessionEventSubscriber(fresh) || !fresh.sessionEvents.events.includes(type)) {
      queue.items.length = 0;
      queues.delete(queue.guest.id);
      return 'done';
    }
    if (hasContent && !holdsTranscript(fresh)) {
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

  const replyOfRun = async (sessionId: string, runId: string, snapshot: SessionSnapshot | null): Promise<string | null> => {
    const record = snapshot ?? await fetchSessionSnapshot(sessionId);
    if (stopped) return null;
    const turn = record?.turns.find((candidate) => candidate.runId === runId);
    const messageId = turn?.assistantMessageIds.at(-1);
    if (record && turn && isText(messageId)) {
      const settled = new Set(record.turns.filter((candidate) => ['completed', 'failed', 'cancelled'].includes(candidate.status)).map((candidate) => candidate.turnId));
      if (settled.has(turn.turnId)) {
        const message = record.messages.find((candidate) => candidate.messageId === messageId && candidate.role === 'assistant');
        if (message) {
          const text = message.parts.filter((part) => part.type === 'text').map((part) => part.content).filter(Boolean).join('\n').trim();
          return text.slice(0, SESSION_EVENT_REPLY_MAX + 1);
        }
      }
    }
    if (!isText(messageId)) return null;
    const raw = await withDeadline(fetchLastAssistantMessageText(sessionId, messageId, SESSION_EVENT_REPLY_MAX + 1), null);
    return typeof raw === 'string' ? raw : null;
  };

  const NO_SUBSCRIBER = 'no-subscriber';
  const evaluateTurnEnd = async (sessionId: string, scope: EventScope, finishedAt: number, turnEndedAt: number, runId: string): Promise<{ prepared: PreparedSessionEvent[]; waitingOnChildren: boolean } | typeof NO_SUBSCRIBER | undefined> => {
    const subscribers = await readSubscribers('turn-finished');
    if (subscribers === null) return undefined;
    if (subscribers.length === 0) return NO_SUBSCRIBER;
    const knownAsks = new Set(openAsks.get(sessionId) ?? []);
    const markBefore = busySessions.get(sessionId);
    const snapshot = await fetchSessionSnapshot(sessionId);
    if (stopped) return undefined;
    if (snapshot && snapshot.session.activeRunId !== null) return undefined;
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
    const turnEndedAt = now();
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
        return undefined;
      }
      if (result.waitingOnChildren) {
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

  const markRunAnnounced = (runId: string): void => {
    boundSet(announcedRuns);
    announcedRuns.add(runId);
    for (const [key, deferral] of [...deferredTurnEnds]) {
      if (deferral.runId === runId) deferredTurnEnds.delete(key);
    }
  };

  const evaluateDeferred = async (sessionId: string, scope: EventScope, turnEndedAt: number, runId: string, key: string): Promise<PreparedSessionEvent[] | undefined> => {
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
      const result = await evaluateTurnEnd(sessionId, scope ?? claim.scope, turnEndedAt, turnEndedAt, runId);
      if (result === NO_SUBSCRIBER) {
        deferredTurnEnds.delete(key);
        return undefined;
      }
      if (result !== undefined && !result.waitingOnChildren) {
        markRunAnnounced(runId);
        return result.prepared;
      }
      return undefined;
    } finally {
      releaseClaim();
      evaluatingRuns.delete(runId);
      turn.at = undefined;
    }
  };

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

  const reevaluateDeferralsAfterAsk = (sessionId: string): void => {
    if (openAsks.has(sessionId)) return;
    for (const [key, deferral] of [...deferredTurnEnds]) {
      if (deferral.sessionId !== sessionId || deferral.evaluating) continue;
      const runId = deferral.runId;
      const turnEndedAt = now();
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

  const processCanonicalEvent = (event: CanonicalEvent, scope?: EventScope) => {
    if (stopped || !event || typeof event !== 'object') return;
    if (!isText(event.sessionId) && event.type !== 'session.deleted') return;
    if (event.type === 'run.completed' || event.type === 'run.failed' || event.type === 'run.cancelled') {
      busySessions.delete(event.sessionId);
    }
    if (event.type === 'run.failed' || event.type === 'run.cancelled') {
      for (const [key, deferral] of [...deferredTurnEnds]) {
        if (deferral.sessionId === event.sessionId) deferredTurnEnds.delete(key);
      }
      clearAllAsks(event.sessionId);
    }
    if (event.type === 'run.cancelled') return;
    if (event.type === 'approval.resolved') { onApprovalResolved(event); return; }
    if (event.type === 'question.resolved') { onQuestionResolved(event); return; }
    if (event.type === 'approval.requested') {
      addAsk(event.sessionId, `permission:${event.approval.approvalId}`);
    }
    if (event.type === 'question.requested') {
      addAsk(event.sessionId, `question:${event.question.questionId}`);
    }
    if (event.type === 'run.started') {
      lastTerminalAt.delete(event.sessionId);
      if (isText(event.runId) && startedRuns.has(event.runId)) return;
      if (busySessions.has(event.sessionId)) return;
      markBusy(event.sessionId);
      if (isText(event.runId)) { boundSet(startedRuns); startedRuns.add(event.runId); }
    }
    if (event.type === 'session.updated') {
      if (event.archivedAt === null) {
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

  const sessionArchived = ({ sessionId, archivedAt, directory }: { sessionId: string; archivedAt: number; directory?: string | null }) => {
    if (stopped || !isText(sessionId)) return;
    prepareInOrder((admitted) => onArchived(sessionId, archivedAt, isText(directory) ? directory : null, admitted));
  };

  const sessionUnarchived = ({ sessionId }: { sessionId: string }) => {
    archivedSessions.delete(sessionId);
  };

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

  const pageSettled = ({ sessionId, pageId }: { sessionId: string; pageId: string }) => {
    if (!isText(sessionId) || !isText(pageId)) return;
    removeAsk(sessionId, `page:${pageId}`);
  };

  const runAccepted = ({ sessionId, runId, directory = null }: { sessionId: string; runId?: string | undefined; directory?: string | null }) => {
    if (stopped || !isText(sessionId)) return;
    observeSession(sessionId);
    if (isText(runId) && !startedRuns.has(runId)) {
      boundSet(startedRuns);
      startedRuns.add(runId);
      markBusy(sessionId);
      prepareInOrder((admitted) => onLifecycle('turn-started', sessionId, now(), isText(directory) ? directory : null, admitted));
    }
  };

  const reconcile = async () => {
    let guests;
    try {
      guests = await listGuests();
    } catch {
      return;
    }
    const subscribers = new Map((Array.isArray(guests) ? guests : []).filter(isSessionEventSubscriber).map((guest) => [guest.id, guest]));
    for (const [id, queue] of queues) {
      const guest = subscribers.get(id);
      if (guest) {
        queue.guest = guest as SessionEventGuestRecord;
        queue.backoffUntil = 0;
        queue.warnedNoService = false;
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
