import type { QueuedContextPart, QueuedMessageGoal } from '@/stores/messageQueueHydration';
import { captureComposerModelIntent } from '../../sessionRecordModel';
import type { FileResourceExpandResult } from '@ohpichamber/agent-contract';
import type { InlineCommentDraft } from '@/stores/useInlineCommentDraftStore';
import type { useI18n } from '@/lib/i18n';
import type { useComposerSessionScope } from './useComposerSessionScope';
import type { useComposerSendAvailability } from './useComposerSendAvailability';
import type { useComposerSessionLifecycle } from './useComposerSessionLifecycle';
import type { useComposerSelection } from './useComposerSelection';
import type { useComposerReferenceDrafts } from './useComposerReferenceDrafts';
import type { useComposerQueueState } from './useComposerQueueState';
import type { useComposerPreferences } from './useComposerPreferences';
import type { useComposerMentionAttachments } from './useComposerMentionAttachments';
import type { useComposerLanguage } from './useComposerLanguage';
import type { useComposerInlineContext } from './useComposerInlineContext';
import type { useComposerMobileShell } from './useComposerMobileShell';
import type { useComposerEditorState } from './useComposerEditorState';
import type { useComposerDraftHistory } from './useComposerDraftHistory';
import type { useComposerDraftText } from './useComposerDraftText';
import type { useComposerAttachmentWork } from './useComposerAttachmentWork';
import type { useComposerLargePasteState } from './useComposerLargePasteState';
import type { ComposerSendHandlers } from './composerSendHandlers';
import type { QueuedMessage } from '@/stores/messageQueueStore';
import type { SyntheticContextPart } from '@/sync/input-store';
import type { ComposerReference } from '../../composer/composerReferences';
import type { SessionReference } from '../../composer/sessionReferences';
import type { ChatInputProps } from './chatInputProps';
import { problemMessage } from '@/lib/problemMessage';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { createComposerSubmitErrorMessage } from './createComposerSubmitErrorMessage';
import { selectBuiltinCommandsForDirectory } from '@/stores/useCommandsStore';
import { useCommandsStore } from '@/stores/useCommandsStore';
import { selectAvailableSkillsForDirectory } from '@/stores/useSkillsStore';
import { useSkillsStore } from '@/stores/useSkillsStore';
import { expandCanonicalSkills } from '@/sync/session-send-path';
import { submitSessionMessage } from '@/sync/draft-submit';
import { AmbiguousSendAdoptedError } from '@/sync/session-send-actions';
import { sendReconciliationOutcome } from '@/sync/send-reconciliation';
import { bindComposerRecoveryMailbox, composerRecoveryMailbox } from './handleComposerSendFailure';
import { expandWorkspaceSkillNames } from '@/api/fileResourceExpansion';
import { expandNativeFileResource } from '@/api/fileResourceExpansion';
import { ROOT_SELECTION_AGENT } from '@/sync/selection-store';
import React from 'react';
import { useSessionGoalArmStore } from '@/stores/useSessionGoalArmStore';
import { useSelectionStore } from '@/sync/selection-store';
import { useInputStore } from '@/sync/input-store';
import { createInlineCommentDraftId, useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { useSnippetsStore } from '@/stores/useSnippetsStore';
import { attachedFilesForModel, AttachmentPathSaveError } from '@/sync/model-attachment-paths';
import { getChatDraftIdentityKey, subscribeChatDraftDeletion } from '@/lib/chatDraftPersistence';
import { captureRuntimeInstance, getRuntimeKey, getRuntimeSwitchRevision } from '@/lib/runtime-switch';
import { CONTEXT_METADATA_KEY, draftFromContextPayload } from '@/lib/messages/contextParts';
import { toast } from '@/components/ui';
import { toContextReference, withComposerReferences } from '../../composer/composerReferences';
import { withMissingReferenceLinks } from '../referenceLinks';
import { withMissingCitations } from '@/lib/attachmentIdentity';
import { filterMissingInlineAttachments } from '../../composer/attachments/inlineMentionAttachments';
import { buildComposerContext, expandCommentSnippets } from '../../composer/submit/buildOutgoingMessage';
import { planLocalSlashCommand } from '../../composer/submit/slashCommands';
import { collectInlineSkillMentions } from './composerMentionTokens';
import { recordLinkedReferences } from './recordLinkedReferences';
import { saveAttachmentsHeldForSend } from './saveAttachmentsHeldForSend';
import { canonicalClient } from '@/api/canonicalClient';
import type { AttachedFile } from '@/stores/types/sessionTypes';

const armQueuedGoal = (goal: QueuedMessageGoal) => {
    useSessionGoalArmStore.getState().setArmed(true, goal.objective ?? null, false, goal.tokenBudget);
};

const heldGoals = new Map<string, QueuedMessageGoal>();
subscribeChatDraftDeletion((identity) => heldGoals.delete(getChatDraftIdentityKey(identity)));
useInputStore.subscribe(({ attachmentDraftKey }, previous) => {
    if (!attachmentDraftKey || attachmentDraftKey === previous.attachmentDraftKey) return;
    const goal = heldGoals.get(attachmentDraftKey);
    if (!goal) return;
    heldGoals.delete(attachmentDraftKey);
    armQueuedGoal(goal);
});

const base64OfBlob = async (blob: Blob): Promise<string> => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
};

