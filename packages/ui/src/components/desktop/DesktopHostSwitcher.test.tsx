import { afterAll, afterEach, beforeEach, expect, jest, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { DesktopHost, HostProbeResult } from '@/lib/desktopHosts';

const dom = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: dom, document: dom.document, navigator: dom.navigator,
  Node: dom.Node, Element: dom.Element, HTMLElement: dom.HTMLElement,
  Event: dom.Event, CustomEvent: dom.CustomEvent, MouseEvent: dom.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: dom.localStorage,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  getComputedStyle: dom.getComputedStyle.bind(dom),
});

const { useUIStore } = await import('@/stores/useUIStore');
const { resetUIStore } = await import('@/stores/test-support/uiStore');
resetUIStore();
useUIStore.setState({
  setSettingsDialogOpen() {},
  setSettingsPage() {},
});

mock.module('@/stores/useConfigStore', () => ({
  useConfigStore: (select: (state: unknown) => unknown) => select({ isConnected: true }),
}));
mock.module('@/components/ui', () => ({ toast: { error() {} } }));

const host: DesktopHost = {
  id: 'paired', label: 'Paired server', url: 'relay://server-1',
  apiUrl: 'http://192.0.2.10:3000', clientToken: 'paired-token',
  relay: { serverId: 'server-1', relayUrl: 'wss://relay.example/ws', hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: 'x' } },
};
const plain = { id: 'plain', label: 'Plain', url: 'https://plain.example' };
const sshHost = { id: 'ssh', label: 'Forward', url: 'https://forward.example' };
let plainStatus: HostProbeResult['status'] = 'unreachable';
let holdPlain: Promise<void> | null = null;
let plainCalls = 0;
let sshCalls = 0;
let localOrigin = 'http://localhost';
let background: Promise<void> | null = null;
const directOptions: unknown[] = [];
let directCalls = 0;
const switches: Array<{ relay?: unknown; apiBaseUrl: string }> = [];
let relayCalls = 0;

const desktop = await import('@/lib/desktop');
mock.module('@/lib/desktop', () => ({ ...desktop, isDesktopShell: () => true, isElectronShell: () => true }));
const hosts = await import('@/lib/desktopHosts');
mock.module('@/lib/desktopHosts', () => ({
  ...hosts,
  desktopHostsGet: async () => ({ hosts: [host, plain, sshHost], defaultHostId: 'local', localOrigin }),
  desktopSwitchToLocal: async () => false,
  desktopLocalClientTokenGet: async () => 'local-token',
  desktopHostProbe: async (url: string, options: unknown): Promise<HostProbeResult> => {
    if (url === plain.url) {
      plainCalls += 1;
      const status = plainStatus;
      if (holdPlain) await holdPlain;
      return { status, latencyMs: 4 };
    }
    if (url === sshHost.url) sshCalls += 1;
    if (url !== host.apiUrl) return { status: 'ok', latencyMs: 1 };
    directOptions.push(options);
    directCalls += 1;
    if (background && directCalls === 1) await background;
    return { status: 'wrong-service', latencyMs: 1 };
  },
  probeRelayDesktopHost: async () => { relayCalls += 1; return { status: 'ok', latencyMs: 2 }; },
}));
const ssh = await import('@/lib/desktopSsh');
mock.module('@/lib/desktopSsh', () => ({ ...ssh, desktopSshInstancesGet: async () => ({ instances: [sshHost] }), desktopSshStatus: async () => [] }));
const runtime = await import('@/lib/runtime-switch');
const switchOutsideMenu = runtime.switchRuntimeEndpoint;
mock.module('@/lib/runtime-switch', () => ({
  ...runtime, switchRuntimeEndpoint: (config: { relay?: unknown; apiBaseUrl: string }) => { switches.push(config); },
}));
mock.module('@/lib/desktopRelayRestore', () => ({ scheduleDesktopHostCandidateRefresh: () => undefined }));

const { I18nProvider } = await import('@/lib/i18n');
const { DesktopHostSwitcherDialog, DesktopHostSwitcherInline } = await import('./DesktopHostSwitcher');
const { getDesktopHostStatusSnapshot, isDesktopHostStatusPending, pruneDesktopHostStatuses } = await import('@/lib/desktopHostStatus');
beforeEach(() => {
  switches.length = 0;
  plainStatus = 'unreachable';
  localOrigin = 'http://localhost';
  holdPlain = null;
  plainCalls = 0;
  sshCalls = 0;
  directCalls = 0;
  directOptions.length = 0;
  relayCalls = 0;
  pruneDesktopHostStatuses([]);
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});
afterAll(async () => {
  await dom.happyDOM.close();
});

test('selecting a learned relay host during its background probe checks identity and falls back to relay', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const mounted = createRoot(container);
  const gate = Promise.withResolvers<void>();
  background = gate.promise;
  try {
    await act(async () => {
      mounted.render(<I18nProvider><DesktopHostSwitcherDialog open embedded onOpenChange={() => undefined} /></I18nProvider>);
    });
    expect(isDesktopHostStatusPending(host.id)).toBe(true);
    const row = [...container.querySelectorAll<HTMLElement>('[role="button"], button')]
      .find((element) => element.textContent?.includes(host.label));
    expect(row).toBeDefined();
    await act(async () => row!.click());
    expect(directCalls).toBe(2);
    expect(directOptions[1]).toMatchObject({ expectedServerId: host.relay!.serverId, clientToken: host.clientToken });
    expect(relayCalls).toBe(1);
    expect(switches).toHaveLength(1);
    expect(switches[0]?.relay).toEqual(host.relay);
  } finally {
    gate.resolve();
    background = null;
    await act(async () => mounted.unmount());
    container.remove();
  }
});

