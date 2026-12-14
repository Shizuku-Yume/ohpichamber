import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DesktopBridge } from '@/lib/desktopBridge';
import type { DesktopHost } from '@/lib/desktopHosts';
import type { RecoveryVariant } from './DesktopConnectionRecovery';

const dom = new Window({ url: 'https://renderer.example/' });
Object.assign(globalThis, {
  window: dom, document: dom.document, navigator: dom.navigator,
  Node: dom.Node, Element: dom.Element, HTMLElement: dom.HTMLElement,
  Event: dom.Event, MouseEvent: dom.MouseEvent, CustomEvent: dom.CustomEvent,
  localStorage: dom.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
});
const { OnboardingScreen } = await import('./OnboardingScreen');
const { I18nProvider } = await import('@/lib/i18n');

const first = { id: 'first', label: 'First', url: 'https://first.example' };
const second = {
  id: 'other', label: 'Other', url: 'https://other.example',
  clientToken: 'fixture', requestHeaders: { 'X-Fixture': 'test-only' },
};
let hosts: DesktopHost[];
let failWrite = false;
let readGate: Promise<void> | null = null;
let writeGate: Promise<void> | null = null;
const commands: string[] = [];
const writes: Array<Parameters<NonNullable<DesktopBridge['invoke']>>[1]> = [];
const bridge: DesktopBridge = {
  async invoke(command, args) {
    if (command === 'desktop_set_locale' || command === 'desktop_set_tray_locale') return;
    commands.push(command);
    if (command === 'desktop_hosts_get') {
      if (readGate) await readGate;
      return { hosts, defaultHostId: first.id, initialHostChoiceCompleted: true };
    }
    if (command === 'desktop_hosts_set') {
      if (failWrite) throw new Error('fixture write error');
      writes.push(args);
      if (writeGate) await writeGate;
    }
  },
};
Object.assign(dom, {
  __OHPICHAMBER_ELECTRON__: { runtime: 'electron' },
  __OHPICHAMBER_DESKTOP__: bridge,
  __OHPICHAMBER_API_BASE_URL__: first.url,
});

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  failWrite = false;
  readGate = null;
  writeGate = null;
  hosts = [first, second];
  commands.length = 0;
  writes.length = 0;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
afterAll(async () => { await dom.happyDOM.close(); });

const render = async (variant: RecoveryVariant, localAvailable = true) => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <OnboardingScreen
          mode="recovery"
          recoveryVariant={variant}
          recoveryHostUrl={first.url}
          recoveryHostLabel={first.label}
          localAvailable={localAvailable}
        />
      </I18nProvider>,
    );
  });
};

const find = (label: string) => Array.from(document.querySelectorAll('button'))
  .find((el) => el.textContent === label);
const click = async (label: string) => {
  const target = find(label);
  if (!target) throw new Error(`Missing button: ${label}`);
  await act(async () => target.click());
};

test('remote desktop recovery switches by saved ID and keeps the latest credentials for the native restart', async () => {
  await render('remote-unreachable');
  expect(find('Retry Connection')).toBeDefined();
  expect(find('Use Local')).toBeDefined();
  await click('Switch instance');
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Other');
  expect(document.body.textContent).not.toContain('fixture');
  expect(find('First')).toBeUndefined();
  hosts = [first, { ...second, clientToken: 'refreshed-fixture' }];
  await click('Other');
  expect(commands).toEqual(['desktop_hosts_get', 'desktop_hosts_get', 'desktop_hosts_set', 'desktop_restart']);
  expect(writes).toEqual([{ input: { hosts, defaultHostId: second.id, initialHostChoiceCompleted: true } }]);
});

test('without Local the saved picker handles a removed host and a failed save without restarting', async () => {
  await render('remote-missing', false);
  expect(find('Use Local')).toBeUndefined();
  await click('Switch instance');
  hosts = [first];
  await click('Other');
  expect(writes).toEqual([]);
  expect(document.body.textContent).toContain('Failed to load');
  hosts = [first, second];
  await click('Switch instance');
  failWrite = true;
  await click('Other');
  expect(document.body.textContent).toContain('Failed to save');
  expect(commands).not.toContain('desktop_restart');
  failWrite = false;
  await click('Other');
  expect(commands.at(-1)).toBe('desktop_restart');
});

test('a recovery target change cancels a pending selection and preserves the wrong-service add form', async () => {
  await render('remote-incompatible');
  await click('Switch instance');
  const slow = Promise.withResolvers<void>();
  readGate = slow.promise;
  await click('Other');
  await render('remote-wrong-service');
  await act(async () => slow.resolve());
  expect(writes).toEqual([]);
  expect(commands).not.toContain('desktop_restart');
  expect(find('Switch instance')).toBeDefined();
  await click('Use Remote');
  expect(Array.from(document.querySelectorAll('input')).map((item) => item.value)).toEqual(['', '']);
});

test('local boot failure does not offer a remote window switch', async () => {
  await render('local-unavailable');
  expect(find('Switch instance')).toBeUndefined();
  expect(find('Use Remote')).toBeDefined();
});

test('the failed boot ID takes precedence over the renderer address and stale saves do not restart', async () => {
  Object.assign(dom, {
    __OHPICHAMBER_DESKTOP_BOOT_OUTCOME__: { target: 'remote', status: 'unreachable', url: second.url, hostId: second.id },
  });
  const slow = Promise.withResolvers<void>();
  try {
    await render('remote-unreachable');
    await click('Switch instance');
    expect(find('Other')).toBeUndefined();
    writeGate = slow.promise;
    await click('First');
    await render('remote-wrong-service');
    await act(async () => slow.resolve());
    expect(writes).toHaveLength(1);
    expect(commands).not.toContain('desktop_restart');
  } finally {
    slow.resolve();
    Reflect.deleteProperty(dom, '__OHPICHAMBER_DESKTOP_BOOT_OUTCOME__');
  }
});
