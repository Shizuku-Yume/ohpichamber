import type { StoreApi } from 'zustand';
import type { QueueOriginalDraft, QueueState } from '@ohpichamber/agent-contract';
import type { AttachedFile } from './types/sessionTypes';
import type {
    MessageQueueHydrationStatus,
    MessageQueueTarget,
    QueuedContextPart,
    QueuedMessageGoal,
    QueuedMessageInput,
    QueuedMessageSendConfig,
} from './messageQueueHydration';

export type FollowUpBehavior = 'steer' | 'queue';

export interface QueuedMessage {
    id: string;
    content: string;
    text: string;
    agentMention?: string;
    attachments?: AttachedFile[];
    context?: QueuedContextPart[];
    contextPreview?: string;
    createdAt: number;
    sendConfig?: QueuedMessageSendConfig;
    goal?: QueuedMessageGoal;
    scheduledTask?: { projectId: string; taskId: string };
    originalAvailable: boolean;
}

export type TakeQueuedItemResult =
    | { status: 'taken'; message: QueuedMessage; draft: QueueOriginalDraft }
    | { status: 'taken-partial'; message: QueuedMessage }
    | { status: 'refused' }
    | { status: 'missing' };

export interface MessageQueueState {
    queuedMessages: Record<string, QueuedMessage[]>;
    quarantinedLegacyMessages: Record<string, QueuedMessage[]>;
    followUpBehavior: FollowUpBehavior;
    sendingIds: Record<string, string[]>;
    status: MessageQueueHydrationStatus;
}

interface MessageQueueActions {
    addToQueue: (target: MessageQueueTarget, message: QueuedMessageInput) => Promise<void>;
    removeFromQueue: (target: MessageQueueTarget, messageId: string) => void;
    reorderQueue: (target: MessageQueueTarget, fromId: string, toId: string) => void;
    popToInput: (target: MessageQueueTarget, messageId: string) => Promise<TakeQueuedItemResult>;
    takeQueuedItem: (target: MessageQueueTarget, messageId: string) => Promise<TakeQueuedItemResult>;
    clearQueue: (target: MessageQueueTarget) => void;
    forgetQueue: (target: MessageQueueTarget) => void;
    clearAllQueues: () => void;
    markSending: (target: MessageQueueTarget, messageId: string) => void;
    clearSending: (target: MessageQueueTarget, messageId: string) => void;
    getSendableQueue: (target: MessageQueueTarget) => QueuedMessage[];
    locateQueuedMessage: (target: MessageQueueTarget, messageId: string) => MessageQueueTarget;
    setFollowUpBehavior: (behavior: FollowUpBehavior) => void;
    getQueueForTarget: (target: MessageQueueTarget) => QueuedMessage[];
    hydrate: () => Promise<void>;
    resync: () => Promise<void>;
    /**
     * Server-owned queue: apply one session's authoritative state (broadcast or response).
     */
    applyServerSession: (session: QueueState, revision?: number | string, expectedRuntimeKey?: string) => void;
    /** Server-owned queue: tell the server that owns the session's queue to hold or release its delivery. */
    setServerHold: (sessionId: string, directory: string, held: boolean) => Promise<void>;
    resetForRuntimeSwitch: (previousRuntimeKey: string | null | undefined) => void;
}

export type MessageQueueStore = MessageQueueState & MessageQueueActions;

export type QueueAccess = {
    set: StoreApi<MessageQueueStore>['setState'];
    get: StoreApi<MessageQueueStore>['getState'];
    appliedRevisions: Map<string, string>;
};
