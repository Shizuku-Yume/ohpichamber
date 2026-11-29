import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement,
  Event: browser.Event, MutationObserver: browser.MutationObserver, getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser), cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
});

// Browser-dependent UI modules are intentionally loaded after the happy-dom
// globals are installed; a static import would evaluate them too early.

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ProviderAuthMethodsLoading } = await import('./ProviderAuthMethodsLoading');
const { ProviderApiKeyForm } = await import('./ProviderApiKeyForm');
const container = document.createElement('div');
document.body.appendChild(container);
let root: Root;

beforeEach(() => {
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.replaceChildren();
});
afterAll(() => browser.close());

test('while sign-in methods load, the section inertly holds the place of the API key form', async () => {
  await act(async () => root.render(
    <I18nProvider><ProviderAuthMethodsLoading reserveApiKey /></I18nProvider>,
  ));
  const reserved = container.querySelector('[data-reserved-space]');
  expect(reserved?.hasAttribute('inert')).toBe(true);
  expect(reserved?.getAttribute('aria-hidden')).toBe('true');
  // The placeholder matches the loaded form's shape, so the section keeps its
  // final height and the models below never move under a click.
  const inputs = reserved?.querySelectorAll('input').length ?? 0;
  const buttons = reserved?.querySelectorAll('button').length ?? 0;
  expect(inputs).toBeGreaterThan(0);
  expect(buttons).toBeGreaterThan(0);

  await act(async () => root.render(
    <I18nProvider><ProviderApiKeyForm writeCanonicalKey={async () => { }} /></I18nProvider>,
  ));
  expect(container.querySelectorAll('input').length).toBe(inputs);
  expect(container.querySelectorAll('button').length).toBe(buttons);
});

test('a provider without API key sign-in reserves no phantom card height', async () => {
  await act(async () => root.render(
    <I18nProvider><ProviderAuthMethodsLoading reserveApiKey={false} /></I18nProvider>,
  ));
  expect(container.querySelector('[data-reserved-space]')).toBe(null);
  expect(container.textContent).toContain('Loading authentication methods');
});
