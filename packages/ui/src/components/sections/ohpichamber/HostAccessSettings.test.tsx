import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act, type ReactNode } from 'react';
import type { Root } from 'react-dom/client';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from '@/lib/runtime-url';
import { resetRuntimeFetchTransportForTests, setRuntimeFetchTransport } from '@/lib/runtime-fetch';
import { useDesktopRestartDrafts } from './desktopRestartDrafts';

let dom: Window;
let root: Root;
let host: HTMLDivElement;
let descriptors: Map<string, PropertyDescriptor | undefined>;
const previousResolver = getRuntimeUrlResolver();

beforeEach(async () => {
  dom = new Window({ url: 'https://localhost/' });
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
    HTMLInputElement: dom.HTMLInputElement, CustomEvent: dom.CustomEvent, Event: dom.Event,
    ResizeObserver: dom.ResizeObserver, MutationObserver: dom.MutationObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  };
  descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  configureRuntimeUrlResolver({ apiBaseUrl: 'https://localhost' });
  const { createRoot } = await import('react-dom/client');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  resetRuntimeFetchTransportForTests();
  setRuntimeUrlResolver(previousResolver);
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

const render = async (view: ReactNode) => {
  const { I18nProvider } = await import('@/lib/i18n');
  await act(async () => root.render(<I18nProvider>{view}</I18nProvider>));
};

const click = async (text: string) => {
  const button = Array.from(host.querySelectorAll('button')).find((node) => node.textContent?.trim() === text);
  expect(button).toBeDefined();
  await act(async () => button?.click());
};

const activeHost = {
  uiPasswordConfigured: true, uiPasswordSource: 'env-or-cli',
  listenHost: '::', listenPort: 4123, lanAccessActive: true,
  lanUrls: ['http://192.0.2.4:4123', 'http://[2001:db8::5]:4123'],
};

test('reports actual Web host state read-only; a failed read is not local-only or passwordless', async () => {
  const { DesktopNetworkSettings } = await import('./DesktopNetworkSettings');
  const calls: string[] = [];
  setRuntimeFetchTransport(async (input) => {
    calls.push(String(input));
    return calls.length === 1 ? Response.json({}, { status: 503 }) : Response.json({
      ...activeHost, desktopUiPassword: 'never-render', lanUrls: [...activeHost.lanUrls, 'https://name:never-render@example.org'],
    });
  });
  await render(<DesktopNetworkSettings />);
  expect(host.textContent).toContain('Could not read');
  expect(host.textContent).not.toContain('Local only');
  await click('Retry');
  expect(host.textContent).toContain('LAN access enabled');
  expect(host.textContent).toContain('[::]:4123');
  expect(host.textContent).toContain('environment variable or command line');
  for (const url of activeHost.lanUrls) expect(host.textContent).toContain(url);
  expect(host.innerHTML).not.toContain('never-render');
  expect(host.querySelector('input')).toBeNull();
  expect(calls).toEqual(Array(2).fill('https://localhost/api/config/settings?surface=web'));
});

test('missing runtime fields do not turn historical preferences into live network information', async () => {
  const { DesktopNetworkSettings } = await import('./DesktopNetworkSettings');
  setRuntimeFetchTransport(async () => Response.json({ hasDesktopUiPassword: false, desktopLanAccessEnabled: true }));
  await render(<DesktopNetworkSettings />);
  expect(host.textContent).toContain('Not reported by this host');
  expect(host.textContent).not.toContain('LAN access enabled');
  expect(host.textContent).not.toContain('Not enabled');
});

test('turning LAN off in an unsaved draft does not hide the active listener or publish a password', async () => {
  Object.assign(dom, { __OHPICHAMBER_ELECTRON__: { runtime: 'electron' } });
  const { DesktopNetworkSettings } = await import('./DesktopNetworkSettings');
  setRuntimeFetchTransport(async () => Response.json({
    ...activeHost, uiPasswordSource: 'desktop-setting', desktopLanAccessEnabled: true,
    hasDesktopUiPassword: true, desktopLanAccessActive: false,
  }));
  await render(<DesktopNetworkSettings />);
  const toggle = host.querySelector<HTMLElement>('[data-settings-item="sessions.desktop-lan-access"]');
  expect(toggle).not.toBeNull();
  await act(async () => toggle?.click());
  expect(host.textContent).toContain('Unsaved changes');
  expect(host.textContent).toContain('Enabled in desktop settings');
  expect(host.textContent).toContain(activeHost.lanUrls[0]);
  expect(useDesktopRestartDrafts.getState().patches.network).toEqual({ desktopLanAccessEnabled: false });
  await click('Discard changes');
  expect(host.textContent).not.toContain('Unsaved changes');
  expect(useDesktopRestartDrafts.getState().patches.network).toBeUndefined();
  expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('');
});

test('enabling LAN without a password stays allowed and discarding clears the draft cleanly', async () => {
  Object.assign(dom, { __OHPICHAMBER_ELECTRON__: { runtime: 'electron' } });
  const { DesktopNetworkSettings } = await import('./DesktopNetworkSettings');
  setRuntimeFetchTransport(async () => Response.json({
    desktopLanAccessEnabled: false, desktopLanAccessActive: false, hasDesktopUiPassword: false,
  }));
  await render(<DesktopNetworkSettings />);
  expect(host.textContent).toContain('Local only');
  await act(async () => host.querySelector<HTMLElement>('[data-settings-item="sessions.desktop-lan-access"]')?.click());
  expect(useDesktopRestartDrafts.getState().patches.network).toEqual({ desktopLanAccessEnabled: true });
  expect(useDesktopRestartDrafts.getState().blocked.network).toBe(false);
  expect(host.textContent).toContain('No desktop UI password is set');
  await click('Discard changes');
  expect(useDesktopRestartDrafts.getState().patches.network).toBeUndefined();
  expect(useDesktopRestartDrafts.getState().blocked.network).toBe(false);
});

test('a saved preference awaiting restart stays separate from the active listener', async () => {
  Object.assign(dom, { __OHPICHAMBER_ELECTRON__: { runtime: 'electron' } });
  const { DesktopNetworkSettings } = await import('./DesktopNetworkSettings');
  setRuntimeFetchTransport(async () => Response.json({
    ...activeHost, desktopLanAccessEnabled: false, hasDesktopUiPassword: true,
  }));
  await render(<DesktopNetworkSettings />);
  expect(host.textContent).toContain('Saved · Restart required');
  expect(host.textContent).toContain(activeHost.lanUrls[0]);
  expect(host.textContent).not.toContain('Unsaved changes');
});

const refusal = (reason: string) => Response.json({
  type: 'urn:ohpichamber:problem:FORBIDDEN', title: 'Forbidden', detail: 'Access denied',
  status: 403, code: 'FORBIDDEN', retryable: false, details: { reason },
}, { status: 403 });

test('tunnel read retries never start a tunnel; lock and password errors have distinct recovery', async () => {
  const { TunnelSettings } = await import('./TunnelSettings');
  let reads = 0;
  let starts = 0;
  setRuntimeFetchTransport(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/config/settings') return Response.json({ tunnelProvider: 'cloudflare' });
    if (path.endsWith('/providers')) return Response.json({ providers: [{ provider: 'cloudflare' }] });
    if (path.endsWith('/check')) return Response.json({ available: true });
    if (path.endsWith('/status')) {
      reads += 1;
      if (reads === 1) return Response.json({}, { status: 503 });
      if (reads === 2) return refusal('tunnel_locked');
      return Response.json({ active: false, url: null, mode: 'quick' });
    }
    if (path.endsWith('/start')) {
      starts += 1;
      return refusal('ui_password_required');
    }
    throw new Error('Unexpected endpoint');
  });
  await render(<TunnelSettings />);
  expect(host.textContent).toContain('Failed to check tunnel availability');
  await click('Retry');
  expect(host.textContent).toContain('Tunnel access is locked');
  await click('Retry');
  expect(starts).toBe(0);
  await click('Start tunnel');
  expect(starts).toBe(1);
  expect(host.textContent).toContain('Set a UI password');
  expect(host.textContent).toContain('Open network settings');
});

