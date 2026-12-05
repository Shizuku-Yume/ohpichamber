import type { Message, Part, StepSummaryPart } from '@ohpichamber/agent-contract';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { getSyncMessages, getSyncParts } from '@/sync/sync-refs';
import { useStreamingStore } from '@/sync/streaming';

export interface DebugMessageInfo {
  messageId: string;
  role: string;
  timestamp: number;
  partsCount: number;
  parts: Array<{
    id: string;
    type: string;
    text?: string;
    textLength?: number;
    tool?: string;
    state?: string;
    isStepMarker?: boolean;
  }>;
  isEmpty: boolean;
  isEmptyResponse: boolean;
  raw: Message;
}

export type CompletionStatusReport = {
  messageId: string;
  supported: false;
  unsupportedReason: string;
  completed: null;
  status: null;
  hasCompletedFlag: null;
  hasStopReason: null;
  messageIsComplete: null;
  stepSummaries: StepSummaryPart[];
  raw: Message;
};

export function getLastAssistantMessage(): DebugMessageInfo | null {
  const state = useSessionUIStore.getState();
  const currentSessionId = state.currentSessionId;

  if (!currentSessionId) {
    console.log('[ERROR] No active session');
    return null;
  }

  const messages = getSyncMessages(currentSessionId);
  if (!messages || messages.length === 0) {
    console.log('[ERROR] No messages in current session');
    return null;
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === 'assistant') {
      const msgParts = getSyncParts(msg.messageId);
      const parts = msgParts.map((part) => {
        const info: DebugMessageInfo['parts'][number] = {
          id: part.partId,
          type: part.type,
        };

        if (part.type === 'text') {
          info.text = part.content;
          info.textLength = part.content.length;
        } else if (part.type === 'tool_call' || part.type === 'tool_result') {
          info.tool = part.toolName;
          info.state = part.type === 'tool_call' ? part.status : part.isError ? 'failed' : 'completed';
        } else if (part.type === 'step_summary') {
          info.isStepMarker = true;
        }

        return info;
      });

      const hasText = parts.some((p) => p.type === 'text' && p.text && p.text.trim().length > 0);
      const hasTools = parts.some((p) => p.type === 'tool_call' || p.type === 'tool_result');
      const hasStepMarkers = parts.some((p) => p.type === 'step_summary');
      const isEmpty = parts.length === 0;
      const isEmptyResponse = !hasText && !hasTools && (!isEmpty || hasStepMarkers);

      const info: DebugMessageInfo = {
        messageId: msg.messageId,
        role: msg.role,
        timestamp: msg.createdAt,
        partsCount: parts.length,
        parts,
        isEmpty,
        isEmptyResponse,
        raw: msg,
      };

      console.log('[INSPECT] Last Assistant Message:', info);
      console.log('[SUMMARY] Summary:', {
        messageId: info.messageId,
        partsCount: info.partsCount,
        isEmpty: info.isEmpty,
        isEmptyResponse: info.isEmptyResponse,
        hasText,
        hasTools,
        hasStepMarkers,
        onlyStepMarkers: hasStepMarkers && !hasText && !hasTools,
      });

      if (info.isEmpty) {
        console.warn('[WARNING] Message has NO parts!');
      }

      if (info.isEmptyResponse) {
        console.warn('[WARNING] Message has parts but NO meaningful content (empty text, no tools)!');

        if (hasStepMarkers && !hasText && !hasTools) {
          console.warn('[CRITICAL] EMPTY RESPONSE: Only step summaries, no actual content!');
          console.log('Recommendation: Send a follow-up message or try a different model');
        }
      }

      return info;
    }
  }

  console.log('[ERROR] No assistant messages found in current session');
  return null;
}

export function truncateString(value: string | undefined, maxLength: number = 80): string | undefined {
  if (!value || typeof value !== 'string') return value;
  if (value.length <= maxLength) return value;
  return value.substring(0, maxLength) + '…';
}

