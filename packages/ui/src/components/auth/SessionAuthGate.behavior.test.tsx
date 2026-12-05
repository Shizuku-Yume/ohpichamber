import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

const dom = new Window({ url: 'http://localhost/' });

for (const [name, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  Node: dom.Node,
  Element: dom.Element,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  Event: dom.Event,
  MouseEvent: dom.MouseEvent,
  CustomEvent: dom.CustomEvent,
  KeyboardEvent: dom.KeyboardEvent,
  InputEvent: dom.InputEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';

let rejectSessionChecks = false;
let sessionAuthenticated = false;
let holdHomeRequests = false;
const pendingHomeReleases: Array<() => void> = [];
const defaultHomeAnswer = { home: '/home/test', chatsRoot: '/home/test/chats' };
let homeAnswer = defaultHomeAnswer;
const releaseHeldHomeRequests = () => {
  holdHomeRequests = false;
  const releases = pendingHomeReleases.splice(0);
  for (const release of releases) release();
};

type JsonObject = Record<string, string | number | boolean | null>;

const jsonResponse = (payload: JsonObject, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' },
});

const transportHandler = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = input instanceof Request ? input.url : input.toString();
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const path = url.startsWith('http') ? new URL(url).pathname : url.split('?')[0];

  if (path === '/auth/session' && method === 'GET') {
    if (rejectSessionChecks) throw new Error('offline');
    return sessionAuthenticated
      ? jsonResponse({ authenticated: true })
      : jsonResponse({ authenticated: false }, 401);
  }

  if (path === '/auth/session' && method === 'POST') {
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  if (path === '/auth/passkey/status') {
    return jsonResponse({ enabled: false, hasPasskeys: false, passkeyCount: 0, rpID: null });
  }

  if (path === '/api/fs/home') {
    if (holdHomeRequests) {
      const { promise, resolve } = Promise.withResolvers<Response>();
      pendingHomeReleases.push(() => resolve(jsonResponse(homeAnswer)));
      return promise;
    }
    return jsonResponse(homeAnswer);
  }

  return jsonResponse({});
};

installFakeRuntimeFetch(transportHandler);

// The DOM globals above must exist before react-dom evaluates its event
// system, and the fake transport before the modules under test first fetch;
// a static import cannot order either.
import type { Root } from 'react-dom/client';
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useDirectoryStore, ensureHomeDirectoryResolved } = await import('@/stores/useDirectoryStore');
const { useAuthSessionStore } = await import('@/lib/runtime-auth-expiry');
const { switchRuntimeEndpoint, getRuntimeKey } = await import('@/lib/runtime-switch');
const { resetUIStore } = await import('@/stores/test-support/uiStore');
const { I18nProvider } = await import('@/lib/i18n');
const { SessionAuthGate } = await import('./SessionAuthGate');

const HOME_RESOLUTION_WAIT_MS = 10_000;

type FakeTimer = { callback: () => void; delay: number };
let timers: Map<number, FakeTimer>;
let nextTimerId = 1;

const installFakeTimers = () => {
  nextTimerId = 1;
  timers = new Map();
  Object.assign(dom, {
    setTimeout: (callback: () => void, delay = 0) => {
      const id = nextTimerId++;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id?: number) => { if (id !== undefined) timers.delete(id); },
    setInterval: () => {
      const id = nextTimerId++;
      return id;
    },
    clearInterval: () => undefined,
  });
};

installFakeTimers();

const fireTimer = (predicate: (timer: FakeTimer) => boolean): boolean => {
  const entry = [...timers.entries()].find(([, timer]) => predicate(timer));
  if (!entry) return false;
  const [id, timer] = entry;
  timers.delete(id);
  timer.callback();
  return true;
};

const fireHomeResolutionDeadline = () => {
  if (!fireTimer((timer) => timer.delay === HOME_RESOLUTION_WAIT_MS)) {
    throw new Error('the home-resolution wait is not scheduled');
  }
};

const fireTransientRetry = () => fireTimer((timer) => timer.delay > 0 && timer.delay < HOME_RESOLUTION_WAIT_MS);

let root: Root | null = null;
let host: HTMLElement;

const flush = () => act(async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
});

const renderGate = async () => {
  await act(async () => {
    root?.render(<I18nProvider><SessionAuthGate><span>child</span></SessionAuthGate></I18nProvider>);
  });
  await flush();
};

const gateText = () => host.textContent ?? '';

type DesktopInvoke = (cmd: string, args?: Record<string, string | number | boolean>) => Promise<{ token: string } | null>;
const installDesktopBridge = (invoke: DesktopInvoke) => {
  Object.defineProperty(dom, '__OHPICHAMBER_ELECTRON__', {
    configurable: true,
    value: { runtime: 'electron' },
  });
  Object.defineProperty(dom, '__OHPICHAMBER_DESKTOP__', {
    configurable: true,
    value: { invoke },
  });
};

const clearDesktopBridge = () => {
  Reflect.deleteProperty(dom, '__OHPICHAMBER_ELECTRON__');
  Reflect.deleteProperty(dom, '__OHPICHAMBER_DESKTOP__');
};

const resetEndpointToLocal = () => {
  // Only a real switch may fire the endpoint-changed listeners: they re-queue
  // a home resolution that no drain can await deterministically.
  if (getRuntimeKey() === 'local') return;
  switchRuntimeEndpoint({ apiBaseUrl: 'http://localhost', runtimeKey: 'local', clientToken: null, requestHeaders: null });
};

