import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentSessionEvent } from '@oh-my-pi/pi-coding-agent/session/agent-session-events';
import type { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import { getLatestTodoPhasesFromEntries, getTodoHudVisibility, isTodoPhase } from '@oh-my-pi/pi-coding-agent/tools/todo';
import { isClosedTodo } from '@oh-my-pi/pi-coding-agent/tools/details/todo';
import {
  NoticePartSchema, type HistoryPage, type HistoryPageRequest, type NoticePart, type PromptAttachment,
  type PromptContext, type Run, type RunOrigin, type SessionMention, type TodoPhase,
} from '@ohpichamber/agent-contract';
import type { ProjectionEvent, ProjectionInput, ProjectionSeed } from '../projection/protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import {
  type NativeMessage, sessionMentions, type PromptContextEntry, promptContextEntries, REF_TYPE, RUN_TYPE,
  WORKER_RUN_TYPE, TURN_TYPE, type Reference, opaqueNativeId, nativeReferences, visible,
} from './projection-native.ts';
import { type LiveMessage, metadata, partId, resultPayload, AssistantModelMismatchSchema, parts } from './projection-parts.ts';
import { asyncJobResultNotice, isAsyncResultMessage } from './projection-async-results.ts';
import { type PrivateRoot, type NativeTodoPhaseInput, ProjectionSanitizer } from './projection-redaction.ts';
import { ProjectionCompaction } from './projection-compaction.ts';
import { ProjectionStream } from './projection-stream.ts';
import { historyPage, readProjectionHistory } from './projection-history.ts';

export { BRANCH_TYPE, resolveCanonicalMessage, selectedBranchRevert, type BranchSelection } from './projection-native.ts';
export { nativePrivateRootContext, rememberPrivateRoots } from './projection-redaction.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NoticePartInput = DistributiveOmit<NoticePart, 'partId'>;

const TodoToolResultDetailsSchema = z.looseObject({ op: z.string().optional(), phases: z.array(z.unknown()).optional() });

/** Native transcript owns content; custom entries retain canonical identity and lifecycle times. */
export class WorkerProjection {
  private run: Run | null = null;
  private turn: { turnId: string; userMessageId: string; open: boolean; startedAt: number } | undefined;
  private message: LiveMessage | undefined;
  private readonly pending: LiveMessage[] = [];
  private attachments: PromptAttachment[] = [];
  private sessionMentions: SessionMention[] = [];
  private contextEntries: PromptContextEntry[] = [];
  private readonly queuedPrompts = new WeakMap<NativeMessage, { messageId: string; attachments: PromptAttachment[]; sessionMentions: SessionMention[]; contextEntries: PromptContextEntry[] }>();
  private entryOffset: number;
  private stopReason: 'error' | 'aborted' | undefined;
  private providerError: string | undefined;
  private cancelRequestedRunId: string | undefined;
  private lastCacheRead = 0;
  private lastProjectedTodosJson = '[]';
  private readonly deferredNotices: NoticePart[] = [];
  private readonly sanitizer: ProjectionSanitizer;
  private readonly stream: ProjectionStream;
  private readonly compaction: ProjectionCompaction;

  constructor(
    private readonly manager: SessionManager,
    private readonly sessionId: string,
    privateRoots: readonly PrivateRoot[] = [],
    private readonly readLiveTodos?: () => readonly NativeTodoPhaseInput[],
    private readonly sanitizeProviderError: (text: string) => string = text => text,
  ) {
    this.entryOffset = manager.getBranch().length;
    this.sanitizer = new ProjectionSanitizer(manager, privateRoots);
    this.stream = new ProjectionStream(this.sanitizer);
    this.compaction = new ProjectionCompaction(manager, this.sanitizer, timestamp => this.syncTodosIfChanged(timestamp));
    this.lastProjectedTodosJson = JSON.stringify(this.currentTodos());
  }

  publicText(text: string, context = ''): string {
    return this.sanitizer.publicText(text, context);
  }

