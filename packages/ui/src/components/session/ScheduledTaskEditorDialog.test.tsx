import { afterAll, afterEach, beforeAll, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import type { Root } from 'react-dom/client';

import type { ScheduledTask } from '@/lib/scheduledTasksApi';

const dom = new Window({ url: 'http://localhost/' });
const originals = new Map<string, PropertyDescriptor | undefined>();
let root: Root;
let restorePreferences: () => void;
let restoreFetch: () => void;

beforeAll(() => {
  const requests = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}));
  restoreFetch = () => requests.mockRestore();
  jest.setSystemTime(new Date(2030, 11, 15, 10));
  const globals = {
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location,
    localStorage: dom.localStorage, sessionStorage: dom.sessionStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement,
    Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
    KeyboardEvent: dom.KeyboardEvent, MouseEvent: dom.MouseEvent, PointerEvent: dom.PointerEvent,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
});

afterEach(async () => {
  await act(async () => root.unmount());
  restorePreferences();
  document.body.replaceChildren();
});

afterAll(() => {
  restoreFetch();
  jest.useRealTimers();
  dom.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const renderEditor = async (schedule: ScheduledTask['schedule']) => {
  const { createRoot } = await import('react-dom/client');
  const { ScheduledTaskEditorDialog } = await import('./ScheduledTaskEditorDialog');
  const { I18nProvider } = await import('@/lib/i18n');
  const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
  const { SyncProvider } = await import('@/sync/sync-context');
  const { useUIStore } = await import('@/stores/useUIStore');
  const { timeFormatPreference, weekStartPreference, isMobile } = useUIStore.getState();
  restorePreferences = () => useUIStore.setState({ timeFormatPreference, weekStartPreference, isMobile });
  useUIStore.setState({ timeFormatPreference: '12h', weekStartPreference: 'monday', isMobile: false });
  const task: ScheduledTask = {
    id: 'task-1', name: 'Nightly build', enabled: true, schedule,
    execution: { prompt: 'build it', useDefaults: true, agent: 'custom' },
    runInWorktree: true, baseBranch: 'main', cleanupWorktree: false,
    state: { createdAt: 1, updatedAt: 2 },
  };
  const saves: Partial<ScheduledTask>[] = [];
  const changes: boolean[] = [];
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(
    <SyncProvider directory="">
      <I18nProvider>
        <ThemeSystemProvider>
          <ScheduledTaskEditorDialog
            projectId="proj-1"
            open
            task={task}
            onOpenChange={(next) => changes.push(next)}
            onSave={async (payload) => { saves.push(payload); }}
          />
        </ThemeSystemProvider>
      </I18nProvider>
    </SyncProvider>,
  ));
  return { saves, changes, useUIStore };
};

const button = (text: string) => [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === text)!;
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const click = (node: Element) => act(async () => {
  node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
});
const press = (node: Element, key: string) => act(async () => {
  node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});

test('one-time editing keeps the local date, time and timezone through a year change', async () => {
  const { saves, changes, useUIStore } = await renderEditor({
    kind: 'once', date: '2030-12-15', time: '13:35', timezone: 'Asia/Tokyo',
  });
  expect(input('Hours').value).toBe('01');
  expect(button('PM')).toBeDefined();
  await act(async () => useUIStore.setState({ timeFormatPreference: '24h' }));
  expect(input('Hours').value).toBe('13');
  await press(input('Hours'), 'ArrowUp');
  await press(input('Minutes'), 'Enter');
  expect(saves).toHaveLength(0);
  await click(button('Dec 15, 2030'));
  await press(button('16'), 'Escape');
  expect(changes).toEqual([]);
  expect(button('Dec 15, 2030').getAttribute('aria-expanded')).toBe('false');
  await click(button('Dec 15, 2030'));
  expect(button('14').disabled).toBe(true);
  expect(button('15').disabled).toBe(false);
  await click(document.querySelector('[aria-label="Next month"]')!);
  await click(button('17'));
  expect(changes).toEqual([]);
  await click(button('Save'));
  expect(saves).toEqual([{
    id: 'task-1', name: 'Nightly build', targetSessionId: '', enabled: true,
    schedule: { kind: 'once', date: '2031-01-17', time: '14:35', timezone: 'Asia/Tokyo' },
    execution: { prompt: 'build it', useDefaults: true, providerID: '', modelID: '' },
    state: { createdAt: 1, updatedAt: 2 },
  }]);
});

test('weekly editing respects the chosen first weekday and saves unique times', async () => {
  const { saves, useUIStore } = await renderEditor({
    kind: 'weekly', times: ['16:00', '12:00'], weekdays: [1], timezone: 'Europe/Kiev',
  });
  expect(button('Mon').compareDocumentPosition(button('Sun')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => useUIStore.setState({ weekStartPreference: 'sunday' }));
  expect(button('Sun').compareDocumentPosition(button('Mon')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await click(button('Sun'));
  await click(button('Add time'));
  await click(button('Save'));
  expect(saves[0]?.schedule).toEqual({
    kind: 'weekly', times: ['12:00', '16:00'], weekdays: [0, 1], timezone: 'Europe/Kyiv',
  });
});

test('cron examples update the preview without submitting on Enter', async () => {
  const { saves } = await renderEditor({ kind: 'cron', cron: '0 * * * *', timezone: 'Europe/London' });
  const cron = document.querySelector<HTMLInputElement>('#sched-cron')!;
  await press(cron, 'Enter');
  await click([...document.querySelectorAll('button')].find((node) => node.textContent?.includes('Every Monday at 9am'))!);
  expect(cron.value).toBe('0 9 * * 1');
  expect(document.body.textContent).toContain('Dec 16, 9:00 AM');
  expect(saves).toEqual([]);
  await click(button('Save'));
  expect(saves[0]?.schedule).toEqual({ kind: 'cron', cron: '0 9 * * 1', timezone: 'Europe/London' });
});

test('mobile date selection keeps the sheet open until Save', async () => {
  const { saves, changes, useUIStore } = await renderEditor({
    kind: 'once', date: '2030-12-15', time: '12:00', timezone: 'UTC',
  });
  await act(async () => useUIStore.setState({ isMobile: true }));
  await click(button('Dec 15, 2030'));
  await click(button('19'));
  expect(changes).toEqual([]);
  await click(button('Save'));
  expect(saves[0]?.schedule).toEqual({ kind: 'once', date: '2030-12-19', time: '12:00', timezone: 'UTC' });
});
