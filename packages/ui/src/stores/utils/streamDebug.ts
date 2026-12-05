export const streamDebugEnabled = (): boolean => {
    if (typeof window === 'undefined') return false;
    try {
        return window.localStorage.getItem('ohpichamber_stream_debug') === '1';
    } catch {
        return false;
    }
};

const STREAM_PERF_STORAGE_KEY = 'ohpichamber_stream_perf';

type StreamPerfCounter = {
    count: number;
    total: number;
    max: number;
    last: number;
};

declare global {
    interface Window {
        __ohpichamberStreamPerfState?: {
            counters: Map<string, StreamPerfCounter>;
            startedAt: number;
            lastUpdatedAt: number;
        };
    }
}

type StreamPerfState = NonNullable<Window['__ohpichamberStreamPerfState']>;

export type StreamPerfEntry = {
    metric: string;
    count: number;
    avg: number;
    max: number;
    total: number;
    last: number;
};

export type StreamPerfSnapshot = {
    enabled: boolean;
    startedAt: number | null;
    lastUpdatedAt: number | null;
    durationMs: number;
    entries: StreamPerfEntry[];
};

const readInitialStreamPerfEnabled = (): boolean => {
    if (typeof window === 'undefined') return false;
    try {
        return window.localStorage.getItem(STREAM_PERF_STORAGE_KEY) === '1';
    } catch {
        return false;
    }
};

let streamPerfProfileEnabled = readInitialStreamPerfEnabled();
let streamPerfMemoryDebugEnabled = false;

const isStreamPerfEnabled = (): boolean => streamPerfProfileEnabled || streamPerfMemoryDebugEnabled;

const clearStreamPerfStateIfDisabled = (): void => {
    if (isStreamPerfEnabled() || !globalThis.window) {
        return;
    }

    delete window.__ohpichamberStreamPerfState;
};

const nowMs = (): number => {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
};

const ensureStreamPerfState = (): StreamPerfState | null => {
    if (!isStreamPerfEnabled() || typeof window === 'undefined') {
        return null;
    }

    if (!window.__ohpichamberStreamPerfState) {
        const startedAt = Date.now();
        window.__ohpichamberStreamPerfState = {
            counters: new Map<string, StreamPerfCounter>(),
            startedAt,
            lastUpdatedAt: startedAt,
        };
    }

    return window.__ohpichamberStreamPerfState;
};

const normalizePerfEntries = (counters: Map<string, StreamPerfCounter>): StreamPerfEntry[] => {
    return Array.from(counters.entries())
        .map(([metric, bucket]) => ({
            metric,
            count: bucket.count,
            avg: bucket.count > 0 ? Number((bucket.total / bucket.count).toFixed(3)) : 0,
            max: Number(bucket.max.toFixed(3)),
            total: Number(bucket.total.toFixed(3)),
            last: Number(bucket.last.toFixed(3)),
        }))
        .sort((a, b) => b.total - a.total || b.count - a.count);
};

const updatePerfCounter = (metric: string, amount: number): void => {
    const state = ensureStreamPerfState();
    if (!state) {
        return;
    }

    const bucket = state.counters.get(metric) ?? { count: 0, total: 0, max: 0, last: 0 };
    bucket.count += 1;
    bucket.total += amount;
    bucket.max = Math.max(bucket.max, amount);
    bucket.last = amount;
    state.counters.set(metric, bucket);
    state.lastUpdatedAt = Date.now();
};

export const setStreamPerfEnabled = (enabled: boolean): void => {
    streamPerfProfileEnabled = enabled;
    if (typeof window === 'undefined') {
        return;
    }

    try {
        if (enabled) {
            window.localStorage.setItem(STREAM_PERF_STORAGE_KEY, '1');
            window.__ohpichamberStreamPerfState = {
                counters: new Map<string, StreamPerfCounter>(),
                startedAt: Date.now(),
                lastUpdatedAt: Date.now(),
            };
            return;
        }

        window.localStorage.removeItem(STREAM_PERF_STORAGE_KEY);
        clearStreamPerfStateIfDisabled();
    } catch {
        // ignore storage failures in debug helper
    }
};

export const setStreamPerfMemoryDebugEnabled = (enabled: boolean): void => {
    streamPerfMemoryDebugEnabled = enabled;
    if (typeof window === 'undefined') {
        return;
    }

    if (enabled) {
        ensureStreamPerfState();
        return;
    }

    clearStreamPerfStateIfDisabled();
};

export const resetStreamPerf = (): void => {
    if (typeof window === 'undefined') {
        return;
    }

    if (isStreamPerfEnabled()) {
        window.__ohpichamberStreamPerfState = {
            counters: new Map<string, StreamPerfCounter>(),
            startedAt: Date.now(),
            lastUpdatedAt: Date.now(),
        };
    }
};

export const getStreamPerfSnapshot = (): StreamPerfSnapshot => {
    if (typeof window === 'undefined') {
        return {
            enabled: false,
            startedAt: null,
            lastUpdatedAt: null,
            durationMs: 0,
            entries: [],
        };
    }

    const state = window.__ohpichamberStreamPerfState;
    if (!isStreamPerfEnabled() || !state) {
        return {
            enabled: false,
            startedAt: null,
            lastUpdatedAt: null,
            durationMs: 0,
            entries: [],
        };
    }

    return {
        enabled: true,
        startedAt: state.startedAt,
        lastUpdatedAt: state.lastUpdatedAt,
        durationMs: Math.max(0, Date.now() - state.startedAt),
        entries: normalizePerfEntries(state.counters),
    };
};

export const streamPerfCount = (metric: string, count = 1): void => {
    updatePerfCounter(metric, count);
};

export const streamPerfObserve = (metric: string, value: number): void => {
    updatePerfCounter(metric, value);
};

export const streamPerfMark = (metric: string): void => {
    if (!isStreamPerfEnabled() || typeof performance === 'undefined' || typeof performance.mark !== 'function') {
        return;
    }
    performance.mark(`ohpichamber.${metric}`);
};

export const streamPerfMeasure = <T>(metric: string, fn: () => T): T => {
    if (!isStreamPerfEnabled()) {
        return fn();
    }

    const start = nowMs();
    try {
        return fn();
    } finally {
        updatePerfCounter(metric, nowMs() - start);
    }
};

declare global {
    interface Window {
        __ohpichamberStreamPerformance?: {
            setEnabled: (enabled: boolean) => void;
            reset: () => void;
            getSnapshot: () => StreamPerfSnapshot;
        };
    }
}

if (typeof window !== 'undefined') {
    window.__ohpichamberStreamPerformance = {
        setEnabled: setStreamPerfEnabled,
        reset: resetStreamPerf,
        getSnapshot: getStreamPerfSnapshot,
    };
}