  private persistAndPublishNotice(
    notice: NoticePartInput,
    timestamp: number,
    emit: (event: ProjectionEvent) => void,
  ): void {
    const lastEntry = this.manager.getBranch().findLast((e) => e.type === 'message' && visible(e.message));
    const branchMessageId = lastEntry
      ? (nativeReferences(this.manager).get(lastEntry.id)?.messageId ?? opaqueNativeId('message', this.sessionId, lastEntry.id))
      : null;
    const targetMessageId = this.message?.messageId ?? this.pending.at(-1)?.messageId ?? branchMessageId;
    const noticePartId = targetMessageId
      ? `${targetMessageId}:notice:${randomUUID()}`
      : `${this.sessionId}:notice:${randomUUID()}`;

    const noticePart = NoticePartSchema.parse({ ...notice, partId: noticePartId });

    this.manager.appendCustomEntry('ohpichamber.notice.v1', {
      messageId: targetMessageId,
      turnId: this.turn?.turnId ?? null,
      part: noticePart,
      timestamp,
    });

    if (targetMessageId) {
      emit({ type: 'part.started', messageId: targetMessageId, part: noticePart });
      emit({ type: 'part.completed', part: noticePart });
    } else {
      this.deferredNotices.push(noticePart);
    }
  }

  /**
   * An async job delivery as a canonical `system` row carrying the structured
   * `async_job_result` notice, mirroring the history rebuild of the same
   * `custom_message` entry. Deliveries only arrive while a run is live; with
   * no open turn the persisted entry still lands on rebuild.
   */
  private projectAsyncJobResult(message: Extract<NativeMessage, { role: 'custom' }>, emit: (event: ProjectionEvent) => void): void {
    if (!this.turn) return;
    const messageId = randomUUID();
    const notice = asyncJobResultNotice(message.content, message.details, partId(messageId, 0));
    if (!notice) return;
    emit({ type: 'message.created', messageId, turnId: this.turn.turnId, role: 'system' });
    emit({ type: 'part.started', messageId, part: notice });
    emit({ type: 'part.completed', part: notice });
  }

  private toNativeTodoPhases(phases: readonly NativeTodoPhaseInput[]): TodoPhase[] {
    return phases.map((phase) => ({
      name: phase.name,
      tasks: phase.tasks.map((task) => ({
        content: task.content,
        status: task.status,
      })),
    }));
  }

  currentTodos(): TodoPhase[] {
    const raw = this.readLiveTodos
      ? this.readLiveTodos()
      : getLatestTodoPhasesFromEntries(this.manager.getBranch());
    if (raw.length > 0 && getTodoHudVisibility(this.manager.getBranch(), this.toNativeTodoPhases(raw)) === 'dismissed') {
      return [];
    }
    return this.sanitizer.sanitizeTodoPhases(raw);
  }

  hasPendingAutoClearTodos(): boolean {
    const todos = this.currentTodos();
    if (todos.length === 0) return false;
    const tasks = todos.flatMap((phase) => phase.tasks);
    return tasks.length > 0 && tasks.every(isClosedTodo);
  }

  syncTodosIfChanged(timestamp: number): ProjectionInput | undefined {
    const todos = this.currentTodos();
    const serialized = JSON.stringify(todos);
    if (serialized === this.lastProjectedTodosJson) return undefined;
    this.lastProjectedTodosJson = serialized;
    return { timestamp, event: { type: 'session.updated', todos } };
  }

  publishNotice(notice: NoticePartInput, timestamp: number): ProjectionInput[] {
    const result: ProjectionInput[] = [];
    this.persistAndPublishNotice(notice, timestamp, event => { result.push({ timestamp, event }); });
    return this.sanitizer.publicEvents(result);
  }
  seed(): ProjectionSeed { return this.readHistory(); }
  resetSelection(): void {
    this.entryOffset = this.manager.getBranch().length;
    this.compaction.reset();
    this.lastProjectedTodosJson = JSON.stringify(this.currentTodos());
  }
  activeRun(): Run | null { return this.run; }
  currentTurn(): { turnId: string } | undefined { return this.turn?.open ? { turnId: this.turn.turnId } : undefined; }
  admitQueuedPrompt(message: Extract<NativeMessage, { role: 'user' }>, attachments: PromptAttachment[], context: readonly PromptContext[] = [], correlationId?: string): string {
    const messageId = correlationId ?? randomUUID();
    this.queuedPrompts.set(message, { messageId, attachments, sessionMentions: sessionMentions(context), contextEntries: promptContextEntries(context) });
    return messageId;
  }

