import { z } from 'zod';
import {
    QueueStateSchema, type QueueAppendRequest, type QueueDeleteRequest, type QueueReorderRequest, type QueueTakeRequest,
} from '@ohpichamber/agent-contract';
import { readHostError } from '@/lib/hostProblem';
import { runtimeFetch, type RuntimeFetchOptions } from '@/lib/runtime-fetch';
import type { MessageQueueTarget } from './messageQueueHydration';

const serverSnapshotSchema = z.object({
    revision: z.union([z.number(), z.string()]).optional(),
    items: z.array(QueueStateSchema).optional(),
    errors: z.array(z.unknown()).optional(),
});

type QueueRequestBody =
    | QueueAppendRequest
    | QueueReorderRequest
    | QueueDeleteRequest
    | QueueTakeRequest
    | { held: boolean; ttlMs?: number };

export const requestJson = async <T,>(schema: z.ZodType<T>, path: string, init?: RuntimeFetchOptions): Promise<T> => {
    const response = await runtimeFetch(path, init);
    if (!response.ok) throw await readHostError(response);
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) throw new Error('Invalid message queue response');
    return parsed.data;
};

export const jsonInit = (method: string, body?: QueueRequestBody): RequestInit => {
    if (body === undefined) return { method };
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
};

export const sessionPath = (sessionId: string) => `/api/message-queue/sessions/${encodeURIComponent(sessionId)}`;

export const toOwner = (target: MessageQueueTarget, init: RequestInit): RuntimeFetchOptions => ({ ...init, directory: target.directory });

export type OwnerQueueSnapshot = z.infer<typeof serverSnapshotSchema> & { readRevisions: ReadonlyMap<string, string> };
export const readQueueSnapshot = async (appliedRevisions: ReadonlyMap<string, string>, signal?: AbortSignal): Promise<OwnerQueueSnapshot> => {
    const readRevisions = new Map(appliedRevisions);
    const snapshot = await requestJson(serverSnapshotSchema, '/api/message-queue', { signal });
    return { ...snapshot, readRevisions };
};
