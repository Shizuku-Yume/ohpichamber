import type { AttachedFile } from './types/sessionTypes';
import type { ContextPartMetadata } from '@/lib/messages/contextParts';
import { interruptibleDelay } from '@/lib/timing/interruptibleDelay';
import { HYDRATE_RETRY_DELAYS_MS } from '@/sync/hydrate-retry';

export type MessageQueueHydrationStatus = 'idle' | 'loading' | 'ready' | 'error';

export type MessageQueueTarget = {
    runtimeKey: string;
    directory: string;
    sessionId: string;
};

export interface QueuedMessageSendConfig {
    providerID: string | null;
    modelID: string | null;
    agent?: string;
    variant?: string;
    reasoningEffort?: string;
}

export interface QueuedMessageGoal {
    objective?: string;
    tokenBudget: number | null;
}

export type QueuedContextPart =
    | {
        kind: 'context';
        text: string;
        metadata: ContextPartMetadata;
        instructions?: string;
    }
    | {
        kind: 'instruction';
        text: string;
    }
    | {
        kind: 'synthetic';
        text: string;
    };

export interface QueuedMessageInput {
    content: string;
    text?: string;
    agentMention?: string;
    attachments?: AttachedFile[];
    context?: QueuedContextPart[];
    sendConfig?: QueuedMessageSendConfig;
    goal?: QueuedMessageGoal;
}

interface SnapshotReadAttempt {
    promise: Promise<void>;
    interruptBackoff: () => void;
}

type ReadEpisodeEnd =
    | { kind: 'finished' }
    | { kind: 'cancelled' }
    | { kind: 'exhausted'; cause: unknown };

const endReadEpisode = (end: ReadEpisodeEnd): void => {
    if (end.kind === 'exhausted') throw end.cause;
};

const startSnapshotReadAttempt = (
    read: () => Promise<void>,
    isCurrent: () => boolean,
    onRetryStart?: () => void,
    demanded?: () => boolean,
): SnapshotReadAttempt => {
    let backoff: { interrupt: () => void } | null = null;
    const interruptBackoff = () => {
        const pending = backoff;
        backoff = null;
        pending?.interrupt();
    };

    const run = async (): Promise<ReadEpisodeEnd> => {
        let lastError: { cause: unknown } | null = null;
        for (let attempt = 0; attempt <= HYDRATE_RETRY_DELAYS_MS.length; attempt += 1) {
            if (attempt > 0) {
                if (!isCurrent()) return { kind: 'cancelled' };
                if (!demanded?.()) {
                    const wait = interruptibleDelay(HYDRATE_RETRY_DELAYS_MS[attempt - 1]);
                    backoff = wait;
                    await wait.promise;
                    if (backoff === wait) backoff = null;
                }
                if (!isCurrent()) return { kind: 'cancelled' };
            }
            try {
                if (attempt > 0) onRetryStart?.();
                await read();
                return { kind: 'finished' };
            } catch (cause) {
                if (!isCurrent()) return { kind: 'cancelled' };
                lastError = { cause };
            }
        }
        return { kind: 'exhausted', cause: lastError?.cause };
    };

    const promise = run().then(endReadEpisode);
    return { promise, interruptBackoff };
};

interface HydrateEpisodeHooks {
    migrateLegacy: () => Promise<void>;
    hasLegacyWork: () => boolean;
    readCycle: () => Promise<void>;
    isCurrent: () => boolean;
    resyncRequested: () => boolean;
    consumeResyncRequest: () => void;
    setStatus: (status: MessageQueueHydrationStatus) => void;
}

interface HydrateEpisodeRun {
    promise: Promise<void>;
    interruptBackoff: () => void;
}

export const startHydrateEpisode = (hooks: HydrateEpisodeHooks): HydrateEpisodeRun => {
    let attempt: { interruptBackoff: () => void } | null = null;
    let releaseEpisode!: () => void;
    let rejectEpisode!: (cause: unknown) => void;
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
        releaseEpisode = resolvePromise;
        rejectEpisode = rejectPromise;
    });
    void (async () => {
        hooks.setStatus('loading');
        try {
            if (hooks.hasLegacyWork()) await hooks.migrateLegacy();
            if (!hooks.isCurrent()) return;
            for (; ;) {
                const read = startSnapshotReadAttempt(
                    hooks.readCycle,
                    hooks.isCurrent,
                    hooks.consumeResyncRequest,
                    hooks.resyncRequested,
                );
                attempt = read;
                try {
                    await read.promise;
                } catch (error) {
                    if (!hooks.isCurrent()) return;
                    if (hooks.resyncRequested()) {
                        hooks.consumeResyncRequest();
                        continue;
                    }
                    throw error;
                } finally {
                    if (attempt === read) attempt = null;
                }
                if (!hooks.isCurrent()) return;
                if (!hooks.resyncRequested()) break;
                hooks.consumeResyncRequest();
            }
            if (hooks.isCurrent()) hooks.setStatus('ready');
        } catch (error) {
            if (hooks.isCurrent()) hooks.setStatus('error');
            throw error;
        }
    })().then(releaseEpisode, rejectEpisode);
    return { promise, interruptBackoff: () => attempt?.interruptBackoff() };
};
