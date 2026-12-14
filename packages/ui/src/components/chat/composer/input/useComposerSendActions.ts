import type { useComposerSessionScope } from './useComposerSessionScope';
import type { useComposerSessionLifecycle } from './useComposerSessionLifecycle';
import type { useComposerSendAvailability } from './useComposerSendAvailability';
import type { useComposerQueueState } from './useComposerQueueState';
import type { useComposerQueueActions } from './useComposerQueueActions';
import type { useComposerInlineContext } from './useComposerInlineContext';
import type { useComposerEditorState } from './useComposerEditorState';
import type { useComposerDraftText } from './useComposerDraftText';
import type { ComposerSendHandlers } from './composerSendHandlers';
import React from 'react';
import type { ResolvedStarter } from '../../useDraftStarters';
import { selectBuiltinCommandsForDirectory, selectCommandsForDirectory, useCommandsStore } from '@/stores/useCommandsStore';
import { selectSnippetsForDirectory, useSnippetsStore } from '@/stores/useSnippetsStore';
import { useComposerTextValue } from '../state/composerText';
import { planLocalSlashCommand } from '../submit/slashCommands';

type Dependencies = {
    inlineContext: Pick<ReturnType<typeof useComposerInlineContext>, 'isMobileCommentOpen' | 'hasDrafts'>;
    sendAvailability: Pick<ReturnType<typeof useComposerSendAvailability>, 'pendingFirstSend' | 'getCurrentInputSnapshot' | 'isAwaitingInput' | 'canSend'>;
    sendHandlers: Pick<ComposerSendHandlers, 'handleSubmitRef'>;
    sessionScope: Pick<ReturnType<typeof useComposerSessionScope>, 'isBtwActive' | 'inputMode' | 'currentSessionId' | 'currentDirectory' | 'newSessionDraftOpen' | 'hasPendingForm'>;
    sessionLifecycle: Pick<ReturnType<typeof useComposerSessionLifecycle>, 'currentSessionPhase' | 'autoReviewRunning'>;
    queueState: Pick<ReturnType<typeof useComposerQueueState>, 'followUpBehavior'>;
    queueActions: Pick<ReturnType<typeof useComposerQueueActions>, 'handleQueueMessage'>;
    editorState: Pick<ReturnType<typeof useComposerEditorState>, 'composerRef'>;
    draftText: Pick<ReturnType<typeof useComposerDraftText>, 'composerText'>;
};

export function useComposerSendActions({
    inlineContext, sendAvailability, sendHandlers, sessionScope, sessionLifecycle, queueState,
    queueActions, editorState, draftText,
}: Dependencies) {
    const { isMobileCommentOpen } = inlineContext;
    const { pendingFirstSend, getCurrentInputSnapshot, isAwaitingInput } = sendAvailability;
    const { handleSubmitRef } = sendHandlers;
    const { isBtwActive, inputMode, currentSessionId, currentDirectory } = sessionScope;
    const { currentSessionPhase, autoReviewRunning } = sessionLifecycle;
    const { followUpBehavior } = queueState;
    const { handleQueueMessage } = queueActions;
    const { composerRef } = editorState;
    const { composerText } = draftText;

    const canFollowUp = Boolean(currentSessionId && !isBtwActive && !isAwaitingInput
        && inputMode === 'normal' && (currentSessionPhase !== 'idle' || autoReviewRunning));
    const preview = currentSessionId && !sessionScope.newSessionDraftOpen && !isBtwActive
        && inputMode === 'normal' && sendAvailability.canSend;
    const slash = useComposerTextValue(composerText, text => preview ? /^\s*\/\S+/.exec(text)?.[0] : undefined);
    const local = useCommandsStore(state => Boolean(slash && planLocalSlashCommand(
        slash, inputMode, inlineContext.hasDrafts, Boolean(currentSessionId), selectBuiltinCommandsForDirectory(state, currentDirectory),
    )));
    const willQueue = Boolean(preview && !local && (autoReviewRunning || (canFollowUp && followUpBehavior === 'queue')));

    const directInvocation = !willQueue && !local && !sessionScope.hasPendingForm && !isAwaitingInput && slash?.startsWith('/')
        ? slash.slice(1) : null;
    const command = useCommandsStore(state => directInvocation
        ? selectCommandsForDirectory(state, currentDirectory).find(entry => entry.name === directInvocation) : undefined);
    const templateAgent = useSnippetsStore(state => directInvocation && !command
        ? selectSnippetsForDirectory(state, currentDirectory).find(entry => entry.name === directInvocation)?.agentId : undefined);
    const sendAgentId = command?.agentId ?? templateAgent;

    const handlePrimaryAction = React.useCallback(() => {
        if (isMobileCommentOpen()) return;
        if (pendingFirstSend) return;
        const canQueue = canFollowUp && getCurrentInputSnapshot().hasContent;
        if (followUpBehavior === 'queue' && canQueue) {
            void handleQueueMessage();
        } else if (followUpBehavior === 'steer' && canQueue) {
            void handleSubmitRef.current({ delivery: 'steer' });
        } else {
            void handleSubmitRef.current();
        }
    }, [canFollowUp, getCurrentInputSnapshot, followUpBehavior, handleQueueMessage, isMobileCommentOpen, pendingFirstSend, handleSubmitRef]);

    const submitPresetPrompt = React.useCallback((text: string, type: 'command' | 'skill') => {
        const draft = (composerRef.current?.getValue() ?? composerText.get()).trim();
        const presetText = draft ? `${text}${type === 'command' ? ' ' : '\n'}${draft}` : text;
        void handleSubmitRef.current({ presetText });
    }, [composerText, composerRef, handleSubmitRef]);

    const handlePresetChipSubmit = React.useCallback((starter: ResolvedStarter) => {
        submitPresetPrompt(starter.submitText, starter.ref.type);
    }, [submitPresetPrompt]);

    return {
        submitPresetPrompt, handlePrimaryAction, handlePresetChipSubmit, willQueue, sendAgentId,
    };
}
