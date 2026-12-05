import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import * as ohpichamberEvents from '@/lib/ohpichamberEvents';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from '@/lib/runtime-url';
import { getRuntimeKey } from '@/lib/runtime-switch';

type Listener = Parameters<typeof ohpichamberEvents.subscribeOhpichamberEvents>[0];
type ListenedEvent = Parameters<Listener>[0];
type PrWatchUpdatedListenedEvent = Extract<ListenedEvent, { type: 'ohpichamber:pr-watch.updated' }>;

let emit: (event: PrWatchUpdatedListenedEvent) => void = () => { };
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
  resetPrWatchesForRuntimeSwitch,
  usePrWatchStore,
  type PrWatch,
} from './pr-watch';
import { stopPrWatch, subscribePrWatchSync } from './pr-watch-sync';

const originalResolver = getRuntimeUrlResolver();
const originalFetch = globalThis.fetch;

const watch = (sessionID: string, extra: Partial<PrWatch> = {}): PrWatch => ({
  sessionID, directory: '/repo', url: 'https://github.com/acme/app/pull/7', number: 7, title: 'Fix', status: 'pending', startedAt: 1, ...extra,
});

let fetchCalls = 0;
let answer: () => Response | Promise<Response> = () => Response.json({ revision: 1, watches: [] });

const flushMicrotasks = async (turns = 40) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

const advance = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await flushMicrotasks();
};