type Dependencies = {
    inlineContext: Pick<ReturnType<typeof useComposerInlineContext>, 'isMobileCommentOpen' | 'hasDrafts' | 'attachmentsToSend' | 'inlineDraftTarget' | 'consumeDrafts'>;
    attachmentWork: Pick<ReturnType<typeof useComposerAttachmentWork>, 'waitForPendingAttachments'>;
    largePasteState: Pick<ReturnType<typeof useComposerLargePasteState>, 'largeTextPasteOffer'>;
    i18n: Pick<ReturnType<typeof useI18n>, 't'>;
    draftText: Pick<ReturnType<typeof useComposerDraftText>, 'setMessage' | 'confirmedMentionsRef' | 'composerText' | 'currentChatDraftIdentityRef'>;
    draftHistory: Pick<ReturnType<typeof useComposerDraftHistory>, 'persistDraftImmediately' | 'restoreDraft'>;
    editorState: Pick<ReturnType<typeof useComposerEditorState>, 'composerRef'>;
    sendHandlers: Pick<ComposerSendHandlers, 'handleQueueMessageRef' | 'handleSubmitRef'>;
    sendAvailability: Pick<ReturnType<typeof useComposerSendAvailability>, 'getCurrentInputSnapshot'>;
    sessionScope: Pick<ReturnType<typeof useComposerSessionScope>, 'currentSessionId' | 'inputMode' | 'sendHeldByMissingFolderRef' | 'consumePendingSyntheticParts' | 'projectActionsRef' | 'chatDraftIdentity' | 'currentDirectory' | 'attachedFiles'>;
    queueState: Pick<ReturnType<typeof useComposerQueueState>, 'messageQueueTarget' | 'addToQueue' | 'popQueuedToInput' | 'takeQueuedItem'>;
    language: Pick<ReturnType<typeof useComposerLanguage>, 'readSessionMentionsBeforeSend' | 'linkedReferences' | 'availableSkills' | 'referenceLinksIn' | 'sessionMentionsIn' | 'rememberSessionMentions' | 'loadCommands'>;
    selection: Pick<ReturnType<typeof useComposerSelection>, 'currentProviderId' | 'currentModelId' | 'mailboxTarget' | 'currentAgentName' | 'currentVariant' | 'configuredReasoningEffort' | 'persistedThinkingLevel' | 'reasoningEffortForModel'>;
    mentionAttachments: Pick<ReturnType<typeof useComposerMentionAttachments>, 'sanitizeAttachmentsForSend' | 'prepareReadOnSendMentions' | 'mentionableAgents' | 'extractInlineFileMentions' | 'prepareDocumentMentions'>;
    props: Pick<ChatInputProps, 'scrollToLatest'>;
    referenceDrafts: Pick<ReturnType<typeof useComposerReferenceDrafts>, 'setLinkedReferencesFor' | 'updateLinkedReferencesFor'>;
    preferences: Pick<ReturnType<typeof useComposerPreferences>, 'isMobile'>;
    mobileShell: Pick<ReturnType<typeof useComposerMobileShell>, 'mobileShell'>;
    sessionLifecycle: Pick<ReturnType<typeof useComposerSessionLifecycle>, 'sessionPhase'>;
};

