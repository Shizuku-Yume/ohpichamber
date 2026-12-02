import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { plugin } from 'bun';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { ThemeContextValue } from '@/contexts/theme-system-context';
import type { InstalledGuest } from '@/lib/guests/types';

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
(browser as unknown as { __OPENCHAMBER_API_BASE_URL__: string }).__OPENCHAMBER_API_BASE_URL__ = 'http://localhost';

// Dynamic imports, not static ones: react-dom decides at load whether it runs
// in a browser, and the stores read localStorage at creation — both must load
// after the happy-dom globals above exist.
const { createRoot } = await import('react-dom/client');
const { ThemeSystemContext } = await import('@/contexts/theme-system-context');
const { getDefaultTheme } = await import('@/lib/theme/themes');
const { useUIStore } = await import('@/stores/useUIStore');
const { useConfigStore } = await import('@/stores/useConfigStore');
const { useGuestsStore } = await import('@/lib/guests/store');
const { preloadProviderLogos } = await import('@/hooks/useProviderLogo');
const { ProviderLogo } = await import('./ProviderLogo');

const requests: string[] = [];
let answer: () => Response | Promise<Response> = () => new Response(new Blob(['png']), { status: 200, headers: { 'Content-Type': 'image/png' } });
// SAFETY: the logo loader only calls fetch(input, init) and reads the Response; `preconnect` is never used.
// Installed once before the stores load: their bootstrapping fires its own requests, absorbed by the generic answer below.
globalThis.fetch = (async (input: RequestInfo | URL) => {
  // Path and query only: another test file in the same run may leave a runtime base URL configured.
  const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
  if (url.pathname.startsWith('/api/provider/') || url.pathname.startsWith('/api/guests/')) {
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
  useGuestsStore.setState({ guests: [] });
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
  test('a chosen icon outranks the upload, which is not even fetched', async () => {
    useUIStore.setState({
      customProviderIcons: { acme: 'server' },
      customProviderLogos: { acme: { mime: 'image/png', updatedAt: version } },
    });
    const view = await render(<ProviderLogo providerId="acme" className="size-4" />);

    expect(view.querySelector('img')).toBeNull();
    expect(view.querySelector('use')?.getAttribute('href')).toBe('#oc-server');
    expect(requests).toEqual([]);
  });

  test('draws an uploaded logo in its own colours when no icon is chosen', async () => {
    useUIStore.setState({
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

  test('falls through to the extension logo when the browser cannot draw the upload', async () => {
    useGuestsStore.setState({
      guests: [{
        id: 'logos', name: 'Logos', icon: 'window', capabilities: { requested: [], granted: [] }, source: 'path', version: String(version), providerLogos: { acme: 'acme.png' },
      }]
    });
    useUIStore.setState({
      customProviderLogos: { acme: { mime: 'image/svg+xml', updatedAt: version } },
    });
    const view = await render(<ProviderLogo providerId="acme" />);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
    expect(requests).toEqual([`/api/provider/acme/logo?v=${version}&theme=dark`]);

    await act(async () => { view.querySelector('img')?.dispatchEvent(new Event('error')); });
    for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(requests).toContain(`/api/guests/logos/acme.png?v=${version}.0`);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
  });

  test('the chosen icon still wins when the uploaded logo cannot be read', async () => {
    answer = () => Response.json({ error: 'Provider logo not found' }, { status: 404 });
    useUIStore.setState({
      customProviderIcons: { acme: 'server' },
      customProviderLogos: { acme: { mime: 'image/png', updatedAt: version } },
    });
    const view = await render(<ProviderLogo providerId="acme" />);

    expect(view.querySelector('use')?.getAttribute('href')).toBe('#oc-server');
    expect(requests).toEqual([]);
  });

  test('ignoreCustomIcon still shows the upload: it is the provider\'s own logo', async () => {
    useUIStore.setState({ customProviderLogos: { anthropic: { mime: 'image/png', updatedAt: version } } });
    const view = await render(<ProviderLogo providerId="anthropic" ignoreCustomIcon />);

    expect(requests).toEqual([`/api/provider/anthropic/logo?v=${version}`]);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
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
    useGuestsStore.setState({
      guests: [{
        id: 'logos', name: 'Logos', icon: 'window', capabilities: { requested: [], granted: [] }, source: 'path', version: String(version), providerLogos: { acme: 'acme.png' },
      }]
    });
    useUIStore.setState({
      customProviderLogos: { acme: { mime: 'image/png', updatedAt: version } },
    });
    const view = await render(<ProviderLogo providerId="acme" />);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
    expect(requests).toEqual([`/api/provider/acme/logo?v=${version}`]);

    await act(async () => {
      useUIStore.setState({ customProviderLogos: {} });
    });
    for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    // The upload is gone, so the extension logo behind it is fetched and drawn.
    expect(requests).toContain(`/api/guests/logos/acme.png?v=${version}.0`);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
  });
});

describe('ProviderLogo with an extension\'s logo', () => {
  const installLogos = (providerLogos: Record<string, string>, overrides: Partial<InstalledGuest> = {}) => {
    useGuestsStore.setState({
      guests: [{
        id: 'logos', name: 'Logos', icon: 'window', capabilities: { requested: [], granted: [] }, source: 'path', version: String(version), providerLogos, ...overrides,
      }]
    });
  };

  test('takes the place of the models.dev logo, in its own colours', async () => {
    installLogos({ acme: 'art/acme.png' });
    useConfigStore.setState({
      modelsMetadata: new Map([['acme/acme-1', { id: 'acme-1', providerId: 'acme' } as never]]),
    });
    const view = await render(<ProviderLogo providerId="acme" className="size-4" />);

    const image = view.querySelector('img');
    expect(image?.getAttribute('src')?.startsWith('blob:')).toBe(true);
    expect(image?.className).not.toContain('dark:invert');
    expect(requests).toEqual([`/api/guests/logos/art/acme.png?v=${version}.0`]);
  });

  test('asks for an SVG in the theme variant', async () => {
    installLogos({ acme: 'acme.svg' });
    await render(<ProviderLogo providerId="acme" />);

    expect(requests).toEqual([`/api/guests/logos/acme.svg?v=${version}.0&theme=dark`]);
  });

  test('an SVG from a package arrives as a data: URL too', async () => {
    answer = () => new Response(new Blob(['<svg/>']), { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
    installLogos({ acme: 'acme.svg' });
    const view = await render(<ProviderLogo providerId="acme" />);

    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('data:image/svg+xml;base64,')).toBe(true);
  });

  test('holds its place while the logo loads, without showing the models.dev one', async () => {
    let finish: (response: Response) => void = () => { };
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    answer = () => pending;
    installLogos({ acme: 'acme.png' });
    useConfigStore.setState({
      modelsMetadata: new Map([['acme/acme-1', { id: 'acme-1', providerId: 'acme' } as never]]),
    });
    const view = await render(<ProviderLogo providerId="acme" />);

    expect(view.querySelector('img')).toBeNull();
    expect(view.querySelector('span[aria-hidden]')).not.toBeNull();
    finish(new Response(new Blob(['png']), { status: 200, headers: { 'Content-Type': 'image/png' } }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
  });

  test('replaces a bundled logo, in its own colours', async () => {
    installLogos({ anthropic: 'own.png' });
    const view = await render(<ProviderLogo providerId="anthropic" />);

    const image = view.querySelector('img');
    expect(image?.getAttribute('src')?.startsWith('blob:')).toBe(true);
    expect(image?.className).not.toContain('dark:invert');
    expect(requests).toEqual([`/api/guests/logos/own.png?v=${version}.0`]);
  });

  test('the bundled logo comes back when the package file cannot be read', async () => {
    answer = () => new Response(null, { status: 404 });
    installLogos({ anthropic: 'own.png' });
    const view = await render(<ProviderLogo providerId="anthropic" />);

    expect(view.querySelector('img')?.getAttribute('src')).toContain('provider-logos/anthropic.svg');
  });

  test('an ID the app draws with that bundled logo follows it, as the usage card does', async () => {
    installLogos({ anthropic: 'own.png' });
    const view = await render(<ProviderLogo providerId="claude" />);

    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
    expect(requests).toEqual([`/api/guests/logos/own.png?v=${version}.0`]);
  });

  test('a logo named for the ID itself beats one named for what it aliases to', async () => {
    installLogos({ anthropic: 'own.png', claude: 'exact.png' });
    await render(<ProviderLogo providerId="claude" />);

    expect(requests).toEqual([`/api/guests/logos/exact.png?v=${version}.0`]);
  });

  test('the bundled logo stays on screen until the replacement arrives, when the catalog lands after it', async () => {
    let finish: (response: Response) => void = () => { };
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    answer = () => pending;
    const view = await render(<ProviderLogo providerId="anthropic" />);
    expect(view.querySelector('img')?.getAttribute('src')).toContain('provider-logos/anthropic.svg');

    await act(async () => { installLogos({ anthropic: 'own.png' }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(view.querySelector('img')?.getAttribute('src')).toContain('provider-logos/anthropic.svg');

    finish(new Response(new Blob(['png']), { status: 200, headers: { 'Content-Type': 'image/png' } }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
  });

  test('a paused extension draws nothing of its own', async () => {
    installLogos({ acme: 'acme.png' }, { enabled: false });
    const view = await render(<ProviderLogo providerId="acme" />);

    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:') ?? false).toBe(false);
    expect(requests).toEqual([]);
  });

  test('an upload outranks it, and it is not even fetched', async () => {
    installLogos({ acme: 'acme.png' });
    useUIStore.setState({ customProviderLogos: { acme: { mime: 'image/png', updatedAt: version } } });
    await render(<ProviderLogo providerId="acme" />);

    expect(requests).toEqual([`/api/provider/acme/logo?v=${version}`]);
  });

  test('so does a chosen icon', async () => {
    installLogos({ acme: 'acme.png' });
    useUIStore.setState({ customProviderIcons: { acme: 'cloud' } });
    const view = await render(<ProviderLogo providerId="acme" />);

    expect(view.querySelector('use')?.getAttribute('href')).toBe('#oc-cloud');
    expect(requests).toEqual([]);
  });

  test('pausing the extension gives the provider its previous logo back', async () => {
    installLogos({ anthropic: 'own.png' });
    const view = await render(<ProviderLogo providerId="anthropic" />);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);

    await act(async () => { installLogos({ anthropic: 'own.png' }, { enabled: false }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(view.querySelector('img')?.getAttribute('src')).toContain('provider-logos/anthropic.svg');
  });

  test('falls through to the bundled logo when the package image cannot be drawn', async () => {
    installLogos({ anthropic: 'own.png' });
    const view = await render(<ProviderLogo providerId="anthropic" />);
    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);

    await act(async () => { view.querySelector('img')?.dispatchEvent(new Event('error')); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(view.querySelector('img')?.getAttribute('src')).toContain('provider-logos/anthropic.svg');
  });

  test('ignoreCustomIcon still shows it: it is the provider\'s own logo', async () => {
    installLogos({ acme: 'acme.png' });
    useUIStore.setState({ customProviderIcons: { acme: 'cloud' } });
    const view = await render(<ProviderLogo providerId="acme" ignoreCustomIcon />);

    expect(view.querySelector('img')?.getAttribute('src')?.startsWith('blob:')).toBe(true);
  });

  test('an upload and an extension logo that both fail to draw settle on the bundled logo', async () => {
    installLogos({ anthropic: 'own.svg' });
    useUIStore.setState({ customProviderLogos: { anthropic: { mime: 'image/svg+xml', updatedAt: version } } });
    const view = await render(<ProviderLogo providerId="anthropic" />);
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    const upload = view.querySelector('img');
    await act(async () => { upload?.dispatchEvent(new Event('error')); });
    for (let i = 0; i < 6; i++) await settle();
    // The upload fell through to the extension logo: the extension's file was
    // fetched and is drawn now. (happy-dom deduplicates identical blob bytes into
    // one object URL, and the mock serves the same body for both, so the URL
    // identity itself is not a meaningful signal here — the request is.)
    const fromExtension = view.querySelector('img');
    expect(fromExtension?.getAttribute('src')?.startsWith('blob:')).toBe(true);
    expect(requests).toContain(`/api/guests/logos/own.svg?v=${version}.0&theme=dark`);

    await act(async () => { fromExtension?.dispatchEvent(new Event('error')); });
    for (let i = 0; i < 6; i++) await settle();
    expect(view.querySelector('img')?.getAttribute('src')).toContain('provider-logos/anthropic.svg');
  });

  test('a logo it replaces is not preloaded, bundled or from models.dev', () => {
    const preloaded: string[] = [];
    class RecordingImage {
      set src(value: string) { preloaded.push(value); }
    }
    Object.defineProperty(globalThis, 'Image', { configurable: true, writable: true, value: RecordingImage });
    installLogos({ 'logo-only-provider': 'a.png', google: 'b.png' });
    preloadProviderLogos(['logo-only-provider', 'google', 'anthropic']);
    Reflect.deleteProperty(globalThis, 'Image');

    expect(preloaded).toHaveLength(1);
    expect(preloaded[0]).toContain('provider-logos/anthropic.svg');
  });
});
