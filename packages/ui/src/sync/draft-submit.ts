import type { FileResourceExpandResult, Message as CanonicalMessage } from '@ohpichamber/agent-contract';
import type { AttachedFile } from '@/stores/types/sessionTypes';
import type { ContextPartMetadata } from '@/lib/messages/contextParts';
import type { InputHistorySubmission } from '@/stores/useInputHistoryStore';
import { canonicalClient } from '@/api/canonicalClient';
import { expandNativeFileResource } from '@/api/fileResourceExpansion';
import { normalizePath } from '@/lib/pathNormalization';
import { getRuntimeKey, getRuntimeSwitchRevision } from '@/lib/runtime-switch';
import { markPendingUserSendAnimation } from '@/lib/userSendAnimation';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionGoalArmStore } from '@/stores/useSessionGoalArmStore';
import { createInputHistoryIdentity, useInputHistoryStore } from '@/stores/useInputHistoryStore';
import { useSelectionStore, ROOT_SELECTION_AGENT } from './selection-store';
import { getViewportSessionMemory, useViewportStore, viewportSessionKey } from './viewport-store';
import { useSessionUIStore } from './session-ui-store';
import { materializeOpenDraftSession } from './draft-materialize';
import type { NewSessionDraftState, DraftSessionMode } from './draft-session-state';
import { routeMessage, admitPromptAttachments, assertSendRuntime } from './session-send-path';
import { AmbiguousSendAdoptedError, optimisticAdd, optimisticRemove } from './session-send-actions';

export type SendMessageOptions = {
    onSessionCreated?: (target: { sessionId: string; directory: string | null }) => void;
    target?: { runtimeKey: string; sessionId: string; directory: string };
    runtimeRevision?: number;
    sessionId?: string;
    directory?: string;
    historySubmissions?: InputHistorySubmission[];
    draftSnapshot?: NewSessionDraftState;
    draftSelectionSessionId?: string | null;
    delivery?: 'run' | 'steer' | 'follow-up';
    commandId?: string;
    reasoningEffort?: string;
    skills?: { names: readonly string[] };
    fileResourcesExpanded?: boolean;
    replayQueuedSelection?: boolean;
    keepSessionModel?: boolean;
    settleModelPick?: () => void;
};

type DraftSubmitCapture = {
    runtimeKey: string;
    runtimeRevision: number;
    draft: NewSessionDraftState;
    keepSessionModel: boolean;
    targetSessionId: string | null;
    targetDirectory: string | null;
    draftSubmission?: { temporarySessionId: string; ownsSelection: boolean };
    content: string;
    providerID: string;
    modelID: string;
    effectiveAgent?: string;
    variant?: string;
    variantToRecord: string | null | undefined;
    reasoningEffort?: string;
    delivery?: 'run' | 'steer' | 'follow-up';
    commandId?: string;
    skills?: { names: readonly string[] };
    historySubmissions?: InputHistorySubmission[];
    submittedAttachments?: AttachedFile[];
    submittedParts?: Array<{ text: string; attachments?: AttachedFile[]; synthetic?: boolean; metadata?: ContextPartMetadata; systemContext?: 'session-knowledge' }>;
    goalArm: { armed: boolean; objectiveOverride: string | null; tokenBudgetOverride: number | null; composerGoal: boolean };
    tokenBudget: number | null;
    inputMode?: 'normal' | 'shell';
    agentMentionName?: string;
    draftEffectiveDirectory: string | null;
    options?: SendMessageOptions;
    createdSessionId?: string;
};

export type AdditionalPartInput = Array<{ text: string; attachments?: AttachedFile[]; synthetic?: boolean; metadata?: ContextPartMetadata; systemContext?: 'session-knowledge' }> | undefined;

const cloneDraftSnapshot = (draft: NewSessionDraftState): NewSessionDraftState => ({
    ...draft,
    syntheticParts: draft.syntheticParts?.map((part) => ({ ...part, attachments: part.attachments ? [...part.attachments] : undefined })),
    projectContextPins: draft.projectContextPins
        ? { notes: [...draft.projectContextPins.notes], plans: [...draft.projectContextPins.plans] }
        : undefined,
    goalObjective: draft.goalObjective ? { ...draft.goalObjective } : undefined,
});

const resolveVariantToRecord = (
    agentName: string | undefined,
    providerID: string,
    modelID: string,
    sentVariant: string | undefined,
): string | null | undefined => {
    const config = useConfigStore.getState();
    const describesThisSend = config.currentProviderId === providerID
        && config.currentModelId === modelID
        && config.currentAgentName === agentName;
    return describesThisSend ? config.currentVariantSelection.override : sentVariant;
};

