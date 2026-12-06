import assert from 'node:assert/strict';
import test from 'node:test';

import { registerPreviewFrameNavigationGuard, shouldBlockPreviewFrameNavigation } from './preview-frame-navigation.mjs';

const isAppOrigin = (url) => new URL(url).origin === 'http://127.0.0.1:3902';
const opaque = (url) => shouldBlockPreviewFrameNavigation({ isMainFrame: false, frameOrigin: 'null', url, isAppOrigin });

test('registers a frame-navigation listener and logs only the blocked host', () => {
  const mainFrame = {};
  let listener;
  const webContents = {
    mainFrame,
    on: (event, callback) => {
      assert.equal(event, 'will-frame-navigate');
      listener = callback;
    },
  };
  const blockedHosts = [];
  registerPreviewFrameNavigationGuard(webContents, isAppOrigin, (host) => blockedHosts.push(host));

  let prevented = false;
  listener({
    isMainFrame: false,
    frame: { url: 'http://127.0.0.1:3902/api/fs/preview/grant-a/tmp/index.html', parent: mainFrame, origin: 'null' },
    initiator: null,
    url: 'https://example.com/?data=private',
    preventDefault: () => { prevented = true; },
  });

  assert.equal(prevented, true);
  assert.deepEqual(blockedHosts, ['example.com']);
});

test('refuses an opaque frame leaving for any other address', () => {
  for (const url of [
    'https://example.com/?data=conversation',
    'http://127.0.0.1:3902/api/session',
    'http://127.0.0.1:3902/api/fs/raw?path=/tmp/document.pdf',
    'http://127.0.0.1:3902/',
    'http://127.0.0.1:9999/api/fs/preview/grant-a/tmp/index.html',
    'javascript:alert(1)',
    'not a url',
  ]) {
    assert.equal(opaque(url), true, url);
  }
});

for (const pathname of ['/api/fs/raw', '/ohpichamber/api/fs/raw']) {
  test(`allows the app to load a PDF into an empty direct child through ${pathname}`, () => {
    const mainFrame = {};
    const frame = { url: '', parent: mainFrame };
    const url = `http://127.0.0.1:3902${pathname}?path=/tmp/document.pdf&oc_url_token=x`;

    const blocked = shouldBlockPreviewFrameNavigation({
      isMainFrame: false, frameOrigin: 'null', frame, initiator: mainFrame, mainFrame, url, isAppOrigin,
    });

    assert.equal(blocked, false);
  });
}

for (const [name, setup] of [
  ['a loaded preview', (mainFrame) => ({ frame: { url: 'http://127.0.0.1:3902/api/fs/preview/grant-a/tmp/index.html', parent: mainFrame }, initiator: mainFrame })],
  ['an empty frame navigating itself', (mainFrame) => { const frame = { url: '', parent: mainFrame }; return { frame, initiator: frame }; }],
  ['a preview initiating an empty frame', (mainFrame) => ({ frame: { url: '', parent: mainFrame }, initiator: { url: 'http://127.0.0.1:3902/api/fs/preview/grant-a/tmp/index.html' } })],
  ['a nested frame', (mainFrame) => ({ frame: { url: '', parent: {} }, initiator: mainFrame })],
  ['an unknown initiator', () => ({ frame: { url: '' }, initiator: null })],
  ['a detached frame URL', (mainFrame) => ({ frame: { get url() { throw new Error('detached'); }, parent: mainFrame }, initiator: mainFrame })],
  ['a detached frame parent', (mainFrame) => ({ frame: { url: '', get parent() { throw new Error('detached'); } }, initiator: mainFrame })],
]) {
  test(`refuses raw file navigation from ${name}`, () => {
    const mainFrame = {};
    const { frame, initiator } = setup(mainFrame);
    const url = 'http://127.0.0.1:3902/api/fs/raw?path=/tmp/document.pdf';

    const blocked = shouldBlockPreviewFrameNavigation({
      isMainFrame: false, frameOrigin: 'null', frame, initiator, mainFrame, url, isAppOrigin,
    });

    assert.equal(blocked, true);
  });
}

