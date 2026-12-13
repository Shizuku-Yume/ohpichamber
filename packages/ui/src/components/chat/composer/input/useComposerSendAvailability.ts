import type { useComposerSessionScope } from './useComposerSessionScope';
import type { useComposerSessionLifecycle } from './useComposerSessionLifecycle';
import type { useComposerQueueState } from './useComposerQueueState';
import type { useComposerInlineContext } from './useComposerInlineContext';
import type { useComposerEditorState } from './useComposerEditorState';
import type { useComposerDraftText } from './useComposerDraftText';
import React from 'react';
import { create } from 'zustand';
import { getRuntimeSwitchRevision } from '@/lib/runtime-switch';
import { useBtwStore } from '@/stores/useBtwStore';
import { useSessionStatus } from '@/sync/sync-context';
import { selectComposerQueue } from '../../composer/submit/buildOutgoingMessage';

type FirstSend = { revision: number; draftId: number; sessionId: string | null };
const useFirstSends = create<readonly FirstSend[]>(() => []);

const pendingFor = (entries: readonly FirstSend[], draftId: number | null, sessionId: string | null) => {
    const revision = getRuntimeSwitchRevision();
    return entries.find(entry => entry.revision === revision && (
        draftId !== null ? draftId === entry.draftId
            : sessionId && (sessionId === `draft_${entry.draftId}` || sessionId === entry.sessionId)
    ));
};

export async function runComposerSend(
    draftId: number | null,
    sessionId: string | null,
    send: (admitted?: (id: string) => void) => Promise<void>,
) {
    const pending = useFirstSends.getState();
    if (pendingFor(pending, draftId, sessionId)) return;
    if (draftId === null) return send();
    const revision = getRuntimeSwitchRevision();
    let owner: FirstSend = { revision, draftId, sessionId: null };
    useFirstSends.setState([...pending, owner], true);
    try {
        await send(createdId => {
            const created = { ...owner, sessionId: createdId };
            useFirstSends.setState(entries => entries.map(entry => entry === owner ? created : entry), true);
            owner = created;
        });
    } finally {
        useFirstSends.setState(entries => entries.filter(entry => entry !== owner), true);
    }
}

type Dependencies = {
    draftText: Pick<ReturnType<typeof useComposerDraftText>, 'hasText' | 'composerText'>;
    editorState: Pick<ReturnType<typeof useComposerEditorState>, 'composerRef'>;
    sessionScope: Pick<ReturnType<typeof useComposerSessionScope>, 'attachedFiles' | 'isBtwActive' | 'currentSessionId' | 'newSessionDraftOpen' | 'newSessionDraft' | 'btwPanel'>;
    inlineContext: Pick<ReturnType<typeof useComposerInlineContext>, 'hasDrafts'>;
    queueState: Pick<ReturnType<typeof useComposerQueueState>, 'queuedMessages'>;
    sessionLifecycle: Pick<ReturnType<typeof useComposerSessionLifecycle>, 'sessionPhase'>;
};

export function useComposerSendAvailability({
    draftText, editorState, sessionScope, inlineContext, queueState, sessionLifecycle,
}: Dependencies) {
    const { hasText, composerText } = draftText;
    const { composerRef } = editorState;
    const { attachedFiles, isBtwActive, currentSessionId } = sessionScope;
    const { hasDrafts } = inlineContext;
    const { queuedMessages } = queueState;
    const { sessionPhase } = sessionLifecycle;

    const hasContent = hasText || attachedFiles.length > 0 || hasDrafts;

    const composerQueuedMessages = selectComposerQueue(queuedMessages);

    const hasQueuedMessages = !isBtwActive && composerQueuedMessages.length > 0;

    const preparingBtwSend = useBtwStore((state) => Boolean(currentSessionId && state.byParent[currentSessionId]?.pendingSend));

    const draftId = sessionScope.newSessionDraftOpen ? sessionScope.newSessionDraft.draftId : null;
    const firstSend = useFirstSends(entries => pendingFor(entries, draftId, currentSessionId));
    const pendingFirstSend = firstSend ? { sessionCreated: firstSend.sessionId !== null } : null;

    const canSend = hasContent && !(isBtwActive && preparingBtwSend) && !pendingFirstSend;

    const canAbort = sessionPhase !== 'idle' && !pendingFirstSend;

    const isAwaitingInput = useSessionStatus(currentSessionId ?? '') === 'awaiting_input';

    const getCurrentInputSnapshot = React.useCallback(() => {
        const currentMessage = composerRef.current?.getValue() ?? composerText.get();
        return {
            message: currentMessage,
            hasContent: currentMessage.trim().length > 0 || attachedFiles.length > 0 || hasDrafts,
        };
    }, [attachedFiles.length, composerText, hasDrafts, composerRef]);


    return {
        getCurrentInputSnapshot, pendingFirstSend,
        composerQueuedMessages, hasQueuedMessages, isAwaitingInput, hasContent, canAbort, canSend,
    };
}
