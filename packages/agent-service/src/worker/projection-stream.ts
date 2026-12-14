import type { AgentSessionEvent } from '@oh-my-pi/pi-coding-agent/session/agent-session-events';
import type { EditPreview, Part } from '@ohpichamber/agent-contract';
import type { ProjectionEvent } from '../projection/protocol.ts';
import { type LiveMessage, partId, toolInput, resultPayload, type ToolResultPayload, toolResultPart } from './projection-parts.ts';
import type { ProjectionSanitizer } from './projection-redaction.ts';

type ToolEvent = Extract<AgentSessionEvent, {
  type: 'tool_execution_start' | 'tool_execution_update' | 'tool_execution_end' | 'tool_stream_update';
}>;
type Emit = (event: ProjectionEvent) => void;

export class ProjectionStream {
  private readonly liveToolCallOwners = new Map<string, { messageId: string; callPartId: string; toolName: string; index: number }>();
  private readonly startedTools = new Map<string, string>();
  private readonly publishedResultParts = new Set<string>();
  private readonly completedTools = new Map<string, 'completed' | 'failed'>();
  private readonly toolCallPreviews = new Map<string, EditPreview>();

  constructor(private readonly sanitizer: ProjectionSanitizer) {}

  ownToolCall(toolCallId: string, toolName: string, current: LiveMessage, index: number): void {
    this.liveToolCallOwners.set(toolCallId, { messageId: current.messageId, callPartId: partId(current.messageId, index), toolName, index });
  }

  clearLiveTools(): void {
    this.liveToolCallOwners.clear();
    this.startedTools.clear();
    this.publishedResultParts.clear();
    this.completedTools.clear();
    this.toolCallPreviews.clear();
  }

  /** A native result and an execution end report one outcome, in either order. */
  publishToolResult(payload: ToolResultPayload, terminal: boolean, emit: Emit): void {
    const { toolCallId, toolName } = payload;
    if (!toolCallId || !toolName || this.completedTools.has(toolCallId)) return;
    const owner = this.liveToolCallOwners.get(toolCallId);
    // Direct executions may have a bridge start but no transcript part.
    if ((owner?.toolName ?? this.startedTools.get(toolCallId)) !== toolName || (!owner && !terminal)) return;
    const part = toolResultPart(owner ? `${owner.callPartId}:result` : `bridge:${toolCallId}`, toolCallId, toolName, payload);
    if (owner) {
      if (!this.publishedResultParts.has(part.partId)) {
        this.publishedResultParts.add(part.partId);
        emit({ type: 'part.started', messageId: owner.messageId, part });
      }
      emit(terminal ? { type: 'part.completed', part } : { type: 'part.updated', part });
    }
    if (!terminal || part.type !== 'tool_result') return;
    const status = part.isError ? 'failed' : 'completed';
    this.completedTools.set(toolCallId, status);
    this.toolCallPreviews.delete(toolCallId);
    emit({
      type: 'tool.completed', toolCallId, status, isError: part.isError, output: part.output,
      ...(part.error !== undefined ? { error: part.error } : {}),
      ...(part.errorKind !== undefined ? { errorKind: part.errorKind } : {}),
    });
  }

  finishToolCall(part: Extract<Part, { type: 'tool_call' }>, current: LiveMessage, index: number): void {
    this.ownToolCall(part.toolCallId, part.toolName, current, index);
    part.status = this.completedTools.get(part.toolCallId) ?? part.status;
    const preview = this.toolCallPreviews.get(part.toolCallId) ?? current.editPreviewsByToolCallId.get(part.toolCallId);
    if (preview) part.editPreview = preview;
  }

