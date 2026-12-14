import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { z } from 'zod';
import { QueueStateSchema, type QueueState } from '@ohpichamber/agent-contract';
import { createDeferredSafeJSONStorage } from './utils/safeStorage';
import { updateDesktopSettings } from '@/lib/persistence';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { readHostError } from '@/lib/hostProblem';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { normalizePath } from '@/lib/pathNormalization';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from './useGlobalSessionsStore';
import { subscribeWorkspaceDirectories } from './globalSessions';
import { startHydrateEpisode, type MessageQueueTarget } from './messageQueueHydration';
import { createQueueProjection, getMessageQueueKey, withoutKey } from './messageQueueProjection';
import { createQueueMutations } from './messageQueueMutations';
import { jsonInit, readQueueSnapshot, sessionPath } from './messageQueueTransport';
import type { FollowUpBehavior, MessageQueueState, MessageQueueStore, QueuedMessage } from './messageQueueTypes';

export type { FollowUpBehavior, QueuedMessage, TakeQueuedItemResult } from './messageQueueTypes';
export { getMessageQueueKey } from './messageQueueProjection';

const DEFAULT_FOLLOW_UP_BEHAVIOR: FollowUpBehavior = 'queue';

const isFollowUpBehavior = (value: unknown): value is FollowUpBehavior => (
    value === 'steer' || value === 'queue'
);

const normalizeFollowUpBehavior = (
    value: unknown,
    legacyQueueModeEnabled?: boolean | null,
): FollowUpBehavior => {
    if (value === 'immediate') {
        return 'steer';
    }

    if (isFollowUpBehavior(value)) {
        return value;
    }

    if (legacyQueueModeEnabled === false) {
        return 'steer';
    }

    if (legacyQueueModeEnabled === true) {
        return 'queue';
    }

    return DEFAULT_FOLLOW_UP_BEHAVIOR;
};

const sessionDirectoryMap = new Map<string, string>();

let rekeyingProjections = false;
const noteSessionDirectoryBinding = (runtimeKey: string, sessionId: string, directory: string): void => {
    const bindingKey = JSON.stringify([runtimeKey, sessionId]);
    if (sessionDirectoryMap.get(bindingKey) === directory) return;
    sessionDirectoryMap.set(bindingKey, directory);
    queueMicrotask(() => rekeyProjectionsForResolvedSessions());
};

export const createMessageQueueTarget = (
    sessionId: string,
    directory: string | null | undefined,
    runtimeKey: string = getRuntimeKey(),
): MessageQueueTarget | null => {
    const normalizedDirectory = normalizePath(directory);
    if (!runtimeKey || !normalizedDirectory || !sessionId) return null;
    noteSessionDirectoryBinding(runtimeKey, sessionId, normalizedDirectory);
    return { runtimeKey, directory: normalizedDirectory, sessionId };
};

export const parseMessageQueueKey = (key: string): MessageQueueTarget | null => {
    const [runtimeKey, directory, ...sessionParts] = key.split('\n');
    if (!runtimeKey || directory === undefined || sessionParts.length === 0) return null;
    const sessionId = sessionParts.join('\n');
    if (!sessionId) return null;
    const normalizedDirectory = normalizePath(directory);
    if (!normalizedDirectory) {
        if (directory === '') return { runtimeKey, directory: '', sessionId };
        return null;
    }
    return createMessageQueueTarget(sessionId, directory, runtimeKey);
};

const serverOwnedRuntimeKeys = new Set<string>();
type LegacyQueueMigration = {
    items: Array<{ target: MessageQueueTarget; message: QueuedMessage }>;
    pending: Promise<void> | null;
};
const legacyMigrations = new Map<string, LegacyQueueMigration>();

/** Server revision last applied per queue key; older snapshots are ignored. */
const appliedRevisions = new Map<string, string>();
let hydrationGeneration = 0;

type PersistedQueuedMessage = Omit<QueuedMessage, 'text' | 'originalAvailable'> & { text?: string; originalAvailable?: boolean };

type PersistedMessageQueueState = {
    queuedMessages?: Record<string, PersistedQueuedMessage[]>;
    quarantinedLegacyMessages?: Record<string, PersistedQueuedMessage[]>;
    followUpBehavior?: FollowUpBehavior;
    queueModeEnabled?: boolean;
};

const withDeliveryText = (queues: Record<string, PersistedQueuedMessage[]>): Record<string, QueuedMessage[]> => (
    Object.fromEntries(Object.entries(queues).map(([key, queue]) => [
        key,
        queue.map((message) => ({ ...message, text: message.text ?? message.content, originalAvailable: message.originalAvailable ?? false })),
    ]))
);

