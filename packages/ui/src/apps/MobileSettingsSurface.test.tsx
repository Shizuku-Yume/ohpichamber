import { expect, jest, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';

import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { I18nProvider } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { createWebAPIs } from '../../../web/src/api/index';
import { MobileSettingsSurface } from './MobileSettingsSurface';
import type { MobileSettingsStage } from './mobileSettingsNavigation';

test('mobile chat defers Settings, lets a pending open close and restores deep-link Back ownership', async () => {
  const settings = require.resolve('@/components/views/SettingsView');
  await import('./MobileApp');
  expect(require.cache[settings]).toBeUndefined();

  const browser = new Window({ url: 'http://localhost/mobile.html' });
  const globals = {
    window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
    HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node, Event: browser.Event, KeyboardEvent: browser.KeyboardEvent,
    CustomEvent: browser.CustomEvent, ResizeObserver: browser.ResizeObserver,
    requestAnimationFrame: browser.requestAnimationFrame.bind(browser), cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
    getComputedStyle: browser.getComputedStyle.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
  };
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  jest.useFakeTimers();
  Object.assign(browser, { setTimeout, clearTimeout });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const runtime = createWebAPIs();
  const original = useUIStore.getState();
  const back = createRef<() => boolean>();
  const register = (handler: (() => boolean) | null) => { back.current = handler; };
  const open = (stage: MobileSettingsStage) => act(() => root.render(
    <I18nProvider>
      <RuntimeAPIContext.Provider value={runtime}>
        <MobileSettingsSurface
          variant="fullscreen"
          initialMobileStage={stage}
          onClose={() => root.render(null)}
          registerBackHandler={register}
        />
      </RuntimeAPIContext.Provider>
    </I18nProvider>,
  ));
  const close = () => {
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Close settings"]');
    if (!button) throw new Error('Missing touch close button');
    act(() => button.click());
  };
  try {
    useUIStore.setState({ settingsPage: 'memory', isSettingsDialogOpen: false });
    open('nav');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(require.cache[settings]).toBeUndefined();
    act(() => { jest.advanceTimersByTime(300); });
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Loading...');
    expect(back.current).toBeNull();
    close();
    await act(async () => { await import('@/components/views/SettingsView'); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(back.current).toBeNull();

    open('page-content');
    await act(async () => { jest.advanceTimersByTime(300); });
    expect(require.cache[settings]).toBeDefined();
    expect(document.querySelector('[data-settings-view]')?.textContent).toContain('Memory');
    expect(document.querySelector('button[aria-label="Back to settings"]')).not.toBeNull();
    expect(document.querySelector('[data-settings-search]')).toBeNull();
    act(() => { expect(back.current?.()).toBe(true); });
    expect(document.querySelector('[data-settings-search]')).not.toBeNull();
    expect(back.current?.()).toBe(false);
    close();
    expect(back.current).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    open('nav');
    await act(async () => { jest.advanceTimersByTime(300); });
    expect(document.querySelector('[data-settings-search]')).not.toBeNull();
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(back.current).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    useUIStore.setState(original, true);
    jest.useRealTimers();
    await browser.happyDOM.close();
    for (const name of Object.keys(globals)) {
      const previous = descriptors[name];
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