const captureSubmitInput = (
    content: string,
    providerID: string,
    modelID: string,
    agent: string | null | undefined,
    attachments: AttachedFile[] | undefined,
    agentMentionName: string | undefined,
    additionalParts: AdditionalPartInput,
    variant: string | undefined,
    inputMode: 'normal' | 'shell' | undefined,
    options: SendMessageOptions | undefined,
): DraftSubmitCapture => {
    const runtimeKey = options?.target?.runtimeKey ?? getRuntimeKey();
    const runtimeRevision = options?.runtimeRevision ?? getRuntimeSwitchRevision();
    assertSendRuntime(runtimeKey, runtimeRevision);
    const capturedTarget = options?.target ? { ...options.target } : undefined;
    const current = useSessionUIStore.getState();
    const draft = cloneDraftSnapshot(options?.draftSnapshot ?? current.newSessionDraft);
    const createsDraftSession = !capturedTarget && !options?.sessionId && draft.open;
    const targetSessionId = createsDraftSession && options?.draftSelectionSessionId !== undefined
        ? options.draftSelectionSessionId
        : capturedTarget?.sessionId ?? options?.sessionId ?? current.currentSessionId;
    const targetDirectory = targetSessionId
        ? normalizePath(capturedTarget?.directory ?? options?.directory ?? current.getDirectoryForSession(targetSessionId))
        : null;
    const keepSessionModel = !createsDraftSession && options?.keepSessionModel === true;
    const trimmedAgent = agent === null || keepSessionModel ? null : agent?.trim() || undefined;
    const effectiveAgent = trimmedAgent === null
        ? undefined
        : (trimmedAgent
            ?? (targetSessionId && !createsDraftSession ? useSelectionStore.getState().getSessionAgentSelection(targetSessionId) : undefined)
            ?? useConfigStore.getState().currentAgentName)?.trim() || undefined;
    const variantToRecord = resolveVariantToRecord(effectiveAgent, providerID, modelID, variant);
    const uiState = useUIStore.getState();
    const defaultTokenBudget = uiState.sessionGoalDefaultBudgetEnabled ? uiState.sessionGoalDefaultBudget : null;
    const goalArm = inputMode !== 'shell' && content.trim().length > 0
        ? useSessionGoalArmStore.getState().consume()
        : { armed: false, objectiveOverride: null, tokenBudgetOverride: null, composerGoal: false };
    const tokenBudget = goalArm.armed && goalArm.tokenBudgetOverride !== null ? goalArm.tokenBudgetOverride : defaultTokenBudget;
    return {
        runtimeKey,
        runtimeRevision,
        draft,
        keepSessionModel,
        targetSessionId,
        targetDirectory,
        draftSubmission: createsDraftSession ? {
            temporarySessionId: `draft_${draft.draftId}`,
            ownsSelection: current.newSessionDraft.open && current.newSessionDraft.draftId === draft.draftId
                && current.currentSessionId === targetSessionId,
        } : undefined,
        content,
        providerID,
        modelID,
        effectiveAgent,
        variant,
        variantToRecord,
        reasoningEffort: options?.reasoningEffort,
        delivery: options?.delivery,
        commandId: options?.commandId,
        skills: options?.skills ? { ...options.skills, names: [...options.skills.names] } : undefined,
        historySubmissions: options?.historySubmissions ? [...options.historySubmissions] : undefined,
        submittedAttachments: attachments ? [...attachments] : undefined,
        submittedParts: additionalParts?.map((part) => ({ ...part, attachments: part.attachments ? [...part.attachments] : undefined })),
        goalArm,
        tokenBudget,
        inputMode,
        agentMentionName,
        draftEffectiveDirectory: targetDirectory ?? draft.bootstrapPendingDirectory ?? draft.directoryOverride ?? null,
        options,
    };
};

type PreparedEcho = {
    temporaryDraftSessionId: string;
    temporaryCorrelationId: string;
};

