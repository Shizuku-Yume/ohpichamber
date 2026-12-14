import { act } from 'react';
import { expect, spyOn, test } from 'bun:test';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import { I18nProvider } from '@/lib/i18n';
import { getRuntimeExtraHeadersSync } from '@/lib/runtime-auth';
import { getRuntimeSwitchRevision, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { loadMobileConnectionHeaders, useMobileConnection } from './mobileConnections';

type Connection = ReturnType<typeof useMobileConnection>;
type TestRequest = { url: string; method: string; headers: Headers; redirect?: RequestRedirect };

const withConnection = async (
  respond: (request: TestRequest) => Response,
  run: (connection: () => Connection, requests: TestRequest[], count: () => number) => Promise<void>,
) => {
  const dom = new Window({ url: 'http://localhost' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const requests: TestRequest[] = [];
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = { url: String(input), method: init?.method || 'GET', headers: new Headers(init?.headers), redirect: init?.redirect };
    requests.push(request);
    if (request.url.endsWith('/health')) return Response.json({ status: 'ok' });
    if (request.url.endsWith('/auth/url-token')) return Response.json({});
    return respond(request);
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let controller: ReturnType<typeof useMobileConnection> | undefined;
  let connected = 0;
  const Harness = () => {
    controller = useMobileConnection(() => { connected += 1; });
    return null;
  };
  const connection = () => {
    if (!controller) throw new Error('Connection controller not mounted');
    return controller;
  };
  try {
    await act(async () => root.render(<I18nProvider><Harness /></I18nProvider>));
    await run(connection, requests, () => connected);
  } finally {
    await act(async () => root.unmount());
    switchRuntimeEndpoint({ apiBaseUrl: '', clientToken: null });
    fetchSpy.mockRestore();
    await dom.happyDOM.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
};

test('password sign-in keeps proxy headers, editing clears them, and deletion removes the connection', async () => {
  await withConnection(({ method, headers }) => {
    if (headers.get('X-Proxy') !== 'secret') return new Response(null, { status: 403 });
    return Response.json(method === 'POST' ? { clientToken: 'issued-client-token' } : { authenticated: false });
  }, async (connection, requests, count) => {
    await act(async () => connection().connect({ url: 'https://protected.example', requestHeaders: { 'X-Proxy': 'secret', Authorization: 'wrong-token' } }));
    expect(connection().pendingConnection).not.toBeNull();
    expect(connection().connections).toHaveLength(1);
    const id = connection().connections[0].id;
    expect(connection().pendingConnection?.id).toBe(id);
    await act(async () => connection().submitPassword('password'));
    expect(connection().error).toBeNull();
    expect(count()).toBe(1);
    expect(connection().pendingConnection).toBeNull();
    expect(connection().connections).toHaveLength(1);
    expect(getRuntimeExtraHeadersSync()).toEqual({ 'x-proxy': 'secret' });
    const login = requests.find((request) => request.method === 'POST' && request.url.endsWith('/auth/session'));
    expect(login?.headers.get('X-Proxy')).toBe('secret');
    expect(login?.headers.get('Content-Type')).toBe('application/json');
    expect(login?.headers.has('Authorization')).toBe(false);
    expect(login?.redirect).toBe('error');
    expect(requests.filter((request) => request.url.endsWith('/health')).every((request) => request.headers.get('X-Proxy') === 'secret')).toBe(true);

    await act(async () => { await connection().saveConnection({ id, url: 'https://protected.example', label: 'Renamed', requestHeaders: {} }); });
    expect(await loadMobileConnectionHeaders(id)).toBeUndefined();
    expect(getRuntimeExtraHeadersSync()).toEqual({});
    await act(async () => { await connection().removeConnection(id); });
    expect(connection().connections).toHaveLength(0);
  });
});

const host = { url: 'https://protected.example' };
const locked = 'Sign in to unlock the tunnel first, then reconnect. The host password cannot unlock this tunnel.';

test.each([
  { name: 'locked session', status: 401, body: { authenticated: false, locked: true, tunnelLocked: true }, message: locked },
  { name: 'tunnel middleware', status: 401, body: { details: { tunnelLocked: true } }, message: locked },
  { name: 'throttled session', status: 429, body: { details: { retryAfter: 30 } }, message: 'Too many attempts. Try again in 30 s.' },
])('does not prompt for a host password on $name', async ({ status, body, message }) => {
  await withConnection(() => Response.json(body, { status }), async (connection, requests, count) => {
    const revision = getRuntimeSwitchRevision();
    await act(async () => connection().connect(host));
    expect(connection().pendingConnection).toBeNull();
    expect(connection().error).toBe(message);
    expect(connection().connections).toHaveLength(0);
    expect(requests.map((request) => request.method)).toEqual(['GET', 'GET']);
    expect(getRuntimeSwitchRevision()).toBe(revision);
    expect(count()).toBe(0);
  });
});

test.each([
  { name: 'lost response', reply: () => { throw new TypeError('network down'); }, message: 'Could not reach that OhPiChamber server.' },
  { name: 'wrong credentials', reply: () => new Response(null, { status: 401 }), message: 'Could not unlock that server. Check the password.' },
  { name: 'tunnel lock', reply: () => Response.json({ details: { reason: 'tunnel_locked' } }, { status: 403 }), message: locked },
  { name: 'throttling', reply: () => new Response(null, { status: 429 }), message: 'Too many attempts. Wait before trying again.' },
  { name: 'host error', reply: () => new Response(null, { status: 503 }), message: 'The host could not complete sign-in (HTTP 503). Try again later.' },
  { name: 'invalid response', reply: () => Response.json({}), message: 'The host did not return a valid sign-in response. Check the server address.' },
])('sign-in distinguishes $name without switching or retrying', async ({ reply, message }) => {
  await withConnection(({ method }) => method === 'GET' ? Response.json({ authenticated: false }, { status: 401 }) : reply(), async (connection, requests, count) => {
    const revision = getRuntimeSwitchRevision();
    await act(async () => connection().connect(host));
    expect(connection().pendingConnection).not.toBeNull();
    await act(async () => connection().submitPassword('synthetic-password'));
    expect(connection().error).toBe(message);
    expect(connection().pendingConnection === null).toBe(message === locked);
    expect(connection().isBusy).toBe(false);
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(1);
    expect(getRuntimeSwitchRevision()).toBe(revision);
    expect(count()).toBe(0);
  });
});

test('a confirmed direct browser session still connects by cookie without a client token', async () => {
  await withConnection(({ method }) => Response.json({ authenticated: method === 'POST' }), async (connection, _requests, count) => {
    await act(async () => connection().connect(host));
    await act(async () => connection().submitPassword('synthetic-password'));
    expect(connection().error).toBeNull();
    expect(connection().pendingConnection).toBeNull();
    expect(count()).toBe(1);
  });
});