  /** Abort intent is latched before the native abort await so a losing completion cannot overwrite it. */
  requestCancel(runId: string): void {
    if (this.run?.runId === runId) this.cancelRequestedRunId = runId;
  }

  beginRun(runId: string, timestamp: number, attachments: PromptAttachment[] = [], contextOrOrigin: readonly PromptContext[] | RunOrigin = [], explicitOrigin?: RunOrigin): ProjectionInput[] {
    if (this.run) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
    this.cancelRequestedRunId = undefined;
    const context = Array.isArray(contextOrOrigin) ? contextOrOrigin : [];
    const origin: RunOrigin = explicitOrigin ?? (typeof contextOrOrigin === 'string' ? contextOrOrigin : 'host');
    this.run = { runId, sessionId: this.sessionId, status: 'running', origin, createdAt: timestamp };
    this.turn = undefined;
    this.message = undefined;
    this.stopReason = undefined;
    this.providerError = undefined;
    this.stream.clearLiveTools();
    this.attachments = attachments;
    this.sessionMentions = sessionMentions(context);
    this.contextEntries = promptContextEntries(context);
    const result: ProjectionInput[] = [{ timestamp, event: { type: 'run.started', runId, origin, createdAt: timestamp } }];
    if (origin !== 'host') {
      // The turn's opaque user identity is all a non-host run needs: the
      // native prompt OMP writes for a plan or goal turn is the turn's own
      // content, so OhPiChamber must not author an empty user message beside it.
      const turnId = randomUUID(), userMessageId = randomUUID();
      this.turn = { turnId, userMessageId, open: true, startedAt: timestamp };
      this.manager.appendCustomEntry(WORKER_RUN_TYPE, { runId, origin, createdAt: timestamp, turnId, userMessageId });
      result.push({ timestamp, event: { type: 'turn.started', turnId, runId, userMessageId } });
    }
    return result;
  }

