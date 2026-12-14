import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installNativeElectron } from './test-support/native-electron.mjs';

// Exercise the installed electron-context-menu, not a replacement action map.
// Only the Electron boundary (including Chromium download events) is simulated.
test('Save Image As survives a lost page and reports a failing loopback server once', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'oc-image-save-'));
  const { electron, hooks } = installNativeElectron({ directory });
  t.after(async () => {
    hooks.deregister();
    delete globalThis.nativeElectronTestEdges;
    await rm(directory, { recursive: true, force: true });
  });
  let requests = 0;
  const server = createServer((req, res) => {
    requests++;
    if (req.url === '/failed.png') res.writeHead(500);
    else res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end('image fixture');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });

  const { registerDesktopContextMenu } = await import('./context-menu-registration.mjs');
  const win = new electron.BrowserWindow({});
  const contents = win.webContents;
  const reports = [];
  let menu;
  electron.Menu.buildFromTemplate = items => ({ popup: () => { menu = items; } });
  const registration = registerDesktopContextMenu({
    clipboard: electron.clipboard, ClipboardItem: electron.ClipboardItem,
    logCopyError: assert.fail, onHistoryAction: assert.fail, showInspectElement: false,
    onSaveImageError: reason => reports.push(reason),
  });
  registration.setLocale('zh-CN');

  for (const scenario of ['reload', 'failure', 'close']) {
    const filename = scenario === 'failure' ? 'failed.png' : 'saved.png';
    const url = `http://127.0.0.1:${server.address().port}/${filename}`;
    const destination = path.join(directory, scenario);
    const previous = requests;
    let cancelled = 0;
    let transfer;
    contents.downloadURL = source => {
      assert.equal(source, url);
      transfer = fetch(source).then(async response => {
        const item = Object.assign(new EventEmitter(), {
          getURLChain: () => [source],
          cancel() { cancelled++; this.emit('done', {}, 'cancelled'); },
        });
        contents.session.emit('will-download', {}, item, scenario === 'failure' ? contents : null);
        if (!response.ok) {
          await response.body.cancel();
          item.emit('updated', {}, 'interrupted');
        } else {
          await writeFile(destination, new Uint8Array(await response.arrayBuffer()));
          item.emit('done', {}, 'completed');
        }
      });
    };
    contents.emit('context-menu', {}, {
      editFlags: {}, mediaType: 'image', linkURL: '', selectionText: '', srcURL: url,
    });
    const action = menu.find(item => item.id === 'saveImageAs');
    assert.equal(action.label, '图片另存为...');
    assert.ok(menu.some(item => item.id === 'copyImage'));
    action.click(action);
    if (scenario === 'reload') contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    if (scenario === 'close') {
      win.destroyed = true;
      contents.emit('destroyed');
    }
    await transfer;
    assert.equal(contents.session.listenerCount('will-download'), 0);
    assert.equal(contents.listenerCount('did-start-navigation'), 0);
    assert.equal(requests - previous, 1);
    if (scenario === 'failure') {
      assert.equal(cancelled, 1);
      assert.deepEqual(reports.splice(0), ['interrupted']);
    } else {
      assert.equal(await readFile(destination, 'utf8'), 'image fixture');
      assert.equal(cancelled, 0);
      assert.deepEqual(reports, []);
    }
  }
});
