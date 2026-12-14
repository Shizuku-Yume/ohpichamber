import { z } from 'zod';
import { isRecord, isString } from '../shared/guards.js';
import type { JsonValue } from '../shared/json-values.js';
import type {
  KnowledgeNote,
  KnowledgePlan,
  KnowledgeSummary,
  KnowledgeReadError,
  SessionKnowledgeDependencies,
  SessionPins,
} from './contracts.js';

const KNOWLEDGE_METADATA_KEY = 'knowledge_context_delivered';
const PINS_METADATA_KEY = 'project_context_pins';
const KNOWLEDGE_MAX_LENGTH = 8000;

const truncate = (value: string): string => (
  value.length <= KNOWLEDGE_MAX_LENGTH
    ? value
    : `${value.slice(0, KNOWLEDGE_MAX_LENGTH - 1)}…\n\n(truncated)`
);

export interface KnowledgeContentInput {
  error?: KnowledgeReadError;
  notes: KnowledgeNote[];
  plans: KnowledgePlan[];
}

export interface PendingKnowledgeResult {
  error?: KnowledgeReadError;
  stale?: true;
  text: string;
  signature: string;
}

export interface KnowledgeSessionRecord {
  metadata?: JsonValue | null | undefined;
}

export type KnowledgePinKind = 'note' | 'plan';

export interface SessionKnowledgeRuntime {
  collect: (directory: string, pins?: SessionPins) => Promise<KnowledgeContentInput>;
  collectSummary: (directory: string, pins?: SessionPins) => Promise<KnowledgeSummary>;
  collectSummaryForSession: (sessionId: string, directory: string) => Promise<KnowledgeSummary>;
  resolvePending: (directory: string, deliveredSignature: string, pins?: SessionPins) => Promise<PendingKnowledgeResult>;
  resolvePendingForSession: (sessionId: string, directory: string) => Promise<PendingKnowledgeResult>;
  recordDelivered: (sessionId: string, directory: string, signature: string) => Promise<void>;
  readDeliveredSignature: (session: KnowledgeSessionRecord | null | undefined) => string;
  readPins: (session: KnowledgeSessionRecord | null | undefined) => SessionPins;
  setPin: (sessionId: string, directory: string, kind: KnowledgePinKind, id: string, pinned: boolean) => Promise<SessionPins>;
  metadataKey: typeof KNOWLEDGE_METADATA_KEY;
  pinsMetadataKey: typeof PINS_METADATA_KEY;
}

export const buildKnowledgeSignature = ({ notes, plans }: KnowledgeContentInput): string => {
  const parts = [
    ...notes.map((note) => `n:${note.id}:${note.updatedAt}`),
    ...plans.map((plan) => `p:${plan.id}:${plan.title}`),
  ];
  return parts.length === 0 ? '' : parts.sort().join('|');
};

const buildPinnedBlock = ({ notes, plans }: KnowledgeContentInput): string => {
  const sections: string[] = [];
  if (notes.length > 0) {
    const rendered = notes
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((note) => `- ${note.body.trim()}`)
      .join('\n');
    sections.push(`## Pinned notes\n\n${rendered}`);
  }
  for (const plan of plans) {
    sections.push(plan.body
      ? `## Pinned plan: ${plan.title}\n\n${plan.body}`
      : `## Pinned plan: ${plan.title}\n\n(plan content unavailable)`);
  }
  return sections.join('\n\n');
};

export const buildKnowledgeText = ({ notes, plans }: KnowledgeContentInput): string => {
  const blocks = [buildPinnedBlock({ notes, plans })].filter(Boolean);
  if (blocks.length === 0) return '';

  const assembled = blocks.join('\n\n');
  return assembled.length <= KNOWLEDGE_MAX_LENGTH
    ? assembled
    : `${truncate(assembled)}\n\n(project knowledge truncated)`;
};

const StoredKnowledgeMetadataSchema = z.object({
  ohpichamber: z.object({
    knowledge_context_delivered: z.string().optional(),
    project_context_pins: z.object({
      notes: z.array(z.unknown()).optional(),
      plans: z.array(z.unknown()).optional(),
    }).optional(),
  }).optional(),
});

