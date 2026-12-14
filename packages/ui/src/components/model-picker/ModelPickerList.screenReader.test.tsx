import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { ComponentProps } from 'react';
import type { Root } from 'react-dom/client';
import type { ModelPickerProvider } from './ModelPickerList';
import type { Model } from '@ohpichamber/agent-contract';

// react-dom freezes canUseDOM/globalDocument at module evaluation, so a DOM
// must exist before it loads; the per-test Window below replaces this one.
const preloadWindow = new Window({ url: 'http://localhost' });
Object.assign(globalThis, {
  window: preloadWindow,
  document: preloadWindow.document,
  navigator: preloadWindow.navigator,
  localStorage: preloadWindow.localStorage,
  sessionStorage: preloadWindow.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ModelPickerList } = await import('./ModelPickerList');
const { I18nProvider } = await import('@/lib/i18n');
const { useModelPickerSectionsStore } = await import('@/stores/useModelPickerSectionsStore');

const makeModel = (provider: string, modelId: string, name: string): Model => ({
  modelId,
  provider,
  name,
  modalities: ['text'],
  contextWindow: 128000,
  maxOutputTokens: 4096,
  reasoningEffortSupported: false,
  reasoningOptions: [],
  variants: [],
  pricing: null,
});

const makeProvider = (providerId: string, name: string, models: Model[] = []): ModelPickerProvider => ({
  providerId,
  name,
  endpoint: null,
  protocol: null,
  authMethods: [],
  auth: { status: 'missing' },
  models,
});

let root: Root | null = null;
let restoreGlobals: () => void;
let restoreFetch: () => void;
const globals = new Map<string, PropertyDescriptor | undefined>();

const providers: ModelPickerProvider[] = [
  makeProvider('labsmall', 'Lab Small', [makeModel('labsmall', 'alpha', 'Alpha'), makeModel('labsmall', 'beta', 'Beta')]),
  makeProvider('labbig', 'Lab Big', Array.from({ length: 60 }, (_, index) => makeModel('labbig', `big-${index + 1}`, `Big Model ${index + 1}`))),
];
const favorite = { providerID: 'labsmall', modelID: 'beta', model: providers[0].models![1] };

const labels = {
  searchPlaceholder: 'Search models',
  list: 'Models',
  noResults: 'No models found',
  favorites: 'Favorites',
  recent: 'Recent',
  keyboardHint: 'navigate',
  favorite: 'Favorite',
  unfavorite: 'Unfavorite',
};

const renderPicker = async (props: Partial<ComponentProps<typeof ModelPickerList>> = {}) => {
  const host = document.createElement('div');
  document.body.append(host);
  const mounted = createRoot(host);
  root = mounted;
  await act(async () => {
    mounted.render(
      <I18nProvider>
        <ModelPickerList
          providers={providers}
          favoriteModels={[]}
          recentModels={[]}
          searchQuery=""
          onSearchQueryChange={() => { }}
          onSelect={() => { }}
          labels={labels}
          {...props}
        />
      </I18nProvider>,
    );
  });
  return host;
};

describe('ModelPickerList screen reader semantics', () => {
  beforeEach(() => {
    const dom = new Window({ url: 'http://localhost' });
    const domGlobals = {
      window: dom,
      document: dom.document,
      navigator: dom.navigator,
      location: dom.location,
      localStorage: dom.localStorage,
      Element: dom.Element,
      HTMLElement: dom.HTMLElement,
      HTMLButtonElement: dom.HTMLButtonElement,
      HTMLInputElement: dom.HTMLInputElement,
      SVGElement: dom.SVGElement,
      DOMRect: dom.DOMRect,
      getComputedStyle: dom.getComputedStyle.bind(dom),
      MutationObserver: dom.MutationObserver,
      Node: dom.Node,
      Event: dom.Event,
      CustomEvent: dom.CustomEvent,
      MouseEvent: dom.MouseEvent,
      PointerEvent: dom.PointerEvent,
      KeyboardEvent: dom.KeyboardEvent,
      IS_REACT_ACT_ENVIRONMENT: true,
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(cb, 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
      ResizeObserver: class { observe() { } unobserve() { } disconnect() { } },
      IntersectionObserver: class { observe() { } unobserve() { } disconnect() { } },
    };
    for (const [name, value] of Object.entries(domGlobals)) {
      globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve(new Response('{}', { status: 200 }));
    restoreFetch = () => { globalThis.fetch = originalFetch; };
    restoreGlobals = () => {
      for (const [name, descriptor] of globals.entries()) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
      globals.clear();
      restoreFetch();
    };
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    useModelPickerSectionsStore.setState({ collapsedSections: {} });
    document.body.innerHTML = '';
    restoreGlobals?.();
  });

  test('gives every section a role="group" and an accessible name', async () => {
    const host = await renderPicker({ favoriteModels: [favorite], recentModels: [favorite] });
    const groups = Array.from(host.querySelectorAll<HTMLElement>('[role="group"]'));
    expect(groups.length).toBeGreaterThanOrEqual(3);
    const names = groups.map((group) => group.getAttribute('aria-label'));
    expect(names).toContain(labels.favorites);
    expect(names).toContain(labels.recent);
    expect(names).toContain(providers[0].name);
  });

  test('jumping expands a provider, focuses search and selects the correct row after a collapsed group', async () => {
    const second = makeProvider('second', 'Lab Cloud', [makeModel('second', 'gamma', 'Gamma')]);
    useModelPickerSectionsStore.setState({ collapsedSections: { 'provider:labsmall': true, 'provider:second': true } });
    const picked: string[] = [];
    const host = await renderPicker({
      providers: [providers[0], second],
      providerOrder: ['labsmall', 'second'],
      favoriteModels: [favorite],
      onSelect: (entry) => picked.push(entry.modelId),
    });
    const rail = host.querySelector('[data-model-picker-rail]');
    const buttons = Array.from(rail!.querySelectorAll('button'));
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Favorites', 'Lab Small', 'Lab Cloud']);
    expect(buttons[1].textContent).toContain('Smal');
    expect(buttons[2].textContent).toContain('Clou');
    await act(async () => buttons[2].click());
    expect(buttons[2].getAttribute('aria-current')).toBe('true');
    const input = host.querySelector('input')!;
    expect(document.activeElement).toBe(input);
    const active = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent;
    expect(active()).toContain('Gamma');
    expect(host.querySelector('[aria-label="Lab Small"][role="group"] [role="option"]')).toBeNull();
    const press = async (key: string, ctrlKey = false) => act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true }));
    });
    await press('p', true);
    expect(active()).toContain('Beta');
    await press('ArrowDown');
    expect(active()).toContain('Gamma');
    await press('Enter');
    expect(picked).toEqual(['gamma']);
  });

  test('scrolling follows the visible group without changing the model selection', async () => {
    const host = await renderPicker({
      providers: [providers[0], makeProvider('second', 'Lab Cloud', [makeModel('second', 'gamma', 'Gamma')])],
      sectionRail: true,
      onSelect: () => { throw new Error('Scrolling selected a model'); },
    });
    const scroller = host.querySelector<HTMLElement>('.overlay-scrollbar-target')!;
    const current = () => host.querySelector('[data-model-picker-rail-section][aria-current]')?.getAttribute('aria-label');
    const groups = host.querySelectorAll<HTMLElement>('[data-model-section-key]');
    groups.forEach((group, index) => {
      group.getBoundingClientRect = () => new DOMRect(44, index * 120 - scroller.scrollTop, 300, 120);
    });
    expect(current()).toBe('Lab Small');
    await act(async () => {
      scroller.scrollTop = 125;
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(current()).toBe('Lab Cloud');
    await act(async () => {
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(current()).toBe('Lab Small');
  });

  test('an empty allowlist exposes no saved or provider rows', async () => {
    const host = await renderPicker({ favoriteModels: [favorite], allowedProviderIds: [], sectionRail: true });
    expect(host.querySelector('[data-model-picker-rail]')).toBeNull();
    expect(host.querySelector('[role="option"]')).toBeNull();
    expect(host.textContent).toContain(labels.noResults);
  });

  test('a restricted or filtered list cannot reorder providers or expose hidden choices', async () => {
    const host = await renderPicker({
      providers: [providers[0], makeProvider('second', 'Lab Cloud', [makeModel('second', 'gamma', 'Gamma')])],
      searchQuery: 'Lab',
      allowedProviderIds: ['labsmall', 'second'],
      hiddenModels: [{ providerID: 'labsmall', modelID: 'beta' }],
      onReorderProvider: () => { throw new Error('Filtered list changed the catalog order'); },
    });
    expect(host.querySelectorAll('[data-model-picker-rail-section]')).toHaveLength(2);
    expect(host.querySelector('[data-model-picker-rail-section][aria-roledescription]')).toBeNull();
    expect(host.querySelector('[role="listbox"]')?.textContent).not.toContain('Beta');
  });

  test('rail drag commits the full provider order exactly once without selecting a model', async () => {
    const ordered: string[][] = [];
    const picked: string[] = [];
    const host = await renderPicker({
      providers: [providers[0], makeProvider('hidden', 'Hidden'), makeProvider('other', 'Other', [makeModel('other', 'gamma', 'Gamma')])],
      providerOrder: ['other', 'hidden', 'labsmall'],
      onReorderProvider: (ids) => ordered.push(ids),
      onSelect: (item) => picked.push(item.modelId),
    });
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-model-picker-rail-section]'));
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Other', 'Lab Small']);
    // happy-dom has no layout. Supply two vertical DnD targets and a rail.
    buttons.forEach((button, index) => {
      const rect = () => new DOMRect(0, index * 40, 32, 32);
      button.getBoundingClientRect = rect;
      button.parentElement!.getBoundingClientRect = rect;
    });
    buttons[0].parentElement!.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 44, 80);
    const send = async (target: EventTarget, type: string, clientY: number) => act(async () => {
      target.dispatchEvent(new MouseEvent(type, { clientX: 8, clientY, bubbles: true, cancelable: true, button: 0 }));
    });
    await send(buttons[0], 'mousedown', 8);
    await send(document, 'mousemove', 22);
    await send(document, 'mousemove', 51);
    await send(document, 'mouseup', 51);
    expect(ordered).toEqual([['hidden', 'labsmall', 'other']]);
    expect(picked).toEqual([]);
  });

  test('inline effort uses the highlighted model and only the live catalog can offer Persistent', async () => {
    const model = makeModel('labsmall', 'beta', 'Beta');
    const supported = {
      ...model, reasoningEffortSupported: true,
      reasoningOptions: [{ reasoningEffort: 'persistent', label: 'Persistent', budgetTokens: null }],
    };
    const stale = { ...favorite, model: supported };
    const live = { ...supported, reasoningOptions: [{ reasoningEffort: 'max', label: 'Max', budgetTokens: null }] };
    const explicit = { ...supported, modelId: 'alpha', name: 'Alpha' };
    const routeOnly = { ...model, modelId: 'route', variants: [{ variant: 'persistent', label: 'Persistent', reasoningEffort: null }] };
    const steps: string[] = [];
    const host = await renderPicker({
      providers: [makeProvider('labsmall', 'Lab Small', [live, explicit, routeOnly])],
      favoriteModels: [stale],
      onVariantKey: (event, entry) => { steps.push(`${event.key}:${entry.modelId}`); return true; },
      onSelect: () => { throw new Error('Inline adjustment closed the picker'); },
    });
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-model-picker-thinking-button]'));
    expect(buttons).toHaveLength(3);
    expect(buttons[0].title).toContain('Max');
    expect(buttons[0].title).not.toContain('Persistent');
    expect(buttons[2].title).toContain('Persistent');
    expect(steps).toEqual([]);
    const input = host.querySelector('input')!;
    input.focus();
    await act(async () => buttons[2].click());
    expect(document.activeElement).toBe(input);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    });
    expect(steps).toEqual(['ArrowRight:alpha', 'ArrowLeft:alpha']);
  });
});
