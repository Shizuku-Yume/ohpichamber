import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installNativeElectron } from './test-support/native-electron.mjs';

// Load real main/preload entry points, replacing only Electron's native boundary.
// The panel does not navigate or use a server in this test.
test('only the foreground local top frame can answer the registered webview login IPC on user activation', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'browser-panel-auth-'));
  const { electron, app, handlers, hooks } = installNativeElectron({ directory, fetch: assert.fail });
  t.after(async () => {
    hooks.deregister();
    delete globalThis.nativeElectronTestEdges;
    await rm(directory, { recursive: true, force: true });
  });
  process.env.OHPICHAMBER_DATA_DIR = directory;
  process.resourcesPath = directory;
  const origin = 'ohpichamber-ui://app';
  let bridge;
  const ipc = Object.assign(new EventEmitter(), { sendSync: () => false });
  Object.assign(electron, {
    ipcRenderer: ipc, webUtils: {},
    contextBridge: { exposeInMainWorld: (key, value) => { if (key === '__OHPICHAMBER_DESKTOP__') bridge = value; } },
  });
  const preload = async (source, top) => {
    process.isMainFrame = top;
    globalThis.location = { origin: source, pathname: '/index.html' };
    await import('./preload.mjs?origin=' + encodeURIComponent(source) + '&top=' + top);
    return bridge.browserAuth;
  };
  await import('./main.mjs');
  assert.equal(await preload('https://remote.test', true), undefined);
  assert.equal(await preload(origin, false), undefined);
  const auth = await preload(origin, true);
  const activation = { isActive: false };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userActivation: activation } });
  globalThis.document = { hidden: false, hasFocus: () => true };

  const win = new electron.BrowserWindow({});
  win.isFocused = () => true;
  win.url = origin + '/index.html';
  const host = win.webContents;
  host.mainFrame = {
    url: win.url, parent: null, origin, isDestroyed: () => false,
    send: (name, message) => ipc.emit(name, {}, message),
  };
  const guest = Object.assign(new EventEmitter(), {
    id: 88, hostWebContents: host, session: electron.session.fromPartition('persist:ohpichamber-browser'),
    getType: () => 'webview', isDestroyed: () => false, setWindowOpenHandler() {},
  });
  t.after(() => guest.emit('destroyed'));
  app.emit('web-contents-created', {}, guest);
  const answers = [];
  const events = [];
  const calls = [];
  ipc.invoke = async (name, ...args) => {
    assert.equal(name, 'ohpichamber:browser-panel-auth-answer');
    calls.push(args);
    return handlers.get(name)({ sender: host, senderFrame: host.mainFrame }, ...args);
  };
  const unsubscribe = auth.listen((message) => events.push(message));
  const url = 'http://127.0.0.1/fixture';
  const challenge = () => {
    guest.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
    guest.emit('login', { preventDefault() {} },
      { url, isRequestForNavigation: true, firstAuthAttempt: true },
      { scheme: 'digest', host: '127.0.0.1', port: 80, isProxy: false },
      (...args) => answers.push(args));
    assert.equal(events.at(-1).kind, 'request');
    return events.at(-1).requestId;
  };
  const inert = { username: 'test-fixture', password: 'inert-fixture' };
  assert.equal(await auth.answer(guest.id, challenge(), inert), false);
  activation.isActive = true;
  globalThis.document.hidden = true;
  assert.equal(await auth.answer(guest.id, challenge(), inert), false);
  globalThis.document.hidden = false;
  assert.equal(await auth.answer(guest.id, challenge(), inert), true);
  assert.deepEqual(answers, [[], [], [inert.username, inert.password]]);
  assert.deepEqual(calls.map((args) => args[2]), [null, null, inert]);
  assert.equal(JSON.stringify(events).includes(inert.password), false);
  assert.equal(events.length, 6);
  assert.equal(events.at(-1).kind, 'dismiss');
  unsubscribe();
  ipc.emit('ohpichamber:browser-panel-auth', {}, { kind: 'dismiss' });
  assert.equal(events.length, 6);
});
