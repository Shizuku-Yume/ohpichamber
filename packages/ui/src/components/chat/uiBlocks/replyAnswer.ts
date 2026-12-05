import React from 'react';
import type { Session, SessionMetadata } from '@ohpichamber/agent-contract';

import { CanonicalApiError } from '@/api/canonicalClient';
import { AmbiguousSendAdoptedError, sendMessage } from '@/sync/session-send-actions';
import { patchSessionMetadata } from '@/sync/session-metadata-actions';
import { getSessionLiveActivity } from '@/sync/session-action-deps';
import { isAmbiguousSendFailure } from '@/sync/send-failure-classification';
import { reconcileInterruptedSend, sendReconciliationOutcome } from '@/sync/send-reconciliation';
import { useSessionSelector } from '@/sync/sync-context';
import { useConfigStore } from '@/stores/useConfigStore';
import { useSelectionStore } from '@/sync/selection-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { UiBlockReplyAnswerData } from './answer';
import { captureRuntimeInstance, getRuntimeKey, getRuntimeSwitchRevision } from '@/lib/runtime-switch';
import { delay } from '@/lib/timing/delay';

type ReplyBlock = { sessionId: string; directory: string; messageId: string; block: string };

type ReplyOptions = { providerId: string; modelId: string; agentId: null; variant: string | null; reasoningEffort: null };

const resolveReplyOptions = (sessionId: string): ReplyOptions | null => {
 const selection = useSelectionStore.getState();
 const config = useConfigStore.getState();
 const lastChoice = useSessionUIStore.getState().getLastUserChoice(sessionId);
 const sessionModel = selection.getSessionModelSelection(sessionId);
 const chosen = (lastChoice?.providerId && lastChoice.modelId)
  ? { providerId: lastChoice.providerId, modelId: lastChoice.modelId, variant: lastChoice.variant }
  : sessionModel
   ? {
    providerId: sessionModel.providerId,
    modelId: sessionModel.modelId,
    variant: config.currentProviderId === sessionModel.providerId && config.currentModelId === sessionModel.modelId
     ? config.currentVariant
     : undefined,
   }
   : (config.currentProviderId && config.currentModelId)
    ? { providerId: config.currentProviderId, modelId: config.currentModelId, variant: config.currentVariant }
    : null;
 if (!chosen) return null;
 return { providerId: chosen.providerId, modelId: chosen.modelId, agentId: null, variant: chosen.variant ?? null, reasoningEffort: null };
};

const answerKey = (target: ReplyBlock): string => `${target.messageId}\u0000${target.block}`;

const pickAnswer = (metadata: SessionMetadata | null | undefined, target: ReplyBlock): UiBlockReplyAnswerData | null => (
 metadata?.ohpichamber?.uiBlockAnswers?.[answerKey(target)]?.answer ?? null
);

const sameAnswer = (left: UiBlockReplyAnswerData | null, right: UiBlockReplyAnswerData | null) => (
 left === right || (left !== null && right !== null && JSON.stringify(left) === JSON.stringify(right))
);

const DELIVERY_DEADLINE_MS = 8000;
const BOUNDARY_RETRY_MS = 400;
const RECEIPT_WAIT_MS = 8000;

type DeliveryMode = 'run' | 'follow-up';

type ReceiptVerdict =
 | { kind: 'accepted' }
 | { kind: 'refused'; code: string | null }
 | { kind: 'failed' };

