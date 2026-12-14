import type { PromptAttachment, QueueOriginalDraft, QueueItem } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { contextPartMetadataSchema } from '@/lib/messages/contextParts';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { prepareAttachmentsHeldForSend } from '@/sync/held-attachments';
import type { AttachedFile } from './types/sessionTypes';
import { withOriginalAttachment } from './messageQueueAttachments';
import type { MessageQueueTarget, QueuedContextPart, QueuedMessageGoal } from './messageQueueHydration';
import type { QueuedMessage } from './messageQueueTypes';

const encodeAttachmentFile = async (file: Blob): Promise<string> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
};

export const admitAttachmentsForQueue = async (
    attachments: readonly AttachedFile[] | undefined,
    target: MessageQueueTarget,
): Promise<{ references: PromptAttachment[]; prepared: readonly AttachedFile[] }> => {
    if (!attachments?.length) return { references: [], prepared: [] };
    let workspaceId: string | undefined;
    const admitted: PromptAttachment[] = [];
    const prepared = attachments.some((file) => file.saveOnSend || file.saveCopyOnSend)
        ? await prepareAttachmentsHeldForSend(attachments, target.directory, captureRuntimeInstance())
        : attachments;
    for (const attachment of prepared) {
        const uri = attachment.serverPath?.startsWith('attachment://')
            ? attachment.serverPath
            : (attachment.dataUrl?.startsWith('attachment://') ? attachment.dataUrl : undefined);
        const attachmentId = uri ? /^attachment:\/\/([^/?#]+)$/.exec(uri)?.[1] : undefined;
        if (attachmentId && uri) {
            admitted.push({
                attachmentId,
                name: attachment.filename,
                mediaType: attachment.mimeType,
                size: attachment.size,
                uri,
            });
            continue;
        }
        if (!workspaceId) {
            const workspace = await canonicalClient.resolveWorkspace(target.directory);
            workspaceId = workspace.workspaceId;
        }
        const data = await encodeAttachmentFile(attachment.file);
        const uploaded = await canonicalClient.uploadAttachment(
            workspaceId,
            { name: attachment.filename, mediaType: attachment.mimeType, size: attachment.size },
            data,
        );
        admitted.push({
            attachmentId: uploaded.attachmentId,
            name: uploaded.name,
            mediaType: uploaded.mediaType,
            size: uploaded.size,
            uri: uploaded.uri,
        });
    }
    return { references: admitted, prepared };
};

export const draftAttachmentsForQueue = (
    references: readonly PromptAttachment[],
    prepared: readonly AttachedFile[],
): QueueOriginalDraft['attachments'] => {
    if (references.length !== prepared.length) {
        throw new Error('Queued attachment references no longer align with their files');
    }
    return references.map((reference, index) => {
        const file = prepared[index];
        const entry: QueueOriginalDraft['attachments'][number] = {
            attachmentId: reference.attachmentId,
            name: reference.name,
            mediaType: reference.mediaType,
            size: reference.size,
            uri: reference.uri,
        };
        if (file?.agentPath) entry.agentPath = file.agentPath;
        if (file?.original) {
            const original: NonNullable<typeof entry.original> = {
                mimeType: file.original.mimeType,
                dataUrl: file.original.dataUrl,
            };
            if (file.original.saveOnSend !== undefined) original.saveOnSend = file.original.saveOnSend;
            entry.original = original;
        }
        return entry;
    });
};

export const toQueuedMessage = (item: QueueItem): QueuedMessage => {
    const message: QueuedMessage = {
        id: item.queueItemId,
        content: item.content,
        text: item.text,
        createdAt: item.createdAt,
        originalAvailable: item.originalAvailable,
    };
    if (item.options?.providerId === null && item.options.modelId === null) {
        message.sendConfig = { providerID: null, modelID: null };
    } else if (item.options?.providerId && item.options.modelId) {
        message.sendConfig = {
            providerID: item.options.providerId,
            modelID: item.options.modelId,
            agent: item.options.agentId ?? undefined,
            variant: item.options.variant ?? undefined,
            reasoningEffort: item.options.reasoningEffort ?? undefined,
        };
    }
    if (item.agentMention?.agentId) {
        message.agentMention = item.agentMention.agentId;
    }
    if (item.contextPreview) {
        message.contextPreview = item.contextPreview;
    }
    if (item.attachments && item.attachments.length > 0) {
        message.attachments = item.attachments.map((att) => ({
            id: att.attachmentId,
            filename: att.name,
            name: att.name,
            mimeType: att.mediaType,
            mediaType: att.mediaType,
            size: att.size,
            source: 'server',
            serverPath: att.uri,
            dataUrl: att.uri,
            file: new File([], att.name, { type: att.mediaType }),
        }));
    }
    return message;
};

const attachmentsFromDraft = (draft: QueueOriginalDraft): AttachedFile[] => (
    draft.attachments.map((attachment) => {
        const file: AttachedFile = {
            id: attachment.attachmentId,
            filename: attachment.name,
            mimeType: attachment.mediaType,
            size: attachment.size,
            source: 'server',
            serverPath: attachment.uri,
            dataUrl: attachment.uri,
            file: new File([], attachment.name, { type: attachment.mediaType }),
        };
        if (attachment.agentPath) file.agentPath = attachment.agentPath;
        if (attachment.original) file.original = { ...attachment.original };
        return withOriginalAttachment(file);
    })
);

const contextFromDraft = (draft: QueueOriginalDraft): QueuedContextPart[] => (
    draft.context.map((entry) => {
        if (entry.kind === 'context') {
            const metadata = contextPartMetadataSchema.safeParse(entry.metadata);
            if (!metadata.success) return { kind: 'synthetic', text: entry.text };
            const part: QueuedContextPart = {
                kind: 'context',
                text: entry.text,
                metadata: metadata.data,
            };
            if (entry.instructions) part.instructions = entry.instructions;
            return part;
        }
        return entry.kind === 'synthetic'
            ? { kind: 'synthetic', text: entry.text }
            : { kind: 'instruction', text: entry.text };
    })
);

export const queuedMessageFromDraft = (
    draft: QueueOriginalDraft,
    identity: { queueItemId: string; createdAt: number },
    projected: QueuedMessage | undefined,
): QueuedMessage => {
    const message: QueuedMessage = {
        id: identity.queueItemId,
        content: draft.content,
        text: draft.text,
        createdAt: identity.createdAt,
        originalAvailable: true,
    };
    if (draft.agentMention?.agentId) message.agentMention = draft.agentMention.agentId;
    const attachments = attachmentsFromDraft(draft);
    if (attachments.length > 0) message.attachments = attachments;
    const context = contextFromDraft(draft);
    if (context.length > 0) message.context = context;
    if (draft.options.providerId === null && draft.options.modelId === null) {
        message.sendConfig = { providerID: null, modelID: null };
    } else if (draft.options.providerId && draft.options.modelId) {
        message.sendConfig = {
            providerID: draft.options.providerId,
            modelID: draft.options.modelId,
            agent: draft.options.agentId ?? undefined,
            variant: draft.options.variant ?? undefined,
            reasoningEffort: draft.options.reasoningEffort ?? undefined,
        };
    }
    if (draft.goal) {
        const goal: QueuedMessageGoal = { tokenBudget: draft.goal.tokenBudget };
        if (draft.goal.objective !== undefined) goal.objective = draft.goal.objective;
        message.goal = goal;
    }
    if (draft.contextPreview) message.contextPreview = draft.contextPreview;
    if (projected?.scheduledTask) message.scheduledTask = projected.scheduledTask;
    return message;
};

export const partialMessageFromTake = (
    result: { content: string; text: string; createdAt: number },
    queueItemId: string,
    projected: QueuedMessage | undefined,
): QueuedMessage => ({
    ...(projected ?? {
        id: queueItemId,
        content: result.content,
        text: result.text,
        createdAt: result.createdAt,
        originalAvailable: false,
    }),
    content: result.content,
    text: result.text,
    originalAvailable: false,
});
