import { z } from 'zod';
import {
  JsonObjectSchema, JsonValueSchema, TokenUsageSchema, type EditPreview, type JsonObject, type JsonValue,
  type Part, type PromptAttachment, type SessionMention, type StepTiming, type TokenUsage,
} from '@ohpichamber/agent-contract';
import type { VisibleMessage, PromptContextEntry } from './projection-native.ts';

export interface LiveMessage {
  messageId: string; turnId: string; runId: string; userMessageId: string;
  nativeMessage: VisibleMessage;
  attachments: PromptAttachment[]; sessionMentions: SessionMention[]; contextEntries: PromptContextEntry[]; started: Set<number>; startedPartIds: Set<string>; lastEmittedToolInputByCallId: Map<string, string>; editPreviewsByToolCallId: Map<string, EditPreview>; providerId?: string; modelId?: string; usage?: TokenUsage; timing?: StepTiming;
}

type NativeAssistantMessage = Extract<VisibleMessage, { role: 'assistant' }>;

/**
 * The native usage carries provider-only counters (`reasoningTokens`, provider
 * extras) that the canonical wire contract does not publish. Map the shared
 * fields explicitly so a provider counter added by the SDK cannot fail a
 * session restore, and parse the result to keep the canonical numbers strict.
 * `reasoningTokens` is projected as `reasoning` because the context panel
 * reports it beside input/output; it stays an informative counter and is not
 * added to `totalTokens`, which the SDK already counts in full.
 */
function canonicalUsage(usage: NonNullable<NativeAssistantMessage['usage']>): TokenUsage {
  return TokenUsageSchema.parse({
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    totalTokens: usage.totalTokens,
    reasoning: usage.reasoningTokens ?? 0,
    cost: {
      input: usage.cost.input,
      output: usage.cost.output,
      cacheRead: usage.cost.cacheRead,
      cacheWrite: usage.cost.cacheWrite,
      total: usage.cost.total,
    },
  });
}

/**
 * The step's own timeline. Absolute epochs, derived only from what the native
 * message records, so a transcript restored from disk equals the stream that
 * produced it: `ttft` and `duration` are request-relative, `timestamp` and
 * `completedAt` are absolute.
 */
function stepTiming(message: NativeAssistantMessage): StepTiming {
  const startedAt = Math.max(0, Math.round(message.timestamp));
  const timing: StepTiming = { startedAt };
  const ttft = z.number().finite().safeParse(message.ttft);
  if (ttft.success) {
    timing.firstTokenAt = Math.max(startedAt, Math.round(startedAt + ttft.data));
  }
  const duration = z.number().finite().safeParse(message.duration);
  const completedAt = z.number().finite().safeParse(message.completedAt);
  const completed = completedAt.success
    ? completedAt.data
    : (duration.success ? startedAt + duration.data : undefined);
  if (completed !== undefined && Number.isFinite(completed)) timing.completedAt = Math.max(startedAt, Math.round(completed));
  return timing;
}

export function metadata(message: VisibleMessage): Pick<LiveMessage, 'providerId' | 'modelId' | 'usage' | 'timing'> {
  if (message.role !== 'assistant') return {};
  return {
    providerId: message.provider,
    modelId: message.model,
    usage: message.usage ? canonicalUsage(message.usage) : undefined,
    timing: stepTiming(message),
  };
}

export function partId(messageId: string, index: number): string { return `${messageId}:${index}`; }
/** SDK tool arguments can carry symbol-keyed markers; canonical records are JSON (see NativeInteraction.observeToolCall). */
export function toolInput(value: JsonValue): JsonObject { return JsonObjectSchema.parse(JSON.parse(JSON.stringify(value))); }

/**
 * A tool outcome as the SDK reports it. `content` blocks, optional structured
 * `details` and the non-throwing failure flag; every native result shape, from
 * a partial frame to a persisted `toolResult` message, parses through this.
 */
export const ToolResultPayloadSchema = z.looseObject({
  toolCallId: z.string().optional(), toolName: z.string().optional(),
  content: z.unknown().optional(), details: z.unknown().optional(), isError: z.boolean().optional().catch(undefined),
});
/** A native result as JSON, which is what the wire and their IPC carry. */
export function resultPayload(value: unknown): ToolResultPayload {
  const json = JsonValueSchema.safeParse(JSON.parse(JSON.stringify(value ?? {})));
  return ToolResultPayloadSchema.parse(json.success ? json.data : {});
}
export type ToolResultPayload = z.infer<typeof ToolResultPayloadSchema>;
export const AssistantModelMismatchSchema = z.looseObject({
  upstreamModel: z.string().min(1),
  model: z.string().min(1),
  provider: z.string().optional().catch(undefined),
  upstreamProvider: z.string().optional().catch(undefined),
});
/** The failure markers OMP puts on `details`; the kind comes from the most specific one. */
const ToolFailureDetailsSchema = z.looseObject({
  __synthetic: z.boolean().optional(), __interrupted: z.boolean().optional(),
  upstreamError: z.string().optional(), errorKind: z.string().min(1).optional(), timedOut: z.boolean().optional(),
  async: z.looseObject({ state: z.string().optional() }).optional(),
});
const ToolTextBlockSchema = z.looseObject({ type: z.literal('text'), text: z.string() });
const HostDetailsSchema = z.looseObject({ ohpichamber: z.json().optional() });

