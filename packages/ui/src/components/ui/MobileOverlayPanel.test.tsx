import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { I18nProvider } from '@/lib/i18n';

const DOM_GLOBAL_NAMES = ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Event', 'KeyboardEvent', 'CustomEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'] as const;

let restoreGlobals: () => void;
let root: Root;

beforeEach(() => {
  const win = new Window({ url: 'http://localhost' });
  const previous = DOM_GLOBAL_NAMES.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const values = {
    window: win, document: win.document, navigator: win.navigator, Node: win.Node, Element: win.Element,
    HTMLElement: win.HTMLElement, Event: win.Event, KeyboardEvent: win.KeyboardEvent, CustomEvent: win.CustomEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const name of DOM_GLOBAL_NAMES) Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true });
  restoreGlobals = () => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    void win.happyDOM.close();
  };
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  restoreGlobals();
});

test('Escape that dismisses an IME candidate leaves the panel open, a clean one closes it', async () => {
  let closed = 0;
  await act(async () => root.render(
    <I18nProvider>
      <MobileOverlayPanel open title="Panel" onClose={() => { closed += 1; }}>
        <input />
      </MobileOverlayPanel>
    </I18nProvider>,
  ));
  const input = document.querySelector('input');
  if (!input) throw new Error('the panel did not render');
  const press = (init: KeyboardEventInit) => act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...init }));
  });

  await press({ isComposing: true });
  expect(closed).toBe(0);
  await press({});
  expect(closed).toBe(1);
});