export function truncateMessages(messages: Message[]): Message[] {
  return messages.map((msg) => ({
    ...msg,
    parts: getSyncParts(msg.messageId).map((part): Part => {
      if (part.type === 'text' || part.type === 'reasoning') {
        return { ...part, content: truncateString(part.content) ?? '' };
      }
      if (part.type === 'tool_result') {
        return {
          ...part,
          output: typeof part.output === 'string' ? truncateString(part.output) : part.output,
          error: truncateString(part.error),
        };
      }
      return part;
    }),
  }));
}

export function checkLastMessage() {
  const info = getLastAssistantMessage();
  if (!info) return false;

  const isProblematic = info.isEmpty || info.isEmptyResponse;

  if (isProblematic) {
    console.error('[ALERT] PROBLEMATIC MESSAGE DETECTED!');
    console.log('Details:', {
      messageId: info.messageId,
      isEmpty: info.isEmpty,
      isEmptyResponse: info.isEmptyResponse,
      partsCount: info.partsCount,
    });

    if (info.parts.length > 0) {
      console.log('Parts:', info.parts);
    }
  } else {
    console.log('[OK] Last message looks good!');
  }

  return isProblematic;
}

export function findEmptyMessages(): Message[] {
  const state = useSessionUIStore.getState();
  const currentSessionId = state.currentSessionId;

  if (!currentSessionId) {
    console.log('[ERROR] No active session');
    return [];
  }

  const messages = getSyncMessages(currentSessionId);
  const emptyMessages = messages
    .filter((msg) => msg.role === 'assistant')
    .filter((msg) => {
      const parts = getSyncParts(msg.messageId);
      const hasTextContent = parts.some(
        (p) => p.type === 'text' && p.content.trim().length > 0
      );
      const hasTools = parts.some((p) => p.type === 'tool_call' || p.type === 'tool_result');

      return parts.length === 0 || (!hasTextContent && !hasTools);
    });

  console.log(`[INSPECT] Found ${emptyMessages.length} empty assistant messages`);

  emptyMessages.forEach((msg, idx) => {
    const parts = getSyncParts(msg.messageId);
    console.log(`[${idx}] Empty message:`, {
      messageId: msg.messageId,
      partsCount: parts.length,
      provider: msg.providerId,
      model: msg.modelId,
      timestamp: msg.createdAt,
    });
  });

  return emptyMessages;
}

export function showRetryHelp() {
  console.log('[DEBUG] How to handle empty Claude responses:\n');
  console.log('1. Check the last message:');
  console.log('   __opencodeDebug.getLastAssistantMessage()\n');
  console.log('2. Find all empty messages in session:');
  console.log('   __opencodeDebug.findEmptyMessages()\n');
  console.log('3. To retry, you can:');
  console.log('   - Edit your last user message and resend');
  console.log('   - Send a follow-up message like "Please provide the response"');
  console.log('   - Try a different model (OpenAI models tend to be more reliable)\n');
  console.log('[TIP] Empty responses are usually due to:');
  console.log('   - Model rate limits');
  console.log('   - Context length issues');
  console.log('   - Model refusing to respond to certain prompts');
  console.log('   - API errors from provider');
}