test('switching type after a failed read and retry never writes the saved preset list', async () => {
  const { TunnelSettings } = await import('./TunnelSettings');
  const { invalidateSettingsCache } = await import('@/lib/persistence');
  invalidateSettingsCache();
  let reads = 0;
  const writes: unknown[] = [];
  const saved = Promise.withResolvers<void>();
  const starts: string[] = [];
  const preset = { id: 'saved', name: 'Saved preset', hostname: 'saved.example' };
  setRuntimeFetchTransport(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/settings')) {
      if (init?.method === 'PUT') {
        writes.push(JSON.parse(String(init.body)));
        saved.resolve();
        return Response.json({ tunnelMode: 'managed-remote' });
      }
      return Response.json({ tunnelProvider: 'cloudflare', tunnelMode: 'quick' });
    }
    if (path.endsWith('/providers')) return Response.json({ providers: [{ provider: 'cloudflare' }] });
    if (path.endsWith('/check')) return Response.json({ available: true });
    if (path.endsWith('/status')) {
      reads += 1;
      return reads === 1 ? Response.json({ active: false }, { status: 503 })
        : Response.json({ active: false, mode: 'quick', managedRemoteTunnelPresets: [preset] });
    }
    if (path.endsWith('/start')) starts.push(path);
    throw new Error('Unexpected endpoint');
  });
  await render(<TunnelSettings />);
  expect(host.textContent).toContain('Failed to check tunnel availability');
  expect(host.querySelector('[data-settings-item="tunnel.type"]')).toBeNull();
  expect(writes).toEqual([]);
  await click('Retry');
  await click('Managed remote');
  await act(async () => { await saved.promise; });
  expect(writes).toEqual([{ tunnelMode: 'managed-remote' }]);
  expect(host.textContent).toContain(preset.name);
  expect(starts).toEqual([]);
  invalidateSettingsCache();
});

