import type { QueueState } from '@ohpichamber/agent-contract';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { compareCounters } from '@/sync/event-reducer';
import type { MessageQueueTarget } from './messageQueueHydration';
import { toQueuedMessage } from './messageQueueDrafts';
import { readQueueSnapshot, type OwnerQueueSnapshot } from './messageQueueTransport';
import type { MessageQueueState, QueueAccess, QueuedMessage } from './messageQueueTypes';

export const getMessageQueueKey = (target: MessageQueueTarget): string =>
    `${target.runtimeKey}\n${target.directory}\n${target.sessionId}`;

export const withoutKey = <T,>(record: Record<string, T>, key: string): Record<string, T> => {
    const { [key]: _removed, ...rest } = record;
    void _removed;
    return rest;
};

type ProjectionAccess = QueueAccess & {
    parseMessageQueueKey: (key: string) => MessageQueueTarget | null;
    findProjectionTarget: (queue: QueueState, state: MessageQueueState, runtimeKey: string) => MessageQueueTarget | null;
};

export const createQueueProjection = ({ set, get, appliedRevisions, parseMessageQueueKey, findProjectionTarget }: ProjectionAccess) => {
    /** Every projection of one session in this runtime, whatever directory it was keyed under. */
    const clearSessionProjection = (
        state: Pick<MessageQueueState, 'queuedMessages' | 'sendingIds'>,
        runtimeKey: string,
        sessionId: string,
        revision: string,
    ): Pick<MessageQueueState, 'queuedMessages' | 'sendingIds'> => {
        let queuedMessages = state.queuedMessages;
        let sendingIds = state.sendingIds;
        for (const key of new Set([...Object.keys(queuedMessages), ...Object.keys(sendingIds)])) {
            const parsed = parseMessageQueueKey(key);
            if (parsed?.runtimeKey !== runtimeKey || parsed.sessionId !== sessionId) continue;
            const currentRev = appliedRevisions.get(key);
            if (currentRev && compareCounters(currentRev, revision) > 0) continue;
            appliedRevisions.set(key, revision);
            queuedMessages = withoutKey(queuedMessages, key);
            sendingIds = withoutKey(sendingIds, key);
        }
        return { queuedMessages, sendingIds };
    };

    const applyServerSession = (
        queueState: QueueState,
        _revisionInput?: number | string,
        expectedRuntimeKey = getRuntimeKey(),
    ) => {
        if (expectedRuntimeKey !== getRuntimeKey()) return;
        const revision = queueState.revision;
        const target = findProjectionTarget(queueState, get(), expectedRuntimeKey);
        if (!target) {
            set((state) => clearSessionProjection(state, expectedRuntimeKey, queueState.sessionId, revision));
            return;
        }
        const key = getMessageQueueKey(target);
        const currentRev = appliedRevisions.get(key);
        if (currentRev && compareCounters(currentRev, revision) > 0) return;
        appliedRevisions.set(key, revision);
        set((state) => {
            const retained = clearSessionProjection(state, expectedRuntimeKey, queueState.sessionId, revision);
            const queue = queueState.items.map(toQueuedMessage);
            const queuedMessages = queue.length > 0
                ? { ...retained.queuedMessages, [key]: queue }
                : retained.queuedMessages;
            const leased = queueState.items.filter((item) => item.status === 'leased');
            const sendingIds = leased.length > 0
                ? { ...retained.sendingIds, [key]: leased.map((item) => item.queueItemId) }
                : retained.sendingIds;
            return { queuedMessages, sendingIds };
        });
    };

    const refreshSession = async (target: MessageQueueTarget) => {
        try {
            const snapshot = await readQueueSnapshot(appliedRevisions);
            const queue = snapshot.items?.find((entry) => entry.sessionId === target.sessionId);
            if (queue) {
                applyServerSession(queue, queue.revision, target.runtimeKey);
            } else if (!snapshot.errors?.length) {
                const currentRev = appliedRevisions.get(getMessageQueueKey(target)) ?? '0';
                applyServerSession({ sessionId: target.sessionId, revision: currentRev, items: [] }, currentRev, target.runtimeKey);
            }
        } catch {
            // Offline: keep the optimistic projection; the next broadcast or hydration corrects it.
        }
    };

    const applyQueueSnapshot = (snapshot: OwnerQueueSnapshot, runtimeKey: string): void => {
        const items = snapshot.items ?? [];
        set((state) => {
            const isOwned = (key: string) => {
                const parsed = parseMessageQueueKey(key);
                return parsed?.runtimeKey === runtimeKey;
            };
            const keep = (key: string) => !isOwned(key)
                || Boolean(snapshot.errors?.length)
                || appliedRevisions.get(key) !== snapshot.readRevisions.get(key);
            let queuedMessages: Record<string, QueuedMessage[]> = {};
            let sendingIds: Record<string, string[]> = {};
            for (const [key, queue] of Object.entries(state.queuedMessages)) {
                if (keep(key)) queuedMessages[key] = queue;
            }
            for (const [key, ids] of Object.entries(state.sendingIds)) {
                if (keep(key)) sendingIds[key] = ids;
            }
            for (const queue of items) {
                const target = findProjectionTarget(queue, state, runtimeKey);
                if (!target) continue;
                const key = getMessageQueueKey(target);
                const currentRevision = appliedRevisions.get(key);
                if (currentRevision && compareCounters(currentRevision, queue.revision) > 0) {
                    if (state.queuedMessages[key]) queuedMessages[key] = state.queuedMessages[key];
                    if (state.sendingIds[key]) sendingIds[key] = state.sendingIds[key];
                    continue;
                }
                const prior = clearSessionProjection({ queuedMessages, sendingIds }, runtimeKey, queue.sessionId, queue.revision);
                appliedRevisions.set(key, queue.revision);
                if (queue.items.length > 0) prior.queuedMessages[key] = queue.items.map(toQueuedMessage);
                const leased = queue.items.filter((item) => item.status === 'leased');
                if (leased.length > 0) prior.sendingIds[key] = leased.map((item) => item.queueItemId);
                queuedMessages = prior.queuedMessages;
                sendingIds = prior.sendingIds;
            }
            return { queuedMessages, sendingIds };
        });
    };

    return { applyServerSession, refreshSession, applyQueueSnapshot };
};
