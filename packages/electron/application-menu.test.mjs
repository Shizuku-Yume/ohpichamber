import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installNativeElectron } from './test-support/native-electron.mjs';

test('macOS Window menu retains its native role and custom commands after a locale change', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ohpi-window-menu-'));
  const { electron, hooks } = installNativeElectron({ directory });
  const platform = process.platform;
  t.after(async () => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    hooks.deregister();
    delete globalThis.nativeElectronTestEdges;
    await rm(directory, { recursive: true, force: true });
  });
  const { createApplicationMenu } = await import('./application-menu.mjs');
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  let template;
  electron.Menu.buildFromTemplate = items => { template = items; };
  const menu = createApplicationMenu({
    state: {}, setContextMenuLocale() {}, automaticDesktopUpdateMenuItem: label => ({ label }),
  });
  menu.applyApplicationMenu();
  assert.equal(template.filter(item => item.role === 'windowMenu').length, 1);
  await menu.commands.desktop_set_locale(null, { locale: 'zh-CN' });
  const windows = template.find(item => item.role === 'windowMenu');
  assert.equal(windows.label, '窗口');
  assert.ok(windows.submenu.some(item => item.role === 'zoom'));
  assert.ok(windows.submenu.some(item => item.accelerator === 'CmdOrCtrl+W'));
});
