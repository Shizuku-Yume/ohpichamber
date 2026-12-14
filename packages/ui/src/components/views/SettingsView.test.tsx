import { act } from 'react';
import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import type { Root } from 'react-dom/client';
import { HTMLDivElement as HappyDivElement, Window } from 'happy-dom';
import type { RuntimeAPIs } from '@/lib/api/types';

mock.module('@/components/chat/markdown/markdown-shiki.worker.ts?worker&url', () => ({ default: 'blob:test-shiki-worker' }));
mock.module('../chat/markdown/markdown-shiki.worker.ts?worker&url', () => ({ default: 'blob:test-shiki-worker' }));

// SAFETY: These navigation tests do not call any runtime API.
const runtime = { terminal: {} } as RuntimeAPIs;

const browser = new Window({ url: 'http://localhost' });
let root: Root;
const descriptors = new Map<string, PropertyDescriptor | undefined>();

for (const [key, value] of Object.entries({
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  customElements: browser.customElements,
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => clearTimeout(handle),
  getComputedStyle: browser.getComputedStyle.bind(browser),
})) {
  descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true });
}

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useUIStore } = await import('@/stores/useUIStore');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { SettingsView } = await import('./SettingsView');
const { MOBILE_SETTINGS_PAGES } = await import('@/apps/mobileSettingsNavigation');

let container: HappyDivElement;

beforeEach(() => {
  container = browser.document.createElement('div');
  browser.document.body.appendChild(container);
  const rootTarget = container as unknown as Element;
  root = createRoot(rootTarget);
  useUIStore.setState({
    settingsPage: 'general',
    isSettingsDialogOpen: true,
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

test('SettingsView renders the restored Behavior page in the agent navigation group', async () => {
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtime}>
        <I18nProvider>
          <SettingsView onClose={() => { }} forceMobile={false} />
        </I18nProvider>
      </RuntimeAPIContext.Provider>
    );
  });
  const buttonElements = Array.from(container.querySelectorAll('button'));
  const navTexts = buttonElements.map((b) => b.textContent?.trim() || '');

  // Behavior is restored next to OMP for global and project AGENTS.md rules.
  expect(navTexts.some((text) => text === 'Behavior')).toBe(true);

  // Verify OMP, Agents, Commands, MCP are present in navigation
  expect(navTexts.some((text) => text === 'OMP')).toBe(true);
  expect(navTexts.some((text) => text === 'Agents')).toBe(true);
  expect(navTexts.some((text) => text === 'Commands')).toBe(true);
  expect(navTexts.some((text) => text === 'MCP')).toBe(true);
});

test('SettingsView displays clarified OMP Plugins and Prompt Templates labels without a guest extensions entry', async () => {
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtime}>
        <I18nProvider>
          <SettingsView onClose={() => { }} forceMobile={false} />
        </I18nProvider>
      </RuntimeAPIContext.Provider>
    );
  });

  const buttonElements = Array.from(container.querySelectorAll('button'));
  const navTexts = buttonElements.map((b) => b.textContent?.trim() || '');
  // Verify clarified names in settings navigation
  expect(navTexts.some((text) => text === 'OMP Plugins')).toBe(true);
  expect(navTexts.some((text) => text === 'Prompt Templates')).toBe(true);

  // Verify old unclarified names are no longer used as standalone nav items
  expect(navTexts.includes('Extensions')).toBe(false);
  expect(navTexts.includes('Guest Extensions')).toBe(false);
  expect(navTexts.includes('Plugins')).toBe(false);
  expect(navTexts.includes('Snippets')).toBe(false);
});

test('the phone Settings list offers every page a deep link can open', async () => {
  useUIStore.setState({ settingsPage: 'home', isSettingsDialogOpen: true });
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtime}>
        <I18nProvider>
          <SettingsView onClose={() => { }} forceMobile initialMobileStage="nav" visiblePageSlugs={[...MOBILE_SETTINGS_PAGES]} />
        </I18nProvider>
      </RuntimeAPIContext.Provider>
    );
  });
  const navTexts = Array.from(container.querySelectorAll('button')).map((b) => b.textContent?.trim() || '');
  for (const page of ['Memory', 'Behavior', 'Projects', 'Remote instances', 'Tools', 'General']) {
    expect(navTexts.some((text) => text === page)).toBe(true);
  }
  // The phone has no hardware keyboard, so Shortcuts stays out of its list.
  expect(navTexts).not.toContain('Shortcuts');
});