/** The text a reader sees for a result: its text blocks, joined. */
export function toolResultText(content: unknown): string {
  const blocks = z.array(z.unknown()).safeParse(content ?? []);
  if (!blocks.success) return '';
  return blocks.data.flatMap((block) => {
    const text = ToolTextBlockSchema.safeParse(block);
    return text.success ? [text.data.text] : [];
  }).join('\n').trim();
}

/**
 * The canonical output object: the SDK's content and details verbatim, so a
 * tool card reads what the tool returned. An OhPiChamber host tool carries its
 * envelope in `details.ohpichamber`; it is also hoisted to the top level,
 * which is where a card's `metadata.ohpichamber` looks.
 */
function toolResultOutput(content: unknown, details: unknown): JsonValue {
  const host = HostDetailsSchema.safeParse(details ?? {});
  const base: { content: unknown; details?: unknown; ohpichamber?: unknown } = details === undefined ? { content: content ?? [] } : { content: content ?? [], details };
  if (host.success && host.data.ohpichamber !== undefined) base.ohpichamber = host.data.ohpichamber;
  // SDK details can hold undefined fields; IPC and the wire carry JSON.
  return JsonValueSchema.parse(JSON.parse(JSON.stringify(base)));
}

/**
 * A result part for one call: its output, and for a failure the kind OMP
 * knows (`synthetic` for a call it never ran, `interrupted`, an edit's own
 * `errorKind`, a bash `timeout`, a dead background job) beside the detail the
 * tool itself reported, never a placeholder the reader cannot act on.
 */
export function toolResultPart(resultPartId: string, toolCallId: string, toolName: string, payload: ToolResultPayload): Part {
  const parsed = ToolFailureDetailsSchema.safeParse(payload.details ?? {});
  const fields = parsed.success ? parsed.data : {};
  const part: Part = {
    type: 'tool_result', partId: resultPartId, toolCallId, toolName,
    isError: payload.isError === true,
    output: toolResultOutput(payload.content, payload.details),
  };
  if (payload.isError !== true) return part;
  const detail = toolResultText(payload.content) || (fields.upstreamError ?? '').trim();
  if (detail) part.error = detail;
  part.errorKind = fields.__synthetic === true ? 'synthetic'
    : fields.__interrupted === true ? 'interrupted'
      : fields.errorKind ?? (fields.timedOut === true ? 'timeout' : undefined)
      ?? (fields.async?.state === 'failed' || fields.async?.state === 'cancelled' ? 'background-job' : undefined)
      ?? 'tool_error';
  return part;
}

export function parts(message: VisibleMessage, messageId: string, attachments: PromptAttachment[], mentions: readonly SessionMention[], contextEntries: readonly PromptContextEntry[], toolResults?: ReadonlyMap<string, ToolResultPayload>): Part[] {
  if (message.role === 'toolResult') return [];
  const result: Part[] = [];
  if (Array.isArray(message.content)) {
    for (const [index, item] of message.content.entries()) {
      if (item.type === 'text') result.push({ type: 'text', partId: partId(messageId, index), content: item.text });
      else if (item.type === 'thinking') result.push({
        type: 'reasoning', partId: partId(messageId, index), content: item.thinking,
        signature: item.thinkingSignature,
      });
      else if (item.type === 'toolCall') result.push({
        type: 'tool_call', partId: partId(messageId, index), toolCallId: item.id,
        toolName: item.name, input: toolInput(JSON.parse(JSON.stringify(item.arguments))),
        status: toolResults?.has(item.id) ? toolResults.get(item.id)!.isError === true ? 'failed' : 'completed' : 'running',
      });
    }
  } else {
    result.push({ type: 'text', partId: partId(messageId, 0), content: message.content });
  }
  if (message.role === 'assistant') {
    const mismatch = AssistantModelMismatchSchema.safeParse(message);
    if (mismatch.success && mismatch.data.upstreamModel !== mismatch.data.model) {
      result.push({
        type: 'notice',
        partId: `${messageId}:notice:model_mismatch`,
        noticeType: 'served_model_mismatch',
        level: 'warning',
        details: {
          requested: mismatch.data.upstreamModel,
          served: mismatch.data.model,
          provider: mismatch.data.provider ?? '',
          upstreamProvider: mismatch.data.upstreamProvider,
        },
      });
    }
  }
  if (message.role === 'user') {
    if (mentions.length > 0) {
      const text = result.find(part => part.type === 'text');
      if (text?.type === 'text') text.sessionMentions = mentions.map(mention => ({ ...mention }));
    }
    for (const [index, entry] of contextEntries.entries()) result.push({
      type: 'text', partId: `${messageId}:context:${index}`, content: entry.text, metadata: entry.metadata,
    });
  }
  for (const [index, attachment] of attachments.entries()) result.push({ type: 'attachment', partId: `${messageId}:attachment:${index}`, ...attachment });
  return result;
}