for (const url of [
  'https://example.com/api/fs/raw?path=/tmp/document.pdf',
  'http://127.0.0.1:9999/api/fs/raw?path=/tmp/document.pdf',
  'http://127.0.0.1:3902/api/fs/raw/extra?path=/tmp/document.pdf',
  'http://127.0.0.1:3902/api/session',
  'http://127.0.0.1:3902/api/fs/serve/tmp/document.pdf',
  'http://127.0.0.1:3902/api/spaces/0123456789ab/fs/raw?path=/tmp/document.pdf',
  'http://127.0.0.1:3902/api/other/api/fs/raw?path=/tmp/document.pdf',
  'ohpichamber-ui://app/api/fs/raw?path=/tmp/document.pdf',
]) {
  test(`refuses an app-initiated empty frame loading ${url}`, () => {
    const mainFrame = {};
    const frame = { url: '', parent: mainFrame };

    const blocked = shouldBlockPreviewFrameNavigation({
      isMainFrame: false, frameOrigin: 'null', frame, initiator: mainFrame, mainFrame, url,
      isAppOrigin: (value) => value.startsWith('ohpichamber-ui:') || isAppOrigin(value),
    });

    assert.equal(blocked, true);
  });
}

test('lets an opaque frame stay on local schemes', () => {
  for (const url of [
    'about:srcdoc',
    'about:blank',
    'data:text/html,<p>hi</p>',
    'blob:http://127.0.0.1:3902/0f2d',
  ]) {
    assert.equal(opaque(url), false, url);
  }
});

test('leaves the main frame and frames with an origin of their own alone', () => {
  assert.equal(shouldBlockPreviewFrameNavigation({ isMainFrame: true, frameOrigin: 'null', url: 'https://example.com/', isAppOrigin }), false);
  assert.equal(shouldBlockPreviewFrameNavigation({ isMainFrame: false, frameOrigin: 'https://docs.example', url: 'https://example.com/', isAppOrigin }), false);
});

test('allows the app HTML preview while confining each frame to its grant', () => {
  const mainFrame = {};
  const grantA = 'http://127.0.0.1:3902/api/fs/preview/grant-a/tmp/site/index.html';
  const grantAOther = 'http://127.0.0.1:3902/api/fs/preview/grant-a/tmp/site/about.html';
  const grantB = 'http://127.0.0.1:3902/api/fs/preview/grant-b/tmp/site/index.html';
  const emptyFrame = { url: '', parent: mainFrame };
  const previewFrame = { url: grantA, parent: mainFrame };
  const pdfFrame = { url: 'http://127.0.0.1:3902/api/fs/raw?path=/tmp/document.pdf', parent: mainFrame };
  const navigate = (frame, initiator, url) => shouldBlockPreviewFrameNavigation({
    isMainFrame: false, frameOrigin: 'null', frame, initiator, mainFrame, url, isAppOrigin,
  });

  assert.equal(navigate(emptyFrame, mainFrame, grantA), false, 'the app loads a preview into a new frame');
  assert.equal(navigate(previewFrame, mainFrame, grantB), false, 'the app reloads the preview with a new grant after a save');
  assert.equal(navigate(previewFrame, previewFrame, grantAOther), false, 'the preview follows its own links within its grant');
  assert.equal(navigate(previewFrame, previewFrame, grantB), true, 'the preview cannot reach another grant');
  assert.equal(navigate(previewFrame, previewFrame, 'http://127.0.0.1:3902/api/fs/raw?path=/etc/hosts'), true, 'the preview cannot reach other file routes');
  assert.equal(navigate(previewFrame, previewFrame, 'https://example.com/'), true, 'the preview cannot leave the app origin');
  assert.equal(navigate(emptyFrame, emptyFrame, grantA), true, 'an empty frame cannot navigate itself to a preview');
  assert.equal(navigate(pdfFrame, pdfFrame, grantA), true, 'a frame showing a PDF cannot navigate to a preview');
  assert.equal(navigate(pdfFrame, mainFrame, grantA), true, 'a frame showing a PDF is not a preview frame');
  assert.equal(navigate({ url: '', parent: pdfFrame }, mainFrame, grantA), true, 'a nested frame cannot load a preview');
  assert.equal(navigate(emptyFrame, mainFrame, 'https://example.com/api/fs/preview/grant-a/x.html'), true, 'a preview cannot come from another origin');
  assert.equal(navigate({ get url() { throw new Error('detached'); } }, mainFrame, grantA), true, 'a detached frame cannot claim the preview exception');
  assert.equal(navigate(emptyFrame, mainFrame, 'http://127.0.0.1:3902/api/fs/serve/tmp/index.html'), true, 'the retired serve route is not opened');
});

test('no longer opens the retired guest routes to opaque frames', () => {
  for (const url of [
    'http://127.0.0.1:3902/api/guests/demo/index.html?oc_url_token=x',
    'http://127.0.0.1:3902/api/guest-files/0123456789abcdef0123456789abcdef/index.html',
  ]) {
    assert.equal(opaque(url), true, url);
  }
});