const uniqueTrimmedStrings = (values: z.infer<typeof StoredKnowledgeMetadataSchema>['ohpichamber'] extends infer _ ? unknown[] | undefined : never): string[] => {
  if (!Array.isArray(values)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of values) {
    if (!isString(entry)) continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
};

interface TrustedKnowledge {
  directory: string;
  projectId: string;
  pins: SessionPins;
  delivered: string;
  text: string;
  signature: string;
}

interface TrustedSlot {
  last?: TrustedKnowledge;
}

const MAX_TRUSTED_SESSIONS = 64;
const TRANSIENT_READ_CODES = new Set(['EAGAIN', 'EBUSY', 'EIO', 'EMFILE', 'ENFILE', 'ETIMEDOUT', 'SQLITE_BUSY', 'SQLITE_LOCKED']);

const isTransientRead = (cause: unknown): cause is { code: string } => {
  if (!isRecord(cause) || !isString(cause.code) || 'status' in cause || 'statusCode' in cause) return false;
  const source = cause.code === 'METADATA_READ_FAILED' ? cause.cause : cause;
  if (!isRecord(source) || 'status' in source || 'statusCode' in source || source.cause != null) return false;
  return isString(source.code) && (TRANSIENT_READ_CODES.has(source.code)
    || (source.code === 'ERR_SQLITE_ERROR' && (source.errcode === 5 || source.errcode === 6)));
};

const hasPins = (pins: SessionPins) => pins.notes.length > 0 || pins.plans.length > 0;
const pinSetKey = (pins: SessionPins) => JSON.stringify([[...pins.notes].sort(), [...pins.plans].sort()]);

const pending = (text: string, signature: string, delivered: string): PendingKnowledgeResult =>
  ({ text: signature === delivered ? '' : text, signature });

export const createSessionKnowledgeRuntime = (dependencies: SessionKnowledgeDependencies): SessionKnowledgeRuntime => {
  const {
    projectContextRuntime,
    resolveProjectId,
    readSessionMetadata = null,
    persistSessionMetadata = null,
  } = dependencies;

  const requireMetadataStore = () => {
    if (!readSessionMetadata || !persistSessionMetadata) {
      throw new Error('project knowledge needs a session metadata store');
    }
    return { read: readSessionMetadata, persist: persistSessionMetadata };
  };

  const readStoredSession = async (sessionId: string): Promise<KnowledgeSessionRecord> => {
    if (!readSessionMetadata) {
      throw new Error('project knowledge needs a session metadata store');
    }
    const metadata = await readSessionMetadata(sessionId);
    if (metadata != null && !StoredKnowledgeMetadataSchema.safeParse(metadata).success) {
      throw new Error('Invalid session knowledge metadata');
    }
    return { metadata };
  };

  const readPins = (session: KnowledgeSessionRecord | null | undefined): SessionPins => {
    const metadata = isRecord(session?.metadata) ? session.metadata : null;
    const parsed = StoredKnowledgeMetadataSchema.safeParse(metadata);
    const pins = parsed.success ? parsed.data.ohpichamber?.project_context_pins : undefined;
    return {
      notes: uniqueTrimmedStrings(pins?.notes),
      plans: uniqueTrimmedStrings(pins?.plans),
    };
  };

  const readPinned = async (projectId: string, pins: SessionPins) => {
    const context = await projectContextRuntime.readContext(projectId);
    const noteIds = new Set(pins.notes);
    const planIds = new Set(pins.plans);
    return {
      notes: context.notes.filter((note) => noteIds.has(note.id)),
      plans: context.plans.filter((plan) => planIds.has(plan.id)),
    };
  };

  const readContent = async (projectId: string, pins: SessionPins): Promise<KnowledgeContentInput> => {
    const { notes, plans } = await readPinned(projectId, pins);
    const result: KnowledgeContentInput = { notes, plans: [] };
    result.plans = await Promise.all(plans.map(async ({ id, title }) => {
      try {
        const content = await projectContextRuntime.readPlan?.(projectId, id);
        if (content) return { id, title, body: content.body.trim() };
        result.error = { code: 'PLAN_READ_FAILED', retryable: false };
      } catch (cause) {
        result.error = { code: 'PLAN_READ_FAILED', retryable: result.error?.retryable !== false && isTransientRead(cause) };
      }
      return { id, title, body: '' };
    }));
    return result;
  };

  const collect = async (directory: string, pins: SessionPins = { notes: [], plans: [] }): Promise<KnowledgeContentInput> => {
    if (!hasPins(pins)) return { notes: [], plans: [] };
    try {
      const projectId = directory && await resolveProjectId(directory);
      if (!projectId) return { notes: [], plans: [], error: { code: 'PROJECT_READ_FAILED', retryable: false } };
      return await readContent(projectId, pins);
    } catch (cause) {
      return { notes: [], plans: [], error: { code: 'PROJECT_READ_FAILED', retryable: isTransientRead(cause) } };
    }
  };

  const collectSummary = async (directory: string, pins: SessionPins = { notes: [], plans: [] }): Promise<KnowledgeSummary> => {
    if (!hasPins(pins)) return { notes: [], plans: [] };
    try {
      const projectId = directory && await resolveProjectId(directory);
      if (!projectId) return { notes: [], plans: [], error: { code: 'PROJECT_READ_FAILED', retryable: false } };
      const { notes, plans } = await readPinned(projectId, pins);
      return {
        notes: notes.map(({ id, body }) => ({ id, body })),
        plans: plans.map(({ id, title }) => ({ id, title })),
      };
    } catch (cause) {
      return { notes: [], plans: [], error: { code: 'PROJECT_READ_FAILED', retryable: isTransientRead(cause) } };
    }
  };

  const readDeliveredSignature = (session: KnowledgeSessionRecord | null | undefined): string => {
    const metadata = isRecord(session?.metadata) ? session.metadata : null;
    const parsed = StoredKnowledgeMetadataSchema.safeParse(metadata);
    return parsed.success ? (parsed.data.ohpichamber?.knowledge_context_delivered ?? '') : '';
  };

  const resolvePending = async (
    directory: string,
    deliveredSignature: string,
    pins: SessionPins = { notes: [], plans: [] },
  ): Promise<PendingKnowledgeResult> => {
    const collected = await collect(directory, pins);
    const result = pending(buildKnowledgeText(collected), buildKnowledgeSignature(collected), deliveredSignature);
    if (collected.error) result.error = collected.error;
    return result;
  };

  const trusted = new Map<string, TrustedSlot>();

  const resolvePendingForSession = async (sessionId: string, directory: string): Promise<PendingKnowledgeResult> => {
    const previous = trusted.get(sessionId)?.last;
    const slot: TrustedSlot = {};
    if (previous?.directory === directory) slot.last = previous;
    trusted.delete(sessionId);
    trusted.set(sessionId, slot);
    if (trusted.size > MAX_TRUSTED_SESSIONS) {
      const oldest = trusted.keys().next().value;
      if (oldest !== undefined) trusted.delete(oldest);
    }
    const current = () => trusted.get(sessionId) === slot;
    const discard = (error?: KnowledgeReadError): PendingKnowledgeResult => {
      if (current()) trusted.delete(sessionId);
      const result: PendingKnowledgeResult = { text: '', signature: '' };
      if (error) result.error = error;
      return result;
    };
    const revoked: KnowledgeReadError = { code: 'PINS_READ_FAILED', retryable: false };
    if (!sessionId.trim() || !directory.trim()) return discard(revoked);

    let session: KnowledgeSessionRecord | undefined;
    let pinError: KnowledgeReadError | undefined;
    try {
      session = await readStoredSession(sessionId);
    } catch (cause) {
      pinError = { code: 'PINS_READ_FAILED', retryable: isTransientRead(cause) };
      if (!pinError.retryable || !slot.last) return discard(pinError);
    }
    const pins = pinError ? slot.last?.pins : readPins(session);
    if (!pins || !hasPins(pins)) return discard(pinError);
    let projectId: string | null;
    try {
      projectId = await resolveProjectId(directory);
    } catch (cause) {
      return discard({ code: 'PROJECT_READ_FAILED', retryable: isTransientRead(cause) });
    }
    if (!projectId) return discard({ code: 'PROJECT_READ_FAILED', retryable: false });
    if (!current()) return discard(revoked);
    const prior = slot.last;
    if (prior && (prior.projectId !== projectId || pinSetKey(prior.pins) !== pinSetKey(pins))) delete slot.last;
    if (pinError && !slot.last) return discard(pinError);
    const delivered = pinError ? slot.last?.delivered ?? '' : readDeliveredSignature(session);
    const recover = (error: KnowledgeReadError): PendingKnowledgeResult => {
      if (!current() || !error.retryable || !slot.last) return discard(error);
      slot.last.delivered = delivered;
      return { ...pending(slot.last.text, slot.last.signature, delivered), stale: true, error };
    };

    let content: KnowledgeContentInput;
    try {
      content = await readContent(projectId, pins);
    } catch (cause) {
      return recover({ code: 'PROJECT_READ_FAILED', retryable: isTransientRead(cause) });
    }
    if (!current()) return discard(revoked);
    const signature = buildKnowledgeSignature(content);
    const text = buildKnowledgeText(content);
    if (!signature) return discard(content.error ?? pinError);
    if (pinError) {
      if (content.error && !content.error.retryable) return discard(content.error);
      if (slot.last?.signature !== signature || (!content.error && slot.last.text !== text)) return discard(pinError);
      return recover(pinError);
    }
    if (content.error) {
      if (content.error.retryable && slot.last?.signature === signature) return recover(content.error);
      trusted.delete(sessionId);
      return { ...pending(text, signature, delivered), error: content.error };
    }
    slot.last = { directory, projectId, pins, delivered, text, signature };
    return pending(text, signature, delivered);
  };

  const collectSummaryForSession = async (sessionId: string, directory: string): Promise<KnowledgeSummary> => {
    try {
      const session = await readStoredSession(sessionId);
      const pins = readPins(session);
      const summary = await collectSummary(directory, pins);
      if (!hasPins(pins) || summary.error?.retryable === false) trusted.delete(sessionId);
      return summary;
    } catch (cause) {
      const retryable = isTransientRead(cause);
      if (!retryable) trusted.delete(sessionId);
      return { notes: [], plans: [], error: { code: 'PINS_READ_FAILED', retryable } };
    }
  };

  const setPin = async (
    sessionId: string,
    directory: string,
    kind: KnowledgePinKind,
    id: string,
    pinned: boolean,
  ): Promise<SessionPins> => {
    const { persist } = requireMetadataStore();
    trusted.delete(sessionId);
    const pins = readPins(await readStoredSession(sessionId));
    const key = kind === 'note' ? 'notes' : 'plans';
    const next = new Set(pins[key]);
    if (pinned) next.add(id);
    else next.delete(id);
    const nextPins: SessionPins = { ...pins, [key]: [...next] };
    try {
      await persist(sessionId, directory, {
        ohpichamber: {
          [PINS_METADATA_KEY]: { notes: nextPins.notes, plans: nextPins.plans },
          [KNOWLEDGE_METADATA_KEY]: '',
        },
      });
      return nextPins;
    } finally {
      trusted.delete(sessionId);
    }
  };

  const recordDelivered = async (sessionId: string, directory: string, signature: string): Promise<void> => {
    const { persist } = requireMetadataStore();
    try {
      await persist(sessionId, directory, {
        ohpichamber: { [KNOWLEDGE_METADATA_KEY]: signature },
      });
    } catch (cause) {
      trusted.delete(sessionId);
      throw cause;
    }
    const last = trusted.get(sessionId)?.last;
    if (last && last.directory === directory && last.signature === signature) last.delivered = signature;
    else trusted.delete(sessionId);
  };

  return {
    collect,
    collectSummary,
    collectSummaryForSession,
    resolvePending,
    resolvePendingForSession,
    recordDelivered,
    readDeliveredSignature,
    readPins,
    setPin,
    metadataKey: KNOWLEDGE_METADATA_KEY,
    pinsMetadataKey: PINS_METADATA_KEY,
  };
};
