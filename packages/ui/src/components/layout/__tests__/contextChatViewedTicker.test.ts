import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { I18nProvider } from '@/lib/i18n';
import { ThemeSystemContext, type ThemeContextValue } from '@/contexts/theme-system-context';
import { getDefaultTheme } from '@/lib/theme/themes';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
// Modules under test are imported inside beforeEach (never statically) so their
// evaluation happens after the happy-dom window is installed as globalThis.window.

type IntervalRecord = {
  callback: () => void;
  delay: number | undefined;
  id: number;
  cleared: boolean;
};

const VIEWED_TICK_DELAY_MS = 10_000;

let dom: Window;
let root: Root;
let host: HTMLDivElement;
let intervals: IntervalRecord[];
let nextIntervalId: number;
let focused: boolean;
let viewPosts: string[];
let restoreTimers: () => void;
let restoreFocus: () => void;
let restoreFetch: () => void;
const originals = new Map<string, PropertyDescriptor | undefined>();

const liveViewedIntervals = (): IntervalRecord[] => intervals.filter((record) => !record.cleared && record.delay === VIEWED_TICK_DELAY_MS);

beforeEach(async () => {
  focused = true;
  viewPosts = [];
  intervals = [];
  nextIntervalId = 1;
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (init?.method === 'POST' && /\/api\/sessions\/[^/]+\/view/.test(url)) {
      const match = url.match(/\/api\/sessions\/([^/]+)\/view/);
      if (match) viewPosts.push(decodeURIComponent(match[1]));
    }
    return new Promise<Response>(() => { });
  });
  restoreFetch = () => fetchSpy.mockRestore();
  dom = new Window({ url: 'http://localhost' });
  dom.document.write('<!doctype html><html><body></body></html>');
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator,
    localStorage: dom.localStorage, Event: dom.Event, CustomEvent: dom.CustomEvent,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node,
    customElements: dom.customElements,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  // SAFETY: happy-dom types setInterval as returning NodeJS.Timeout while the DOM
  // contract is a numeric handle; the mock never runs a real timer and the handle
  // is only an opaque key matching the same mock's clearInterval.
  const setIntervalSpy = spyOn(dom, 'setInterval').mockImplementation(((callback: () => void, delay?: number) => {
    const record: IntervalRecord = { callback, delay, id: nextIntervalId, cleared: false };
    nextIntervalId += 1;
    intervals.push(record);
    return record.id;
  }) as typeof setInterval);
  // SAFETY: same happy-dom/NodeJS.Timeout mismatch as the setInterval mock above;
  // lookup by the opaque id the paired mock issued is the whole contract.
  const clearIntervalSpy = spyOn(dom, 'clearInterval').mockImplementation(((id?: number) => {
    const record = intervals.find((entry) => entry.id === id);
    if (record) record.cleared = true;
  }) as typeof clearInterval);
  restoreTimers = () => {
    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  };
  const hasFocusSpy = spyOn(dom.document, 'hasFocus').mockImplementation(() => focused);
  restoreFocus = () => hasFocusSpy.mockRestore();

  const { useUIStore } = await import('@/stores/useUIStore');
  useUIStore.setState({ contextPanelByDirectory: {}, contextSurfaceZones: {} });
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  useDirectoryStore.setState({ currentDirectory: '/repo' });
  const { useSessionUIStore } = await import('@/sync/session-ui-store');
  useSessionUIStore.setState((state) => ({ currentSessionId: null, newSessionDraft: { ...state.newSessionDraft, open: false } }));

  useUIStore.getState().openContextPanelTab('/repo', {
    mode: 'chat',
    dedupeKey: 'session:ses-viewed',
    label: 'Viewed session',
    targetDirectory: '/repo',
  });

  host = document.createElement('div');
  const zone = document.createElement('div');
  document.body.append(host, zone);
  const { setZoneBody } = await import('../zoneHosts');
  setZoneBody('right', zone);
  root = createRoot(host);
  const { SyncProvider } = await import('@/sync/sync-context');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const apis = createWebAPIs();
  const theme = getDefaultTheme(false);
  const themeContext: ThemeContextValue = {
    currentTheme: theme, availableThemes: [theme], customThemeIds: [], setTheme: () => { }, customThemesLoading: false,
    reloadCustomThemes: async () => { }, importTheme: async () => theme, deleteImportedTheme: async () => { },
    isSystemPreference: false, setSystemPreference: () => { }, themeMode: 'light', setThemeMode: () => { },
    lightThemeId: theme.metadata.id, darkThemeId: theme.metadata.id, setLightThemePreference: () => { }, setDarkThemePreference: () => { },
  };
  const { ContextSurfacePanes } = await import('../ContextSurfacePanes');
  const fileTabCloseGuard = React.createRef<null>();
  const fileTabSelectionGuard = React.createRef<null>();
  await act(async () => root.render(React.createElement(I18nProvider, null,
    React.createElement(ThemeSystemContext.Provider, { value: themeContext },
      React.createElement(RuntimeAPIContext.Provider, { value: apis },
        React.createElement(SyncProvider, {
          directory: '/repo',
          children: React.createElement(ContextSurfacePanes, { fileTabCloseGuard, fileTabSelectionGuard }),
        }),
      ),
    ),
  )));
});

afterEach(async () => {
  await act(async () => root.unmount());
  restoreTimers();
  restoreFocus();
  restoreFetch();
  const { useZoneHostsStore } = await import('../zoneHosts');
  useZoneHostsStore.setState({ body: { left: null, right: null, bottom: null } });
  await dom.happyDOM.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  originals.clear();
});

const drainMicrotasks = async (): Promise<void> => {
  for (let index = 0; index < 50; index += 1) await Promise.resolve();
};

test('no viewed-marking interval runs while the window is blurred, and focus starts one shared ticker', async () => {
  focused = false;
  const { useUIStore } = await import('@/stores/useUIStore');
  await act(async () => {
    useUIStore.getState().closeContextPanelTab('/repo', useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.find((tab) => tab.mode === 'chat')?.id ?? '');
  });
  await drainMicrotasks();
  viewPosts.length = 0;
  const baseline = liveViewedIntervals().length;
  await act(async () => {
    useUIStore.getState().openContextPanelTab('/repo', {
      mode: 'chat',
      dedupeKey: 'session:ses-viewed',
      label: 'Viewed session',
      targetDirectory: '/repo',
    });
  });
  await drainMicrotasks();
  expect(liveViewedIntervals().length).toBe(baseline);
  expect(viewPosts).toEqual([]);

  focused = true;
  await act(async () => {
    dom.window.dispatchEvent(new dom.Event('focus'));
  });
  await drainMicrotasks();
  expect(liveViewedIntervals().length).toBe(1);
  expect(viewPosts).toEqual(['ses-viewed']);

  await act(async () => {
    focused = false;
    dom.window.dispatchEvent(new dom.Event('blur'));
  });
  expect(liveViewedIntervals().length).toBe(0);
});

test('the viewed ticker stops when the chat pane unmounts', async () => {
  expect(liveViewedIntervals().length).toBe(1);
  const { useUIStore } = await import('@/stores/useUIStore');
  await act(async () => {
    useUIStore.getState().closeContextPanelTab('/repo', useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.find((tab) => tab.mode === 'chat')?.id ?? '');
  });
  expect(liveViewedIntervals().length).toBe(0);
});