const prepareDraftEcho = (capture: DraftSubmitCapture, temporaryDraftSessionId: string): PreparedEcho => {
    const temporaryCorrelationId = `msg_${globalThis.crypto.randomUUID()}`;
    const msgParts: CanonicalMessage['parts'] = [{ type: 'text', partId: `part_${globalThis.crypto.randomUUID()}`, content: capture.content }];
    for (const attachment of capture.submittedAttachments ?? []) {
        msgParts.push({
            type: 'attachment',
            partId: `part_${globalThis.crypto.randomUUID()}`,
            attachmentId: attachment.id,
            name: attachment.filename,
            mediaType: attachment.mimeType,
            size: attachment.size,
            uri: attachment.dataUrl,
        });
    }
    const echoMessage: CanonicalMessage = {
        messageId: temporaryCorrelationId,
        sessionId: temporaryDraftSessionId,
        turnId: `turn_${globalThis.crypto.randomUUID()}`,
        role: 'user',
        createdAt: Date.now(),
        parts: msgParts,
    };
    optimisticAdd({
        sessionId: temporaryDraftSessionId,
        directory: capture.draftEffectiveDirectory,
        message: echoMessage,
    });
    useSessionUIStore.setState({
        currentSessionId: temporaryDraftSessionId,
        currentSessionDirectory: capture.draftEffectiveDirectory,
        newSessionDraft: { ...capture.draft, open: false },
    });
    return { temporaryDraftSessionId, temporaryCorrelationId };
};

const removeDraftEcho = (capture: DraftSubmitCapture, echo: PreparedEcho): void => {
    optimisticRemove({
        sessionId: echo.temporaryDraftSessionId,
        directory: capture.draftEffectiveDirectory,
        messageId: echo.temporaryCorrelationId,
    });
};

type CreatedSession = {
    sessionId: string;
    directory: string | null;
    syntheticParts?: NewSessionDraftState['syntheticParts'];
};

const createDraftSessionStep = async (capture: DraftSubmitCapture, temporarySessionId: string): Promise<CreatedSession> => {
    const created = await materializeOpenDraftSession({
        providerId: capture.providerID,
        modelId: capture.modelID,
        agent: capture.effectiveAgent,
        variant: capture.variant,
        reasoningEffort: capture.reasoningEffort,
    }, capture.draft, capture.runtimeKey, capture.runtimeRevision, temporarySessionId);
    assertSendRuntime(capture.runtimeKey, capture.runtimeRevision);
    if (!created) throw new Error('Failed to create session');
    return { sessionId: created.sessionId, directory: created.directory, syntheticParts: created.syntheticParts };
};

const applyDraftModeOrGoal = async (capture: DraftSubmitCapture, sessionId: string): Promise<'applied' | 'mode-applied' | 'none'> => {
    if (!capture.draftSubmission || !capture.draft.mode) return 'none';
    const mode: DraftSessionMode = capture.draft.mode;
    if (mode === 'goal') {
        const objective = capture.draft.goalObjective?.objective.trim();
        if (!objective) throw new Error('A goal objective is required');
        assertSendRuntime(capture.runtimeKey);
        await canonicalClient.goal(sessionId, { op: 'create', objective, tokenBudget: capture.draft.goalObjective?.tokenBudget ?? null });
        assertSendRuntime(capture.runtimeKey);
        return 'applied';
    }
    assertSendRuntime(capture.runtimeKey);
    await canonicalClient.setMode(sessionId, mode);
    assertSendRuntime(capture.runtimeKey);
    return 'mode-applied';
};

const applyComposerGoalArm = async (capture: DraftSubmitCapture, sessionId: string, directory: string | null): Promise<{ applied: boolean; fileResourceExpansion: FileResourceExpandResult | null | undefined }> => {
    let fileResourceExpansion: FileResourceExpandResult | null | undefined;
    if (capture.goalArm.armed && capture.goalArm.composerGoal) {
        const objective = capture.goalArm.objectiveOverride?.trim() || capture.content.trim();
        assertSendRuntime(capture.runtimeKey);
        await canonicalClient.goal(sessionId, { op: 'create', objective, tokenBudget: capture.tokenBudget });
        assertSendRuntime(capture.runtimeKey);
        return { applied: true, fileResourceExpansion };
    }
    if (capture.goalArm.armed) {
        if (!capture.goalArm.objectiveOverride?.trim() && !capture.options?.fileResourcesExpanded && capture.inputMode !== 'shell') {
            fileResourceExpansion = await expandNativeFileResource(capture.content, directory);
        }
        const objective = capture.goalArm.objectiveOverride?.trim() || fileResourceExpansion?.content || capture.content;
        assertSendRuntime(capture.runtimeKey, capture.runtimeRevision);
        await canonicalClient.goal(sessionId, { op: 'create', objective, tokenBudget: capture.tokenBudget });
        assertSendRuntime(capture.runtimeKey, capture.runtimeRevision);
        return { applied: true, fileResourceExpansion };
    }
    return { applied: false, fileResourceExpansion };
};

