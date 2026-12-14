import { expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { I18nProvider } from '@/lib/i18n';
import { getBackgroundNetworkState, runBackgroundNetworkTask } from '@/lib/background-network';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { WorkStatusUsageSection } from './WorkStatusUsageSection';

test('the collapsed headline shows the compacted count the row shows', async () => {
  const dom = new Window({ url: 'http://usage.test' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    Window: dom.Window,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    ResizeObserver: dom.ResizeObserver,
    Event: dom.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const previousSections = useUIStore.getState().workStatusExpandedSections;
  const previousQuota = useQuotaStore.getState();
  const previousProvider = useConfigStore.getState().currentProviderId;
  const load = spyOn(useQuotaStore.getState(), 'ensureLoadedForRuntime').mockImplementation(async () => { });
  const refresh = spyOn(useQuotaStore.getState(), 'fetchQuotas').mockImplementation(async () => true);
  try {
    useConfigStore.setState({ currentProviderId: 'github-copilot' });
    useQuotaStore.setState({
      dropdownProviderIds: ['github-copilot'],
      results: [{
        providerId: 'github-copilot',
        providerName: 'GitHub Copilot',
        ok: true,
        configured: true,
        fetchedAt: 0,
        usage: {
          windows: {
            premium_interactions: {
              usedPercent: 19.8,
              remainingPercent: 80.2,
              windowSeconds: null,
              resetAfterSeconds: null,
              resetAt: null,
              resetAtFormatted: null,
              resetAfterFormatted: null,
              valueLabel: '3,967.8 / 20,000 used',
            }
          }
        },
      }],
    });
    await act(async () => root.render(<I18nProvider><WorkStatusUsageSection /></I18nProvider>));
    const title = container.querySelector('[data-work-status-heading]');
    const disclosure = title?.querySelector<HTMLButtonElement>('button[aria-expanded]');
    const action = title?.querySelector<HTMLButtonElement>('button[aria-label="Refresh usage"]');
    if (!disclosure || !action) throw new Error('Expected separate Usage controls');
    const label = document.getElementById(disclosure.getAttribute('aria-labelledby') ?? '');
    const summary = document.getElementById(disclosure.getAttribute('aria-describedby') ?? '');
    expect(label?.textContent).toBe('Usage');
    expect(label?.nextElementSibling?.contains(action)).toBe(true);
    expect(disclosure.contains(action)).toBe(false);
    expect(action.tabIndex).toBe(0);
    await act(async () => action.focus());
    await act(async () => action.click());
    expect(refresh.mock.calls).toEqual([[['github-copilot']]]);
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    await act(async () => useQuotaStore.setState({ isLoading: true }));
    expect(action.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(action);
    await act(async () => action.click());
    expect(refresh.mock.calls).toHaveLength(1);
    await act(async () => useQuotaStore.setState({ isLoading: false }));
    expect(document.activeElement).toBe(action);
    const heading = summary?.textContent ?? '';
    expect(heading).toContain('4K / 20K used');
    expect(heading).not.toContain('3,967.8');
    expect(heading).not.toContain('20,000');
    await act(async () => disclosure.click());
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    const provider = () => container.querySelector<HTMLButtonElement>('button[aria-labelledby][aria-expanded]:not([aria-describedby])');
    expect(provider()?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => provider()?.click());
    expect(provider()?.getAttribute('aria-expanded')).toBe('false');
    expect(useUIStore.getState().workStatusExpandedSections['usage:provider:github-copilot']).toBe(false);
    await act(async () => root.render(null));
    await act(async () => root.render(<I18nProvider><WorkStatusUsageSection /></I18nProvider>));
    expect(provider()?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => provider()?.click());
    expect(provider()?.getAttribute('aria-expanded')).toBe('true');
  } finally {
    await act(async () => root.unmount());
    refresh.mockRestore();
    load.mockRestore();
    useUIStore.setState({ workStatusExpandedSections: previousSections });
    useQuotaStore.setState({ dropdownProviderIds: previousQuota.dropdownProviderIds, results: previousQuota.results, isLoading: previousQuota.isLoading });
    useConfigStore.setState({ currentProviderId: previousProvider });
    await dom.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('initial visible usage waits for readiness, then runs ahead of queued background metadata', async () => {
  const dom = installHookTestDom();
  const locationDescriptor = Object.getOwnPropertyDescriptor(window, 'location');
  Object.defineProperty(window, 'location', { configurable: true, value: { protocol: 'http:' } });
  const root = createRoot(dom.container);
  const previousInitialized = useConfigStore.getState().isInitialized;
  const order: string[] = [];
  const release: Array<() => void> = [];
  const occupied = Array.from({ length: getBackgroundNetworkState().limit }, () =>
    runBackgroundNetworkTask(() => new Promise<void>((resolve) => release.push(resolve))),
  );
  const metadata = runBackgroundNetworkTask(async () => { order.push('metadata'); });
  const load = spyOn(useQuotaStore.getState(), 'ensureLoadedForRuntime').mockImplementation(async () => {
    order.push('usage');
  });
  try {
    useConfigStore.setState({ isInitialized: false });
    await act(async () => root.render(<I18nProvider><WorkStatusUsageSection /></I18nProvider>));
    expect(load.mock.calls.length).toBe(0);
    await act(async () => useConfigStore.setState({ isInitialized: true }));
    expect(load.mock.calls.length).toBe(0);
    await act(async () => {
      for (const resolve of release) resolve();
      await Promise.all([...occupied, metadata]);
    });
    expect(order).toEqual(['usage', 'metadata']);
    expect(load.mock.calls.length).toBe(1);
    expect(getBackgroundNetworkState().active).toBe(0);
  } finally {
    for (const resolve of release) resolve();
    await Promise.all([...occupied, metadata]);
    await act(async () => root.unmount());
    load.mockRestore();
    useConfigStore.setState({ isInitialized: previousInitialized });
    if (locationDescriptor) Object.defineProperty(window, 'location', locationDescriptor);
    else Reflect.deleteProperty(window, 'location');
    dom.restore();
  }
});
