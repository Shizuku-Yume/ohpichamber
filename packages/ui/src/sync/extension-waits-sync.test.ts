import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import * as ohpichamberEvents from '@/lib/ohpichamberEvents';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from '@/lib/runtime-url';
import { getRuntimeKey } from '@/lib/runtime-switch';

type Listener = Parameters<typeof ohpichamberEvents.subscribeOhpichamberEvents>[0];
type ListenedEvent = Parameters<Listener>[0];
type WaitsUpdatedEvent = Extract<ListenedEvent, { type: 'ohpichamber:extension-waits.updated' }>;

let emit: (event: WaitsUpdatedEvent) => void = () => { };
let emitStreamReady: (connectionId: string | null) => void = () => { };

const captureEvents: typeof ohpichamberEvents.subscribeOhpichamberEvents = (listener) => {
  emit = (event) => listener(event);
  emitStreamReady = (connectionId) => listener({ type: 'event-stream-ready', connectionId });
  return () => {
    emit = () => { };
    emitStreamReady = () => { };
  };
};

spyOn(ohpichamberEvents, 'subscribeOhpichamberEvents').mockImplementation(captureEvents);

import {
  resetExtensionWaitsForRuntimeSwitch,
  useExtensionWaitsStore,
  type ExtensionWait,
} from './extension-waits';
import { stopExtensionWaits, subscribeExtensionWaitsSync } from './extension-waits-sync';

const originalResolver = getRuntimeUrlResolver();
const originalFetch = globalThis.fetch;

const wait = (sessionID: string, extra: Partial<ExtensionWait> = {}): ExtensionWait => ({
  waitId: `wait_${sessionID}`, sessionID, directory: '/repo', source: 'wait-kit/timer', extension: 'Wait Kit',
  title: 'Timer', label: '10 s', startedAt: 1, status: 'waiting', ...extra,
});

let fetchCalls = 0;
let answer: () => Response | Promise<Response> = () => Response.json({ revision: 1, waits: [] });

const busyProblem = (status: number) => Response.json(
  { type: 'urn:ohpichamber:problem:OPERATION_FAILED', title: 'Host operation failed', status, detail: 'busy', code: 'OPERATION_FAILED', retryable: status >= 500 },
  { status },
);

const flushMicrotasks = async (turns = 40) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

const advance = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await flushMicrotasks();
};