export const migrateMessageQueueState = (persistedState: unknown, version: number): Partial<MessageQueueStore> => {
    const state = (persistedState ?? {}) as PersistedMessageQueueState;
    const legacyQueues = version < 2 ? (state.queuedMessages ?? {}) : {};
    return {
        queuedMessages: version < 2 ? {} : withDeliveryText(state.queuedMessages ?? {}),
        quarantinedLegacyMessages: withDeliveryText({
            ...(state.quarantinedLegacyMessages ?? {}),
            ...legacyQueues,
        }),
        followUpBehavior: normalizeFollowUpBehavior(state.followUpBehavior, state.queueModeEnabled ?? null),
    };
};

const findDirectoryForSession = (sessionId: string, state: Pick<MessageQueueState, 'queuedMessages' | 'sendingIds'>, runtimeKey = getRuntimeKey()): string => {
    const session = useGlobalSessionsStore.getState().entityById.get(sessionId);
    const directory = session && runtimeKey === getRuntimeKey() ? resolveGlobalSessionDirectory(session) : null;
    if (directory) return directory;
    for (const key of Object.keys(state.queuedMessages)) {
        const parsed = parseMessageQueueKey(key);
        if (parsed?.runtimeKey === runtimeKey && parsed.sessionId === sessionId && parsed.directory) return parsed.directory;
    }
    for (const key of Object.keys(state.sendingIds)) {
        const parsed = parseMessageQueueKey(key);
        if (parsed?.runtimeKey === runtimeKey && parsed.sessionId === sessionId && parsed.directory) return parsed.directory;
    }
    const known = sessionDirectoryMap.get(JSON.stringify([runtimeKey, sessionId]));
    if (known) return known;
    return '';
};

const findProjectionTarget = (queue: QueueState, state: MessageQueueState, runtimeKey: string): MessageQueueTarget | null => {
    const directory = findDirectoryForSession(queue.sessionId, state, runtimeKey);
    return createMessageQueueTarget(queue.sessionId, directory, runtimeKey)
        ?? (queue.items.length > 0 ? { runtimeKey, directory: '', sessionId: queue.sessionId } : null);
};