const admitAttachmentsStep = async (capture: DraftSubmitCapture, sessionId: string, directory: string | null) => {
    const files = capture.inputMode === 'shell'
        ? undefined
        : await admitPromptAttachments(capture.submittedAttachments, sessionId, capture.runtimeKey, capture.runtimeRevision, directory);
    assertSendRuntime(capture.runtimeKey, capture.runtimeRevision);
    const additionalContext: NonNullable<Parameters<typeof routeMessage>[0]['additionalParts']> = [];
    if (capture.inputMode !== 'shell') {
        for (const part of capture.submittedParts ?? []) {
            const partFiles = await admitPromptAttachments(part.attachments, sessionId, capture.runtimeKey, capture.runtimeRevision, directory);
            assertSendRuntime(capture.runtimeKey, capture.runtimeRevision);
            additionalContext.push({
                text: part.text,
                synthetic: part.synthetic,
                metadata: part.metadata,
                systemContext: part.systemContext,
                files: partFiles,
            });
        }
    }
    return { files, additionalContext };
};

const recordSelectionAndViewport = (capture: DraftSubmitCapture, sessionId: string): void => {
    const { providerID, modelID } = capture;
    if (!capture.keepSessionModel && !capture.options?.replayQueuedSelection && !capture.options?.settleModelPick) {
        const selections = useSelectionStore.getState();
        selections.saveSessionModelSelection(sessionId, providerID, modelID);
        if (capture.effectiveAgent) {
            selections.saveSessionAgentSelection(sessionId, capture.effectiveAgent);
            selections.saveAgentModelVariantForSession(sessionId, capture.effectiveAgent, providerID, modelID, capture.variantToRecord);
        }
        if (capture.reasoningEffort !== undefined) {
            selections.saveAgentModelReasoningEffortForSession(sessionId, capture.effectiveAgent ?? ROOT_SELECTION_AGENT, providerID, modelID, capture.reasoningEffort);
        }
    }
    const viewportState = useViewportStore.getState();
    const memState = getViewportSessionMemory(sessionId);
    if (!memState?.lastUserMessageAt) {
        const newMemState = new Map(viewportState.sessionMemoryState);
        newMemState.set(viewportSessionKey(sessionId), {
            viewportAnchor: 0,
            isStreaming: false,
            lastAccessedAt: Date.now(),
            backgroundMessageCount: 0,
            ...memState,
            lastUserMessageAt: Date.now(),
        });
        useViewportStore.setState({ sessionMemoryState: newMemState });
    }
    markPendingUserSendAnimation(sessionId);
};

const dispatchStep = async (
    capture: DraftSubmitCapture,
    sessionId: string,
    directory: string | null,
    files: Awaited<ReturnType<typeof admitAttachmentsStep>>['files'],
    additionalContext: Awaited<ReturnType<typeof admitAttachmentsStep>>['additionalContext'],
    fileResourceExpansion: FileResourceExpandResult | null | undefined,
): Promise<void> => {
    const historyIdentity = createInputHistoryIdentity(capture.runtimeKey, directory ?? '', sessionId);
    const historySubmissions = capture.historySubmissions;
    const appendSubmissions = historyIdentity && historySubmissions?.length
        ? () => {
            assertSendRuntime(capture.runtimeKey, capture.runtimeRevision);
            useInputHistoryStore.getState().appendSubmissions(historyIdentity, historySubmissions);
        }
        : undefined;
    await routeMessage({
        runtimeKey: capture.runtimeKey,
        runtimeRevision: capture.runtimeRevision,
        sessionId,
        directory,
        content: capture.content,
        providerID: capture.keepSessionModel ? null : capture.providerID,
        modelID: capture.keepSessionModel ? null : capture.modelID,
        agent: capture.effectiveAgent,
        agentMentionName: capture.agentMentionName,
        variant: capture.variant,
        reasoningEffort: capture.reasoningEffort,
        inputMode: capture.inputMode,
        files,
        appendSubmissions,
        delivery: capture.delivery,
        commandId: capture.commandId,
        skills: capture.skills,
        fileResourcesExpanded: capture.options?.fileResourcesExpanded,
        settleModelPick: capture.options?.settleModelPick,
        fileResourceExpansion,
        additionalParts: additionalContext,
    });
    assertSendRuntime(capture.runtimeKey, capture.runtimeRevision);
};