const resetDirectoryStoreToUnknownHome = () => {
  useDirectoryStore.setState({
    currentDirectory: '',
    directoryHistory: [],
    historyIndex: -1,
    homeDirectory: '/',
    hasPersistedDirectory: false,
    isHomeReady: false,
    isSwitchingDirectory: false,
  });
};

const unmount = async () => {
  if (!root) return;
  const current = root;
  root = null;
  await act(async () => current.unmount());
  host.remove();
};

beforeEach(async () => {
  await unmount();
  rejectSessionChecks = false;
  sessionAuthenticated = false;
  releaseHeldHomeRequests();
  pendingHomeReleases.splice(0);
  homeAnswer = defaultHomeAnswer;
  useAuthSessionStore.setState({ state: 'ok' });
  resetUIStore();
  clearDesktopBridge();

  resetFakeRuntimeFetch();
  installFakeRuntimeFetch(transportHandler);
  installFakeTimers();

  dom.localStorage.clear();
  // persistResolvedHome mirrors the resolved home onto the window global,
  // where getDesktopHomeDirectory then answers it without any network fetch;
  // tests that hold the home fetch must not see that cache.
  Reflect.deleteProperty(dom, '__OHPICHAMBER_HOME__');
  resetEndpointToLocal();
  // A host-switching test leaves a re-queued home resolution behind; let it
  // finish before the store goes back to unknown.
  await act(async () => {
    await ensureHomeDirectoryResolved().catch(() => undefined);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
  resetDirectoryStoreToUnknownHome();

  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterAll(async () => {
  await unmount();
  resetFakeRuntimeFetch();
  await dom.happyDOM.close().catch(() => undefined);
});

const settleIntoErrorScreen = async () => {
  await flush();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (!fireTransientRetry()) break;
    await flush();
  }
  await flush();
};

describe('SessionAuthGate status-check failure behavior', () => {
  test('keeps non-desktop status-check rejection on the error screen', async () => {
    rejectSessionChecks = true;

    await renderGate();
    await settleIntoErrorScreen();

    expect(gateText()).toContain('Unable to reach server');
    expect(gateText()).not.toContain('Unlock OhPiChamber');
  });

  test('keeps desktop-shell status-check rejection on the error screen, never a guessed password prompt', async () => {
    installDesktopBridge(async () => null);
    rejectSessionChecks = true;

    await renderGate();
    await settleIntoErrorScreen();

    expect(gateText()).toContain('Unable to reach server');
    expect(gateText()).not.toContain('Unlock OhPiChamber');
    expect(gateText()).toContain('Switch instance');
  });

  test('a login that finds the session alive releases the expired state', async () => {
    sessionAuthenticated = true;

    await renderGate();
    expect(gateText()).toContain('child');
    expect(useAuthSessionStore.getState().state).toBe('ok');

    await act(async () => {
      useAuthSessionStore.getState().markReauthenticating();
    });
    await flush();

    expect(gateText()).toContain('child');
    expect(useAuthSessionStore.getState().state).toBe('ok');
  });

  test('keeps the app unmounted until the home directory is known after login', async () => {
    sessionAuthenticated = true;
    holdHomeRequests = true;

    await renderGate();
    expect(gateText()).not.toContain('child');
    expect(useDirectoryStore.getState().isHomeReady).toBe(false);

    await act(async () => {
      releaseHeldHomeRequests();
    });
    await flush();

    expect(useDirectoryStore.getState().isHomeReady).toBe(true);
    expect(gateText()).toContain('child');
  });

  test('a home resolution that never settles holds the app back only until the wait runs out', async () => {
    sessionAuthenticated = true;
    holdHomeRequests = true;

    await renderGate();
    expect(gateText()).not.toContain('child');

    fireHomeResolutionDeadline();
    await flush();

    expect(gateText()).toContain('child');
  });

  test('shows the app at once when the home directory is already known', async () => {
    sessionAuthenticated = true;
    holdHomeRequests = true;
    useDirectoryStore.setState({ isHomeReady: true, homeDirectory: '/home/test', currentDirectory: '/home/test' });

    await renderGate();

    expect(gateText()).toContain('child');
  });

  test('discards a password completion after switching to another host', async () => {
    let resolveLogin: (value: { token: string }) => void = () => {
      throw new Error('Password login did not start');
    };
    const invokeLog: string[] = [];
    installDesktopBridge((cmd) => {
      invokeLog.push(cmd);
      if (cmd === 'desktop_remote_password_login') {
        const { promise, resolve } = Promise.withResolvers<{ token: string }>();
        resolveLogin = resolve;
        return promise;
      }
      return Promise.resolve(null);
    });
    switchRuntimeEndpoint({ apiBaseUrl: 'https://host-a.example', runtimeKey: 'host:a' });
    sessionAuthenticated = false;

    await renderGate();
    expect(gateText()).toContain('Unlock OhPiChamber');

    const passwordInput = host.querySelector<HTMLInputElement>('input[type="password"]');
    if (!passwordInput) throw new Error('The locked gate has no password input');

    const valueSetter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set;
    if (!valueSetter) throw new Error('Missing input value setter');
    await act(async () => {
      valueSetter.call(passwordInput, 'password-a');
      passwordInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();

    const form = host.querySelector('form');
    if (!form) throw new Error('The gate has no password form');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(invokeLog).toContain('desktop_remote_password_login');

    await act(async () => {
      switchRuntimeEndpoint({ apiBaseUrl: 'https://host-b.example', runtimeKey: 'host:b' });
    });
    await act(async () => {
      resolveLogin({ token: 'token-a' });
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });

    expect(invokeLog).not.toContain('desktop_hosts_get');
    expect(invokeLog).not.toContain('desktop_hosts_set');
    expect(gateText()).not.toContain('child');
  });
});
