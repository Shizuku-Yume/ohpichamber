import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { plugin } from 'bun';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { ThemeContextValue } from '@/contexts/theme-system-context';

// Expand Vite's eager asset glob for Bun, so the bundled logos are there as in the app.
plugin({
  name: 'provider-logo-assets',
  setup(build) {
    build.onLoad({ filter: /useProviderLogo\.ts$/ }, ({ path }) => {
      const folder = resolve(dirname(path), '../assets/provider-logos');
      const logos = Object.fromEntries(readdirSync(folder).filter((name) => name.endsWith('.svg'))
        .map((name) => [`../assets/provider-logos/${name}`, pathToFileURL(resolve(folder, name)).href]));
      const contents = readFileSync(path, 'utf8').replace(/import\.meta\.glob<string>\([\s\S]*?\);/, `${JSON.stringify(logos)};`);
      return { contents, loader: 'ts' };
    });
  },
});

const browser = new Window({ url: 'http://localhost/' });
const globals = {
  window: browser, document: browser.document, navigator: browser.navigator,
  localStorage: browser.localStorage, Event: browser.Event, CustomEvent: browser.CustomEvent,
  Node: browser.Node, Text: browser.Text, Element: browser.Element, HTMLElement: browser.HTMLElement,
  Document: browser.Document, DocumentFragment: browser.DocumentFragment,
  ShadowRoot: browser.ShadowRoot, MutationObserver: browser.MutationObserver, SVGElement: browser.SVGElement,
  ResizeObserver: browser.ResizeObserver, getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser), cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const previousGlobals = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });

// Bun's own fetch rejects a relative URL, and nothing here serves one: the API
// base must be absolute so the mock below sees every request the stores fire.
(browser as unknown as { __OHPICHAMBER_API_BASE_URL__: string }).__OHPICHAMBER_API_BASE_URL__ = 'http://localhost';

// Dynamic imports, not static ones: react-dom decides at load whether it runs
// in a browser, and the stores read localStorage at creation — both must load
// after the happy-dom globals above exist.
const { createRoot } = await import('react-dom/client');
const { ThemeSystemContext } = await import('@/contexts/theme-system-context');
const { getDefaultTheme } = await import('@/lib/theme/themes');
const { useUIStore } = await import('@/stores/useUIStore');
const { useConfigStore } = await import('@/stores/useConfigStore');
const { ProviderLogo } = await import('./ProviderLogo');

const requests: string[] = [];
let answer: () => Response | Promise<Response> = () => new Response(new Blob(['png']), { status: 200, headers: { 'Content-Type': 'image/png' } });
// SAFETY: the logo loader only calls fetch(input, init) and reads the Response; `preconnect` is never used.
// Installed once before the stores load: their bootstrapping fires its own requests, absorbed by the generic answer below.
globalThis.fetch = (async (input: RequestInfo | URL) => {
  // Path and query only: another test file in the same run may leave a runtime base URL configured.
  const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
  if (url.pathname.startsWith('/api/provider/')) {
    requests.push(`${url.pathname}${url.search}`);
    const response = await answer();
    // The object URL cache keys on content in happy-dom, so distinct files need distinct
    // bytes for their URLs to differ; mix the path into a copy of the body.
    if (response.ok) {
      const body = new Blob([await response.blob(), url.pathname], { type: response.headers.get('content-type') ?? 'image/png' });
      return new Response(body, { status: response.status, headers: response.headers });
    }
    return response;
  }
  return Response.json({
    home: '/home', chatsRoot: '/managed/chats', directory: url.searchParams.get('directory') ?? '/repo',
    project: { directory: '/repo' }, data: [], files: [], hits: [], archives: [], actions: [],
    trusted: false, fingerprint: 'untrusted', items: [],
  });
}) as typeof fetch;

beforeEach(() => {
  requests.length = 0;
});


const unavailable = (): never => { throw new Error('not used'); };
const theme = getDefaultTheme(true);
const themeContext: ThemeContextValue = {
  currentTheme: theme, availableThemes: [theme], customThemeIds: [], customThemesLoading: false,
  setTheme: unavailable, reloadCustomThemes: unavailable, importTheme: unavailable,
  deleteImportedTheme: unavailable, isSystemPreference: false, setSystemPreference: unavailable,
  themeMode: 'dark', setThemeMode: unavailable, lightThemeId: getDefaultTheme(false).metadata.id,
  darkThemeId: theme.metadata.id, setLightThemePreference: unavailable, setDarkThemePreference: unavailable,
};
let root: Root | undefined;
let container: HTMLDivElement | undefined;
// Each test uses its own version, so the shared object URL cache never answers for another test.
let version = 1;

