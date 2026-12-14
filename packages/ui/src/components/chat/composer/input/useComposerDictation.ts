import type { useI18n } from '@/lib/i18n';
import type { useComposerEditorState } from './useComposerEditorState';
import type { useComposerDraftText } from './useComposerDraftText';
import type { useComposerDraftHistory } from './useComposerDraftHistory';
import { ComposerPromptReadOnly, DictationTargetRevision, type useComposerDictationState } from './useComposerDictationState';
import type { ComposerSendHandlers } from './composerSendHandlers';
import React from 'react';
import { toast } from '@/components/ui';
import { getChatDraftIdentityKey, isNewSessionDraftIdentity, type ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { appendInlineText } from '../../composer/text';
import { useDictationOrigin } from '../../composer/state/useDictationOrigin';

type Dependencies = {
    draftText: Pick<ReturnType<typeof useComposerDraftText>, 'currentChatDraftIdentityRef' | 'setMessage' | 'composerText'>;
    i18n: Pick<ReturnType<typeof useI18n>, 't'>;
    dictationState: Pick<ReturnType<typeof useComposerDictationState>, 'dictationSendEndRef' | 'dictationSendInFlightRef'>;
    editorState: Pick<ReturnType<typeof useComposerEditorState>, 'composerRef'>;
    draftHistory: Pick<ReturnType<typeof useComposerDraftHistory>, 'restoreDraft'>;
    sendHandlers: Pick<ComposerSendHandlers, 'handleSubmitRef'>;
};

export function useComposerDictation({
    draftText, i18n, dictationState, editorState, draftHistory, sendHandlers,
}: Dependencies) {
    const { currentChatDraftIdentityRef, setMessage, composerText } = draftText;
    const { t } = i18n;
    const { dictationSendEndRef, dictationSendInFlightRef } = dictationState;
    const { composerRef } = editorState;
    const { restoreDraft } = draftHistory;
    const { handleSubmitRef } = sendHandlers;

    const { markDictationStart: markOrigin, keepTranscriptForOrigin } = useDictationOrigin({
        identityRef: currentChatDraftIdentityRef,
        restoreDraft,
        onKeptForOrigin: () => {
            toast.info(t('chat.chatInput.toast.dictationKeptForOriginalSession'));
        },
    });

    const promptReadOnly = React.useContext(ComposerPromptReadOnly);
    const targetRevision = React.useContext(DictationTargetRevision);
    const draftId = useSessionUIStore((state) => state.newSessionDraft.open ? state.newSessionDraft.draftId : null);
    const pendingDraft = React.useRef<{ draftId: number; identity: ChatDraftIdentity } | null>(null);
    const markDictationStart = React.useCallback(() => {
        markOrigin();
        const identity = currentChatDraftIdentityRef.current;
        pendingDraft.current = identity && isNewSessionDraftIdentity(identity) && draftId !== null
            ? { draftId, identity } : null;
    }, [currentChatDraftIdentityRef, draftId, markOrigin]);

    React.useEffect(() => {
        const pending = pendingDraft.current;
        const current = currentChatDraftIdentityRef.current;
        if (!pending || pending.draftId !== draftId || !current || !isNewSessionDraftIdentity(current)
            || pending.identity.runtimeKey !== current.runtimeKey
            || getChatDraftIdentityKey(pending.identity) === getChatDraftIdentityKey(current)) return;
        markDictationStart();
        if (targetRevision) targetRevision.current += 1;
    });

    const handleDictationInsert = React.useCallback((text: string) => {
        pendingDraft.current = null;
        dictationSendEndRef.current?.();
        if (keepTranscriptForOrigin(text)) return;
        setMessage(appendInlineText(composerText.get(), text));
        setTimeout(() => {
            composerRef.current?.focus();
        }, 0);
    }, [composerText, keepTranscriptForOrigin, setMessage, dictationSendEndRef, composerRef]);

    const handleDictationInsertAndSend = React.useCallback((text: string) => {
        pendingDraft.current = null;
        if (keepTranscriptForOrigin(text)) {
            dictationSendEndRef.current?.();
            return;
        }
        const next = appendInlineText(composerText.get(), text);
        setMessage(next);
        dictationSendInFlightRef.current = true;
        void handleSubmitRef.current({ presetText: next }).finally(() => {
            dictationSendEndRef.current?.();
        });
    }, [keepTranscriptForOrigin, setMessage, composerText, handleSubmitRef, dictationSendEndRef, dictationSendInFlightRef]);

    return {
        handleDictationInsert, handleDictationInsertAndSend, markDictationStart, promptReadOnly,
    };
}
