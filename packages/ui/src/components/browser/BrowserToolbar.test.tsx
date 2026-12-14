import { afterAll, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act, useState } from 'react';
import { FILL_VIEWPORT, type BrowserViewport } from '@/lib/browser/viewport';

const dom = new Window({ url: 'http://localhost/' });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement,
  Node: dom.Node, ResizeObserver: dom.ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterAll(async () => {
  await dom.happyDOM.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { BrowserDeviceBar } = await import('./BrowserDeviceBar');
const { BrowserToolbar } = await import('./BrowserToolbar');

const input = (label: string) => {
  const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!field) throw new Error(`Missing ${label}`);
  return field;
};
const type = (field: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set?.call(field, value);
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
});

test('viewport fields share one shell and clamp each edit without changing the other dimension', async () => {
  const root = createRoot(document.body);
  function DeviceBar() {
    const [viewport, setViewport] = useState<BrowserViewport>(FILL_VIEWPORT);
    return <BrowserDeviceBar viewport={viewport} onViewportChange={setViewport} scale={1}
      panelSize={{ width: 820.2, height: 599.9 }} colorScheme="system" onColorSchemeChange={() => {}} />;
  }
  try {
    await act(async () => root.render(<I18nProvider><DeviceBar /></I18nProvider>));
    const width = input('Viewport width');
    const height = input('Viewport height');
    expect(width.parentElement).toBe(height.parentElement);
    expect([width.inputMode, height.inputMode]).toEqual(['numeric', 'numeric']);
    expect([width.placeholder, height.placeholder]).toEqual(['820', '600']);
    await type(width, '390');
    expect([width.value, height.value]).toEqual(['390', '600']);
    await type(height, '5000');
    expect([width.value, height.value]).toEqual(['390', '3840']);
    await type(width, '120');
    expect([width.value, height.value]).toEqual(['240', '3840']);
  } finally {
    await act(async () => root.unmount());
  }
});

test('address suggestions follow arrow and Ctrl navigation without submitting an IME candidate', async () => {
  const root = createRoot(document.body);
  const submitted: string[] = [];
  const suggestion = { url: 'https://example.org/docs', title: 'Docs', lastVisitedAt: 1 };
  function Toolbar() {
    const [address, setAddress] = useState('https://example.org/');
    return <BrowserToolbar address={address} onAddressChange={setAddress} onSubmit={(url) => submitted.push(url)}
      suggestions={[suggestion]} canGoBack={false} canGoForward={false} isLoading={false}
      onBack={() => {}} onForward={() => {}} onReload={() => {}} onOpenExternal={() => {}} />;
  }
  try {
    await act(async () => root.render(<I18nProvider><Toolbar /></I18nProvider>));
    const address = input('Browser address');
    const press = async (key: string, options: KeyboardEventInit = {}) => {
      const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
      await act(async () => { address.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    const selected = () => document.querySelector('[role="option"]')?.getAttribute('aria-selected');
    expect(address.getAttribute('aria-expanded')).toBe('false');
    expect(await press('n', { ctrlKey: true })).toBe(false);
    await act(async () => address.focus());
    expect(address.getAttribute('aria-expanded')).toBe('true');
    await type(address, 'example');
    expect(address.value).toBe('example');
    await press('ArrowDown');
    expect(selected()).toBe('true');
    await press('ArrowUp');
    expect(selected()).toBe('false');
    expect(await press('n', { ctrlKey: true })).toBe(true);
    expect(selected()).toBe('true');
    expect(await press('p', { ctrlKey: true })).toBe(true);
    expect(selected()).toBe('false');
    await press('n', { ctrlKey: true });
    await press('Enter', { isComposing: true });
    expect(submitted).toEqual([]);
    expect(selected()).toBe('true');
    await press('Enter');
    expect(submitted).toEqual([suggestion.url]);
    expect(address.getAttribute('aria-expanded')).toBe('false');
  } finally {
    await act(async () => root.unmount());
  }
});
