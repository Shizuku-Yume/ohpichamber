import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createMainWindowHandoffs, createWindowLifecycle, FLUSH_WINDOW_STATE, isLastVisibleMacWindow } from './window-lifecycle.mjs';

const windowFixture = () => Object.assign(new EventEmitter(), {
  isDestroyed: () => false,
  isVisible: () => true,
  webContents: new EventEmitter(),
});

test('flush reaches the draft freeze listener and session cache before Chromium storage commits', () => {
  const document = new EventTarget();
  const window = new EventTarget();
  const writes = [];
  document.addEventListener('freeze', () => writes.push('draft'));
  window.addEventListener('ohpichamber:flush-persisted-state', () => writes.push('session'));
  runInNewContext(FLUSH_WINDOW_STATE, { document, window, Event });
  assert.deepEqual(writes, ['draft', 'session']);
});

test('tray toggles share a close barrier, including a closing mini chat, and do not run twice', async () => {
  const lifecycle = createWindowLifecycle();
  const main = windowFixture();
  const mini = windowFixture();
  for (const window of [main, main, mini]) lifecycle.trackClose({}, window);
  assert.equal(main.listenerCount('closed'), 1);
  let toggled = 0;
  const toggle = () => lifecycle.toggleTray(() => { toggled++; });
  const pending = Promise.all([toggle(), toggle()]);
  main.emit('closed');
  await Promise.resolve();
  assert.equal(toggled, 0);
  mini.emit('closed');
  await pending;
  assert.equal(toggled, 1);
  assert.equal(main.webContents.listenerCount('will-prevent-unload'), 0);
  await toggle();
  assert.equal(toggled, 2);
});

test('prevented close and cancelled unload keep a usable window', async () => {
  const lifecycle = createWindowLifecycle();
  const window = windowFixture();
  const event = { defaultPrevented: false };
  lifecycle.trackClose(event, window);
  event.defaultPrevented = true;
  await lifecycle.waitForClose();
  assert.equal(lifecycle.isClosing(window), false);
  lifecycle.trackClose({}, window);
  window.webContents.emit('will-prevent-unload');
  await lifecycle.waitForClose();
  assert.equal(lifecycle.isClosing(window), false);
  assert.equal(window.listenerCount('closed'), 0);
});

test('a failed host open releases the next link without blocking a different host', async () => {
  const lifecycle = createWindowLifecycle();
  const gate = Promise.withResolvers();
  const first = lifecycle.reuseHost('one', () => gate.promise);
  const opened = [];
  const next = lifecycle.reuseHost('one', () => opened.push('one'));
  await lifecycle.reuseHost('two', () => opened.push('two'));
  assert.deepEqual(opened, ['two']);
  gate.reject(new Error('cancelled'));
  await assert.rejects(first, /cancelled/);
  await next;
  assert.deepEqual(opened, ['two', 'one']);
});

test('handoffs stay with their window and preserve message targets until the renderer is listening', () => {
  const first = windowFixture();
  const second = windowFixture();
  let ready = false;
  const actions = [];
  const queue = createMainWindowHandoffs({ ready: () => ready, emit: (...args) => actions.push(args) });
  queue.deliver(first, { sessionId: 'abc', messageId: 'm1' });
  assert.deepEqual(actions, []);
  ready = true;
  queue.flush(second);
  assert.deepEqual(actions, []);
  queue.flush(first);
  queue.flush(first);
  assert.deepEqual(actions, [[first, 'ohpichamber:open-session', { sessionId: 'abc', messageId: 'm1', directory: '' }]]);
});

test('only the last visible macOS app window is hidden, ignoring context panels and updater windows', () => {
  const main = windowFixture();
  const other = windowFixture();
  const extras = [main, { ...windowFixture(), __ocContextWindowOwnerId: 1 }, { ...windowFixture(), __ocIdleUpdate: true }];
  const shouldHide = (platform, windows) => isLastVisibleMacWindow(platform, main, windows, () => false);
  assert.equal(shouldHide('darwin', extras), true);
  assert.equal(shouldHide('linux', extras), false);
  assert.equal(shouldHide('darwin', [...extras, other]), false);
});