const render = async (element: React.ReactElement) => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<ThemeSystemContext.Provider value={themeContext}>{element}</ThemeSystemContext.Provider>);
  });
  // Let the fetch and blob settle: the chain fetch → blob → object URL → state
  // spans several macrotasks, and one flush can end before the object URL lands.
  for (let i = 0; i < 6; i++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
  return container;
};

const initialMetadata = useConfigStore.getState().modelsMetadata;

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  container?.remove();
  root = undefined;
  requests.length = 0;
  version += 1;
  answer = () => new Response(new Blob(['png']), { status: 200, headers: { 'Content-Type': 'image/png' } });
  useUIStore.setState({ customProviderIcons: {}, customProviderLogos: {} });
  useConfigStore.setState({ modelsMetadata: initialMetadata });
});
afterAll(() => {
  browser.close();
  for (const [name, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe('ProviderLogo precedence', () => {
  test('draws an uploaded logo over a chosen icon, in its own colours', async () => {
    useUIStore.setState({
      customProviderIcons: { acme: 'server' },
      customProviderLogos: { acme: { mime: 'image/png', updatedAt: version } },
    });
    const view = await render(<ProviderLogo providerId="acme" className="size-4" />);

    const image = view.querySelector('img');
    expect(image?.getAttribute('src')?.startsWith('blob:')).toBe(true);
    expect(image?.className).not.toContain('dark:invert');
    expect(view.querySelector('use')).toBeNull();
    expect(requests).toEqual([`/api/provider/acme/logo?v=${version}`]);
  });

  test('asks for an SVG in the theme variant', async () => {
    useUIStore.setState({ customProviderLogos: { 'campus-llm': { mime: 'image/svg+xml', updatedAt: version } } });
    await render(<ProviderLogo providerId="campus-llm" />);

    expect(requests).toEqual([`/api/provider/campus-llm/logo?v=${version}&theme=dark`]);
  });

  test('an SVG arrives as a data: URL, so opening it in its own tab runs nothing on the app origin', async () => {
    answer = () => new Response(new Blob(['<svg/>']), { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
    useUIStore.setState({ customProviderLogos: { acme: { mime: 'image/svg+xml', updatedAt: version } } });
    const view = await render(<ProviderLogo providerId="acme" />);

    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('data:image/svg+xml;base64,')).toBe(true);
  });

  test('falls back to the chosen icon when the browser cannot draw the upload', async () => {
    useUIStore.setState({
      customProviderIcons: { acme: 'server' },
      customProviderLogos: { acme: { mime: 'image/svg+xml', updatedAt: version } },
    });
    const view = await render(<ProviderLogo providerId="acme" />);

    await act(async () => { view.querySelector('img')?.dispatchEvent(new Event('error')); });
    expect(view.querySelector('img')).toBeNull();
    expect(view.querySelector('use')?.getAttribute('href')).toBe('#oc-server');
  });

  test('falls back to the chosen icon when the uploaded logo cannot be read', async () => {
    answer = () => Response.json({ error: 'Provider logo not found' }, { status: 404 });
    useUIStore.setState({
      customProviderIcons: { acme: 'server' },
      customProviderLogos: { acme: { mime: 'image/png', updatedAt: version } },
    });
    const view = await render(<ProviderLogo providerId="acme" />);

    expect(view.querySelector('img')).toBeNull();
    expect(view.querySelector('use')?.getAttribute('href')).toBe('#oc-server');
  });

  test('ignoreCustomIcon shows the provider\'s own logo without asking for the upload', async () => {
    useUIStore.setState({ customProviderLogos: { anthropic: { mime: 'image/png', updatedAt: version } } });
    const view = await render(<ProviderLogo providerId="anthropic" ignoreCustomIcon />);

    expect(requests).toEqual([]);
    expect(view.querySelector('img')?.className).toContain('dark:invert');
  });

  test('a re-upload busts the cache: the new version is fetched, the old one never again', async () => {
    useUIStore.setState({ customProviderLogos: { acme: { mime: 'image/png', updatedAt: version } } });
    const view = await render(<ProviderLogo providerId="acme" />);
    expect(requests).toEqual([`/api/provider/acme/logo?v=${version}`]);

    const newer = version + 1000;
    await act(async () => {
      useUIStore.setState({ customProviderLogos: { acme: { mime: 'image/png', updatedAt: newer } } });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(requests).toEqual([`/api/provider/acme/logo?v=${version}`, `/api/provider/acme/logo?v=${newer}`]);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
  });

  test('removing the upload falls back to the next source without a reload', async () => {
    useUIStore.setState({
      customProviderIcons: { acme: 'cloud' },
      customProviderLogos: { acme: { mime: 'image/png', updatedAt: version } },
    });
    const view = await render(<ProviderLogo providerId="acme" />);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);

    await act(async () => {
      useUIStore.setState({ customProviderLogos: {} });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.querySelector('img')).toBeNull();
    expect(view.querySelector('use')?.getAttribute('href')).toBe('#oc-cloud');
  });
});
