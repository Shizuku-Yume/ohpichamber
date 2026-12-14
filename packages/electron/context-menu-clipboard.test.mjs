import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createCopyLinkMenuHook, saveImageAs } from './context-menu-clipboard.mjs';

class TestClipboardItem {
  constructor(data) {
    this.data = data;
  }
}

test('each menu copies its own destination and bookmark in one awaited write', async () => {
  const writes = [];
  const pending = Promise.withResolvers();
  const hook = createCopyLinkMenuHook({
    clipboard: { write: (items) => { writes.push(items); return pending.promise; } },
    ClipboardItem: TestClipboardItem,
    onError: () => assert.fail('unexpected copy failure'),
  });
  const first = {};
  const second = {};
  const properties = { linkURL: 'https://example.com/a%20b?q=one&x=two#section', linkText: 'Read this' };
  assert.deepEqual(hook({ copyLink: () => first }, properties), []);
  hook({ copyLink: () => second }, { linkURL: 'https://example.org/', linkText: 'Another link' });

  let settled = false;
  const copy = first.click().then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.deepEqual(writes, [[new TestClipboardItem({
    'text/plain': properties.linkURL,
    'electron application/bookmark': { title: 'Read this', url: properties.linkURL },
  })]]);
  pending.resolve();
  await copy;
  await second.click();
  assert.equal(writes.length, 2);
  assert.equal(writes[1][0].data['text/plain'], 'https://example.org/');
});

for (const failure of ['construct', 'write', 'reject']) {
  test(`handles ${failure} failure once without exposing clipboard data`, async () => {
    const error = new Error('private clipboard URL');
    const reports = [];
    const item = {};
    const hook = createCopyLinkMenuHook({
      clipboard: {
        write: () => {
          if (failure === 'write') throw error;
          return Promise.reject(error);
        },
      },
      ClipboardItem: failure === 'construct' ? class {
        constructor() { throw error; }
      } : TestClipboardItem,
      onError: (...args) => reports.push(args),
    });
    hook({ copyLink: () => item }, { linkURL: 'https://example.com/private', linkText: 'Private' });
    await item.click();
    assert.deepEqual(reports, [[]]);
  });
}

const imageUrl = 'https://image.invalid/1.png';
const imageTarget = () => Object.assign(new EventEmitter(), {
  session: new EventEmitter(), isDestroyed: () => false, downloadURL() {},
});
const downloadItem = (url = imageUrl) => Object.assign(new EventEmitter(), {
  getURLChain: () => [url, 'https://image.invalid/redirected.png'],
  cancel: () => assert.fail('unexpected cancellation'),
});

test('a closed window is harmless; genuine synchronous failures still surface without the URL', () => {
  const target = imageTarget();
  const reports = [];
  const start = () => saveImageAs(target, imageUrl, reason => reports.push(reason));
  target.downloadURL = () => { throw new Error('EACCES ' + imageUrl); };
  start();
  assert.deepEqual(reports, ['could not start']);
  assert.equal(target.session.listenerCount('will-download'), 0);
  target.isDestroyed = () => true;
  target.downloadURL = () => assert.fail('destroyed window must not request a download');
  start();
  assert.deepEqual(reports, ['could not start']);
});

test('Save As tracks one matching item per click, even across redirects and concurrent saves', () => {
  const target = imageTarget();
  const reports = [];
  for (let click = 1; click <= 2; click++) {
    saveImageAs(target, imageUrl, reason => reports.push({ click, reason }));
  }
  target.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  target.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  for (const [item, source] of [[downloadItem(), imageTarget()], [downloadItem(imageUrl + '?other'), target], [downloadItem(), null]]) {
    target.session.emit('will-download', {}, item, source);
    assert.equal(item.listenerCount('updated'), 0);
  }
  const first = downloadItem();
  const second = downloadItem();
  target.session.emit('will-download', {}, first, target);
  assert.equal(first.listenerCount('done'), 1);
  target.session.emit('will-download', {}, second, target);
  assert.equal(target.session.listenerCount('will-download'), 0);
  first.emit('done', {}, 'cancelled');
  second.emit('done', {}, 'interrupted');
  assert.deepEqual(reports, [{ click: 2, reason: 'interrupted' }]);
  assert.equal(first.listenerCount('updated') + second.listenerCount('updated'), 0);
});

test('a rejected request cannot leak a session listener or silently lose its failure', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const target = imageTarget();
  const reports = [];
  saveImageAs(target, imageUrl, reason => reports.push(reason));
  t.mock.timers.tick(60_000);
  assert.deepEqual(reports, ['timed out']);
  assert.equal(target.session.listenerCount('will-download'), 0);
  assert.equal(target.listenerCount('destroyed'), 0);
  assert.equal(target.listenerCount('did-start-navigation'), 0);
});