export function useComposerQueueActions({
    inlineContext, attachmentWork, largePasteState, i18n, draftText, draftHistory, editorState, sendHandlers, sendAvailability,
    sessionScope, queueState, language, selection, mentionAttachments, props, referenceDrafts,
    preferences, sessionLifecycle, mobileShell: mobileShellState,
}: Dependencies) {
    const { isMobileCommentOpen, hasDrafts, inlineDraftTarget, consumeDrafts } = inlineContext;
    const { waitForPendingAttachments } = attachmentWork;
    const { largeTextPasteOffer } = largePasteState;
    const { attachmentsToSend } = inlineContext;
    const { handleQueueMessageRef } = sendHandlers;
    const { t } = i18n;
    const { setMessage, confirmedMentionsRef, composerText, currentChatDraftIdentityRef } = draftText;
    const { persistDraftImmediately, restoreDraft } = draftHistory;
    const { composerRef } = editorState;
    const { handleSubmitRef } = sendHandlers;
    const { getCurrentInputSnapshot } = sendAvailability;
    const {
        currentSessionId, inputMode, consumePendingSyntheticParts,
        chatDraftIdentity, currentDirectory, attachedFiles } = sessionScope;
    const { messageQueueTarget, addToQueue, popQueuedToInput, takeQueuedItem } = queueState;
    const {
        readSessionMentionsBeforeSend, linkedReferences,
        sessionMentionsIn, rememberSessionMentions, loadCommands } = language;
    const { currentProviderId, currentModelId, currentAgentName, mailboxTarget, currentVariant, configuredReasoningEffort, persistedThinkingLevel, reasoningEffortForModel } = selection;
    const {
        sanitizeAttachmentsForSend,
        extractInlineFileMentions, prepareDocumentMentions } = mentionAttachments;
    const { sessionPhase } = sessionLifecycle;
    const { scrollToLatest } = props;
    const { setLinkedReferencesFor, updateLinkedReferencesFor } = referenceDrafts;
    const { isMobile } = preferences;
    const { mobileShell } = mobileShellState;

    const { files: runtimeFiles } = useRuntimeAPIs();
    const getSubmitErrorMessage = createComposerSubmitErrorMessage(t);

    const handleQueueMessage = React.useCallback(async () => {
        // The comment's exit paths are attach/cancel; queueing a real prompt
        // underneath comment mode must never fire.
        if (isMobileCommentOpen() || largeTextPasteOffer || !messageQueueTarget || !currentSessionId) return;
        const modelIntent = captureComposerModelIntent(currentSessionId, { providerId: currentProviderId, modelId: currentModelId });
        const effortAgent = useSelectionStore.getState().getSessionAgentSelection(currentSessionId) ?? currentAgentName ?? ROOT_SELECTION_AGENT;
        const capturedEffort = useSelectionStore.getState().getAgentModelReasoningEffortForSession(currentSessionId, effortAgent, currentProviderId, currentModelId);
        const recoveryMailbox = bindComposerRecoveryMailbox(chatDraftIdentity, mailboxTarget);
        const held = await saveAttachmentsHeldForSend(chatDraftIdentity, messageQueueTarget.directory, attachmentsToSend(getCurrentInputSnapshot().message), t, waitForPendingAttachments);
        if (held === 'stopped') return;
        if (held === 'saved') { void handleQueueMessageRef.current(); return; }
        const inputSnapshot = getCurrentInputSnapshot();
        if (!inputSnapshot.hasContent) return;
        const queueRuntimeKey = getRuntimeKey();
        const isQueueRuntime = captureRuntimeInstance();
        const queueDraftKey = useInputStore.getState().attachmentDraftKey;
        const isQueueOwner = () => isQueueRuntime()
            && useInputStore.getState().attachmentDraftKey === queueDraftKey;
        if (inputMode === 'normal' && inputSnapshot.message.trimStart().startsWith('/')
            && !planLocalSlashCommand(inputSnapshot.message, inputMode, hasDrafts, true, [])) {
            if (!await loadCommands(currentDirectory)) {
                toast.error(t('chat.chatInput.toast.messageSendFailed'));
                return;
            }
            if (queueRuntimeKey !== getRuntimeKey() || !isQueueOwner()) return;
        }

        // A local command is run, not queued: the queue delivers text to the
        // model, and `/compact` or `/btw` mean nothing there.
        if (planLocalSlashCommand(inputSnapshot.message, inputMode, hasDrafts, true, selectBuiltinCommandsForDirectory(useCommandsStore.getState(), currentDirectory))) {
            void handleSubmitRef.current();
            return;
        }
        const queueTarget = messageQueueTarget;
        const queueSessionId = currentSessionId;
        const messageToQueue = inputSnapshot.message.replace(/^\n+|\n+$/g, '');
        if (!(await readSessionMentionsBeforeSend(messageToQueue))) return;
        const composerAttachments = sanitizeAttachmentsForSend(attachedFiles);

        // A queued message is resolved now, not at delivery: the server that
        // sends it has no agent list, no confirmed mentions, and no way to read
        // a document the user named — and the mention must match what was
        // visible when the user typed it.
        const documentMentions = await prepareDocumentMentions(
            [messageToQueue],
            new Set(composerAttachments.map((attachment) => attachment.filename)),
            queueRuntimeKey,
        );
        if (documentMentions.status === 'runtime-changed') return;
        if (documentMentions.status === 'failed') {
            toast.error(t('chat.chatInput.toast.attachNamedFailed', { name: documentMentions.filename }));
            return;
        }
        const sanitizedText = messageToQueue;
        const { attachments: extractedMentionAttachments } = extractInlineFileMentions(sanitizedText, documentMentions.prepared);
        // #3898: a queued message is delivered later without the composer, so
        // a phantom mention (`@masha.conner`) must be dropped now or the
        // delivery 400s.
        const { sendable: mentionAttachments } = await filterMissingInlineAttachments(
            extractedMentionAttachments,
            { listLocalDirectory: async (directory) => (await runtimeFiles.listDirectory(directory)).entries },
        );
        const availableSkillNames = new Set(
            selectAvailableSkillsForDirectory(useSkillsStore.getState(), queueTarget.directory).map((skill) => skill.name),
        );
        const queuedSkillNames = collectInlineSkillMentions(sanitizedText, availableSkillNames);
        let skillInstruction: string | null;
        // Capture native expansion and bindings with the queued selection.
        let expandedResource: FileResourceExpandResult | null;
        try {
            skillInstruction = queueSessionId
                ? await expandCanonicalSkills(queueSessionId, queuedSkillNames)
                : await expandWorkspaceSkillNames(queueTarget.directory, queuedSkillNames);
            expandedResource = await expandNativeFileResource(sanitizedText, queueTarget.directory);
            const invocation = expandedResource ? null : /^\/([^\s]+)(?:\s([\s\S]*))?$/.exec(sanitizedText);
            if (invocation && availableSkillNames.has(invocation[1])) {
                const slashSkill = queueSessionId
                    ? await expandCanonicalSkills(queueSessionId, [invocation[1]], invocation[2] ?? '')
                    : await expandWorkspaceSkillNames(queueTarget.directory, [invocation[1]], invocation[2] ?? '');
                skillInstruction = [skillInstruction, slashSkill].filter(Boolean).join('\n\n');
            }
        } catch (error) {
            toast.error(getSubmitErrorMessage(error, t('chat.queuedMessage.toast.queueFailed')));
            return;
        }
        const textToQueue = expandedResource?.content ?? sanitizedText;
        if (!isQueueOwner()) return;
        let attachmentsToQueue = [...composerAttachments, ...mentionAttachments];
        try {
            const providerID = expandedResource?.modelSelection?.providerId ?? currentProviderId;
            const modelID = expandedResource?.modelSelection?.modelId ?? currentModelId;
            if (providerID && modelID) attachmentsToQueue = await attachedFilesForModel({ providerID, modelID }, attachmentsToQueue, queueTarget.directory, isQueueRuntime);
        } catch (error) {
            if (!isQueueRuntime()) return;
            toast.error(error instanceof AttachmentPathSaveError
                ? t('chat.chatInput.toast.textModelImageSaveFailed', { files: error.filenames.join(', ') })
                : getSubmitErrorMessage(error, t('chat.queuedMessage.toast.queueFailed')));
            return;
        }
        if (!isQueueOwner()) return;

        // Everything attached to the composer leaves with the message: the
        // chips are part of what was queued, and come back if it is edited.
        const syntheticParts = consumePendingSyntheticParts(recoveryMailbox) ?? [];
        const draftTarget = inlineDraftTarget;
        const drafts = draftTarget ? consumeDrafts(draftTarget) : [];
        const linked = linkedReferences;
        const restoreQueueContext = () => {
            if (draftTarget && drafts.length) useInlineCommentDraftStore.getState().restoreDrafts(draftTarget, drafts, queueRuntimeKey);
            if (syntheticParts.length) {
                const input = useInputStore.getState();
                input.setPendingSyntheticParts([...syntheticParts, ...(input.getPendingSyntheticParts(recoveryMailbox) ?? [])], recoveryMailbox);
            }
        };
        // Queued context is delivered as captured, so comment snippets expand now.
        let expandedDrafts: InlineCommentDraft[];
        try {
            expandedDrafts = await expandCommentSnippets(drafts, text => useSnippetsStore.getState().expandText(text, queueTarget.directory));
        } catch (error) {
            restoreQueueContext();
            if (isQueueRuntime()) toast.error(getSubmitErrorMessage(error, t('chat.queuedMessage.toast.queueFailed')));
            return;
        }
        if (!isQueueOwner()) {
            restoreQueueContext();
            return;
        }
        const context = buildComposerContext({
            inlineComments: expandedDrafts,
            syntheticTexts: syntheticParts.map((part) => part.text),
            references: [...linked.map(toContextReference), ...sessionMentionsIn(messageToQueue)],
        }, skillInstruction);

        // Sending while the agent works must still take the reader to the
        // live edge — a queued message produces no user row yet, so the
        // anchor path has nothing to claim and would leave the viewport
        // parked mid-history.
        scrollToLatest?.();

        // Clear the composer. The mentions it had confirmed were resolved
        // above, so nothing later needs them.
        const queuedMentions = new Set(confirmedMentionsRef.current);
        setMessage('');
        confirmedMentionsRef.current.clear();
        if (composerAttachments.length > 0) {
            const sentIds = new Set(composerAttachments.map((file) => file.id));
            const input = useInputStore.getState();
            input.setAttachedFiles(input.getAttachedFiles(chatDraftIdentity).filter((file) => !sentIds.has(file.id)), chatDraftIdentity);
        }
        setLinkedReferencesFor(chatDraftIdentity, []);
        if (!isMobile) {
            composerRef.current?.focus();
        }

        const queuedProviderId = expandedResource?.modelSelection?.providerId ?? currentProviderId;
        const queuedModelId = expandedResource?.modelSelection?.modelId ?? currentModelId;
        const keepSessionModel = modelIntent.keepSessionModel && !expandedResource?.modelSelection;
        const sameModel = !modelIntent.keepSessionModel && queuedProviderId === currentProviderId && queuedModelId === currentModelId;
        try {
            await addToQueue(queueTarget, {
                content: messageToQueue,
                text: textToQueue,
                attachments: attachmentsToQueue.length > 0 ? attachmentsToQueue : undefined,
                context: context.length > 0 ? context : undefined,
                sendConfig: keepSessionModel ? { providerID: null, modelID: null } : queuedProviderId && queuedModelId ? {
                    providerID: queuedProviderId,
                    modelID: queuedModelId,
                    variant: sameModel ? currentVariant ?? undefined : undefined,
                    reasoningEffort: sameModel ? reasoningEffortForModel(queuedProviderId, queuedModelId, {
                        session: capturedEffort,
                        native: queueSessionId ? persistedThinkingLevel : undefined,
                        draft: configuredReasoningEffort,
                    }) : undefined,
                } : undefined,
            });
            if (sameModel) modelIntent.settle?.();
        } catch (error) {
            console.warn('[queue] failed to queue message:', error);
            if (isQueueRuntime()) toast.error(getSubmitErrorMessage(error, t('chat.queuedMessage.toast.queueFailed')));
            restoreDraft(chatDraftIdentity, messageToQueue, queuedMentions);
            if (composerAttachments.length > 0) {
                useInputStore.getState().restoreAttachedFiles(composerAttachments, chatDraftIdentity);
            }
            restoreQueueContext();
            // Anything attached while the queue write was out stays, after these.
            updateLinkedReferencesFor(chatDraftIdentity, (current) => withComposerReferences(linked, current));
            return;
        }
        if (isQueueRuntime()) recordLinkedReferences(queueSessionId, queueTarget.directory, linked);
    }, [largeTextPasteOffer, waitForPendingAttachments, attachmentsToSend, handleQueueMessageRef, getCurrentInputSnapshot, getSubmitErrorMessage, currentSessionId, currentDirectory, messageQueueTarget, inputMode, hasDrafts, loadCommands, attachedFiles, sanitizeAttachmentsForSend, prepareDocumentMentions, extractInlineFileMentions, runtimeFiles, consumePendingSyntheticParts, mailboxTarget, inlineDraftTarget, consumeDrafts, linkedReferences, scrollToLatest, chatDraftIdentity, isMobile, isMobileCommentOpen, addToQueue, currentProviderId, currentModelId, currentVariant, configuredReasoningEffort, persistedThinkingLevel, reasoningEffortForModel, t, readSessionMentionsBeforeSend, sessionMentionsIn, currentAgentName, handleSubmitRef, setLinkedReferencesFor, restoreDraft, updateLinkedReferencesFor, setMessage, composerRef, confirmedMentionsRef]);

    const restoreQueuedContext = React.useCallback((context: readonly QueuedContextPart[]) => {
        const synthetic: SyntheticContextPart[] = [];
        const restored: Exclude<ComposerReference, { kind: 'shared-page' }>[] = [];
        const sharedPages: ComposerReference[] = [];
        const mentions: SessionReference[] = [];
        for (const part of context) {
            if (part.kind === 'synthetic') {
                synthetic.push({ text: part.text, synthetic: true });
                continue;
            }
            if (part.kind !== 'context') continue;
            const payload = part.metadata[CONTEXT_METADATA_KEY];
            if (payload.kind === 'shared-page') {
                sharedPages.push({
                    kind: 'shared-page',
                    shareKey: payload.receivedId ?? payload.host,
                    receivedId: payload.receivedId,
                    host: payload.host,
                    title: payload.title || null,
                    opened: payload.opened,
                    contextText: part.text,
                });
            } else if (payload.kind === 'repository-issue') {
                restored.push({
                    kind: 'repository-issue',
                    ...(payload.provider ? { provider: payload.provider } : {}),
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.text,
                });
            } else if (payload.kind === 'repository-discussion') {
                restored.push({
                    kind: 'repository-discussion',
                    provider: payload.provider,
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.text,
                });
            } else if (payload.kind === 'change-request') {
                const reference: Extract<ComposerReference, { kind: 'change-request' }> = {
                    kind: 'change-request',
                    provider: payload.provider ?? 'github',
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    head: '',
                    base: '',
                    includeDiff: false,
                    contextText: part.text,
                };
                if (payload.sourceLinks) reference.sourceLinks = payload.sourceLinks;
                restored.push(reference);
            } else if (payload.kind === 'session') {
                mentions.push({ kind: 'session', sessionId: payload.sessionId, title: payload.title, contextText: part.text });
            } else if (payload.kind === 'session-message') {
                mentions.push({
                    kind: 'session-message',
                    sessionId: payload.sessionId,
                    messageId: payload.messageId,
                    sessionTitle: payload.sessionTitle,
                    excerpt: payload.excerpt,
                    contextText: part.text,
                });
            } else {
                const draft = draftFromContextPayload(payload);
                if (draft && inlineDraftTarget) {
                    const comments = useInlineCommentDraftStore.getState();
                    if (chatDraftIdentity && chatDraftIdentity.runtimeKey !== getRuntimeKey()) {
                        comments.restoreDrafts(inlineDraftTarget, [{
                            ...draft, sessionKey: inlineDraftTarget.sessionKey, id: createInlineCommentDraftId(), createdAt: Date.now(),
                        }], chatDraftIdentity.runtimeKey);
                    } else {
                        comments.addDraft(inlineDraftTarget, draft, { written: true });
                    }
                }
            }
        }
        const chips: ComposerReference[] = [...restored, ...sharedPages];
        if (chips.length > 0) {
            updateLinkedReferencesFor(chatDraftIdentity, (current) => withComposerReferences(current, chips));
        }
        if (chatDraftIdentity?.runtimeKey === getRuntimeKey()) rememberSessionMentions(mentions);
        if (synthetic.length > 0) {
            const mailbox = chatDraftIdentity ? composerRecoveryMailbox(chatDraftIdentity) : mailboxTarget;
            const input = useInputStore.getState();
            input.setPendingSyntheticParts([...(input.getPendingSyntheticParts(mailbox) ?? []), ...synthetic], mailbox);
        }
        return chips;
    }, [chatDraftIdentity, inlineDraftTarget, mailboxTarget, rememberSessionMentions, updateLinkedReferencesFor]);

    const restoreQueuedDraftToComposer = React.useCallback(async (queued: QueuedMessage, isCurrentRuntime: () => boolean) => {
        const ownsComposer = () => {
            const current = currentChatDraftIdentityRef.current;
            return isCurrentRuntime() && current && chatDraftIdentity
                && getChatDraftIdentityKey(current) === getChatDraftIdentityKey(chatDraftIdentity);
        };
        const references = restoreQueuedContext(queued.context ?? []);
        const draft = ownsComposer() ? getCurrentInputSnapshot().message : '';
        const restoredTextFor = (files: AttachedFile[]) => {
            const text = withMissingReferenceLinks(withMissingCitations(queued.content, files), references);
            return draft.trim() && text ? `${draft.trimEnd()}\n\n${text}` : text || draft;
        };
        let attachments = queued.attachments ?? [];
        const merged = restoredTextFor(attachments);
        if (ownsComposer()) {
            setMessage(merged);
            persistDraftImmediately(chatDraftIdentity, merged);
        } else if (merged) {
            restoreDraft(chatDraftIdentity, merged, new Set());
        }
        if (attachments.length > 0 && messageQueueTarget && isCurrentRuntime()) {
            try {
                const workspace = await canonicalClient.resolveWorkspace(messageQueueTarget.directory);
                attachments = await Promise.all(attachments.map(async (file) => {
                    const reference = /^attachment:\/\/([^/?#]+)$/.exec(file.serverPath ?? '')?.[1];
                    if (!reference || !isCurrentRuntime()) return file;
                    try {
                        const blob = await canonicalClient.readAttachment(workspace.workspaceId, reference);
                        const restored = new File([blob], file.filename, { type: file.mimeType });
                        const dataUrl = `data:${file.mimeType};base64,${await base64OfBlob(restored)}`;
                        return { ...file, file: restored, dataUrl };
                    } catch (error) {
                        console.warn(`[queue] attachment ${file.filename} could not be re-read; restoring without it:`, error);
                        return null;
                    }
                })).then((entries) => entries.filter((entry): entry is AttachedFile => entry !== null));
            } catch (error) {
                console.warn('[queue] workspace resolution failed while restoring attachments:', error);
            }
        }
        if (attachments.length > 0) {
            useInputStore.getState().restoreAttachedFiles(attachments, chatDraftIdentity);
        }
        if (!ownsComposer()) {
            if (queued.goal && chatDraftIdentity) heldGoals.set(getChatDraftIdentityKey(chatDraftIdentity), queued.goal);
            return;
        }
        const current = composerText.get();
        const missingFiles = attachments.length < (queued.attachments?.length ?? 0);
        const settled = current === merged && missingFiles ? restoredTextFor(attachments) : current;
        if (settled !== current) setMessage(settled);
        if (settled !== merged) persistDraftImmediately(chatDraftIdentity, settled);
        if (queued.goal) armQueuedGoal(queued.goal);
        if (isMobile && !mobileShell.expanded) mobileShell.expand();
        setTimeout(() => {
            if (ownsComposer()) composerRef.current?.focus();
        }, 0);
    }, [chatDraftIdentity, composerRef, composerText, currentChatDraftIdentityRef, getCurrentInputSnapshot, isMobile, messageQueueTarget, mobileShell, persistDraftImmediately, restoreDraft, restoreQueuedContext, setMessage]);

    const handleQueuedMessageEditById = React.useCallback((messageId: string) => {
        if (!messageQueueTarget) return;
        const isCurrentRuntime = captureRuntimeInstance();
        void popQueuedToInput(messageQueueTarget, messageId).then((result) => {
            if (result.status === 'taken' || result.status === 'taken-partial') {
                if (result.status === 'taken-partial') toast.info(t('chat.queuedMessage.originalUnavailable'));
                void restoreQueuedDraftToComposer(result.message, isCurrentRuntime);
                return;
            }
            toast.info(t(result.status === 'refused' ? 'chat.queuedMessage.toast.takeRefused' : 'chat.queuedMessage.toast.takeMissing'));
        }).catch((error) => {
            console.warn('[queue] failed to take queued message for editing:', error);
            toast.error(problemMessage(error, t('chat.queuedMessage.toast.takeFailed')));
        });
    }, [messageQueueTarget, popQueuedToInput, restoreQueuedDraftToComposer, t]);

    const handleQueuedMessageSend = React.useCallback((messageId: string) => {
        if (!messageQueueTarget) return;
        const target = messageQueueTarget;
        const isCurrentRuntime = captureRuntimeInstance();
        const runtimeRevision = getRuntimeSwitchRevision();
        void (async () => {
            let result;
            try {
                result = await takeQueuedItem(target, messageId);
            } catch (error) {
                console.warn('[queue] failed to take queued message for send-now:', error);
                toast.error(problemMessage(error, t('chat.queuedMessage.toast.takeFailed')));
                return;
            }
            if (result.status === 'refused' || result.status === 'missing') {
                toast.info(t(result.status === 'refused' ? 'chat.queuedMessage.toast.takeRefused' : 'chat.queuedMessage.toast.takeMissing'));
                return;
            }
            const { message } = result;
            const sendConfig = message.sendConfig;
            const inherited = sendConfig?.providerID === null && sendConfig.modelID === null;
            if (!isCurrentRuntime() || !sendConfig || (!inherited && (!sendConfig.providerID || !sendConfig.modelID))) {
                if (isCurrentRuntime()) toast.error(t('chat.queuedMessage.toast.sendNowFailed'));
                void restoreQueuedDraftToComposer(message, isCurrentRuntime);
                return;
            }
            if (message.goal) armQueuedGoal(message.goal);
            const additionalParts: SyntheticContextPart[] = (message.context ?? []).flatMap((entry): SyntheticContextPart[] => {
                if (entry.kind !== 'context') return [{ text: entry.text, synthetic: true }];
                const parts: SyntheticContextPart[] = [];
                if (entry.instructions) parts.push({ text: entry.instructions, synthetic: true });
                parts.push({ text: entry.text, synthetic: true, metadata: entry.metadata });
                return parts;
            });
            const delivery = sessionPhase !== 'idle' ? 'steer' as const : undefined;
            try {
                await submitSessionMessage(
                    message.text,
                    sendConfig.providerID ?? currentProviderId,
                    sendConfig.modelID ?? currentModelId,
                    sendConfig.agent ?? null,
                    message.attachments,
                    message.agentMention,
                    additionalParts.length > 0 ? additionalParts : undefined,
                    sendConfig.variant,
                    'normal',
                    {
                        target, runtimeRevision,
                        sessionId: target.sessionId,
                        directory: target.directory,
                        reasoningEffort: sendConfig.reasoningEffort,
                        replayQueuedSelection: true,
                        keepSessionModel: inherited,
                        delivery,
                        fileResourcesExpanded: true,
                    },
                );
            } catch (error) {
                if (error instanceof AmbiguousSendAdoptedError) {
                    const outcome = error.correlationId
                        ? await sendReconciliationOutcome(error.sessionId ?? target.sessionId, error.correlationId)
                        : null;
                    if (outcome?.outcome !== 'rejected') return;
                    const detail = outcome.receipt?.outcome === 'rejected' ? outcome.receipt.detail.trim() : '';
                    toast.error(detail || t('chat.queuedMessage.toast.sendNowFailed'));
                } else if (isCurrentRuntime()) {
                    toast.error(problemMessage(error, t('chat.queuedMessage.toast.sendNowFailed')));
                }
                void restoreQueuedDraftToComposer(message, isCurrentRuntime);
            }
        })();
    }, [messageQueueTarget, takeQueuedItem, restoreQueuedDraftToComposer, sessionPhase, currentProviderId, currentModelId, t]);

    return {
        handleQueueMessage, handleQueuedMessageEditById, handleQueuedMessageSend,
    };
}
