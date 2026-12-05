import { createChatDraftIdentity, readChatDraft } from '@/lib/chatDraftPersistence';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { afterDelay } from '@/lib/timing/afterDelay';
import { createMessageQueueTarget, getMessageQueueKey, useMessageQueueStore } from '@/stores/messageQueueStore';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { useInputStore } from './input-store';
import { abortCurrentOperation } from './session-send-actions';
import { dirStoreForSession } from './session-action-deps';
import { refetchSessionMessages, revertToMessage } from './session-lifecycle';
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
    await takeBackPrompt(sessionId, prompt.messageId, isCurrentRuntime)
        .catch((error) => console.warn('[prompt-take-back] taking the prompt back failed', error));
}

const takeBackPrompt = async (sessionId: string, promptMessageId: string, isCurrentRuntime: () => boolean): Promise<void> => {
    if (!await settlesIdle(sessionId)) return;
    if (!isCurrentRuntime()) return;
    await refetchSessionMessages(sessionId);
    const { directory } = dirStoreForSession(sessionId);
    const messages = dirStoreForSession(sessionId).store.getState().message[sessionId] ?? [];
    const prompt = selectUnansweredPrompt(messages);
    if (!isCurrentRuntime() || prompt?.messageId !== promptMessageId) return;
    if (!directory || !composerIsEmpty(sessionId, directory)) return;

    await revertToMessage(sessionId, prompt.messageId);
};