async function resolveReceiptVerdict(
 target: ReplyBlock,
 commandId: string,
 isCurrentRuntime: () => boolean,
 runtimeKey: string,
 runtimeRevision: number,
): Promise<ReceiptVerdict> {
 const outcome = sendReconciliationOutcome(target.sessionId, commandId)
  ?? reconcileInterruptedSend({
   runtimeKey,
   runtimeRevision,
   sessionId: target.sessionId,
   directory: target.directory,
   correlationId: commandId,
   content: '',
   removePendingEcho: null,
   reconcileAccepted: null,
   restoreDraft: () => { },
   notifyResolved: () => { },
  });
 const resolution = await Promise.race([
  outcome,
  delay(RECEIPT_WAIT_MS).then(() => null),
 ]);
 if (!isCurrentRuntime()) return { kind: 'failed' };
 if (resolution?.outcome === 'accepted') return { kind: 'accepted' };
 if (resolution?.outcome === 'rejected' && resolution.receipt?.outcome === 'rejected') {
  return { kind: 'refused', code: resolution.receipt.code };
 }
 return { kind: 'failed' };
}

async function deliverReplyAnswer(
 target: ReplyBlock,
 options: ReplyOptions,
 text: string,
 isCurrentRuntime: () => boolean,
): Promise<void> {
 const runtimeKey = getRuntimeKey();
 const runtimeRevision = getRuntimeSwitchRevision();
 let mode: DeliveryMode = getSessionLiveActivity(target.sessionId) === 'active' ? 'follow-up' : 'run';
 const deadline = Date.now() + DELIVERY_DEADLINE_MS;
 let corrected = false;
 for (; ;) {
  const commandId = globalThis.crypto.randomUUID();
  try {
   await sendMessage({
    sessionId: target.sessionId,
    directory: target.directory,
    mode,
    commandId,
    request: {
     input: { text: '', attachments: [], context: [{ kind: 'synthetic', text }] },
     options,
    },
   });
   return;
  } catch (error) {
   if (!isCurrentRuntime()) throw error;
   let code: string | null = error instanceof CanonicalApiError ? error.problem.code ?? null : null;
   if (error instanceof AmbiguousSendAdoptedError || isAmbiguousSendFailure(error)) {
    const verdict = await resolveReceiptVerdict(
     target,
     error instanceof AmbiguousSendAdoptedError ? error.correlationId ?? commandId : commandId,
     isCurrentRuntime,
     runtimeKey,
     runtimeRevision,
    );
    if (verdict.kind === 'accepted') return;
    if (verdict.kind === 'failed') throw error;
    code = verdict.code;
   }
   if (mode === 'run' && code === 'RUN_ACTIVE') {
    mode = 'follow-up';
   } else if (mode === 'follow-up' && code === 'RUN_NOT_FOUND') {
    mode = 'run';
   } else {
    throw error;
   }
   if (Date.now() >= deadline) throw error;
   if (corrected) await delay(BOUNDARY_RETRY_MS);
   corrected = true;
   if (!isCurrentRuntime()) throw error;
  }
 }
}

export async function sendUiBlockReplyAnswer(
 target: ReplyBlock,
 answer: UiBlockReplyAnswerData,
 text: string,
): Promise<void> {
 const isCurrentRuntime = captureRuntimeInstance();
 const options = resolveReplyOptions(target.sessionId);
 if (!options) throw new Error('Select a model before answering a UI block');
 await deliverReplyAnswer(target, options, text, isCurrentRuntime);
 if (!isCurrentRuntime()) return;
 try {
  await patchSessionMetadata(target.sessionId, target.directory, (metadata) => ({
   ...metadata,
   ohpichamber: {
    ...metadata.ohpichamber,
    uiBlockAnswers: {
     ...metadata.ohpichamber?.uiBlockAnswers,
     [answerKey(target)]: { messageId: target.messageId, block: target.block, answer, answeredAt: Date.now() },
    },
   },
  }));
 } catch (error) {
  console.error('UI block answer was delivered but its record failed:', error);
 }
}

export function useUiBlockReplyAnswer(target: ReplyBlock | null): UiBlockReplyAnswerData | null {
 const select = React.useCallback((session: Session | undefined) => (
  target ? pickAnswer(session?.metadata, target) : null
 ), [target]);
 return useSessionSelector(target?.sessionId ?? '', target?.directory, select, sameAnswer);
}