  consume(event: AgentSessionEvent): ProjectionInput[] {
    const queued = event.type === 'message_start' && event.message.role === 'user' ? this.queuedPrompts.get(event.message) : undefined;
    const timestamp = Date.now();
    const result: ProjectionInput[] = !this.run && queued ? this.beginRun(randomUUID(), timestamp) : [];
    const emit = (payload: ProjectionEvent): void => { result.push({ timestamp, event: payload }); };

    switch (event.type) {
      case 'agent_start': case 'agent_pause': case 'agent_end': {
        const todoUpdate = this.syncTodosIfChanged(timestamp);
        if (todoUpdate) emit(todoUpdate.event);
        break;
      }
      case 'auto_compaction_start': case 'manual_compaction_start':
      case 'auto_compaction_end': case 'manual_compaction_end':
        this.compaction.consume(event, timestamp, emit);
        return this.sanitizer.publicEvents(result);
      case 'todo_auto_clear': {
        this.lastProjectedTodosJson = '[]';
        emit({ type: 'session.updated', todos: [] });
        return this.sanitizer.publicEvents(result);
      }
      case 'todo_reminder': {
        this.persistAndPublishNotice({
          type: 'notice',
          noticeType: 'todo_reminder',
          level: 'warning',
          details: {
            attempt: event.attempt,
            maxAttempts: event.maxAttempts,
            todos: (event.todos ?? []).map(t => ({ content: t.content, status: t.status })),
          },
        }, timestamp, emit);
        return this.sanitizer.publicEvents(result);
      }
      case 'ttsr_triggered': {
        const rules = event.rules ?? [];
        this.persistAndPublishNotice({
          type: 'notice',
          noticeType: 'ttsr_triggered',
          level: 'warning',
          details: { rules: rules.map(r => ({ name: r.name, description: r.description })) },
        }, timestamp, emit);
        return this.sanitizer.publicEvents(result);
      }
      case 'auto_retry_start': {
        this.persistAndPublishNotice({
          type: 'notice',
          noticeType: 'auto_retry_start',
          level: 'warning',
          details: {
            attempt: event.attempt,
            maxAttempts: event.maxAttempts,
            delayMs: event.delayMs,
            errorMessage: this.publicText(event.errorMessage ?? ''),
          },
        }, timestamp, emit);
        return this.sanitizer.publicEvents(result);
      }
      case 'retry_fallback_applied': {
        this.persistAndPublishNotice({
          type: 'notice',
          noticeType: 'retry_fallback_applied',
          level: 'warning',
          details: {
            from: event.from,
            to: event.to,
            role: event.role,
            reason: event.reason ? this.publicText(event.reason) : undefined,
          },
        }, timestamp, emit);
        return this.sanitizer.publicEvents(result);
      }
    }

    const run = this.run;
    if (!run) return result;
    switch (event.type) {
      case 'message_start': {
        if (!visible(event.message)) break;
        const native = event.message;
        if (native.role === 'toolResult') {
          this.stream.publishToolResult(resultPayload(native), true, emit);
          break;
        }
        if (!this.turn?.open) {
          const turnId = randomUUID();
          const userMessageId = queued?.messageId ?? randomUUID();
          this.turn = { turnId, userMessageId, open: true, startedAt: timestamp };
          emit({ type: 'turn.started', turnId, runId: run.runId, userMessageId });
        }
        const turn = this.turn;
        if (!turn) throw new ProjectionError(503, 'INTERNAL_ERROR', 'Native message has no turn');
        const messageId = native.role === 'user' ? queued?.messageId ?? randomUUID() : randomUUID();
        const nativeMetadata = metadata(native);
        const current: LiveMessage = {
          messageId, turnId: turn.turnId, runId: run.runId,
          userMessageId: turn.userMessageId,
          nativeMessage: native,
          attachments: native.role === 'user' ? queued?.attachments ?? this.attachments : [], started: new Set(), ...nativeMetadata,
          sessionMentions: native.role === 'user' ? queued?.sessionMentions ?? this.sessionMentions : [],
          contextEntries: native.role === 'user' ? queued?.contextEntries ?? this.contextEntries : [],
          startedPartIds: new Set(),
          lastEmittedToolInputByCallId: new Map(),
          editPreviewsByToolCallId: new Map(),
        };
        if (native.role === 'user') { this.queuedPrompts.delete(native); this.attachments = []; this.sessionMentions = []; this.contextEntries = []; }
        this.message = current;
        this.pending.push(current);
        emit({ type: 'message.created', messageId, turnId: turn.turnId, role: native.role, ...nativeMetadata });
        for (const part of parts(native, messageId, current.attachments, current.sessionMentions, current.contextEntries)) {
          if (native.role === 'assistant' && (part.type === 'text' || part.type === 'reasoning')) {
            // A live assistant start may already carry the first streamed text. The
            // following text_delta authors that same text again, so seed an empty
            // part; non-stream starts are completed by message_end's full part.
            part.content = '';
          }
          emit({ type: 'part.started', messageId, part });
          current.startedPartIds.add(part.partId);
          const index = native.content instanceof Array
            ? native.content.findIndex((item, index) => part.partId === partId(messageId, index)) : 0;
          if (index >= 0) {
            current.started.add(index);
            if (part.type === 'tool_call') this.stream.ownToolCall(part.toolCallId, part.toolName, current, index);
          }
        }
        if (this.deferredNotices.length > 0) {
          const deferred = this.deferredNotices.splice(0, this.deferredNotices.length);
          for (const notice of deferred) {
            emit({ type: 'part.started', messageId, part: notice });
            emit({ type: 'part.completed', part: notice });
          }
        }
        break;
      }
      case 'message_update':
        this.stream.updateAssistant(event, this.message, emit);
        break;
      case 'message_end': {
        // An owner-routed async job delivery is a `custom` message: kept out
        // of the model-facing transcript, but a canonical row here so the
        // report the parent just received renders instead of disappearing.
        if (isAsyncResultMessage(event.message)) {
          this.projectAsyncJobResult(event.message, emit);
          break;
        }
        if (!visible(event.message)) break;
        if (event.message.role === 'toolResult') {
          this.stream.publishToolResult(resultPayload(event.message), true, emit);
          break;
        }
        const current = this.message;
        if (!current) break;
        current.nativeMessage = event.message;
        for (const part of parts(event.message, current.messageId, current.attachments, current.sessionMentions, current.contextEntries)) {
          const index = Number(part.partId.slice(current.messageId.length + 1));
          this.sanitizer.finishDelta(part.partId);
          if (part.type === 'tool_call') this.stream.finishToolCall(part, current, index);
          if (!current.started.has(index) && !current.startedPartIds.has(part.partId) && part.type !== 'attachment') {
            emit({ type: 'part.started', messageId: current.messageId, part });
          }
          emit({ type: 'part.completed', part });
        }
        if (event.message.role === 'assistant') {
          const finalMetadata = metadata(event.message);
          Object.assign(current, finalMetadata);
          emit({ type: 'message.updated', messageId: current.messageId, ...finalMetadata });

          const mismatch = AssistantModelMismatchSchema.safeParse(event.message);
          if (mismatch.success && mismatch.data.upstreamModel !== mismatch.data.model) {
            this.persistAndPublishNotice({
              type: 'notice',
              noticeType: 'served_model_mismatch',
              level: 'warning',
              details: {
                requested: mismatch.data.upstreamModel,
                served: mismatch.data.model,
                provider: mismatch.data.provider,
                upstreamProvider: mismatch.data.upstreamProvider,
              },
            }, timestamp, emit);
          }

          const usage = current.usage;
          if (usage) {
            if (this.lastCacheRead >= 2048 && usage.cacheRead === 0 && usage.cacheWrite > 0) {
              const reprocessedTokens = usage.cacheWrite + usage.input;
              if (reprocessedTokens > 0) {
                this.persistAndPublishNotice({
                  type: 'notice',
                  noticeType: 'cache_invalidation',
                  level: 'info',
                  details: { reprocessedTokens },
                }, timestamp, emit);
              }
            }
            this.lastCacheRead = usage.cacheRead;
          }
        }
        if (event.message.role === 'assistant') {
          // The last assistant message decides the run outcome. A recovered
          // retry ends with a successful assistant message, which must clear
          // the earlier attempt's latched error.
          this.stopReason = event.message.stopReason === 'error' || event.message.stopReason === 'aborted'
            ? event.message.stopReason
            : undefined;
          this.providerError = this.stopReason === 'error'
            ? this.publicText(this.sanitizeProviderError(event.message.errorMessage ?? '')).trim() || undefined
            : undefined;
        }
        this.message = undefined;
        break;
      }
      case 'tool_execution_start': case 'tool_execution_update': case 'tool_execution_end': case 'tool_stream_update': {
        const outcome = this.stream.consumeTool(event, this.message, emit);
        if (!outcome) break;
        if (event.toolName === 'todo' && !outcome.isError) {
          const details = TodoToolResultDetailsSchema.safeParse(outcome.details);
          if (!details.success || details.data.op !== 'view') {
            const phasesFromDetails = details.success && Array.isArray(details.data.phases)
              ? details.data.phases.filter(isTodoPhase)
              : undefined;
            const rawPhases = this.readLiveTodos
              ? this.readLiveTodos()
              : (phasesFromDetails ?? getLatestTodoPhasesFromEntries(this.manager.getBranch()));
            const todos = rawPhases.length > 0 && getTodoHudVisibility(this.manager.getBranch(), this.toNativeTodoPhases(rawPhases)) === 'dismissed'
              ? []
              : this.sanitizer.sanitizeTodoPhases(rawPhases);
            const serialized = JSON.stringify(todos);
            if (serialized !== this.lastProjectedTodosJson) {
              this.lastProjectedTodosJson = serialized;
              emit({ type: 'session.updated', todos });
            }
          }
        }
        break;
      }
      case 'turn_end':
        break;
      case 'agent_end':
        // An abort latched before the native await owns the outcome, including an end that loses its aborted message.
        if (this.cancelRequestedRunId === run.runId) { result.push(...this.cancelRun(timestamp)); break; }
        if (this.stopReason === 'error') result.push(...this.failRun(this.providerError ?? 'Agent execution failed', timestamp));
        else if (this.stopReason === 'aborted') result.push(...this.cancelRun(timestamp));
        else result.push(...this.completeRun(timestamp));
        break;
      default: break;
    }
    return this.sanitizer.publicEvents(result);
  }