const button = (label: string) => Array.from(document.querySelectorAll('button'))
  .find((item) => item.getAttribute('aria-label') === label || item.textContent === label);

const click = async (label: string) => {
  const target = button(label);
  if (!target) throw new Error(`Missing button: ${label}`);
  await act(async () => target.click());
};

const advance = async (ms: number) => {
  await act(async () => { jest.advanceTimersByTime(ms); });
};

async function withMenu(run: (close: () => Promise<void>) => Promise<void>) {
  const container = document.createElement('div');
  document.body.append(container);
  const mounted = createRoot(container);
  const render = async (open: boolean) => {
    await act(async () => {
      mounted.render(<I18nProvider><DesktopHostSwitcherDialog open={open} embedded onOpenChange={() => {}} /></I18nProvider>);
    });
  };
  try {
    await render(true);
    await run(() => render(false));
  } finally {
    await act(async () => mounted.unmount());
    container.remove();
  }
}

test('plain rows recover while visible, without polling SSH or relay hosts or locking Refresh', async () => {
  await withMenu(async (close) => {
    const before = { directCalls, relayCalls, sshCalls };
    expect(button('Switch to Plain')?.textContent).toContain('Unreachable');
    plainStatus = 'ok';
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      await advance(5000);
      expect(plainCalls).toBe(1);
    } finally {
      Reflect.deleteProperty(document, 'visibilityState');
    }
    await advance(4999);
    expect(plainCalls).toBe(1);
    await advance(1);
    expect(button('Switch to Plain')?.textContent).toContain('Connected');
    const slow = Promise.withResolvers<void>();
    holdPlain = slow.promise;
    try {
      await advance(5000);
      expect(button('Refresh instances')?.disabled).toBe(false);
      expect(getDesktopHostStatusSnapshot().pendingHostIds.has(plain.id)).toBe(true);
      await advance(5000);
      expect(plainCalls).toBe(3);
      await click('Switch to Plain');
      expect(switches.map((entry) => entry.apiBaseUrl)).toEqual([plain.url]);
      expect(plainCalls).toBe(3);
    } finally {
      await act(async () => slow.resolve());
    }
    expect({ directCalls, relayCalls, sshCalls }).toEqual(before);
    await close();
    await advance(10_000);
    expect(plainCalls).toBe(3);
  });
});

test('a failed check keeps Retry and Switch to Local available, then retries the selected host only', async () => {
  await withMenu(async () => {
    await click('Switch to Plain');
    expect(document.body.textContent).toContain('Instance "Plain" is unreachable');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Switch to Local');
    expect(switches).toHaveLength(0);
    plainStatus = 'ok';
    await click('Retry');
    expect(plainCalls).toBe(3);
    expect(switches.map((entry) => entry.apiBaseUrl)).toEqual([plain.url]);
    expect(button('Retry')).toBeUndefined();
  });
});

test('Retry uses a newer successful background result, and Local is absent without a local server', async () => {
  localOrigin = '';
  await withMenu(async () => {
    await click('Switch to Plain');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Switch to Local');
    plainStatus = 'ok';
    await advance(5000);
    expect(button('Switch to Plain')?.textContent).toContain('Connected');
    await click('Retry');
    expect(plainCalls).toBe(3);
    expect(switches.map((entry) => entry.apiBaseUrl)).toEqual([plain.url]);
    expect(button('Retry')).toBeUndefined();
  });
});

test('an endpoint change revokes an unresolved selection and its late probe cannot switch back', async () => {
  const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 401 }));
  try {
    await withMenu(async () => {
      const slow = Promise.withResolvers<void>();
      plainStatus = 'ok';
      holdPlain = slow.promise;
      await click('Switch to Plain');
      expect(plainCalls).toBe(2);
      holdPlain = null;
      plainStatus = 'unreachable';
      await act(async () => {
        switchOutsideMenu({ runtimeKey: 'host:other', apiBaseUrl: 'https://other.example' });
        slow.resolve();
      });
      expect(switches).toHaveLength(0);
      expect(getDesktopHostStatusSnapshot().byHostId[plain.id]?.status).toBe('unreachable');
      expect(button('Retry')).toBeUndefined();
    });
  } finally {
    fetch.mockRestore();
  }
});

test('the inline entry opens a real switcher dialog and recovers via the shell-assisted Local fallback', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const mounted = createRoot(container);
  try {
    await act(async () => mounted.render(<I18nProvider><DesktopHostSwitcherInline /></I18nProvider>));
    expect(plainCalls).toBe(0);
    await click('Switch instance');
    await click('Switch to Plain');
    const local = Array.from(document.querySelectorAll('button')).find((item) => item.textContent === 'Switch to Local');
    if (!local) throw new Error('Missing local fallback');
    await act(async () => local.click());
    expect(switches).toHaveLength(1);
    expect(switches[0]).toMatchObject({ runtimeKey: 'local', apiBaseUrl: localOrigin, clientToken: 'local-token' });
    expect(button('Retry')).toBeUndefined();
    expect(button('Switch to Plain')).toBeUndefined();
    await advance(5000);
    expect(plainCalls).toBe(2);
  } finally {
    await act(async () => mounted.unmount());
    container.remove();
  }
});
