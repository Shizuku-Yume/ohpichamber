import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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
  await import('./main.mjs');
  const invoke = handlers.get('ohpichamber:invoke');
  const local = new electron.BrowserWindow({});
  const remote = new electron.BrowserWindow({});
  local.url = 'ohpichamber-ui://app/';
  remote.url = 'https://nonlocal.invalid/';
  const run = (window, command, args = {}) => invoke({ sender: window.webContents }, command, args);

  for (const command of [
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
