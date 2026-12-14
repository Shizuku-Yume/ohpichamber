import {
    QueueAppendRequestSchema, type QueueAppendRequest,
    QueueStateSchema,
    QueueReorderRequestSchema, type QueueReorderRequest,
    QueueDeleteRequestSchema, type QueueDeleteRequest,
    QueueTakeResultSchema, type QueueOriginalDraft, type PromptContext,
} from '@ohpichamber/agent-contract';
import { HostRequestError } from '@/lib/hostProblem';
import { contextPartMetadataSchema } from '@/lib/messages/contextParts';
import { getQueuedMessagePreview } from '@/lib/messages/queuedMessagePreview';
import { createInputHistoryIdentity, createInputHistorySubmission, useInputHistoryStore } from './useInputHistoryStore';
import { admitAttachmentsForQueue, draftAttachmentsForQueue, partialMessageFromTake, queuedMessageFromDraft } from './messageQueueDrafts';
import { getMessageQueueKey, withoutKey } from './messageQueueProjection';
import { jsonInit, requestJson, sessionPath, toOwner } from './messageQueueTransport';
import type { MessageQueueTarget } from './messageQueueHydration';
import type { MessageQueueState, MessageQueueStore, QueueAccess, QueuedMessage, TakeQueuedItemResult } from './messageQueueTypes';

const MAX_QUEUE_TARGETS = 50;
const MAX_MESSAGES_PER_QUEUE = 20;

const removeMessageLocally = (
    state: Pick<MessageQueueState, 'queuedMessages'>,
    key: string,
    messageId: string,
): Pick<MessageQueueState, 'queuedMessages'> => {
    const newQueue = (state.queuedMessages[key] ?? []).filter((m) => m.id !== messageId);
    if (newQueue.length === 0) return { queuedMessages: withoutKey(state.queuedMessages, key) };
    return { queuedMessages: { ...state.queuedMessages, [key]: newQueue } };
};

type MutationAccess = QueueAccess & {
    applyServerSession: MessageQueueStore['applyServerSession'];
    refreshSession: (target: MessageQueueTarget) => Promise<void>;
};

type QueueMutations = Pick<MessageQueueStore, 'addToQueue' | 'removeFromQueue' | 'reorderQueue' | 'popToInput' | 'takeQueuedItem'>;

