import { readSessionMode } from './mode.ts';
import { z } from 'zod';
import type { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import {
  CounterSchema, EntityIdSchema, HistoryPageRequestSchema, HistoryPageSchema, NoticePartSchema,
  parseModelString, type HistoryPage, type HistoryPageRequest, type Message, type NoticePart, type TodoPhase,
  type Turn,
} from '@ohpichamber/agent-contract';
import type { ProjectionSeed } from '../projection/protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import {
  REF_TYPE, RUN_TYPE, WORKER_RUN_TYPE, TURN_TYPE, ReferenceSchema, type Reference, BRANCH_TYPE, opaqueNativeId,
  selectedBranchRevert, visible,
} from './projection-native.ts';
import { metadata, partId, ToolResultPayloadSchema, resultPayload, type ToolResultPayload, toolResultPart, parts } from './projection-parts.ts';
import { ASYNC_RESULT_CUSTOM_TYPE, asyncJobResultNotice } from './projection-async-results.ts';
import type { ProjectionSanitizer } from './projection-redaction.ts';
import { mapCompactionAction, type ProjectionCompaction } from './projection-compaction.ts';

const HistoricalTodoReminderSchema = z.looseObject({
  noticeType: z.literal('todo_reminder'),
  details: z.looseObject({ todos: z.array(z.looseObject({ status: z.string() })) }),
});
const WorkerRunSchema = z.strictObject({ runId: EntityIdSchema, origin: z.enum(['plan', 'goal']), createdAt: z.number().finite().nonnegative(), turnId: EntityIdSchema, userMessageId: EntityIdSchema });
const TerminalSchema = z.strictObject({
  runId: EntityIdSchema, status: z.enum(['completed', 'failed', 'cancelled']), origin: z.enum(['host', 'plan', 'goal']).optional(),
  finishedAt: z.number().finite().nonnegative(), error: z.string().optional(),
});
const TurnTerminalSchema = TerminalSchema.extend({ turnId: EntityIdSchema, startedAt: z.number().finite().nonnegative() });
const HistoryCursorSchema = z.tuple([EntityIdSchema, CounterSchema, EntityIdSchema.nullable(), EntityIdSchema.nullable(), z.number().int().nonnegative()]);

interface HistoryContext {
  manager: SessionManager;
  sessionId: string;
  sanitizer: ProjectionSanitizer;
  activeRunId: string | undefined;
  turnOpen: boolean;
  entryOffset: number;
  compaction: ProjectionCompaction;
  snapshotTodos: () => TodoPhase[];
}

export function historyPage(request: HistoryPageRequest, sessionId: string, readHistory: () => ProjectionSeed): HistoryPage {
  const parsed = HistoryPageRequestSchema.parse(request);
  if (parsed.sessionId !== sessionId) throw new ProjectionError(404, 'SESSION_NOT_FOUND', 'Session not found');
  const seed = readHistory();
  const leafIndex = parsed.leafTurnId === undefined ? seed.turns.length - 1 : seed.turns.findIndex(turn => turn.turnId === parsed.leafTurnId);
  if (parsed.leafTurnId !== undefined && leafIndex < 0) throw new ProjectionError(410, 'RESYNC_REQUIRED', 'History leaf is unavailable');
  const end = leafIndex + 1;
  let start = 0;
  if (parsed.cursor !== undefined) {
    let cursor: z.infer<typeof HistoryCursorSchema>;
    try { cursor = HistoryCursorSchema.parse(JSON.parse(Buffer.from(parsed.cursor, 'base64url').toString('utf8'))); }
    catch { throw new ProjectionError(400, 'INVALID_CURSOR', 'History cursor is invalid'); }
    if (cursor[0] !== seed.branch.branchId || cursor[1] !== seed.branch.branchVersion || cursor[2] !== seed.branch.leafMessageId
      || cursor[3] !== (parsed.leafTurnId ?? null) || cursor[4] > end) {
      throw new ProjectionError(410, 'RESYNC_REQUIRED', 'History selection has changed');
    }
    start = cursor[4];
  }
  const turns = seed.turns.slice(start, Math.min(start + (parsed.limit ?? 100), end));
  const selected = new Set(turns.map(turn => turn.turnId));
  const next = start + turns.length;
  return HistoryPageSchema.parse({
    sessionId, branch: seed.branch, turns,
    messages: seed.messages.filter(message => selected.has(message.turnId)),
    nextCursor: next < end ? Buffer.from(JSON.stringify([seed.branch.branchId, seed.branch.branchVersion,
    seed.branch.leafMessageId, parsed.leafTurnId ?? null, next])).toString('base64url') : null,
  });
}

