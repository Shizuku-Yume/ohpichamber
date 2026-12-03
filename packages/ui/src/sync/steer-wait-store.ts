import { create } from 'zustand';
import { z } from 'zod';
import { JsonObjectSchema } from '@ohpichamber/agent-contract';
import { getRuntimeKey } from '@/lib/runtime-switch';

const SteerWaitAttachmentSchema = z.strictObject({
    attachmentId: z.string(),
    name: z.string(),
    mediaType: z.string(),
    size: z.number(),
    uri: z.string(),
});
const SteerWaitContextSchema = z.strictObject({
    kind: z.literal('context'),
    text: z.string(),
    metadata: JsonObjectSchema,
});
const SteerWaitRecordSchema = z.strictObject({
    sessionId: z.string(),
    messageId: z.string(),
    runId: z.string(),
    directory: z.string().nullable(),
    queuedAt: z.number(),
    text: z.string(),
    attachments: z.array(SteerWaitAttachmentSchema),
    context: z.array(SteerWaitContextSchema).optional(),
});
type SteerWaitRecord = z.infer<typeof SteerWaitRecordSchema>;

const PersistedEntrySchema = z.strictObject({ key: z.string(), record: SteerWaitRecordSchema });

type SteerWaitState = {
    records: ReadonlyMap<string, SteerWaitRecord>;
};

const STORAGE_KEY = 'ohpichamber.steerWaits.v1';

const steerWaitKey = (runtimeKey: string, sessionId: string, messageId: string): string =>
    `${runtimeKey}\n${sessionId}\n${messageId}`;

const STEER_WAIT_TTL_MS = 30 * 60 * 1000;

const readPersisted = (): Map<string, SteerWaitRecord> => {
    try {
        const raw = globalThis.sessionStorage?.getItem(STORAGE_KEY);
        if (!raw) return new Map();
        const parsed = z.array(PersistedEntrySchema).safeParse(JSON.parse(raw));
        if (!parsed.success) return new Map();
        return new Map(parsed.data.map((entry) => [entry.key, entry.record]));
    } catch {
        return new Map();
    }
};

const persist = (records: ReadonlyMap<string, SteerWaitRecord>): void => {
    try {
        globalThis.sessionStorage?.setItem(STORAGE_KEY, JSON.stringify([...records.entries()].map(([key, record]) => ({ key, record }))));
    } catch {
        return;
    }
};

export const useSteerWaitStore = create<SteerWaitState>()(() => ({ records: readPersisted() }));

const mutate = (change: (records: Map<string, SteerWaitRecord>) => void): void => {
    const records = new Map(useSteerWaitStore.getState().records);
    change(records);
    persist(records);
    useSteerWaitStore.setState({ records });
};

export const registerSteerWait = (record: SteerWaitRecord): void => {
    mutate((records) => {
        records.set(steerWaitKey(getRuntimeKey(), record.sessionId, record.messageId), record);
    });
};

export const clearSteerWait = (sessionId: string, messageId: string): void => {
    mutate((records) => {
        records.delete(steerWaitKey(getRuntimeKey(), sessionId, messageId));
    });
};

export const clearSteerWaitsForSession = (sessionId: string): void => {
    const prefix = `${getRuntimeKey()}\n${sessionId}\n`;
    mutate((records) => {
        for (const key of records.keys()) {
            if (key.startsWith(prefix)) records.delete(key);
        }
    });
};

let steerWaitClock: () => number = () => Date.now();

export const setSteerWaitClockForTests = (clock: (() => number) | null): void => {
    steerWaitClock = clock ?? (() => Date.now());
};

export const steerWaitsForSession = (sessionId: string): SteerWaitRecord[] => {
    const runtimeKey = getRuntimeKey();
    const cutoff = steerWaitClock() - STEER_WAIT_TTL_MS;
    const stale: string[] = [];
    const fresh: SteerWaitRecord[] = [];
    for (const [key, record] of useSteerWaitStore.getState().records.entries()) {
        if (record.queuedAt < cutoff) {
            stale.push(key);
            continue;
        }
        if (record.sessionId === sessionId && key.startsWith(`${runtimeKey}\n`)) fresh.push(record);
    }
    if (stale.length > 0) {
        mutate((records) => {
            for (const key of stale) records.delete(key);
        });
    }
    return fresh;
};

export const useSteerWaitRecord = (sessionId: string | null | undefined, messageId: string | null | undefined): SteerWaitRecord | null =>
    useSteerWaitStore((state) => {
        if (!sessionId || !messageId) return null;
        return state.records.get(steerWaitKey(getRuntimeKey(), sessionId, messageId)) ?? null;
    });