  failRun(error: string, timestamp: number): ProjectionInput[] { this.sanitizer.clearDeltas(); return this.sanitizer.publicEvents(this.finish('failed', timestamp, error)); }
  cancelRun(timestamp: number, runId?: string): ProjectionInput[] {
    if (runId !== undefined && this.run?.runId !== runId) return [];
    this.sanitizer.clearDeltas();
    return this.sanitizer.publicEvents(this.finish('cancelled', timestamp));
  }
  completeRun(timestamp: number): ProjectionInput[] { this.sanitizer.clearDeltas(); return this.sanitizer.publicEvents(this.finish('completed', timestamp)); }

  private recordTurn(status: 'completed' | 'failed' | 'cancelled', finishedAt: number, error?: string): void {
    if (!this.turn?.open || !this.run) return;
    this.manager.appendCustomEntry(TURN_TYPE, {
      turnId: this.turn.turnId, runId: this.run.runId,
      status, startedAt: this.turn.startedAt, finishedAt, error
    });
    this.turn.open = false;
  }

  private finish(status: 'completed' | 'failed' | 'cancelled', timestamp: number, error?: string): ProjectionInput[] {
    const run = this.run;
    if (!run) return [];
    const settled = status === 'completed' && this.cancelRequestedRunId === run.runId ? 'cancelled' : status;
    const result: ProjectionInput[] = [];
    if (settled === 'completed' && this.turn?.open) {
      result.push({ timestamp, event: { type: 'turn.completed', turnId: this.turn.turnId, runId: run.runId } });
    }
    this.recordTurn(settled, timestamp, error);
    const event: ProjectionEvent = settled === 'failed'
      ? { type: 'run.failed', runId: run.runId, finishedAt: timestamp, error: error ?? 'Agent execution failed' }
      : settled === 'cancelled' ? { type: 'run.cancelled', runId: run.runId, finishedAt: timestamp }
        : { type: 'run.completed', runId: run.runId, finishedAt: timestamp };
    result.push({ timestamp, event });
    run.status = settled;
    run.finishedAt = timestamp;
    if (error !== undefined) run.error = error;
    this.manager.appendCustomEntry(RUN_TYPE, { runId: run.runId, status: settled, origin: run.origin, finishedAt: timestamp, error });
    this.run = null;
    this.stream.clearLiveTools();
    return result;
  }