const rollbackSubmissionState = (capture: DraftSubmitCapture, echo: PreparedEcho | undefined): void => {
    if (echo) removeDraftEcho(capture, echo);
    if (getRuntimeKey() !== capture.runtimeKey || getRuntimeSwitchRevision() !== capture.runtimeRevision) return;
    const current = useSessionUIStore.getState();
    const selectionOwnedBySubmission = echo
        ? current.currentSessionId === echo.temporaryDraftSessionId || current.currentSessionId === (capture.targetSessionId ?? null)
        : current.currentSessionId === (capture.targetSessionId ?? null);
    const sessionOwnedBySubmission = capture.createdSessionId !== undefined && current.currentSessionId === capture.createdSessionId;
    if (current.newSessionDraft.draftId !== capture.draft.draftId) return;
    if (!selectionOwnedBySubmission && !sessionOwnedBySubmission) return;
    if (capture.targetSessionId) {
        useSessionUIStore.setState({ newSessionDraft: capture.draft, currentSessionId: capture.targetSessionId });
    } else {
        useSessionUIStore.setState({ newSessionDraft: capture.draft, currentSessionId: null, currentSessionDirectory: null });
    }
};

const restoreGoalArm = (capture: DraftSubmitCapture, goalApplied: boolean): void => {
    if (!capture.goalArm.armed || goalApplied) return;
    if (getRuntimeKey() !== capture.runtimeKey || getRuntimeSwitchRevision() !== capture.runtimeRevision) return;
    useSessionGoalArmStore.getState().setArmed(true, capture.goalArm.objectiveOverride, capture.goalArm.composerGoal, capture.goalArm.tokenBudgetOverride);
};

export type SubmitSessionMessage = (
    content: string,
    providerID: string,
    modelID: string,
    agent?: string | null,
    attachments?: AttachedFile[],
    agentMentionName?: string,
    additionalParts?: AdditionalPartInput,
    variant?: string,
    inputMode?: 'normal' | 'shell',
    options?: SendMessageOptions,
) => Promise<void>;


export async function submitSessionMessage(
    content: string,
    providerID: string,
    modelID: string,
    agent?: string | null,
    attachments?: AttachedFile[],
    agentMentionName?: string,
    additionalParts?: AdditionalPartInput,
    variant?: string,
    inputMode?: 'normal' | 'shell',
    options?: SendMessageOptions,
): Promise<void> {
    const capture = captureSubmitInput(content, providerID, modelID, agent, attachments, agentMentionName, additionalParts, variant, inputMode, options);
    let goalApplied = false;
    let echo: PreparedEcho | undefined;
    return (async () => {
        assertSendRuntime(capture.runtimeKey, capture.runtimeRevision);
        let sessionId = capture.targetSessionId;
        let directory = capture.targetDirectory;
        let parts = capture.submittedParts;

        if (capture.draftSubmission) {
            const { temporarySessionId, ownsSelection } = capture.draftSubmission;
            if (ownsSelection) echo = prepareDraftEcho(capture, temporarySessionId);
            const created = await createDraftSessionStep(capture, temporarySessionId);
            sessionId = created.sessionId;
            directory = created.directory;
            capture.createdSessionId = created.sessionId;
            capture.options?.onSessionCreated?.({ sessionId, directory });
            if (created.syntheticParts?.length) {
                parts = [...(parts ?? []), ...created.syntheticParts];
                capture.submittedParts = parts;
            }
            if (echo) removeDraftEcho(capture, echo);
            echo = undefined;
        }
        if (!sessionId) throw new Error('No session selected for this message');

        recordSelectionAndViewport(capture, sessionId);

        const draftModeOutcome = await applyDraftModeOrGoal(capture, sessionId);
        if (draftModeOutcome === 'applied') {
            goalApplied = true;
            return;
        }

        const composerGoal = await applyComposerGoalArm(capture, sessionId, directory);
        if (composerGoal.applied) {
            goalApplied = true;
            if (capture.goalArm.composerGoal) return;
        }

        const { files, additionalContext } = await admitAttachmentsStep(capture, sessionId, directory);
        await dispatchStep(capture, sessionId, directory, files, additionalContext, composerGoal.fileResourceExpansion);
    })().catch((error) => {
        if (capture.draftSubmission?.ownsSelection && !(error instanceof AmbiguousSendAdoptedError)) {
            rollbackSubmissionState(capture, echo);
        }
        restoreGoalArm(capture, goalApplied);
        throw error;
    });
}