export const useMessageQueueStore = create<MessageQueueStore>()(
    devtools(
        persist(
            (set, get) => {
                const access = { set, get, appliedRevisions };
                const { applyServerSession, refreshSession, applyQueueSnapshot } = createQueueProjection({
                    ...access, parseMessageQueueKey, findProjectionTarget,
                });
                let hydration: { runtimeKey: string; promise: Promise<void>; interruptBackoff: () => void } | null = null;
                let resyncRequested = false;
                const interruptEpisodeBackoff = () => {
                    if (hydration?.runtimeKey === getRuntimeKey()) hydration.interruptBackoff();
                };
                const readAndApplySnapshot = async (isCurrent: () => boolean, runtimeKey: string): Promise<void> => {
                    const snapshot = await readQueueSnapshot(appliedRevisions, AbortSignal.timeout(15_000));
                    if (!isCurrent()) return;
                    serverOwnedRuntimeKeys.add(runtimeKey);
                    applyQueueSnapshot(snapshot, runtimeKey);
                };
                const legacyMigrationFor = (runtimeKey: string): LegacyQueueMigration => {
                    const existing = legacyMigrations.get(runtimeKey);
                    if (existing) return existing;
                    const items = Object.entries(get().queuedMessages).flatMap(([key, queue]) => {
                        const target = parseMessageQueueKey(key);
                        if (!target || target.runtimeKey !== runtimeKey) return [];
                        return queue.map((message) => ({ target, message }));
                    });
                    const migration: LegacyQueueMigration = { items, pending: null };
                    legacyMigrations.set(runtimeKey, migration);
                    return migration;
                };
                const migrateLegacyFor = (isCurrent: () => boolean, runtimeKey: string): Promise<void> => (async () => {
                    const migration = legacyMigrationFor(runtimeKey);
                    while (migration.pending || migration.items.length > 0) {
                        if (!isCurrent()) return;
                        if (migration.pending) {
                            await migration.pending;
                            continue;
                        }
                        const next = migration.items.shift();
                        if (!next?.message.sendConfig) continue;
                        const { target, message } = next;
                        const upload = get().addToQueue(target, message).catch((error) => {
                            console.warn('[queue] failed to migrate a locally queued message to the server:', error);
                        });
                        migration.pending = upload;
                        const owner = migration;
                        void upload.then(() => { if (owner.pending === upload) owner.pending = null; });
                        await upload;
                    }
                })();

                return {
                    queuedMessages: {},
                    quarantinedLegacyMessages: {},
                    followUpBehavior: DEFAULT_FOLLOW_UP_BEHAVIOR,
                    sendingIds: {},
                    status: 'idle',
                    ...createQueueMutations({ ...access, applyServerSession, refreshSession }),
                    clearQueue: (target) => {
                        const key = getMessageQueueKey(target);
                        const currentQueue = get().queuedMessages[key] ?? [];
                        const sending = new Set(get().sendingIds[key] ?? []);
                        for (const msg of currentQueue) {
                            if (!sending.has(msg.id)) {
                                get().removeFromQueue(target, msg.id);
                            }
                        }
                    },

                    forgetQueue: (target) => {
                        const key = getMessageQueueKey(target);
                        appliedRevisions.delete(key);
                        set((state) => ({
                            queuedMessages: withoutKey(state.queuedMessages, key),
                            sendingIds: withoutKey(state.sendingIds, key),
                        }));
                    },

                    clearAllQueues: () => {
                        set({ queuedMessages: {}, sendingIds: {} });
                    },

                    markSending: (target, messageId) => {
                        const key = getMessageQueueKey(target);
                        set((state) => {
                            const current = state.sendingIds[key] ?? [];
                            if (current.includes(messageId)) return state;
                            return { sendingIds: { ...state.sendingIds, [key]: [...current, messageId] } };
                        });
                    },

                    clearSending: (target, messageId) => {
                        const key = getMessageQueueKey(target);
                        set((state) => {
                            const current = state.sendingIds[key];
                            if (!current || !current.includes(messageId)) return state;
                            const next = current.filter((id) => id !== messageId);
                            if (next.length === 0) return { sendingIds: withoutKey(state.sendingIds, key) };
                            return { sendingIds: { ...state.sendingIds, [key]: next } };
                        });
                    },

                    getSendableQueue: (target) => {
                        const key = getMessageQueueKey(target);
                        const state = get();
                        const queue = state.queuedMessages[key] ?? [];
                        const sending = state.sendingIds[key];
                        if (!sending || sending.length === 0) return queue;
                        return queue.filter((message) => !sending.includes(message.id));
                    },

                    locateQueuedMessage: (target, messageId) => {
                        const { queuedMessages, sendingIds } = get();
                        for (const key of new Set([...Object.keys(queuedMessages), ...Object.keys(sendingIds)])) {
                            const parsed = parseMessageQueueKey(key);
                            if (parsed?.runtimeKey !== target.runtimeKey || parsed.sessionId !== target.sessionId) continue;
                            if (queuedMessages[key]?.some((message) => message.id === messageId) || sendingIds[key]?.includes(messageId)) return parsed;
                        }
                        return target;
                    },

                    setFollowUpBehavior: (behavior) => {
                        set({ followUpBehavior: behavior });
                        void updateDesktopSettings({ followUpBehavior: behavior });
                    },

                    getQueueForTarget: (target) => {
                        return get().queuedMessages[getMessageQueueKey(target)] ?? [];
                    },

                    hydrate: () => {
                        const runtimeKey = getRuntimeKey();
                        if (hydration?.runtimeKey === runtimeKey) return hydration.promise;
                        const generation = ++hydrationGeneration;
                        const isCurrent = () => generation === hydrationGeneration && runtimeKey === getRuntimeKey();
                        const episode = startHydrateEpisode({
                            migrateLegacy: () => migrateLegacyFor(isCurrent, runtimeKey),
                            hasLegacyWork: () => {
                                const migration = legacyMigrationFor(runtimeKey);
                                return Boolean(migration.pending || migration.items.length > 0);
                            },
                            readCycle: () => readAndApplySnapshot(isCurrent, runtimeKey),
                            isCurrent,
                            resyncRequested: () => resyncRequested,
                            consumeResyncRequest: () => { resyncRequested = false; },
                            setStatus: (status) => set({ status }),
                        });
                        hydration = { runtimeKey, promise: episode.promise, interruptBackoff: episode.interruptBackoff };
                        const run = hydration;
                        const release = () => { if (hydration === run) hydration = null; };
                        void episode.promise.then(release, release);
                        return episode.promise;
                    },

                    resync: () => {
                        if (hydration?.runtimeKey === getRuntimeKey()) {
                            resyncRequested = true;
                            interruptEpisodeBackoff();
                        }
                        return get().hydrate();
                    },

                    applyServerSession,

                    setServerHold: async (sessionId, directory, held) => {
                        const response = await runtimeFetch(`${sessionPath(sessionId)}/hold`, { ...jsonInit('PUT', { held }), directory });
                        if (!response.ok) throw await readHostError(response);
                    },

                    resetForRuntimeSwitch: (previousRuntimeKey) => {
                        hydrationGeneration += 1;
                        hydration = null;
                        resyncRequested = false;
                        set({ status: 'idle' });
                        if (previousRuntimeKey) {
                            for (const key of appliedRevisions.keys()) {
                                if (parseMessageQueueKey(key)?.runtimeKey === previousRuntimeKey) appliedRevisions.delete(key);
                            }
                        }
                        if (!previousRuntimeKey || !serverOwnedRuntimeKeys.has(previousRuntimeKey)) return;
                        set((state) => {
                            const queuedMessages: Record<string, QueuedMessage[]> = {};
                            const sendingIds: Record<string, string[]> = {};
                            for (const [key, queue] of Object.entries(state.queuedMessages)) {
                                if (parseMessageQueueKey(key)?.runtimeKey === previousRuntimeKey) appliedRevisions.delete(key);
                                else queuedMessages[key] = queue;
                            }
                            for (const [key, ids] of Object.entries(state.sendingIds)) {
                                if (parseMessageQueueKey(key)?.runtimeKey !== previousRuntimeKey) sendingIds[key] = ids;
                            }
                            return { queuedMessages, sendingIds };
                        });
                    },
                };
            },
            {
                name: 'message-queue-store',
                version: 3,
                storage: createDeferredSafeJSONStorage(),
                partialize: (state) => ({
                    queuedMessages: Object.fromEntries(
                        Object.entries(state.queuedMessages).filter(([key]) => {
                            const runtimeKey = parseMessageQueueKey(key)?.runtimeKey;
                            return !runtimeKey || !serverOwnedRuntimeKeys.has(runtimeKey);
                        }),
                    ),
                    quarantinedLegacyMessages: state.quarantinedLegacyMessages,
                    followUpBehavior: state.followUpBehavior,
                }),
                migrate: migrateMessageQueueState,
            }
        ),
        {
            name: 'message-queue-store',
        }
    )
);