test('tunnel settings display reported lifetimes and distinguish revoked and expired access without writes', async () => {
  const { TunnelSettings } = await import('./TunnelSettings');
  const now = Date.now();
  const session = { mode: 'serve', createdAt: now - 120000, lastSeenAt: now - 60000 };
  const writes: string[] = [];
  setRuntimeFetchTransport(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (init?.method && init.method !== 'GET') writes.push(path);
    if (path.endsWith('/settings')) return Response.json({});
    if (path.endsWith('/providers')) return Response.json({ providers: [] });
    if (path.endsWith('/check')) return Response.json({ available: true });
    if (path.endsWith('/status')) return Response.json({
      active: false,
      ttlConfig: { bootstrapTtlMs: 7200000, sessionTtlMs: 43200000 },
      activeSessions: [
        { ...session, sessionId: 'old', status: 'active', expiresAt: now - 60000 },
        { ...session, sessionId: 'removed', status: 'inactive', inactiveReason: 'tunnel-revoked', expiresAt: now + 60000 },
      ],
    });
    throw new Error('Unexpected endpoint');
  });
  await render(<TunnelSettings />);
  const lifetime = host.querySelector('[data-settings-item="tunnel.ttl"]');
  expect(lifetime?.textContent).toContain('2h');
  expect(lifetime?.textContent).toContain('12h');
  expect(host.textContent).toContain('Inactive (Expired)');
  expect(host.textContent).toContain('Inactive (Revoked)');
  expect(writes).toEqual([]);
});

test('an unavailable tunnel provider must pass a new check before starting', async () => {
  const { TunnelSettings } = await import('./TunnelSettings');
  let checks = 0;
  setRuntimeFetchTransport(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/providers')) return Response.json({ providers: [{ provider: 'cloudflare' }] });
    if (path.endsWith('/check')) return Response.json({ available: ++checks > 1, provider: 'cloudflare' });
    if (path.endsWith('/status')) return Response.json({ active: false, url: null, mode: 'quick' });
    if (path.endsWith('/settings')) return Response.json({ tunnelProvider: 'cloudflare' });
    throw new Error('Unexpected endpoint');
  });
  await render(<TunnelSettings />);
  const start = () => Array.from(host.querySelectorAll('button')).find((node) => node.textContent === 'Start tunnel');
  expect(start()?.disabled).toBe(true);
  await click('Retry');
  expect(checks).toBe(2);
  expect(start()?.disabled).toBe(false);
});

test('a missing password on a saved LAN preference does not block an unrelated app restart', async () => {
  Object.assign(dom, { __OHPICHAMBER_ELECTRON__: { runtime: 'electron' } });
  const { DesktopNetworkSettings } = await import('./DesktopNetworkSettings');
  setRuntimeFetchTransport(async () => Response.json({
    desktopLanAccessEnabled: true, desktopLanAccessActive: false, hasDesktopUiPassword: false,
    desktopLanAccessBlockedReason: 'missing-password', uiPasswordSource: 'none', uiPasswordConfigured: false,
  }));
  await render(<DesktopNetworkSettings />);
  expect(host.textContent).toContain('Local only');
  expect(host.textContent).not.toContain('Restart required');
  expect(useDesktopRestartDrafts.getState().blocked.network).toBe(false);
  expect(useDesktopRestartDrafts.getState().patches.network).toBeUndefined();
});