test('a phone deep link to a page the list shows opens the page', async () => {
  useUIStore.setState({ settingsPage: 'memory', isSettingsDialogOpen: true });
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtime}>
        <I18nProvider>
          <SettingsView onClose={() => { }} forceMobile initialMobileStage="page-content" visiblePageSlugs={[...MOBILE_SETTINGS_PAGES]} />
        </I18nProvider>
      </RuntimeAPIContext.Provider>
    );
  });
  // The navigation stage is the list with a search field; the page is not.
  expect(container.querySelector('[data-settings-search]')).toBeNull();
});

test('a phone deep link to the keyboard-only Shortcuts page stays on the list', async () => {
  useUIStore.setState({ settingsPage: 'shortcuts', isSettingsDialogOpen: true });
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtime}>
        <I18nProvider>
          <SettingsView onClose={() => { }} forceMobile initialMobileStage="nav" visiblePageSlugs={[...MOBILE_SETTINGS_PAGES]} />
        </I18nProvider>
      </RuntimeAPIContext.Provider>
    );
  });
  expect(container.querySelector('[data-settings-search]')).not.toBeNull();
  expect(container.textContent).not.toContain('Customize keyboard shortcuts.');
});

test('search navigates with Ctrl+N/P and arrows without taking IME input or closing settings', async () => {
  const close = mock(() => {});
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtime}>
        <I18nProvider>
          <SettingsView onClose={close} forceMobile={false} />
        </I18nProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
  const input = container.querySelector('[data-settings-search]');
  if (!(input instanceof browser.HTMLInputElement)) throw new Error('Missing settings search');
  const press = async (key: string, options: ConstructorParameters<typeof browser.KeyboardEvent>[1] = {}) => {
    const event = new browser.KeyboardEvent('keydown', { key, ...options, bubbles: true, cancelable: true });
    await act(async () => { input.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  input.focus();
  expect(await press('n', { ctrlKey: true })).toBe(false);
  await act(async () => {
    Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set?.call(input, 'model');
    input.dispatchEvent(new browser.Event('input', { bubbles: true }));
  });
  const active = () => container.querySelector('button.oc-selected');
  const first = active();
  expect(first).not.toBeNull();
  expect(await press('n', { ctrlKey: true })).toBe(true);
  const second = active();
  expect(second).not.toBeNull();
  expect(second).not.toBe(first);
  expect(await press('ArrowUp')).toBe(true);
  expect(active()).toBe(first);
  expect(await press('ArrowDown')).toBe(true);
  expect(active()).toBe(second);
  expect(await press('p', { ctrlKey: true })).toBe(true);
  expect(active()).toBe(first);
  expect(await press('p', { ctrlKey: true })).toBe(true);
  expect(active()).not.toBe(first);
  expect(await press('n', { ctrlKey: true })).toBe(true);
  expect(active()).toBe(first);
  expect(await press('n', { ctrlKey: true, shiftKey: true })).toBe(false);
  expect(await press('Enter', { isComposing: true })).toBe(false);
  expect(active()).toBe(first);
  expect(browser.document.activeElement).toBe(input);
  const clear = container.querySelector('button[aria-label="Clear settings search"]');
  if (!(clear instanceof browser.HTMLButtonElement)) throw new Error('Missing clear action');
  await act(async () => clear.click());
  expect(input.value).toBe('');
  expect(close).not.toHaveBeenCalled();
});

test('phone navigation and the registered Back handler return to the page list before yielding to the shell', async () => {
  useUIStore.setState({ settingsPage: 'home' });
  let back: (() => boolean) | null = null;
  const pressBack = () => back?.();
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtime}>
        <I18nProvider>
          <SettingsView forceMobile visiblePageSlugs={['memory']} registerBackHandler={(handler) => { back = handler; }} />
        </I18nProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
  const memory = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Memory');
  if (!memory) throw new Error('Missing Memory page');
  await act(async () => memory.click());
  expect(useUIStore.getState().settingsPage).toBe('memory');
  expect(container.querySelector('[data-settings-search]')).toBeNull();

  await act(async () => { expect(pressBack()).toBe(true); });
  expect(container.querySelector('[data-settings-search]')).not.toBeNull();
  expect(pressBack()).toBe(false);
});
