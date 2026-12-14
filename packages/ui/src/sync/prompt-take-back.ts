import type { Message } from '@ohpichamber/agent-contract';
import { createChatDraftIdentity, readChatDraft } from '@/lib/chatDraftPersistence';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { afterDelay } from '@/lib/timing/afterDelay';
import { createMessageQueueTarget, getMessageQueueKey, useMessageQueueStore } from '@/stores/messageQueueStore';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { useInputStore } from './input-store';
import { abortCurrentOperation, deliveredPromptId } from './session-send-actions';
import { dirStoreForSession } from './session-action-deps';
import { refetchSessionMessages, revertToMessage } from './session-lifecycle';
import { projectPromptOrder } from './message-ordering';
import { selectUnansweredPrompt } from './unanswered-prompt';

const SETTLE_TIMEOUT_MS = 5_000;

const readUnansweredPrompt = (sessionId: string) => {
    const state = dirStoreForSession(sessionId).store.getState();
    return selectUnansweredPrompt(state.message[sessionId] ?? []);
};

const composerIsEmpty = (sessionId: string, directory: string | undefined): boolean => {
    const identity = createChatDraftIdentity(getRuntimeKey(), directory, sessionId);
    const comments = directory
        ? useInlineCommentDraftStore.getState().getDrafts({ directory, sessionKey: sessionId })
        : [];
    return readChatDraft(identity).text.trim() === ''
        && useInputStore.getState().getAttachedFiles(identity).length === 0
        && comments.length === 0;
};

const queueIsEmpty = (sessionId: string, directory: string | undefined): boolean => {
    const target = createMessageQueueTarget(sessionId, directory);
    return !target || (useMessageQueueStore.getState().queuedMessages[getMessageQueueKey(target)]?.length ?? 0) === 0;
};

const canTakeBack = (sessionId: string): boolean => {
    const { store, directory } = dirStoreForSession(sessionId);
    const state = store.getState();
    const session = state.session.find((candidate) => candidate.sessionId === sessionId);
    if (!session || session.parentSessionId) return false;
    if (state.snapshot[sessionId]?.branch.revert) return false;
    return queueIsEmpty(sessionId, directory) && composerIsEmpty(sessionId, directory);
};

const settlesIdle = (sessionId: string): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
        const { store } = dirStoreForSession(sessionId);
        const isIdle = () => (store.getState().session_status[sessionId] ?? 'idle') === 'idle';
        if (isIdle()) {
            resolve(true);
            return;
        }
        const finish = (idle: boolean) => {
            cancelDeadline();
            unsubscribe();
            resolve(idle);
        };
        const cancelDeadline = afterDelay(SETTLE_TIMEOUT_MS, () => finish(false));
        const unsubscribe = store.subscribe(() => {
            if (isIdle()) finish(true);
        });
    });

export async function stopCurrentOperation(sessionId: string): Promise<void> {
    const prompt = canTakeBack(sessionId) ? readUnansweredPrompt(sessionId) : null;
    if (!prompt) {
        await abortCurrentOperation(sessionId);
        return;
    }
    const isCurrentRuntime = captureRuntimeInstance();
    try {
        await abortCurrentOperation(sessionId);
    } catch (error) {
        console.error('[prompt-take-back] abort failed', error);
        return;
    }
    await takeBackPrompt(sessionId, prompt, isCurrentRuntime)
        .catch((error) => console.warn('[prompt-take-back] taking the prompt back failed', error));
}

const takeBackPrompt = async (sessionId: string, original: Message, isCurrentRuntime: () => boolean): Promise<void> => {
    if (!await settlesIdle(sessionId)) return;
    if (!isCurrentRuntime()) return;
    await refetchSessionMessages(sessionId);
    if (!isCurrentRuntime() || !canTakeBack(sessionId)) return;
    const { directory, store } = dirStoreForSession(sessionId);
    const state = store.getState();
    const prompt = selectUnansweredPrompt(state.message[sessionId] ?? []);
    if (!directory || prompt?.messageId !== deliveredPromptId(original)) return;
    // A pending correlation is not a branch target. A different run may
    // already have replaced this one by the time the refresh settles.
    const snapshot = state.snapshot[sessionId];
    if (!snapshot || snapshot.session.activeRunId || !snapshot.messages.some(item => item.messageId === prompt.messageId)) return;

    // The branch read is asynchronous too: a reply or a new draft can
    // arrive between the initial refresh and the compare-and-set.
    await revertToMessage(sessionId, prompt.messageId, latest =>
        isCurrentRuntime() && canTakeBack(sessionId)
        && !latest.session.activeRunId && !latest.branch.revert
        && latest.session.epoch === snapshot.session.epoch
        && latest.branch.branchId === snapshot.branch.branchId
        && latest.branch.branchVersion === snapshot.branch.branchVersion
        && selectUnansweredPrompt(projectPromptOrder(latest.messages, latest.turns, []))?.messageId === prompt.messageId);
};
