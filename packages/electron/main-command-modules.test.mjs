import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installNativeElectron } from './test-support/native-electron.mjs';

test('extracted commands still go through the main IPC origin and schema checks', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'oc-command-modules-'));
  const cwd = process.cwd();
  const dataDirectory = process.env.OHPICHAMBER_DATA_DIR;
  const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  const { handlers, electron, hooks } = installNativeElectron({ directory });
  t.after(async () => {
    process.chdir(cwd);
    hooks.deregister();
    delete globalThis.nativeElectronTestEdges;
    if (resourcesPath) Object.defineProperty(process, 'resourcesPath', resourcesPath);
    else delete process.resourcesPath;
    if (dataDirectory === undefined) delete process.env.OHPICHAMBER_DATA_DIR;
    else process.env.OHPICHAMBER_DATA_DIR = dataDirectory;
    await rm(directory, { recursive: true, force: true });
  });
  process.env.OHPICHAMBER_DATA_DIR = directory;
  Object.defineProperty(process, 'resourcesPath', { value: directory, configurable: true });
  await import('../web/scripts/register-server-sources.mjs');
  const notices = [];
  electron.Notification = class extends EventEmitter {
    static isSupported() { return true; }
    show() { notices.push(this); this.emit('show'); }
  };
  await import('./main.mjs');
  const invoke = handlers.get('ohpichamber:invoke');
  const local = new electron.BrowserWindow({});
  const remote = new electron.BrowserWindow({});
  local.url = 'ohpichamber-ui://app/';
  remote.url = 'https://nonlocal.invalid/';
  const run = (window, command, args = {}) => invoke({ sender: window.webContents }, command, args);

  const save = handlers.get('ohpichamber:file:download');
  const localFrame = local.webContents.mainFrame = { url: local.url, origin: 'ohpichamber-ui://app', parent: null };
  const remoteFrame = remote.webContents.mainFrame = { url: remote.url, parent: null };
  const open = { op: 'open', name: '../report.bin' };
  const selected = path.join(directory, 'test-report');
  let prompts = 0;
  electron.dialog.showSaveDialog = async (owner, options) => {
    prompts++;
    assert.equal(owner, local);
    assert.deepEqual(options, { defaultPath: 'report.bin' });
    return { canceled: false, filePath: selected };
  };
  await assert.rejects(save({ sender: remote.webContents, senderFrame: remoteFrame }, open), /origin/);
  await assert.rejects(save({ sender: local.webContents, senderFrame: remoteFrame }, open), /origin/);
  assert.equal(prompts, 0);
  const own = { sender: local.webContents, senderFrame: localFrame };
  const id = await save(own, open);
  assert.equal(prompts, 1);
  await save(own, { op: 'write', id, chunk: Uint8Array.of(5, 9) });
  await save(own, { op: 'finish', id, bytes: 2 });
  assert.deepEqual([...await readFile(selected)], [5, 9]);

  const emitted = [];
  local.isFocused = () => true;
  local.webContents.send = (channel, payload) => emitted.push({ channel, payload });
  await run(local, 'desktop_set_window_runtime_key', { runtimeKey: 'local' });
  const payload = { sessionId: 'session', messageId: 'reply-2', runtimeKey: 'local', directory: '/work' };
  assert.equal(await run(local, 'desktop_notify', { payload }), true);
  notices[0].emit('click');
  assert.deepEqual(emitted, [{ channel: 'ohpichamber:emit', payload: { event: 'ohpichamber:open-session', detail: payload } }]);

  await run(local, 'desktop_hosts_set', {
    input: { hosts: [{ id: 'work', label: 'Work', url: 'https://work.invalid' }], defaultHostId: null },
  });
  await run(local, 'desktop_set_window_runtime_key', { runtimeKey: 'host:work' });
  const tracker = Promise.withResolvers();
  local.webContents.send = (_channel, payload) => tracker.resolve(payload);
  const itemUrl = 'https://github.com/acme/project/pull/79';
  const notice = { kind: 'pull-request', title: 'Merged', itemUrl, runtimeKey: 'host:forged' };
  assert.equal(await run(local, 'desktop_notify', { payload: notice }), true);
  notices[1].emit('click');
  assert.deepEqual(await tracker.promise, {
    event: 'ohpichamber:open-tracker-item', detail: { url: itemUrl, runtimeKey: 'host:work' },
  });

  for (const command of [
    'desktop_notify', 'desktop_focus_window',
    'desktop_get_quake_mode', 'desktop_get_auto_update',
    'desktop_filter_installed_apps', 'desktop_clear_session_notifications',
  ]) {
    await assert.rejects(run(remote, command), /IPC not available for this origin/);
  }
  await assert.rejects(run(local, 'desktop_filter_installed_apps', { apps: 12 }), /Invalid arguments/);
  await assert.rejects(run(remote, 'desktop_set_close_tab_target', { active: 1 }), /Invalid arguments/);
  assert.equal(await run(remote, 'desktop_set_close_tab_target', { active: true }), null);
  assert.equal(await run(remote, 'desktop_set_tray_locale', { locale: 'zh-CN' }), null);
  assert.equal(await run(local, 'desktop_clear_session_notifications', { sessionId: 'test-session' }), null);
  assert.equal((await run(local, 'desktop_get_quake_mode')).enabled, false);
  assert.deepEqual(await run(local, 'desktop_get_auto_update'), { enabled: true, supported: false });
  assert.deepEqual(await run(local, 'desktop_filter_installed_apps', { apps: [] }), []);
});