  bindPending(): void {
    const entries = this.manager.getBranch();
    const end = entries.length;
    for (let index = this.entryOffset; index < end; index++) {
      const entry = entries[index];
      if (entry.type !== 'message' || !visible(entry.message)) continue;
      const pendingIndex = this.pending.findIndex(item => item.nativeMessage === entry.message);
      if (pendingIndex < 0) continue;
      const live = this.pending.splice(pendingIndex, 1)[0];
      const reference: Reference = {
        nativeEntryId: entry.id, messageId: live.messageId, turnId: live.turnId,
        runId: live.runId, userMessageId: live.userMessageId, virtualUser: false, attachments: live.attachments,
      };
      if (live.sessionMentions.length) reference.sessionMentions = live.sessionMentions;
      if (live.contextEntries.length) reference.contextEntries = live.contextEntries;
      this.manager.appendCustomEntry(REF_TYPE, reference);
    }
    this.entryOffset = end;
  }

  history(request: HistoryPageRequest): HistoryPage {
    return historyPage(request, this.sessionId, () => this.readHistory());
  }

  private readHistory(): ProjectionSeed {
    return readProjectionHistory({
      manager: this.manager, sessionId: this.sessionId, sanitizer: this.sanitizer,
      activeRunId: this.run?.runId, turnOpen: this.turn?.open === true, entryOffset: this.entryOffset,
      compaction: this.compaction,
      snapshotTodos: () => {
        const todos = this.currentTodos();
        this.lastProjectedTodosJson = JSON.stringify(todos);
        return todos;
      },
    });
  }
}
