import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { initializeRuntimeEndpoint } from '@/lib/runtime-switch';
import { useConfigStore } from './useConfigStore';
import { refreshTrayQuotas, useQuotaAutoRefresh, useQuotaStore } from './useQuotaStore';

// A visible readout opening twice within the fifteen-second freshness window
// reads once — unless a runtime switch landed between the opens. The old
// instance's answers describe another account, so the first refresh on the new
// runtime must not be skipped as a duplicate. Module state that outlives the
// switch (the freshness watermark, the auto-refresh interval, the consumer
// registry) is exactly what `resetForRuntimeSwitch` owns.

const quotaAnswer = () => Response.json({
  providerId: 'claude', providerName: 'Claude', ok: true, configured: true, fetchedAt: 1,
  usage: {
    windows: {
      session: {
        usedPercent: 42, remainingPercent: 58, windowSeconds: 18000,
        resetAfterSeconds: 100, resetAt: 1000, resetAtFormatted: null, resetAfterFormatted: null,
      },
    },
  },
});

const Readout = () => {
  useQuotaAutoRefresh();
  return null;
};

describe('quota module state across runtime switches', () => {
  let dom: { container: Element; restore: () => void };
  let root: Root;
  let now: number;
  let clock: Mock<() => number>;
  let network: Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;
  const quotaReads: string[] = [];

  const mountReadout = () => act(async () => {
    root.render(<Readout />);
  });

  beforeEach(() => {
    dom = installHookTestDom();
    initializeRuntimeEndpoint({ apiBaseUrl: 'http://localhost:3000', runtimeKey: 'local' });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    root = createRoot(dom.container);
    now = 100_000;
    clock = spyOn(Date, 'now').mockImplementation(() => now);
    quotaReads.length = 0;
    network = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = input.toString();
      const pathname = new URL(path, 'http://localhost').pathname;
      if (pathname === '/api/config/settings') return Response.json({ usageDropdownProviders: ['claude'] });
      if (pathname === '/api/quota/extensions') return Response.json({ extensions: [] });
      if (pathname === '/api/quota/providers') return Response.json({ providers: ['claude'] });
      if (pathname === '/api/quota/claude') {
        quotaReads.push(path);
        return quotaAnswer();
      }
      return new Response('unexpected request', { status: 500 });
    });
    useConfigStore.setState({ isInitialized: true, workspaceId: 'ws_runtime_reset' });
    useQuotaStore.getState().resetForRuntimeSwitch();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    network.mockRestore();
    clock.mockRestore();
    useQuotaStore.getState().resetForRuntimeSwitch();
    useConfigStore.setState({ isInitialized: false, workspaceId: '' });
    dom.restore();
  });

  const settle = async () => {
    for (let round = 0; round < 20 && quotaReads.length === 0; round += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    await act(async () => { await Promise.resolve(); });
  };

  test('the first auto-refresh after a runtime switch is not skipped as a duplicate', async () => {
    await mountReadout();
    await settle();
    expect(quotaReads.length).toBeGreaterThan(0);

    const beforeSwitch = quotaReads.length;
    useQuotaStore.getState().resetForRuntimeSwitch();

    // The readout is still mounted and still inside the freshness window: the
    // only reason another read may start is that the switch retired the old
    // instance's watermark.
    await settle();
    expect(quotaReads.length).toBeGreaterThan(beforeSwitch);
  });

  test('the first tray refresh after a runtime switch is not skipped as a duplicate', async () => {
    await act(async () => { refreshTrayQuotas(); });
    await settle();
    expect(quotaReads.length).toBeGreaterThan(0);
    const beforeSwitch = quotaReads.length;

    useQuotaStore.getState().resetForRuntimeSwitch();
    await act(async () => { refreshTrayQuotas(); });
    await settle();

    expect(quotaReads.length).toBeGreaterThan(beforeSwitch);
  });
  test('a runtime switch retires the live auto-refresh interval exactly once', async () => {
    let nextTimer = 0;
    const liveTimers = new Map<number, () => void>();
    // SAFETY: happy-dom types setInterval as returning NodeJS.Timeout while the
    // DOM contract is a numeric handle; the mock never runs a real timer and the
    // handle is only an opaque key matching the same mock's clearInterval.
    const intervalSpy = spyOn(window, 'setInterval').mockImplementation(((callback: TimerHandler) => {
      if (!(callback instanceof Function)) throw new Error('Quota intervals must use callbacks');
      nextTimer += 1;
      liveTimers.set(nextTimer, () => callback());
      return nextTimer;
    }) as typeof setInterval);
    const clearSpy = spyOn(window, 'clearInterval').mockImplementation((id) => {
      liveTimers.delete(Number(id));
    });
    try {
      await mountReadout();
      await settle();
      expect(liveTimers.size).toBe(1);
      const firstTimer = nextTimer;

      useQuotaStore.getState().resetForRuntimeSwitch();

      // The still-mounted readout keeps the readout visible, so the retired
      // interval is replaced at once — but exactly once. A switch that left
      // the old interval alive would show up as a second live interval here,
      // refreshing quotas for an instance the app no longer talks to.
      expect(liveTimers.has(firstTimer)).toBe(false);
      expect(liveTimers.size).toBe(1);

      await act(async () => root.unmount());
      root = createRoot(dom.container);
      expect(liveTimers.size).toBe(0);
    } finally {
      intervalSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });
});