export function analyzeMessageCompletionConsistency(options: {
  includeNonAssistant?: boolean;
  verbose?: boolean;
  maxTableRows?: number;
} = {}) {
  const { includeNonAssistant = false, verbose = true, maxTableRows = 25 } = options;
  const state = useSessionUIStore.getState();
  const currentSessionId = state.currentSessionId;

  if (!currentSessionId) {
    console.log('[ERROR] No active session');
    return { summary: null, rows: [] };
  }

  const messages = getSyncMessages(currentSessionId);
  const targetMessages = includeNonAssistant
    ? messages
    : messages.filter((msg) => msg.role === 'assistant');

  // Canonical messages have creation timestamps, but no completion or part
  // timestamps. Missing timing support must not be reported as a failed turn.
  const unsupportedReason = 'Canonical messages do not expose completion or part timestamps.';
  const summary = {
    totalMessages: messages.length,
    analyzedMessages: targetMessages.length,
    supported: false,
    unsupportedReason,
    completedMissing: null,
    completedBeforeTool: null,
    completedBeforeReasoning: null,
    runningToolsWhenCompleted: null,
    reasoningOpenWhenCompleted: null,
    withTools: 0,
    withReasoning: 0,
  };

  const rows = targetMessages.map((message, index) => {
    const parts = getSyncParts(message.messageId);
    const hasTools = parts.some((part) => part.type === 'tool_call' || part.type === 'tool_result');
    const hasReasoning = parts.some((part) => part.type === 'reasoning');
    if (hasTools) summary.withTools += 1;
    if (hasReasoning) summary.withReasoning += 1;
    return {
      index,
      messageId: message.messageId,
      role: message.role,
      supported: false,
      unsupportedReason,
      completedAt: null,
      latestToolTimestamp: null,
      latestReasoningTimestamp: null,
      latestPartTimestamp: null,
      completed_missing: null,
      completed_before_tool: null,
      completed_before_reasoning: null,
      running_tools_when_completed: null,
      reasoning_open_when_completed: null,
      has_tools: hasTools,
      has_reasoning: hasReasoning,
    };
  });

  if (verbose) {
    console.table(rows.slice(0, maxTableRows));
    if (rows.length > maxTableRows) {
      console.log(`Displayed first ${maxTableRows} rows out of ${rows.length}.`);
    }
    console.log('[SUMMARY] Message completion timing:', summary);
  }

  return { summary, rows };
}

export function checkCompletionStatus(): CompletionStatusReport | null {
  const state = useSessionUIStore.getState();
  const currentSessionId = state.currentSessionId;

  if (!currentSessionId) {
    console.log('[ERROR] No active session');
    return null;
  }

  const messages = getSyncMessages(currentSessionId);
  const assistantMessages = messages.filter(m => m.role === 'assistant');

  if (assistantMessages.length === 0) {
    console.log('[ERROR] No assistant messages');
    return null;
  }

  const lastMessage = assistantMessages[assistantMessages.length - 1];
  const lastParts = getSyncParts(lastMessage.messageId);
  const stepSummaries = lastParts.filter((p) => p.type === 'step_summary');
  const unsupportedReason = 'Canonical messages do not expose completion timestamps, status, or stop reasons.';
  const completedAt = null;
  const messageStatus = null;
  const hasCompletedFlag = null;
  const hasStopReason = null;
  const messageIsComplete = null;

  const streamingState = useStreamingStore.getState();
  const streamingMessageId = streamingState.streamingMessageIds.get(lastMessage.sessionId) ?? null;
  const lifecycle = streamingState.messageStreamStates.get(lastMessage.messageId);
  const isStreamingCandidate = lastMessage.messageId === streamingMessageId;

  console.log('[SUMMARY] Completion Status:');
  console.log('Message ID:', lastMessage.messageId);
  console.log('Completion diagnostics unsupported:', unsupportedReason);
  console.log('status:', messageStatus);
  console.log('hasCompletedFlag:', hasCompletedFlag);
  console.log('hasStopReason:', hasStopReason);
  console.log('messageIsComplete:', messageIsComplete);
  console.log('lifecycle phase:', lifecycle?.phase);
  console.log('isStreamingCandidate:', isStreamingCandidate);
  console.log('streamingMessageId:', streamingMessageId);
  console.log('Step summaries:', stepSummaries);

  return {
    messageId: lastMessage.messageId,
    supported: false,
    unsupportedReason,
    completed: completedAt,
    status: messageStatus,
    hasCompletedFlag,
    hasStopReason,
    messageIsComplete,
    stepSummaries,
    raw: lastMessage,
  };
}