const rekeyProjectionsForResolvedSessions = (): void => {
    if (rekeyingProjections) return;
    rekeyingProjections = true;
    try {
        const runtimeKey = getRuntimeKey();
        useMessageQueueStore.setState((state) => {
            let queuedMessages = state.queuedMessages;
            let sendingIds = state.sendingIds;
            let changed = false;
            for (const key of new Set([...Object.keys(state.queuedMessages), ...Object.keys(state.sendingIds)])) {
                const parsed = parseMessageQueueKey(key);
                if (!parsed || parsed.runtimeKey !== runtimeKey) continue;
                const session = useGlobalSessionsStore.getState().entityById.get(parsed.sessionId);
                const authoritative = session ? resolveGlobalSessionDirectory(session) : null;
                const resolved = authoritative
                    ?? (parsed.directory === '' ? sessionDirectoryMap.get(JSON.stringify([runtimeKey, parsed.sessionId])) ?? null : null);
                const normalized = normalizePath(resolved);
                if (!normalized || normalized === parsed.directory) continue;
                const nextKey = `${runtimeKey}\n${normalized}\n${parsed.sessionId}`;
                if (queuedMessages[nextKey] || sendingIds[nextKey]) continue;
                const revision = appliedRevisions.get(key);
                if (revision) {
                    appliedRevisions.delete(key);
                    appliedRevisions.set(nextKey, revision);
                }
                if (queuedMessages[key]) {
                    queuedMessages = { ...queuedMessages, [nextKey]: queuedMessages[key]! };
                    delete queuedMessages[key];
                }
                if (sendingIds[key]) {
                    sendingIds = { ...sendingIds, [nextKey]: sendingIds[key]! };
                    delete sendingIds[key];
                }
                changed = true;
            }
            return changed ? { queuedMessages, sendingIds } : state;
        });
    } finally {
        rekeyingProjections = false;
    }
};

useGlobalSessionsStore.subscribe((state, previous) => {
    if (state.entityById !== previous.entityById) rekeyProjectionsForResolvedSessions();
});
subscribeWorkspaceDirectories(() => {
    rekeyProjectionsForResolvedSessions();
});

export const messageQueueUpdatedEventSchema = z.object({
    type: z.literal('ohpichamber:message-queue.updated'),
    properties: z.object({
        sessionId: z.string().optional(),
        queue: QueueStateSchema,
        revision: z.union([z.number(), z.string()]).optional(),
    }),
});

export type MessageQueueUpdatedEvent = z.infer<typeof messageQueueUpdatedEventSchema>;

export const applyMessageQueueUpdatedEvent = (payload: MessageQueueUpdatedEvent, expectedRuntimeKey: string): void => {
    const parsed = messageQueueUpdatedEventSchema.safeParse(payload);
    if (!parsed.success) return;
    const { queue } = parsed.data.properties;
    useMessageQueueStore.getState().applyServerSession(queue, queue.revision, expectedRuntimeKey);
};