  updateAssistant(event: Extract<AgentSessionEvent, { type: 'message_update' }>, current: LiveMessage | undefined, emit: Emit): void {
    if (!current || current.nativeMessage.role !== 'assistant' || event.message.role !== 'assistant') return;
    current.nativeMessage = event.message;
    const update = event.assistantMessageEvent;
    switch (update.type) {
      case 'text_start': case 'thinking_start': {
        if (current.started.has(update.contentIndex)) break;
        const id = partId(current.messageId, update.contentIndex);
        const part: Part = update.type === 'text_start'
          ? { type: 'text', partId: id, content: '' } : { type: 'reasoning', partId: id, content: '' };
        current.started.add(update.contentIndex);
        emit({ type: 'part.started', messageId: current.messageId, part });
        break;
      }
      case 'text_delta': case 'thinking_delta': {
        const id = partId(current.messageId, update.contentIndex);
        const delta = this.sanitizer.publicDelta(id, update.delta);
        if (delta) emit({ type: 'part.delta', partId: id, delta });
        break;
      }
      case 'toolcall_start': {
        if (current.started.has(update.contentIndex)) break;
        const src = update.partial.content[update.contentIndex];
        if (src?.type !== 'toolCall' || !src.id || !src.name || this.completedTools.has(src.id)) break;
        const id = partId(current.messageId, update.contentIndex);
        const input = this.sanitizer.publicJsonObject(toolInput(JSON.parse(JSON.stringify(src.arguments))));
        current.lastEmittedToolInputByCallId.set(src.id, JSON.stringify(input));
        const part: Part = {
          type: 'tool_call',
          partId: id,
          toolCallId: this.sanitizer.publicText(src.id),
          toolName: this.sanitizer.publicText(src.name),
          input,
          status: 'running',
        };
        this.ownToolCall(src.id, src.name, current, update.contentIndex);
        current.started.add(update.contentIndex);
        emit({ type: 'part.started', messageId: current.messageId, part });
        break;
      }
      case 'toolcall_delta': {
        const src = update.partial.content[update.contentIndex];
        if (src?.type !== 'toolCall' || !src.id || !src.name || this.completedTools.has(src.id)) break;
        const id = partId(current.messageId, update.contentIndex);
        this.ownToolCall(src.id, src.name, current, update.contentIndex);
        const input = this.sanitizer.publicJsonObject(toolInput(JSON.parse(JSON.stringify(src.arguments))));
        const serializedInput = JSON.stringify(input);
        const editPreview = current.editPreviewsByToolCallId.get(src.id) ?? this.toolCallPreviews.get(src.id);
        const part: Part = {
          type: 'tool_call',
          partId: id,
          toolCallId: this.sanitizer.publicText(src.id),
          toolName: this.sanitizer.publicText(src.name),
          input,
          status: 'running',
          ...(editPreview ? { editPreview } : {}),
        };
        if (!current.started.has(update.contentIndex)) {
          current.started.add(update.contentIndex);
          current.lastEmittedToolInputByCallId.set(src.id, serializedInput);
          emit({ type: 'part.started', messageId: current.messageId, part });
        } else {
          const lastEmitted = current.lastEmittedToolInputByCallId.get(src.id);
          if (lastEmitted === serializedInput) {
            // Skip part.updated when the redacted tool input equals the last emitted one
            break;
          }
          current.lastEmittedToolInputByCallId.set(src.id, serializedInput);
          emit({ type: 'part.updated', part });
        }
        break;
      }
      case 'toolcall_end': {
        const call = update.toolCall;
        if (!call.id || !call.name || this.completedTools.has(call.id)) break;
        const id = partId(current.messageId, update.contentIndex);
        const input = this.sanitizer.publicJsonObject(toolInput(JSON.parse(JSON.stringify(call.arguments))));
        const editPreview = current.editPreviewsByToolCallId.get(call.id) ?? this.toolCallPreviews.get(call.id);
        const part: Part = {
          type: 'tool_call',
          partId: id,
          toolCallId: this.sanitizer.publicText(call.id),
          toolName: this.sanitizer.publicText(call.name),
          input,
          status: 'running',
          ...(editPreview ? { editPreview } : {}),
        };
        this.ownToolCall(call.id, call.name, current, update.contentIndex);
        if (!current.started.has(update.contentIndex)) {
          current.started.add(update.contentIndex);
          emit({ type: 'part.started', messageId: current.messageId, part });
        } else {
          emit({ type: 'part.completed', part });
        }
        break;
      }
      default: break;
    }
  }

  consumeTool(event: ToolEvent, message: LiveMessage | undefined, emit: Emit): ToolResultPayload | undefined {
    switch (event.type) {
      case 'tool_execution_start':
        if (!event.toolCallId || !event.toolName || this.completedTools.has(event.toolCallId)) break;
        if (this.liveToolCallOwners.has(event.toolCallId) && this.liveToolCallOwners.get(event.toolCallId)?.toolName !== event.toolName) break;
        this.startedTools.set(event.toolCallId, event.toolName);
        emit({ type: 'tool.started', toolCallId: event.toolCallId, toolName: event.toolName, input: toolInput(JSON.parse(JSON.stringify(event.args))) });
        break;
      case 'tool_execution_update': {
        // A long tool reports what it has produced so far. The live row reads
        // it from the result part, so a running call shows output instead of
        // waiting for its end.
        if (this.completedTools.has(event.toolCallId) || !this.liveToolCallOwners.has(event.toolCallId)) break;
        const payload = resultPayload(event.partialResult);
        this.publishToolResult({ ...payload, toolCallId: event.toolCallId, toolName: event.toolName }, false, emit);
        break;
      }
      case 'tool_execution_end': {
        if (!event.toolCallId || !event.toolName || this.completedTools.has(event.toolCallId)) break;
        const payload = resultPayload(event.result);
        const outcome = { ...payload, toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError === true || payload.isError === true };
        this.publishToolResult(outcome, true, emit);
        return outcome;
      }
      case 'tool_stream_update': {
        if (!event.toolCallId || !event.toolName || this.completedTools.has(event.toolCallId)) break;
        const owner = this.liveToolCallOwners.get(event.toolCallId);
        if (!owner || owner.toolName !== event.toolName) break;
        const current = message?.messageId === owner.messageId ? message : undefined;
        const editPreview = this.sanitizer.parseEditPreview(event.update);
        if (editPreview) {
          this.toolCallPreviews.set(event.toolCallId, editPreview);
          current?.editPreviewsByToolCallId.set(event.toolCallId, editPreview);
        }
        const effectivePreview = editPreview ?? this.toolCallPreviews.get(event.toolCallId);
        const src = current?.nativeMessage.role === 'assistant' ? current.nativeMessage.content[owner.index] : undefined;
        const rawArgs = src?.type === 'toolCall' && src.id === event.toolCallId ? src.arguments : {};
        const input = this.sanitizer.publicJsonObject(toolInput(JSON.parse(JSON.stringify(rawArgs))));
        if (current) current.lastEmittedToolInputByCallId.set(event.toolCallId, JSON.stringify(input));
        const part: Part = {
          type: 'tool_call',
          partId: owner.callPartId,
          toolCallId: this.sanitizer.publicText(event.toolCallId),
          toolName: this.sanitizer.publicText(event.toolName),
          input,
          status: 'running',
          ...(effectivePreview ? { editPreview: effectivePreview } : {}),
        };
        emit({ type: 'part.updated', part });
        break;
      }
    }
  }
}
