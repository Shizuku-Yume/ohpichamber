import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import type { Root } from 'react-dom/client';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Element: browser.Element, HTMLElement: browser.HTMLElement, Node: browser.Node, NodeList: browser.NodeList, HTMLInputElement: browser.HTMLInputElement,
  Event: browser.Event, CustomEvent: browser.CustomEvent, KeyboardEvent: browser.KeyboardEvent, MouseEvent: browser.MouseEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
// The picker's imports pull in app stores that load on import; none of that
// matters here, so their requests never answer.
globalThis.fetch = Object.assign(() => new Promise<Response>(() => {}), globalThis.fetch);

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { SourceBoardProjectPicker, SourceBoardRepositoryPicker } = await import('./SourceBoardPickers');
const repositories = ['/work/app', '/work/team/api'];

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('the repository picker names the chosen repository, or all of them', async () => {
  for (const sheet of [false, true]) {
    for (const [selected, shown] of [['/work/team/api', 'team/api'], [null, 'All repositories']] as const) {
      await act(async () => {
        root.render(
          <I18nProvider>
            <SourceBoardRepositoryPicker repositories={repositories} selected={selected} root="/work" allAvailable onSelect={() => {}} sheet={sheet} />
          </I18nProvider>,
        );
      });
      expect(host.textContent).toContain(shown);
      expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Repository');
    }
  }
});

async function openPicker() {
  const trigger = host.querySelector('button');
  if (!trigger) throw new Error('Missing picker trigger');
  await act(async () => { trigger.focus(); trigger.click(); });
  const input = document.querySelector('input');
  if (!input) throw new Error('Missing search input');
  return { trigger, input };
}

async function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

async function search(input: HTMLInputElement, query: string) {
  Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set?.call(input, query);
  await act(async () => { input.dispatchEvent(new Event('input', { bubbles: true })); });
}

const options = () => Array.from(document.querySelectorAll('[role="option"]'), (item) => item.textContent);
const highlighted = () => document.querySelector('[role="option"][aria-selected="true"]')?.textContent;

test('repository navigation handles exact shortcuts, protects IME candidates and restores focus', async () => {
  const chosen: (string | null)[] = [];
  await act(async () => root.render(
    <I18nProvider>
      <SourceBoardRepositoryPicker repositories={repositories} selected="/work/app" root="/work" allAvailable onSelect={(repo) => chosen.push(repo)} />
    </I18nProvider>,
  ));
  const { trigger, input } = await openPicker();
  expect(document.activeElement === input).toBe(true);
  expect(options()).toEqual(['All repositories', 'app', 'team/api']);
  expect(highlighted()).toBe('app');
  expect(await press(input, 'n', { ctrlKey: true, altKey: true })).toBe(false);
  await press(input, 'ArrowDown', { isComposing: true });
  await press(input, 'Enter', { isComposing: true });
  await press(input, 'Escape', { isComposing: true });
  expect(chosen).toEqual([]);
  expect(highlighted()).toBe('app');
  await press(input, 'ArrowDown');
  expect(highlighted()).toBe('team/api');
  expect(await press(input, 'p', { ctrlKey: true })).toBe(true);
  expect(highlighted()).toBe('app');
  await press(input, 'ArrowUp');
  expect(highlighted()).toBe('All repositories');
  expect(await press(input, 'n', { ctrlKey: true })).toBe(true);
  expect(highlighted()).toBe('app');
  await press(input, 'Process', { ctrlKey: true, code: 'KeyN', isComposing: true });
  expect(highlighted()).toBe('team/api');
  await search(input, 'no-such-repository');
  expect(document.querySelector('[role="status"]')?.textContent).toBe('No repositories found');
  await search(input, 'team/api');
  expect(options()).toEqual(['team/api']);
  await press(input, 'Escape');
  expect(document.activeElement === trigger).toBe(true);
  expect(await press(trigger, 'n', { ctrlKey: true })).toBe(false);
  const reopened = await openPicker();
  expect(reopened.input.value).toBe('');
  await press(reopened.input, 'ArrowUp');
  await press(reopened.input, 'Enter');
  expect(chosen).toEqual([null]);
  expect(document.activeElement === trigger).toBe(true);
});

test('project search starts in sidebar order and selects by project ID after a path match', async () => {
  const { useProjectsStore } = await import('@/stores/useProjectsStore');
  const { useSessionDisplayStore } = await import('@/stores/useSessionDisplayStore');
  const projects = [{ id: 'one', path: '/apps/one', label: 'Alpha' }, { id: 'two', path: '/apps/二', label: 'Beta' }];
  const original = useProjectsStore.getState();
  const display = useSessionDisplayStore.getState();
  const chosen: string[] = [];
  useProjectsStore.setState({ projects, manualProjectOrder: ['two', 'one'] });
  useSessionDisplayStore.setState({ projectSortOrder: 'manual' });
  const renderPicker = (sheet: boolean) => act(async () => root.render(
    <ThemeSystemProvider><I18nProvider>
      <SourceBoardProjectPicker projects={projects} selected={projects[0]} ariaLabel="Project" size="toolbar" sheet={sheet} onSelect={(id) => chosen.push(id)} />
    </I18nProvider></ThemeSystemProvider>,
  ));
  try {
    await renderPicker(false);
    const { input, trigger } = await openPicker();
    expect(options()).toEqual(['Beta', 'Alpha']);
    expect(highlighted()).toBe('Alpha');
    await search(input, '二');
    expect(options()).toEqual(['Beta']);
    await press(input, 'Enter');
    expect(chosen).toEqual(['two']);
    expect(document.activeElement === trigger).toBe(true);

    await renderPicker(true);
    const mobile = await openPicker();
    expect(document.activeElement === mobile.input).toBe(false);
    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-modal="true"] button')).filter((row) => row.textContent);
    expect(rows.map((row) => row.textContent)).toEqual(['Beta', 'Alpha']);
    await act(async () => rows[1].click());
    expect(chosen).toEqual(['two', 'one']);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    useProjectsStore.setState(original);
    useSessionDisplayStore.setState(display);
  }
});

test('the phone repository sheet filters out All and picks the original path', async () => {
  const chosen: (string | null)[] = [];
  await act(async () => root.render(
    <I18nProvider>
      <SourceBoardRepositoryPicker repositories={repositories} selected={null} root="/work" allAvailable sheet onSelect={(repo) => chosen.push(repo)} />
    </I18nProvider>,
  ));
  const { input } = await openPicker();
  const sheet = document.querySelector('[role="dialog"][aria-modal="true"]');
  expect(sheet?.querySelector('[aria-current="true"]')?.textContent).toBe('All repositories');
  await search(input, 'team/api');
  expect(sheet?.textContent).not.toContain('All repositories');
  const row = [...document.querySelectorAll('button')].find((button) => button.textContent === 'team/api');
  await act(async () => row?.click());
  expect(chosen).toEqual(['/work/team/api']);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
