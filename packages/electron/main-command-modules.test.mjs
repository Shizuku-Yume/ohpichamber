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

  await t.test('external links reach the OS only through the local window and URL policy', async () => {
    const opened = [];
    electron.shell.openExternal = async (url) => { opened.push(url); };
    const editor = 'vscode://file/tmp/project/index.ts:10';
    const mail = 'mailto:user@example.test?subject=Hi';
    const command = 'desktop_open_external_url';
    await assert.rejects(run(remote, command, { url: editor }), /IPC not available for this origin/);
    await assert.rejects(run(local, command, { url: 42 }), /Invalid arguments/);
    assert.equal(await run(local, command, { url: editor }), null);
    await assert.rejects(run(local, command, { url: 'file:///tmp/project/index.ts' }), /scheme/);
    await assert.rejects(run(local, command, { url: 'mailto:user@example.test?attach=/etc/passwd' }), /scheme/);
    assert.equal(await run(local, command, { url: mail }), null);
    assert.deepEqual(opened, [editor, mail]);
  });

  await t.test('window actions target the sender and retain the system theme preference', async () => {
    const actions = [];
    let minimized = false;
    remote.setTitle = (title) => actions.push(title);
    remote.minimize = () => { minimized = true; };
    remote.isMinimized = () => minimized;
    await run(remote, 'desktop_set_window_title', { title: 'secondary' });
    await run(remote, 'desktop_minimize_current_window');
    assert.deepEqual(actions, ['secondary']);
    assert.deepEqual(await run(remote, 'desktop_get_current_window_state'), { maximized: false, visible: false });
    assert.deepEqual(await run(local, 'desktop_get_current_window_state'), { maximized: false, visible: true });
    await run(local, 'desktop_set_window_theme', { themeMode: 'system', themeVariant: 'dark' });
    assert.equal(electron.nativeTheme.themeSource, 'system');
    await assert.rejects(run(local, 'desktop_new_window_for_host', { hostId: 'missing' }), /Host not found/);
    await assert.rejects(run(local, 'desktop_new_window_at_url', { url: '' }), /Invalid URL/);
  });

  await t.test('keep-awake changes persist and own at most one power blocker', async () => {
    const blockers = new Set();
    let starts = 0;
    electron.powerSaveBlocker.start = (kind) => {
      assert.equal(kind, 'prevent-app-suspension');
      blockers.add(++starts);
      return starts;
    };
    electron.powerSaveBlocker.stop = (id) => blockers.delete(id);
    electron.powerSaveBlocker.isStarted = (id) => blockers.has(id);
    const command = 'desktop_set_keep_awake';
    await assert.rejects(run(remote, command, { enabled: true }), /IPC not available for this origin/);
    await assert.rejects(run(local, command, { enabled: 1 }), /Invalid arguments/);
    assert.equal(starts, 0);
    for (const enabled of [true, true, false]) {
      const status = { supported: true, enabled, active: enabled };
      assert.deepEqual(await run(local, command, { enabled }), status);
      assert.deepEqual(await run(local, 'desktop_get_keep_awake'), status);
    }
    assert.equal(starts, 1);
    assert.equal(blockers.size, 0);
  });

  const save = handlers.get('ohpichamber:file:download');
  const localFrame = local.webContents.mainFrame = { url: local.url, origin: 'ohpichamber-ui://app', parent: null };
  const remoteFrame = remote.webContents.mainFrame = { url: remote.url, parent: null };
  await t.test('only a packaged top frame receives its own window runtime headers', () => {
    const readConfig = (window, senderFrame) => {
      const event = { sender: window.webContents, senderFrame };
      electron.ipcMain.emit('ohpichamber:read-runtime-config', event);
      return event.returnValue;
    };
    local.__ocRuntimeConfig = { requestHeaders: { 'X-Window': 'primary' } };
    remote.__ocRuntimeConfig = { requestHeaders: { 'X-Window': 'secondary' } };
    assert.deepEqual(readConfig(local, localFrame).requestHeaders, { 'X-Window': 'primary' });
    assert.equal(readConfig(local, { ...localFrame, parent: localFrame }), null);
    assert.equal(readConfig(remote, remoteFrame), null);
    delete local.__ocRuntimeConfig;
    delete remote.__ocRuntimeConfig;
  });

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
    'desktop_dev_tunnel_open', 'desktop_dev_tunnel_close', 'desktop_relay_dev_tunnel_close_all',
    'desktop_pick_theme_file', 'desktop_set_launch_at_login', 'desktop_clipboard_read_selection',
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