describe('subscribePrWatchSync', () => {
  let unsubscribe: (() => void) | null = null;
  const runtimeKey = getRuntimeKey();

  beforeEach(() => {
    jest.useFakeTimers();
    configureRuntimeUrlResolver({ apiBaseUrl: 'https://pr-watch.example' });
    resetPrWatchesForRuntimeSwitch();
    fetchCalls = 0;
    answer = () => Response.json({ revision: 1, watches: [] });
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname !== '/api/pr-watch') return new Response('not found', { status: 404 });
      fetchCalls += 1;
      return answer();
    };
  });

  afterEach(() => {
    unsubscribe?.();
    unsubscribe = null;
    resetPrWatchesForRuntimeSwitch();
    globalThis.fetch = originalFetch;
    setRuntimeUrlResolver(originalResolver);
    jest.useRealTimers();
  });

  const subscribe = () => {
    unsubscribe = subscribePrWatchSync(runtimeKey);
  };

  test('a failed hydrate ends in an error state after bounded retries, never an empty success', async () => {
    answer = () => { throw new Error('network down'); };
    subscribe();
    expect(usePrWatchStore.getState().status).toBe('loading');
    await flushMicrotasks();
    expect(usePrWatchStore.getState().status).toBe('error');
    await advance(500);
    await advance(1000);
    await advance(2000);
    expect(fetchCalls).toBe(4);
    expect(usePrWatchStore.getState().status).toBe('error');
    expect(usePrWatchStore.getState().bySession.size).toBe(0);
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
      return Response.json({ revision: 1, watches: [watch('ses_a')] });
    };
    subscribe();
    await flushMicrotasks();
    expect(fetchCalls).toBe(1);
    await advance(500);
    expect(fetchCalls).toBe(2);
    expect(usePrWatchStore.getState().status).toBe('ready');
    expect(usePrWatchStore.getState().bySession.get('ses_a')?.map((entry) => entry.status)).toEqual(['pending']);
    await advance(60_000);
    expect(fetchCalls).toBe(2);
  });

  test('persistent failure stops retrying after the bounded number of attempts', async () => {
    answer = () => Response.json({ error: 'busy' }, { status: 500 });
    subscribe();
    await flushMicrotasks();
    await advance(500);
    await advance(1000);
    await advance(2000);
    expect(fetchCalls).toBe(4);
    expect(usePrWatchStore.getState().status).toBe('error');
    await advance(120_000);
    expect(fetchCalls).toBe(4);
  });

  test('a reconnect failure after a ready hydrate keeps the data and reports the error', async () => {
    answer = () => Response.json({ revision: 1, watches: [watch('ses_a')] });
    subscribe();
    await flushMicrotasks();
    expect(usePrWatchStore.getState().status).toBe('ready');
    expect(usePrWatchStore.getState().bySession.size).toBe(1);

    answer = () => Response.json({ error: 'busy' }, { status: 503 });
    emitStreamReady('conn-2');
    await flushMicrotasks();
    await advance(500);
    await advance(1000);
    await advance(2000);
    expect(usePrWatchStore.getState().status).toBe('error');
    expect(usePrWatchStore.getState().bySession.get('ses_a')?.map((entry) => entry.status)).toEqual(['pending']);

    answer = () => Response.json({ revision: 2, watches: [watch('ses_a'), watch('ses_b')] });
    emitStreamReady('conn-3');
    await flushMicrotasks();
    expect(usePrWatchStore.getState().status).toBe('ready');
    expect(usePrWatchStore.getState().bySession.get('ses_b')?.map((entry) => entry.status)).toEqual(['pending']);
  });

  test('a runtime switch reset returns the status to idle', async () => {
    answer = () => Response.json({ revision: 1, watches: [] });
    subscribe();
    await flushMicrotasks();
    expect(usePrWatchStore.getState().status).toBe('ready');
    resetPrWatchesForRuntimeSwitch();
    expect(usePrWatchStore.getState().status).toBe('idle');
  });

  test('concurrent hydrate triggers share one in-flight fetch', async () => {
    answer = () => Response.json({ revision: 1, watches: [] });
    subscribe();
    emitStreamReady('conn-2');
    emitStreamReady('conn-3');
    await flushMicrotasks();
    expect(fetchCalls).toBe(1);
    expect(usePrWatchStore.getState().status).toBe('ready');
  });

  test('events still apply through applyPrWatches', async () => {
    answer = () => Response.json({ revision: 1, watches: [] });
    subscribe();
    await flushMicrotasks();
    emit({
      type: 'ohpichamber:pr-watch.updated',
      properties: { revision: 2, sessionID: 'ses_ev', watch: null, watches: [watch('ses_ev', { status: 'passed' })] },
    });
    expect(usePrWatchStore.getState().bySession.get('ses_ev')?.map((entry) => entry.status)).toEqual(['passed']);
  });

  test('a refused stop rehydrates and the data comes back', async () => {
    answer = () => Response.json({ revision: 1, watches: [watch('ses_a')] });
    subscribe();
    await flushMicrotasks();
    expect(usePrWatchStore.getState().bySession.has('ses_a')).toBe(true);

    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.method === 'DELETE') return Response.json({ error: 'busy' }, { status: 500 });
      fetchCalls += 1;
      return answer();
    };
    fetchCalls = 0;
    await expect(stopPrWatch('ses_a')).rejects.toThrow('Stopping the pull request watch failed');
    await flushMicrotasks();
    expect(usePrWatchStore.getState().bySession.has('ses_a')).toBe(true);
    expect(usePrWatchStore.getState().status).toBe('ready');
  });

  test('a refused stop surfaces the host problem detail in the thrown error', async () => {
    answer = () => Response.json({ revision: 1, watches: [watch('ses_a')] });
    subscribe();
    await flushMicrotasks();
    expect(usePrWatchStore.getState().bySession.has('ses_a')).toBe(true);

    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.method === 'DELETE') {
        return Response.json({
          type: 'urn:ohpichamber:problem:CONFLICT',
          title: 'Host request failed',
          status: 409,
          detail: 'The pull request watch is leased by an active review run',
          code: 'CONFLICT',
          retryable: false,
        }, { status: 409 });
      }
      fetchCalls += 1;
      return answer();
    };
    fetchCalls = 0;
    const failure = await stopPrWatch('ses_a').catch((error) => error);
    expect(failure instanceof Error && failure.message).toBe('The pull request watch is leased by an active review run');
    await flushMicrotasks();
    expect(usePrWatchStore.getState().bySession.has('ses_a')).toBe(true);
  });
});
