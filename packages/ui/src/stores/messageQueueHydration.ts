import type { AttachedFile } from './types/sessionTypes';
import type { ContextPartMetadata } from '@/lib/messages/contextParts';

export type MessageQueueHydrationStatus = 'idle' | 'loading' | 'ready' | 'error';

export type MessageQueueTarget = {
    runtimeKey: string;
    directory: string;
    sessionId: string;
};

export interface QueuedMessageSendConfig {
    providerID: string;
    modelID: string;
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

/** Delays before each retry inside one snapshot-read episode. */
export const HYDRATE_RETRY_DELAYS_MS = [500, 1000, 2000] as const;

export interface SnapshotReadAttempt {
    promise: Promise<void>;
    interruptBackoff: () => void;
}

/**
 * One bounded snapshot-read episode: the initial read plus a retry per entry
 * of `HYDRATE_RETRY_DELAYS_MS`, each preceded by its backoff wait. The wait is
 * interruptible so a fresh resync demand starts the retry at once instead of
 * sleeping out the delay; a demand already pending when a read fails skips the
 * wait entirely. A stale episode (runtime switched) ends silently; exhausted
 * retries reject so the caller can mark the episode failed.
 */
export const startSnapshotReadAttempt = (
    read: () => Promise<void>,
    isCurrent: () => boolean,
    onRetryStart?: () => void,
    demanded?: () => boolean,
): SnapshotReadAttempt => {
    let backoff: { resolve: () => void; timer: ReturnType<typeof setTimeout> } | null = null;
    const interruptBackoff = () => {
        const pending = backoff;
        if (!pending) return;
        clearTimeout(pending.timer);
        backoff = null;
        pending.resolve();
    };
    const waitBackoff = (ms: number): Promise<void> => {
        let resolve!: () => void;
        const promise = new Promise<void>((res) => { resolve = res; });
        const timer = setTimeout(() => {
            backoff = null;
            resolve();
        }, ms);
        backoff = { resolve, timer };
        return promise;
    };

    const promise = (async () => {
        let lastError: unknown;
        for (let attempt = 0; attempt <= HYDRATE_RETRY_DELAYS_MS.length; attempt += 1) {
            if (attempt > 0) {
                if (!isCurrent()) return;
                if (!demanded?.()) await waitBackoff(HYDRATE_RETRY_DELAYS_MS[attempt - 1]!);
                if (!isCurrent()) return;
            }
            try {
                if (attempt > 0) onRetryStart?.();
                await read();
                return;
            } catch (error) {
                if (!isCurrent()) return;
                lastError = error;
            }
        }
        throw lastError;
    })();
    return { promise, interruptBackoff };
};

export interface HydrateEpisodeHooks {
    migrateLegacy: () => Promise<void>;
    hasLegacyWork: () => boolean;
    readCycle: () => Promise<void>;
    isCurrent: () => boolean;
    resyncRequested: () => boolean;
    consumeResyncRequest: () => void;
    setStatus: (status: MessageQueueHydrationStatus) => void;
}

export interface HydrateEpisodeRun {
    promise: Promise<void>;
    interruptBackoff: () => void;
}

/**
 * Full hydration episode: legacy migration (skipped synchronously when there is
 * nothing to upload so the first read still fires in the tick hydrate() was
 * called), then read cycles until one completes without a newer resync demand.
 * Each cycle is a bounded-retry `startSnapshotReadAttempt`; a demand pending
 * when a read fails skips the backoff, and a demand is consumed either by the
 * retry it accelerated or by the trailing cycle it forced — never by the first
 * read of a cycle, which cannot reflect it. Exhaustion rejects in 'error'
 * without touching the projection; a successful cycle ends 'ready'.
 */
export const startHydrateEpisode = (hooks: HydrateEpisodeHooks): HydrateEpisodeRun => {
    let attempt: { interruptBackoff: () => void } | null = null;
    let releaseEpisode!: () => void;
    let rejectEpisode!: (error: unknown) => void;
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
        releaseEpisode = resolvePromise;
        rejectEpisode = rejectPromise;
    });
    void (async () => {
        hooks.setStatus('loading');
        try {
            if (hooks.hasLegacyWork()) await hooks.migrateLegacy();
            if (!hooks.isCurrent()) return;
            for (;;) {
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