export function readProjectionHistory(context: HistoryContext): ProjectionSeed {
  const { manager, sessionId, sanitizer, activeRunId, turnOpen, entryOffset, compaction, snapshotTodos } = context;
  const mode = readSessionMode(manager);
  const entries = manager.getBranch();
  const references = new Map<string, Reference>();
  const terminals = new Map<string, z.infer<typeof TerminalSchema>>();
  const turnTerminals = new Map<string, z.infer<typeof TurnTerminalSchema>>();
  const toolResults = new Map<string, ToolResultPayload>();
  for (const entry of entries) if (entry.type === 'message' && entry.message.role === 'toolResult') {
    toolResults.set(entry.message.toolCallId, ToolResultPayloadSchema.parse(entry.message));
  }
  let version = 0n;
  let updatedAt = 0;
  const workerRuns = new Map<string, z.infer<typeof WorkerRunSchema>>();
  const noticesByMessageId = new Map<string, NoticePart[]>();
  const unassociatedNotices: NoticePart[] = [];
  for (const entry of manager.getEntries()) {
    if (entry.type === 'custom' && entry.customType === 'ohpichamber.notice.v1') {
      const payload = entry.data as { messageId?: string | null; part?: unknown };
      const part = payload?.part ?? entry.data;
      const historical = HistoricalTodoReminderSchema.safeParse(part);
      const parsed = NoticePartSchema.safeParse(historical.success ? {
        ...historical.data,
        details: {
          ...historical.data.details,
          todos: historical.data.details.todos.map(todo => ({ ...todo, status: todo.status === 'blocked' ? 'pending' : todo.status })),
        },
      } : part);
      if (parsed.success) {
        if (payload?.messageId) {
          const list = noticesByMessageId.get(payload.messageId) ?? [];
          list.push(parsed.data);
          noticesByMessageId.set(payload.messageId, list);
        } else {
          unassociatedNotices.push(parsed.data);
        }
      }
    }
    const timestamp = Date.parse(entry.timestamp);
    if (Number.isFinite(timestamp)) updatedAt = Math.max(updatedAt, timestamp);
    // A tool result is a part of the message that made the call, not a
    // message of its own, so only messages that author a row count.
    if ((entry.type === 'message' && visible(entry.message) && entry.message.role !== 'toolResult')
      || (entry.type === 'custom_message' && (entry.customType === 'rewind-report' || entry.customType === ASYNC_RESULT_CUSTOM_TYPE))
      || entry.type === 'compaction') version++;
    if (entry.type !== 'custom') continue;
    if (entry.customType === BRANCH_TYPE) version++;
    if (entry.customType === REF_TYPE) {
      const reference = ReferenceSchema.parse(entry.data);
      references.set(reference.nativeEntryId, reference);
    } else if (entry.customType === RUN_TYPE) {
      const terminal = TerminalSchema.parse(entry.data);
      terminals.set(terminal.runId, terminal);
    } else if (entry.customType === WORKER_RUN_TYPE) {
      const workerRun = WorkerRunSchema.parse(entry.data);
      workerRuns.set(workerRun.runId, workerRun);
    } else if (entry.customType === TURN_TYPE) {
      const terminal = TurnTerminalSchema.parse(entry.data);
      turnTerminals.set(terminal.turnId, terminal);
    }
  }
  for (const workerRun of workerRuns.values()) {
    if (workerRun.runId !== activeRunId && !terminals.has(workerRun.runId)) {
      terminals.set(workerRun.runId, {
        runId: workerRun.runId, status: 'failed', origin: workerRun.origin,
        finishedAt: workerRun.createdAt, error: 'Agent execution was interrupted'
      });
    }
  }
  const turns: Turn[] = [];
  const messages: Message[] = [];
  /** Where each call lives, so a native result joins that same message. */
  const toolCallMessages = new Map<string, { message: Message; callPartId: string }>();
  const turnById = new Map<string, Turn>();
  const liveTurnIds = new Set<string>();
  let current: Turn | undefined;
  let leafMessageId: string | null = null;
  for (const [entryIndex, entry] of entries.entries()) {
    if (entry.type === 'custom_message' && entry.customType === 'rewind-report') {
      const details = entry.details;
      let report = '';
      if (details && typeof details === 'object' && 'report' in details && typeof details.report === 'string') {
        report = details.report.trim();
      } else if (typeof entry.content === 'string') {
        report = entry.content.trim();
      }
      const messageId = opaqueNativeId('message', sessionId, entry.id);
      const turnId = current?.turnId ?? opaqueNativeId('turn', sessionId, entry.id);
      const timestamp = new Date(entry.timestamp).getTime();
      messages.push({
        messageId, turnId, sessionId, role: 'system',
        createdAt: timestamp,
        parts: [{ type: 'step_summary', partId: partId(messageId, 0), title: report ? `Rewind: ${report}` : 'Rewound to checkpoint' }],
      });
      leafMessageId = messageId;
      continue;
    }
    if (entry.type === 'custom_message' && entry.customType === ASYNC_RESULT_CUSTOM_TYPE) {
      const messageId = opaqueNativeId('message', sessionId, entry.id);
      const notice = asyncJobResultNotice(entry.content, entry.details, partId(messageId, 0));
      if (!notice) continue;
      const timestamp = Date.parse(entry.timestamp) || Date.now();
      const turnId = current?.turnId ?? opaqueNativeId('turn', sessionId, entry.id);
      messages.push({
        messageId,
        turnId,
        sessionId,
        role: 'system',
        createdAt: timestamp,
        parts: [notice],
      });
      leafMessageId = messageId;
      continue;
    }
    if (entry.type === 'compaction') {
      const method = mapCompactionAction(entry.method);
      const compactionPart: NoticePart = {
        type: 'notice',
        partId: `${entry.id}:compaction`,
        noticeType: 'compaction',
        level: 'info',
        details: {
          method,
          tokensBefore: entry.tokensBefore ?? 0,
          ...(entry.tokensAfter !== undefined ? { tokensAfter: entry.tokensAfter } : {}),
          ...(entry.summary ? { summary: entry.summary } : {}),
          ...(entry.warning ? { warning: entry.warning } : {}),
        },
      };
      const messageId = opaqueNativeId('message', sessionId, entry.id);
      const createdAt = Date.parse(entry.timestamp) || Date.now();
      let turn = current;
      if (!turn) {
        const turnId = opaqueNativeId('turn', sessionId, entry.id);
        turn = {
          turnId,
          sessionId,
          runId: opaqueNativeId('run', sessionId, entry.id),
          userMessageId: messageId,
          assistantMessageIds: [],
          status: 'completed',
          startedAt: createdAt,
          finishedAt: createdAt,
        };
        turns.push(turn);
        turnById.set(turnId, turn);
        current = turn;
      }
      turn.assistantMessageIds.push(messageId);
      messages.push({
        messageId,
        turnId: turn.turnId,
        sessionId,
        role: 'assistant',
        createdAt,
        parts: [compactionPart],
      });
      leafMessageId = messageId;
      continue;
    }
    if (entry.type !== 'message' || !visible(entry.message)) continue;
    if (entry.message.role === 'toolResult') {
      // The result belongs to the message that made the call, exactly as the
      // live stream publishes it. A transcript never grows a result row of
      // its own, so history and stream agree on where it lives.
      const owner = toolCallMessages.get(entry.message.toolCallId);
      if (owner) owner.message.parts.push(toolResultPart(`${owner.callPartId}:result`,
        entry.message.toolCallId, entry.message.toolName, resultPayload(entry.message)));
      continue;
    }
    const native = entry.message;
    const reference = references.get(entry.id);
    const messageId = reference?.messageId ?? opaqueNativeId('message', sessionId, entry.id);
    const turnId = reference?.turnId ?? (native.role === 'user' && current
      ? opaqueNativeId('turn', sessionId, entry.id)
      : current?.turnId ?? opaqueNativeId('turn', sessionId, entry.id));
    if (!turnId) continue;
    const timestamp = native.timestamp;
    let turn = turnById.get(turnId);
    if (!turn) {
      const userMessageId = reference?.userMessageId ?? messageId;
      const runId = reference?.runId ?? opaqueNativeId('run', sessionId, entry.id);
      const terminal = turnTerminals.get(turnId);
      const live = activeRunId !== undefined && (reference?.runId === activeRunId
        || (turnOpen && entryIndex >= entryOffset));
      if (live) liveTurnIds.add(turnId);
      turn = {
        turnId, sessionId, runId, userMessageId, assistantMessageIds: [],
        status: terminal?.status ?? (live ? 'running' : 'completed'), startedAt: terminal?.startedAt ?? timestamp,
        ...(terminal?.finishedAt !== undefined ? { finishedAt: terminal.finishedAt } : live ? {} : { finishedAt: timestamp }),
        error: terminal?.error,
      };
      turns.push(turn);
      turnById.set(turnId, turn);
    }
    current = turn;
    const nativeMetadata = metadata(native);
    const message: Message = {
      messageId, turnId, sessionId, role: native.role,
      createdAt: timestamp, parts: parts(native, messageId, reference?.attachments ?? [], reference?.sessionMentions ?? [], reference?.contextEntries ?? [], toolResults), ...nativeMetadata,
    };
    messages.push(message);
    for (const part of message.parts) if (part.type === 'tool_call') toolCallMessages.set(part.toolCallId, { message, callPartId: part.partId });
    if (native.role === 'assistant') turn.assistantMessageIds.push(messageId);
    if (!turnTerminals.has(turn.turnId)) {
      if (liveTurnIds.has(turn.turnId) || activeRunId === turn.runId) {
        turn.status = 'running';
        delete turn.finishedAt;
      } else {
        const recovered = native.role === 'assistant'
          && (native.retryRecovery?.status === 'recovered' || native.retryRecovery?.status === 'superseded');
        const derived = native.role === 'assistant' && native.stopReason === 'error' && !recovered ? 'failed'
          : native.role === 'assistant' && native.stopReason === 'aborted' ? 'cancelled'
            : native.role === 'assistant' && native.stopReason !== 'toolUse' ? 'completed'
              : undefined;
        if (derived !== undefined) {
          const locked = turn.finishedAt !== undefined && turn.status !== 'completed';
          if (!locked && (derived !== 'completed' || turn.finishedAt === undefined)) {
            turn.status = derived;
            turn.finishedAt = timestamp;
          }
        } else if (turn.finishedAt === undefined) {
          turn.finishedAt = timestamp;
        }
      }
    }
    leafMessageId = messageId;
  }
  const firstVisibleMessage = messages.find((m) => m.role === 'user' || m.role === 'assistant');
  if (firstVisibleMessage && unassociatedNotices.length > 0) {
    firstVisibleMessage.parts.unshift(...unassociatedNotices);
  }
  for (const message of messages) {
    const persistedNotices = noticesByMessageId.get(message.messageId);
    if (persistedNotices) {
      for (const notice of persistedNotices) {
        if (!message.parts.some((p) => p.partId === notice.partId)) {
          message.parts.push(notice);
        }
      }
    }
  }
  const lastByRun = new Map<string, Turn>();
  for (const turn of turns) lastByRun.set(turn.runId, turn);
  for (const [runId, turn] of lastByRun) {
    const terminal = terminals.get(runId);
    if (!terminal || turnTerminals.has(turn.turnId)) continue;
    turn.status = terminal.status;
    turn.finishedAt = terminal.finishedAt;
    if (terminal.error !== undefined) turn.error = terminal.error;
  }
  const messagesByTurnId = new Map<string, Message[]>();
  for (const message of messages) {
    const list = messagesByTurnId.get(message.turnId);
    if (list) list.push(message); else messagesByTurnId.set(message.turnId, [message]);
  }
  for (const turn of turns) {
    const own = messagesByTurnId.get(turn.turnId);
    if (!own || own.length === 0) continue;
    let first = own[0]!.createdAt;
    let last = own[0]!.createdAt;
    for (const message of own) {
      if (message.createdAt < first) first = message.createdAt;
      if (message.createdAt > last) last = message.createdAt;
    }
    if (first < turn.startedAt) turn.startedAt = first;
    const isLive = turn.status === 'running' || turn.status === 'pending' || turn.status === 'awaiting_approval' || turn.status === 'awaiting_input';
    if (!isLive && (turn.finishedAt === undefined || turn.finishedAt < last)) turn.finishedAt = last;
  }

  const header = manager.getHeader();
  const createdAt = header ? Date.parse(header.timestamp) : Date.now();
  const selection = selectedBranchRevert(entries);
  let nativeSelection: ProjectionSeed['selection'] = { model: null, thinkingLevel: null };
  for (const entry of entries) {
    if (entry.type === 'model_change') {
      // A native persisted `model_change` names `provider/model`, and its
      // thinking level travels in a separate entry; the selector grammar
      // reads the pair without mistaking an id's own colon for a suffix.
      const parsed = parseModelString(entry.model);
      if (parsed) {
        nativeSelection = {
          ...nativeSelection,
          model: { providerId: parsed.providerId, modelId: parsed.modelId }
        };
      }
    } else if (entry.type === 'thinking_level_change') {
      nativeSelection = { ...nativeSelection, thinkingLevel: entry.configured ?? entry.thinkingLevel ?? null };
    }
  }
  for (const message of messages) {
    for (const part of message.parts) sanitizer.publicPart(part);
    if (message.providerId !== undefined) message.providerId = sanitizer.publicText(message.providerId);
    if (message.modelId !== undefined) message.modelId = sanitizer.publicText(message.modelId);
  }
  for (const turn of turns) if (turn.error !== undefined) turn.error = sanitizer.publicText(turn.error);
  const title = manager.getSessionName()?.trim();
  const todos = snapshotTodos();
  const seed: ProjectionSeed = {
    createdAt, updatedAt: Math.max(createdAt, updatedAt, messages.at(-1)?.createdAt ?? createdAt), mode, selection: nativeSelection,
    compacting: compaction.snapshot(),
    todos,
    branch: {
      branchId: `branch:${sessionId}`, branchVersion: version.toString(), leafMessageId,
      ...(selection?.revertedMessageId ? { revert: { messageId: selection.revertedMessageId } } : undefined)
    }, turns, messages,
  };
  if (title) seed.title = title;
  return seed;
}
