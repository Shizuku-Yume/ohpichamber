import { expect, jest, mock, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { I18nProvider } from '@/lib/i18n';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { createWebAPIs } from '../../../web/src/api/index';
import { MobileApp } from './MobileApp';
import { upsertMobileConnection } from './mobileConnections';
import { useMobileConnectionRecovery } from './useMobileConnectionRecovery';

async function withMobileWindow(native: boolean, exercise: (root: Root, paint: () => void) => Promise<void>) {
  const browser = new Window({ url: 'http://localhost/mobile.html', width: 390, height: 844 });
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  const paint = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const frame of callbacks) frame(performance.now());
  };
  const globals = {
    window: browser, document: browser.document, navigator: browser.navigator,
    localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
    HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node, Event: browser.Event,
    CustomEvent: browser.CustomEvent, ResizeObserver: browser.ResizeObserver, MutationObserver: browser.MutationObserver,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: (frame: FrameRequestCallback) => {
      frames.set(++nextFrame, frame);
      return nextFrame;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  const config = useConfigStore.getState();
  const ui = useUIStore.getState();
  const apiBaseUrl = getRuntimeApiBaseUrl();
  const runtimeKey = getRuntimeKey();
  Object.assign(globalThis, globals);
  jest.useFakeTimers();
  Object.assign(browser, { Capacitor: { isNativePlatform: () => native }, setTimeout, clearTimeout });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ authenticated: true }));
  try {
    await exercise(root, paint);
  } finally {
    await act(async () => root.unmount());
    switchRuntimeEndpoint({ apiBaseUrl, runtimeKey });
    useConfigStore.setState(config, true);
    useUIStore.setState(ui, true);
    fetchSpy.mockRestore();
    jest.useRealTimers();
    await browser.happyDOM.close();
    for (const name of Object.keys(globals)) {
      const previous = descriptors[name];
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}

const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });

test.each([
  { native: true, platform: 'native' },
  { native: false, platform: 'hosted' },
])('$platform cold start without a selected endpoint', async ({ native }) => {
  await withMobileWindow(native, async (root, paint) => {
    const initializeApp = mock(async () => {});
    useConfigStore.setState({ initializeApp, isConnected: false, isInitialized: false, connectionPhase: 'connecting' });
    await act(async () => root.render(<I18nProvider><MobileApp apis={createWebAPIs()} /></I18nProvider>));
    const fontTimeout = 2500;
    await advance(fontTimeout);
    act(() => { paint(); paint(); });
    expect(initializeApp).toHaveBeenCalledTimes(native ? 0 : 1);
    expect(document.body.textContent?.includes('Connect by address')).toBe(native);
    await advance(8000 - fontTimeout - 1);
    expect(document.body.textContent).not.toContain('Unable to reach server');
    await advance(1);
    expect(document.body.textContent?.includes('Unable to reach server')).toBe(!native);
  });
});

test('a native resume refreshes in place once, coalesces online events and releases pending work', async () => {
  await withMobileWindow(true, async (root) => {
    const url = 'https://saved.example';
    await upsertMobileConnection({ label: 'Saved', candidates: [{ kind: 'direct', url }] });
    switchRuntimeEndpoint({ apiBaseUrl: url, runtimeKey: url });
    const refreshInPlace = mock(() => {});
    const onConnectionChanged = mock(() => {});
    const apis = createWebAPIs();
    function Harness() {
      const { runtimeEndpointEpoch } = useMobileConnectionRecovery({ apis, isNativeMobileApp: true, onConnectionChanged, refreshInPlace });
      return <output>{runtimeEndpointEpoch}</output>;
    }
    const visibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const online = () => window.dispatchEvent(new Event('online'));
    await act(async () => root.render(<Harness />));
    expect(refreshInPlace).not.toHaveBeenCalled();
    await act(async () => {
      visibility('hidden');
      visibility('visible');
      visibility('visible');
    });
    expect(refreshInPlace).toHaveBeenCalledTimes(1);
    online();
    await advance(1000);
    online();
    await advance(1499);
    expect(refreshInPlace).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(refreshInPlace).toHaveBeenCalledTimes(2);
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'https://alternate.example', runtimeKey: url }));
    expect(onConnectionChanged).not.toHaveBeenCalled();
    expect(document.querySelector('output')?.textContent).toBe('0');
    online();
    await act(async () => root.render(null));
    await advance(1500);
    expect(refreshInPlace).toHaveBeenCalledTimes(2);
    expect(getRuntimeApiBaseUrl()).toBe('https://alternate.example');
  });
});
