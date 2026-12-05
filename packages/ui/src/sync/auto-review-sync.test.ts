import { afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { selectAutoReviewRun, useAutoReviewStore, type AutoReviewRun } from '@/stores/useAutoReviewStore';

let emit: (event: unknown) => void = () => { };
mock.module('@/lib/ohpichamberEvents', () => ({
  subscribeOhpichamberEvents: (listener: (event: unknown) => void) => {
    emit = listener;
    return () => { emit = () => { }; };
  },
}));

import { subscribeAutoReviewSync } from './auto-review-sync';

import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from '@/lib/runtime-url';

const originalResolver = getRuntimeUrlResolver();
const originalFetch = globalThis.fetch;

const offlineProblem = () => Response.json(
  { type: 'urn:ohpichamber:problem:OPERATION_FAILED', title: 'Host operation failed', status: 503, detail: 'offline', code: 'OPERATION_FAILED', retryable: true },
  { status: 503 },
);

const run = (sessionID: string, extra: Partial<AutoReviewRun> = {}): AutoReviewRun => ({
  originalSessionID: sessionID,
  reviewSessionID: `${sessionID}-review`,
  directory: '/repo',
  status: 'running',
  step: 'review',
  round: 0,
  maxRounds: 15,
  startedAt: 1,
  updatedAt: 1,
  ...extra,
});

describe('subscribeAutoReviewSync', () => {
  let unsubscribe: () => void = () => { };
  const runtimeKey = getRuntimeKey();

  beforeEach(() => {
    configureRuntimeUrlResolver({ apiBaseUrl: 'https://auto-review-sync.example' });
    useAutoReviewStore.getState().resetForRuntimeSwitch();
  });

  afterEach(() => {
    unsubscribe();
    useAutoReviewStore.getState().resetForRuntimeSwitch();
    globalThis.fetch = originalFetch;
    setRuntimeUrlResolver(originalResolver);
  });

  test('applies ohpichamber:auto-review.updated event to useAutoReviewStore', () => {
    unsubscribe = subscribeAutoReviewSync(runtimeKey);

    const testRun = run('ses_test', { status: 'running', step: 'review' });
    emit({
      type: 'ohpichamber:auto-review.updated',
      properties: {
        revision: 1,
        originalSessionID: 'ses_test',
        directory: '/repo',
        run: testRun,
      },
    });

    const stored = selectAutoReviewRun('ses_test')(useAutoReviewStore.getState());
    expect(stored).toMatchObject({
      originalSessionID: 'ses_test',
      status: 'running',
      step: 'review',
    });

    emit({
      type: 'ohpichamber:auto-review.updated',
      properties: {
        revision: 2,
        originalSessionID: 'ses_test',
        directory: '/repo',
        run: null,
      },
    });
    expect(selectAutoReviewRun('ses_test')(useAutoReviewStore.getState())).toBeNull();
  });

  test('ignores updates meant for a different runtime key', () => {
    unsubscribe = subscribeAutoReviewSync('different-runtime-key');

    const testRun = run('ses_diff');
    emit({
      type: 'ohpichamber:auto-review.updated',
      properties: {
        revision: 1,
        originalSessionID: 'ses_diff',
        directory: '/repo',
        run: testRun,
      },
    });

    expect(selectAutoReviewRun('ses_diff')(useAutoReviewStore.getState())).toBeNull();
  });

  test('unsubscribing stops listening to events', () => {
    unsubscribe = subscribeAutoReviewSync(runtimeKey);
    unsubscribe();

    const testRun = run('ses_unsub');
    emit({
      type: 'ohpichamber:auto-review.updated',
      properties: {
        revision: 1,
        originalSessionID: 'ses_unsub',
        directory: '/repo',
        run: testRun,
      },
    });

    expect(selectAutoReviewRun('ses_unsub')(useAutoReviewStore.getState())).toBeNull();
  });

  test('a failed hydrate is tried again with backoff until it succeeds', async () => {
    jest.useFakeTimers();
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      if (fetches === 1) return offlineProblem();
      return Response.json({ revision: 3, runs: [run('ses_retry')] });
    };
    try {
      unsubscribe = subscribeAutoReviewSync(runtimeKey);
      for (let round = 0; round < 8; round += 1) {
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        jest.advanceTimersByTime(1000);
      }
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();

      expect(fetches).toBe(2);
      expect(useAutoReviewStore.getState().status).toBe('ready');
      expect(selectAutoReviewRun('ses_retry')(useAutoReviewStore.getState())).not.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a hydrate that keeps failing stops after a bounded number of tries', async () => {
    jest.useFakeTimers();
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      return offlineProblem();
    };
    try {
      unsubscribe = subscribeAutoReviewSync(runtimeKey);
      for (let round = 0; round < 40; round += 1) {
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        jest.advanceTimersByTime(3000);
      }
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();

      expect(useAutoReviewStore.getState().status).toBe('error');
      expect(fetches).toBe(4);
    } finally {
      jest.useRealTimers();
    }
  });

  test('event-stream-ready starts a fresh retry episode after exhaustion', async () => {
    jest.useFakeTimers();
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      return offlineProblem();
    };
    try {
      unsubscribe = subscribeAutoReviewSync(runtimeKey);
      for (let round = 0; round < 40; round += 1) {
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        jest.advanceTimersByTime(3000);
      }
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(fetches).toBe(4);

      emit({ type: 'event-stream-ready' });
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(fetches).toBe(5);
    } finally {
      jest.useRealTimers();
    }
  });

  test('unsubscribing cancels a pending retry', async () => {
    jest.useFakeTimers();
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      return offlineProblem();
    };
    try {
      unsubscribe = subscribeAutoReviewSync(runtimeKey);
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(fetches).toBe(1);
      unsubscribe();
      unsubscribe = () => { };
      for (let round = 0; round < 8; round += 1) {
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
        jest.advanceTimersByTime(3000);
      }
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(fetches).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