describe('subscribeExtensionWaitsSync', () => {
  let unsubscribe: (() => void) | null = null;
  const runtimeKey = getRuntimeKey();

  beforeEach(() => {
    jest.useFakeTimers();
    configureRuntimeUrlResolver({ apiBaseUrl: 'https://extension-waits.example' });
    resetExtensionWaitsForRuntimeSwitch();
    fetchCalls = 0;
    answer = () => Response.json({ revision: 1, waits: [] });
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname !== '/api/extension-waits') return new Response('not found', { status: 404 });
      fetchCalls += 1;
      return answer();
    };
  });

  afterEach(() => {
    unsubscribe?.();
    unsubscribe = null;
    resetExtensionWaitsForRuntimeSwitch();
    globalThis.fetch = originalFetch;
    setRuntimeUrlResolver(originalResolver);
    jest.useRealTimers();
  });

  const subscribe = () => {
    unsubscribe = subscribeExtensionWaitsSync(runtimeKey);
  };

  test('a failed hydrate ends in an error state after bounded retries, never an empty success', async () => {
    answer = () => { throw new Error('network down'); };
    subscribe();
    expect(useExtensionWaitsStore.getState().status).toBe('loading');
    await flushMicrotasks();
    expect(useExtensionWaitsStore.getState().status).toBe('error');
    await advance(500);
    await advance(1000);
    await advance(2000);
    expect(fetchCalls).toBe(4);
    expect(useExtensionWaitsStore.getState().status).toBe('error');
    expect(useExtensionWaitsStore.getState().bySession.size).toBe(0);
    await advance(60_000);
    expect(fetchCalls).toBe(4);
  });

  test('a retry after a failed hydrate applies the recovered snapshot and reports ready', async () => {
    let failures = 1;
    answer = () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('network down');
      }
      return Response.json({ revision: 1, waits: [wait('ses_a')] });
    };
    subscribe();
    await flushMicrotasks();
    expect(fetchCalls).toBe(1);
    await advance(500);
    expect(fetchCalls).toBe(2);
    expect(useExtensionWaitsStore.getState().status).toBe('ready');
    expect(useExtensionWaitsStore.getState().bySession.get('ses_a')?.map((entry) => entry.status)).toEqual(['waiting']);
    await advance(60_000);
    expect(fetchCalls).toBe(2);
  });

  test('persistent failure stops retrying after the bounded number of attempts', async () => {
    answer = () => busyProblem(500);
    subscribe();
    await flushMicrotasks();
    await advance(500);
    await advance(1000);
    await advance(2000);
    expect(fetchCalls).toBe(4);
    expect(useExtensionWaitsStore.getState().status).toBe('error');
    await advance(120_000);
    expect(fetchCalls).toBe(4);
  });

  test('a reconnect failure after a ready hydrate keeps the data and reports the error', async () => {
    answer = () => Response.json({ revision: 1, waits: [wait('ses_a')] });
    subscribe();
    await flushMicrotasks();
    expect(useExtensionWaitsStore.getState().status).toBe('ready');
    expect(useExtensionWaitsStore.getState().bySession.size).toBe(1);

    answer = () => busyProblem(503);
    emitStreamReady('conn-2');
    await flushMicrotasks();
    await advance(500);
    await advance(1000);
    await advance(2000);
    expect(useExtensionWaitsStore.getState().status).toBe('error');
    expect(useExtensionWaitsStore.getState().bySession.get('ses_a')?.map((entry) => entry.status)).toEqual(['waiting']);

    answer = () => Response.json({ revision: 2, waits: [wait('ses_a'), wait('ses_b')] });
    emitStreamReady('conn-3');
    await flushMicrotasks();
    expect(useExtensionWaitsStore.getState().status).toBe('ready');
    expect(useExtensionWaitsStore.getState().bySession.get('ses_b')?.map((entry) => entry.status)).toEqual(['waiting']);
  });

  test('a runtime switch reset returns the status to idle', async () => {
    answer = () => Response.json({ revision: 1, waits: [] });
    subscribe();
    await flushMicrotasks();
    expect(useExtensionWaitsStore.getState().status).toBe('ready');
    resetExtensionWaitsForRuntimeSwitch();
    expect(useExtensionWaitsStore.getState().status).toBe('idle');
  });

  test('concurrent hydrate triggers share one in-flight fetch', async () => {
    answer = () => Response.json({ revision: 1, waits: [] });
    subscribe();
    emitStreamReady('conn-2');
    emitStreamReady('conn-3');
    await flushMicrotasks();
    expect(fetchCalls).toBe(1);
    expect(useExtensionWaitsStore.getState().status).toBe('ready');
  });

  test('events still apply through applyExtensionWaits', async () => {
    answer = () => Response.json({ revision: 1, waits: [] });
    subscribe();
    await flushMicrotasks();
    emit({
      type: 'ohpichamber:extension-waits.updated',
      properties: { revision: 2, sessionID: 'ses_ev', waits: [wait('ses_ev', { status: 'waking' })] },
    });
    expect(useExtensionWaitsStore.getState().bySession.get('ses_ev')?.map((entry) => entry.status)).toEqual(['waking']);
  });

  test('a refused stop rehydrates and the data comes back', async () => {
    answer = () => Response.json({ revision: 1, waits: [wait('ses_a')] });
    subscribe();
    await flushMicrotasks();
    expect(useExtensionWaitsStore.getState().bySession.has('ses_a')).toBe(true);

    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.method === 'DELETE') return busyProblem(500);
      fetchCalls += 1;
      return answer();
    };
    fetchCalls = 0;
    await expect(stopExtensionWaits('ses_a')).rejects.toThrow('busy');
    await flushMicrotasks();
    expect(useExtensionWaitsStore.getState().bySession.has('ses_a')).toBe(true);
    expect(useExtensionWaitsStore.getState().status).toBe('ready');
  });
});