export const createQueueMutations = ({ set, get, appliedRevisions, applyServerSession, refreshSession }: MutationAccess): QueueMutations => {
    const serverMutation = async (
        target: MessageQueueTarget,
        path: string,
        init: RequestInit,
    ) => {
        try {
            const result = await requestJson(QueueStateSchema, path, toOwner(target, init));
            applyServerSession(result, result.revision, target.runtimeKey);
        } catch (error) {
            console.warn('[queue] server update failed:', error);
            await refreshSession(target);
        }
    };

    return {
        addToQueue: async (target, message) => {
            if (!message.sendConfig?.providerID || !message.sendConfig?.modelID) {
                throw new Error('A queued message needs a provider and model to be delivered later.');
            }
            const key = getMessageQueueKey(target);
            const id = `queued-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
            const queuedMessage: QueuedMessage = {
                id,
                content: message.content,
                text: message.text ?? message.content,
                createdAt: Date.now(),
                sendConfig: message.sendConfig,
                originalAvailable: true,
            };
            if (message.agentMention) queuedMessage.agentMention = message.agentMention;
            if (message.attachments && message.attachments.length > 0) queuedMessage.attachments = message.attachments;
            if (message.context && message.context.length > 0) queuedMessage.context = message.context;
            if (message.goal) queuedMessage.goal = message.goal;

            set((state) => {
                const currentQueue = state.queuedMessages[key] ?? [];
                const queuedMessages = {
                    ...state.queuedMessages,
                    [key]: [...currentQueue, queuedMessage].slice(-MAX_MESSAGES_PER_QUEUE),
                };
                const keys = Object.keys(queuedMessages);
                if (keys.length > MAX_QUEUE_TARGETS) {
                    keys.sort((left, right) => (
                        (queuedMessages[left]?.[0]?.createdAt ?? 0) - (queuedMessages[right]?.[0]?.createdAt ?? 0)
                    ));
                    for (const staleKey of keys.slice(0, keys.length - MAX_QUEUE_TARGETS)) delete queuedMessages[staleKey];
                }
                return { queuedMessages };
            });
            let admission: Awaited<ReturnType<typeof admitAttachmentsForQueue>> = { references: [], prepared: [] };
            try {
                if (message.attachments && message.attachments.length > 0) {
                    admission = await admitAttachmentsForQueue(message.attachments, target);
                }
            } catch (error) {
                set((state) => removeMessageLocally(state, key, id));
                throw error;
            }
            const promptAttachments = admission.references;

            const historyIdentity = createInputHistoryIdentity(target.runtimeKey, target.directory, target.sessionId);
            const historySubmission = createInputHistorySubmission(message.content, message.attachments ?? []);

            const promptContext: PromptContext[] = (message.context ?? []).map((ctx) => {
                if (ctx.kind === 'instruction') return { kind: 'instruction', text: ctx.text };
                if (ctx.kind === 'synthetic') return { kind: 'synthetic', text: ctx.text };
                return {
                    kind: 'context',
                    text: ctx.text,
                    metadata: contextPartMetadataSchema.safeParse(ctx.metadata).success ? ctx.metadata : ctx.metadata,
                    ...(ctx.instructions ? { instructions: ctx.instructions } : {}),
                };
            });

            const contextPreview = getQueuedMessagePreview({ content: '', context: message.context });
            const currentRevision = appliedRevisions.get(key) ?? '0';

            const draft: QueueOriginalDraft = {
                content: message.content,
                text: message.text ?? message.content,
                attachments: draftAttachmentsForQueue(admission.references, admission.prepared),
                context: promptContext,
                options: {
                    providerId: message.sendConfig.providerID,
                    modelId: message.sendConfig.modelID,
                    agentId: message.sendConfig.agent ?? null,
                    variant: message.sendConfig.variant ?? null,
                    reasoningEffort: message.sendConfig.reasoningEffort ?? null,
                },
            };
            if (message.agentMention) draft.agentMention = { agentId: message.agentMention };
            if (message.goal) {
                draft.goal = { tokenBudget: message.goal.tokenBudget };
                if (message.goal.objective !== undefined) draft.goal.objective = message.goal.objective;
            }
            if (contextPreview) draft.contextPreview = contextPreview;

            const appendRequest: QueueAppendRequest = QueueAppendRequestSchema.parse({
                expectedRevision: currentRevision,
                content: message.content,
                ...(contextPreview ? { contextPreview } : {}),
                request: {
                    input: {
                        text: message.text ?? message.content,
                        attachments: promptAttachments,
                        context: promptContext,
                        ...(message.agentMention ? { agentMention: { agentId: message.agentMention } } : {}),
                    },
                    options: {
                        providerId: message.sendConfig.providerID,
                        modelId: message.sendConfig.modelID,
                        agentId: message.sendConfig.agent ?? null,
                        variant: message.sendConfig.variant ?? null,
                        reasoningEffort: message.sendConfig.reasoningEffort ?? null,
                    },
                },
                draft,
            });

            try {
                const queueState = await requestJson(
                    QueueStateSchema,
                    `${sessionPath(target.sessionId)}/items`,
                    toOwner(target, jsonInit('POST', appendRequest)),
                );
                set((state) => removeMessageLocally(state, key, id));
                applyServerSession(queueState, queueState.revision, target.runtimeKey);
                if (historyIdentity) {
                    useInputHistoryStore.getState().appendSubmissions(historyIdentity, [historySubmission]);
                }
            } catch (error) {
                set((state) => removeMessageLocally(state, key, id));
                if (error && typeof error === 'object' && (('status' in error && error.status === 409) || ('problem' in error && typeof error.problem === 'object' && error.problem && 'status' in error.problem && error.problem.status === 409))) {
                    await refreshSession(target);
                }
                throw error;
            }
        },

        removeFromQueue: (target, messageId) => {
            const key = getMessageQueueKey(target);
            set((state) => removeMessageLocally(state, key, messageId));
            const deleteRequest: QueueDeleteRequest = QueueDeleteRequestSchema.parse({
                expectedRevision: appliedRevisions.get(key) ?? '0',
                queueItemId: messageId,
            });
            void serverMutation(target, `${sessionPath(target.sessionId)}/items/${encodeURIComponent(messageId)}`, jsonInit('DELETE', deleteRequest));
        },

        reorderQueue: (target, fromId, toId) => {
            if (fromId === toId) return;
            const key = getMessageQueueKey(target);
            const currentQueue = get().queuedMessages[key];
            if (!currentQueue) return;
            const fromIndex = currentQueue.findIndex((m) => m.id === fromId);
            const toIndex = currentQueue.findIndex((m) => m.id === toId);
            if (fromIndex === -1 || toIndex === -1) return;

            const newQueue = currentQueue.slice();
            const [moved] = newQueue.splice(fromIndex, 1);
            newQueue.splice(toIndex, 0, moved);

            set((state) => ({
                queuedMessages: {
                    ...state.queuedMessages,
                    [key]: newQueue,
                },
            }));
            const itemIds = newQueue.map((message) => message.id);
            const reorderRequest: QueueReorderRequest = QueueReorderRequestSchema.parse({
                expectedRevision: appliedRevisions.get(key) ?? '0',
                queueItemIds: itemIds,
            });
            void serverMutation(target, `${sessionPath(target.sessionId)}/order`, jsonInit('PUT', reorderRequest));
        },

        popToInput: async (target, messageId) => get().takeQueuedItem(target, messageId),

        takeQueuedItem: async (target, messageId) => {
            const key = getMessageQueueKey(target);
            const expectedRevision = appliedRevisions.get(key) ?? '0';
            const path = `${sessionPath(target.sessionId)}/items/${encodeURIComponent(messageId)}/take`;
            let result;
            try {
                result = await requestJson(
                    QueueTakeResultSchema,
                    path,
                    toOwner(target, jsonInit('POST', { expectedRevision, queueItemId: messageId })),
                );
            } catch (error) {
                const status = error instanceof HostRequestError ? error.status : undefined;
                if (status === 409) {
                    await refreshSession(target);
                    return { status: 'refused' } satisfies TakeQueuedItemResult;
                }
                if (status === 404) {
                    await refreshSession(target);
                    return { status: 'missing' } satisfies TakeQueuedItemResult;
                }
                console.warn('[queue] take failed:', error);
                await refreshSession(target);
                throw error;
            }
            const projected = get().queuedMessages[key]?.find((entry) => entry.id === messageId)
                ?? undefined;
            applyServerSession(result.queue, result.queue.revision, target.runtimeKey);
            if (result.draft === null) {
                return {
                    status: 'taken-partial',
                    message: partialMessageFromTake(result, messageId, projected),
                } satisfies TakeQueuedItemResult;
            }
            return {
                status: 'taken',
                message: queuedMessageFromDraft(result.draft, { queueItemId: messageId, createdAt: result.createdAt }, projected),
                draft: result.draft,
            } satisfies TakeQueuedItemResult;
        },
    };
};
