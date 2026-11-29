import { afterAll, beforeEach, describe, expect, test } from 'bun:test';

import type { RuntimeAPIs, SettingsPayload } from '@/lib/api/types';
import { registerRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { loadDesktopSettings, updateDesktopSettings, invalidateSettingsCache } from './persistence';
import { switchRuntimeEndpoint } from './runtime-switch';

let isolatedRuntimeCounter = 0;
const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
const hadWindow = 'window' in globalThis;
const hadLocalStorage = 'localStorage' in globalThis;

type SettingsTestWindow = {
    document?: unknown;
    addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
    removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
    dispatchEvent: (event: Event) => boolean;
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
};

const eventTarget = new EventTarget();
const testWindow: SettingsTestWindow = {
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
    setTimeout,
    clearTimeout,
};

const registerSettingsOnlyApis = (settings: { load: () => Promise<{ settings: SettingsPayload; source: 'web' }>; save: (changes: Partial<SettingsPayload>) => Promise<SettingsPayload> }): void => {
    // SAFETY: the persistence layer under test reads only apis.settings; every other RuntimeAPIs surface is unreachable in this suite, as in persistence.test.ts.
    registerRuntimeAPIs(Object.assign(Object.create(null), { settings }) as RuntimeAPIs);
};

beforeEach(() => {
    Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: async () => new Response(null, { status: 503 }),
    });
    Object.defineProperty(globalThis, 'window', { value: testWindow, configurable: true });
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => {
                values.set(key, value);
            },
            removeItem: (key: string) => {
                values.delete(key);
            },
            clear: () => {
                values.clear();
            },
        },
        configurable: true,
        writable: true,
    });
    isolatedRuntimeCounter += 1;
    switchRuntimeEndpoint({
        apiBaseUrl: `https://activity-mode-${isolatedRuntimeCounter}.example`,
        runtimeKey: `activity-mode-${isolatedRuntimeCounter}`,
    });
    invalidateSettingsCache();
});

afterAll(() => {
    if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch);
    else Reflect.deleteProperty(globalThis, 'fetch');
    registerRuntimeAPIs(null);
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window');
    if (!hadLocalStorage) Reflect.deleteProperty(globalThis, 'localStorage');
});

describe('activity render mode persistence', () => {
    test('stores an explicit choice equal to a value the server only derived from a legacy mode', async () => {
        const saved: Array<Partial<SettingsPayload>> = [];
        registerSettingsOnlyApis({
            load: async () => ({ settings: { activityRenderMode: 'collapsed', chatRenderMode: 'sorted', showReasoningTraces: true }, source: 'web' }),
            save: async (changes: Partial<SettingsPayload>) => {
                saved.push(changes);
                return { ...changes };
            },
        });
        await loadDesktopSettings();

        await updateDesktopSettings({ activityRenderMode: 'collapsed', chatRenderMode: 'live', showReasoningTraces: true });

        expect(saved).toEqual([{ activityRenderMode: 'collapsed', chatRenderMode: 'live' }]);
    });

    test('still drops a write that only repeats a stored explicit choice', async () => {
        const saved: Array<Partial<SettingsPayload>> = [];
        registerSettingsOnlyApis({
            load: async () => ({ settings: { activityRenderMode: 'grouped', chatRenderMode: 'live', showReasoningTraces: true }, source: 'web' }),
            save: async (changes: Partial<SettingsPayload>) => {
                saved.push(changes);
                return { ...changes };
            },
        });
        await loadDesktopSettings();

        await updateDesktopSettings({ showReasoningTraces: false });

        expect(saved).toEqual([{ showReasoningTraces: false }]);
    });
});
