import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  Node: browser.Node,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  HTMLInputElement: browser.HTMLInputElement,
  HTMLTextAreaElement: browser.HTMLTextAreaElement,
  Event: browser.Event,
  MouseEvent: browser.MouseEvent,
  FocusEvent: browser.FocusEvent,
  CustomEvent: browser.CustomEvent,
  KeyboardEvent: browser.KeyboardEvent,
  PointerEvent: browser.PointerEvent,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  IntersectionObserver: class { observe() { } unobserve() { } disconnect() { } },
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
});

// React DOM and the app modules must evaluate after happy-dom installs the
// browser globals into globalThis, so they load dynamically at module scope.
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const runtimeFetchModule = await import('@/lib/runtime-fetch');
const uiModule = await import('@/components/ui');
const { OmpCommandRow } = await import('./OmpCommandRow');

type SerializedState = {
  state: string;
  launcherPath: string;
  binDir: string;
  otherOmpPath?: string;
  installedVersion?: string;
  runtimeVersion: string;
};

const problemResponse = (detail: string, status: number) => Response.json({
  type: 'urn:ohpichamber:problem:OPERATION_FAILED',
  title: 'Host operation failed',
  status,
  detail,
  code: 'OPERATION_FAILED',
  retryable: status >= 500,
}, { status });

const jsonResponse = (body: SerializedState | { readonly unexpected: true }, status = 200) =>
  Response.json(body, { status });

const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

describe('OmpCommandRow', () => {
  let host: HTMLDivElement;
  let root: Root;
  let fetchSpy: ReturnType<typeof spyOn>;
  let stateBody: SerializedState;
  let installResponder: (() => Response) | null;

  const render = async () => {
    await act(async () => {
      root.render(
        <I18nProvider>
          <OmpCommandRow />
        </I18nProvider>,
      );
    });
    await settle();
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    installResponder = null;
    stateBody = {
      state: 'absent',
      launcherPath: '/home/user/.local/bin/omp',
      binDir: '/home/user/.local/bin',
      runtimeVersion: '1.9.0',
    };
    fetchSpy = spyOn(runtimeFetchModule, 'runtimeFetch').mockImplementation(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/ohpichamber/omp-command/install') && installResponder !== null) {
        return installResponder();
      }
      if (url.includes('/api/ohpichamber/omp-command/state')) {
        return jsonResponse(stateBody);
      }
      return problemResponse('not found', 404);
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    fetchSpy.mockRestore();
  });

  const clickInstall = async (): Promise<void> => {
    const installButton = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Install');
    expect(installButton).toBeDefined();
    await act(async () => {
      installButton!.click();
    });
    await settle();
  };

  test('the outdated state advertises the runtime version a reinstall installs, not the installed one', async () => {
    stateBody = {
      state: 'outdated',
      launcherPath: '/home/user/.local/bin/omp',
      binDir: '/home/user/.local/bin',
      installedVersion: '1.8.0',
      runtimeVersion: '1.9.0',
    };
    await render();
    const text = host.textContent ?? '';
    expect(text).toContain('1.9.0');
    expect(text).not.toContain('1.8.0');
  });

  test('other-omp with our launcher still on disk offers removal', async () => {
    stateBody = {
      state: 'other-omp',
      launcherPath: '/home/user/.local/bin/omp',
      binDir: '/home/user/.local/bin',
      otherOmpPath: '/usr/local/bin/omp',
      installedVersion: '1.9.0',
      runtimeVersion: '1.9.0',
    };
    await render();
    const buttons = Array.from(host.querySelectorAll('button'));
    const labels = buttons.map((button) => button.textContent ?? '');
    expect(labels.some((label) => label.trim() === 'Remove')).toBe(true);
  });

  test('other-omp without our launcher offers no removal', async () => {
    stateBody = {
      state: 'other-omp',
      launcherPath: '/home/user/.local/bin/omp',
      binDir: '/home/user/.local/bin',
      otherOmpPath: '/usr/local/bin/omp',
      runtimeVersion: '1.9.0',
    };
    await render();
    const buttons = Array.from(host.querySelectorAll('button'));
    const labels = buttons.map((button) => button.textContent ?? '');
    expect(labels.some((label) => label.trim() === 'Remove')).toBe(false);
  });

  test('a failed install surfaces the server error through the error toast instead of crashing', async () => {
    const serverMessage = 'The OMP runtime copy at /x is missing or incomplete; wait for the app to finish preparing it before installing the omp command.';
    installResponder = () => problemResponse(serverMessage, 503);
    const errorSpy = spyOn(uiModule.toast, 'error').mockImplementation(() => 'error');
    try {
      await render();
      await clickInstall();
      expect(errorSpy).toHaveBeenCalledWith(serverMessage);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('a failed install without a server message falls back to the translated failure toast', async () => {
    installResponder = () => jsonResponse({ unexpected: true }, 503);
    const errorSpy = spyOn(uiModule.toast, 'error').mockImplementation(() => 'error');
    try {
      await render();
      await clickInstall();
      expect(errorSpy).toHaveBeenCalledWith('Could not install the `omp` command');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
