import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from '@/lib/runtime-url';

test('keeps a failed request distinct from Tunnel lock and an unconfigured password', async () => {
  const dom = new Window({ url: 'https://localhost/' });
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
    HTMLInputElement: dom.HTMLInputElement, CustomEvent: dom.CustomEvent, Event: dom.Event,
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  };
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  const previousFetch = globalThis.fetch;
  const previousResolver = getRuntimeUrlResolver();
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  Object.defineProperty(dom, 'isSecureContext', { configurable: true, value: true });
  configureRuntimeUrlResolver({ apiBaseUrl: 'https://localhost' });
  const empty = { enabled: false, hasPasskeys: false, passkeyCount: 0, rpID: null };
  const responses = [
    Response.json({}, { status: 503 }),
    Response.json({ ...empty, tunnelLocked: true }),
    Response.json(empty),
  ];
  globalThis.fetch = async (input) => {
    expect(String(input)).toBe('https://localhost/auth/passkey/status');
    const response = responses.shift();
    if (!response) throw new Error('Unexpected passkey request');
    return response;
  };

  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { PasskeySettings } = await import('./PasskeySettings');
  const node = document.createElement('div');
  document.body.appendChild(node);
  const root = createRoot(node);
  const render = async (key: number) => {
    await act(async () => {
      root.render(<I18nProvider><PasskeySettings key={key} /></I18nProvider>);
    });
  };

  try {
    await render(0);
    const retry = Array.from(node.querySelectorAll('button')).find((button) => button.textContent === 'Retry');
    expect(retry).toBeDefined();
    expect(node.textContent).not.toContain('Loading passkeys');
    expect(node.textContent).not.toContain('UI password lock');
    await act(async () => { retry?.click(); });
    expect(node.textContent).toContain('Passkey setup is not available through this tunnel');
    expect(node.textContent).not.toContain('UI password lock');
    await render(1);
    expect(node.textContent).toContain('UI password lock');
    expect(responses).toHaveLength(0);
  } finally {
    await act(async () => { root.unmount(); });
    globalThis.fetch = previousFetch;
    setRuntimeUrlResolver(previousResolver);
    await dom.happyDOM.close();
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
