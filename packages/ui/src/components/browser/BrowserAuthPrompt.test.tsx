import { afterAll, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';

import type { DesktopBridge } from '@/lib/desktopBridge';

const dom = new Window({ url: 'http://localhost/', width: 1280, height: 800 });
const originalGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  fetch: async (input: unknown) => Response.json(String(input).includes('/api/fs/home') ? { home: '/fixture' } : {}),
  Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement,
  Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent, ResizeObserver: dom.ResizeObserver,
  MutationObserver: dom.MutationObserver, getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  matchMedia: dom.matchMedia.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
afterAll(async () => {
  await dom.happyDOM.close();
  for (const [name, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const { createRoot } = await import('react-dom/client');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { I18nProvider } = await import('@/lib/i18n');
const control = await import('@/lib/browser/controlClient');
const { BrowserPane } = await import('./BrowserPane');

const request = {
  kind: 'request', requestId: '00000000-0000-4000-8000-000000000001', webContentsId: 42,
  origin: 'https://panel.test:8443', scheme: 'basic', retry: false,
};
const retry = { ...request, requestId: '00000000-0000-4000-8000-000000000002', scheme: 'digest', retry: true };
const dialog = () => document.querySelector('[data-slot="dialog-content"]');
const fields = () => Array.from(document.querySelectorAll<HTMLInputElement>('[data-slot="dialog-content"] input'));

const mount = async () => {
  const listeners = new Set<(message: unknown) => void>();
  const answers: Parameters<NonNullable<DesktopBridge['browserAuth']>['answer']>[] = [];
  const bridge: DesktopBridge = {
    invoke: async () => undefined,
    browserAuth: {
      listen: (handler) => {
        listeners.add(handler);
        return () => { listeners.delete(handler); };
      },
      answer: async (...args) => { answers.push(args); return true; },
    },
  };
  Object.assign(dom, { __OHPICHAMBER_ELECTRON__: { runtime: 'electron' }, __OHPICHAMBER_DESKTOP__: bridge });
  const register = spyOn(control, 'registerBrowserController').mockImplementation(() => () => {});
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = async (visible = true, ownerSessionId: string | null = null) => {
    await act(async () => root.render(
      <I18nProvider>
        <ThemeSystemProvider>
          <BrowserPane directory="/fixture" siteDirectory="/fixture" tabID="local" initialUrl="about:blank"
            ownerSessionId={ownerSessionId} visible={visible} />
        </ThemeSystemProvider>
      </I18nProvider>,
    ));
    const guest = document.querySelector('webview');
    if (!guest) throw new Error('Expected an attached browser pane');
    return Object.assign(guest, { getWebContentsId: () => 42 });
  };
  const guest = await render();
  const send = (message: unknown) => act(async () => {
    for (const listener of listeners) listener(message);
  });
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    register.mockRestore();
    expect(listeners.size).toBe(0);
  };
  return { register, guest, send, render, close, answers };
};

test('the owner signs in via app controls, not the guest or a DOM message, and agent input remains blocked', async () => {
  const pane = await mount();
  try {
    window.dispatchEvent(new CustomEvent('ohpichamber:browser-panel-auth', { detail: request }));
    await pane.send({ ...request, webContentsId: 1 });
    await pane.send({ ...request, origin: 'https://fixture@panel.test/private' });
    await pane.send({ ...request, scheme: 'unknown' });
    expect(dialog()).toBeNull();
    expect(pane.answers).toEqual([]);
    await pane.send(request);
    expect(dialog()?.textContent).toContain(request.origin);
    expect(dialog()?.textContent).toContain('HTTP Basic');
    expect(pane.guest.contains(dialog())).toBe(false);
    expect(pane.guest.parentElement?.hasAttribute('inert')).toBe(true);
    const [user, password] = fields();
    expect(password.type).toBe('password');
    user.value = 'fixture';
    password.value = 'inert-value';
    const controller = pane.register.mock.calls.at(-1)?.[0];
    if (!controller) throw new Error('Expected the browser controller');
    await act(async () => {
      await expect(controller.run('browser.capture', {})).rejects.toThrow('browser panel is busy');
    });
    expect(pane.answers).toEqual([]);
    await act(async () => { dialog()?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(); });
    expect(pane.answers).toEqual([[42, request.requestId, { username: 'fixture', password: 'inert-value' }]]);
    expect([user.value, password.value]).toEqual(['', '']);
    expect(dialog()).toBeNull();
    expect(pane.guest.parentElement?.hasAttribute('inert')).toBe(false);
    await pane.send({ ...retry, origin: 'http://panel.test' });
    expect(dialog()?.textContent).toContain('HTTP Digest');
    expect(dialog()?.textContent).toContain('not encrypted');
    expect(dialog()?.textContent).toContain('did not accept');
    expect(fields().map((field) => field.value)).toEqual(['', '']);
    await act(async () => { dialog()?.querySelector<HTMLButtonElement>('button[type="button"]')?.click(); });
    expect(pane.answers.at(-1)).toEqual([42, retry.requestId, null]);
    expect(dialog()).toBeNull();
  } finally {
    await pane.close();
  }
});

test('stale dismissals, switched tabs, agent-owned and hidden guests cannot reuse a response', async () => {
  const pane = await mount();
  try {
    await pane.send(request);
    const previous = fields()[1];
    previous.value = 'fixture-only';
    await pane.send(retry);
    expect(previous.value).toBe('');
    expect(fields()[1].value).toBe('');
    expect(pane.answers).toEqual([[42, request.requestId, null]]);
    await pane.send({ ...request, kind: 'dismiss' });
    expect(dialog()).not.toBeNull();
    await pane.send({ ...retry, kind: 'dismiss' });
    expect(dialog()).toBeNull();
    await pane.send(request);
    await pane.render(false);
    expect(dialog()).toBeNull();
    await pane.send(retry);
    expect(dialog()).toBeNull();
    await pane.render(true, 'agent-session');
    await pane.send(request);
    expect(dialog()).toBeNull();
    expect(pane.answers.slice(1)).toEqual([[42, request.requestId, null], [42, retry.requestId, null], [42, request.requestId, null]]);
    await pane.render();
    await pane.send(request);
    await act(async () => { pane.guest.dispatchEvent(new Event('did-navigate')); });
    expect(dialog()).toBeNull();
    await pane.send(retry);
  } finally {
    await pane.close();
  }
  expect(pane.answers.at(-1)).toEqual([42, retry.requestId, null]);
});
