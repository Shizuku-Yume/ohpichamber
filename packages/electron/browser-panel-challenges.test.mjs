import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { createBrowserPanelChallenges } from './browser-panel-challenges.mjs';

const fixtureCredentials = { username: 'fixture-user', password: 'fixture-only' };
const target = 'https://panel.test:8443/private?opaque=test';
const appOrigin = 'ohpichamber-ui://app';

const panel = (t) => {
  const messages = [];
  const results = [];
  const session = {};
  const frame = {
    isDestroyed: () => false, detached: false, parent: null, origin: appOrigin, url: appOrigin + '/index.html',
    send(channel, payload) {
      assert.equal(channel, 'ohpichamber:browser-panel-auth');
      messages.push(payload);
    },
  };
  const host = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, mainFrame: frame, getURL: () => frame.url,
  });
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, webContents: host, isVisible: () => true, isFocused: () => true, isMinimized: () => false,
  });
  const guest = Object.assign(new EventEmitter(), {
    id: 42, isDestroyed: () => false, getType: () => 'webview', session, hostWebContents: host,
  });
  const auth = createBrowserPanelChallenges({
    isPanelSession: (candidate) => candidate === session,
    isLocalSender: (sender) => sender === host && sender.getURL() === appOrigin + '/index.html',
    windowFor: (sender) => sender === host ? window : null,
  });
  auth.attach(guest);
  t.after(() => guest.emit('destroyed'));
  const navigate = (url = target, overrides = {}) => guest.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false, ...overrides });
  const login = (challenge = {}, request = {}) => {
    let prevented = 0;
    guest.emit('login', { preventDefault: () => { prevented++; } },
      { url: target, firstAuthAttempt: true, isRequestForNavigation: true, ...request },
      { scheme: 'basic', isProxy: false, host: 'panel.test', port: 8443, realm: 'private realm', ...challenge },
      (...args) => results.push(args));
    assert.equal(prevented, 1);
  };
  const answer = (entry, value = fixtureCredentials, sender = host, senderFrame = frame) => (
    auth.answer({ sender, senderFrame }, entry.webContentsId, entry.requestId, value)
  );
  return { host, window, guest, frame, auth, navigate, login, answer, results, messages };
};

test('binds one response to the original host, frame, guest and request, and exposes only the origin', (t) => {
  const { host, guest, frame, navigate, login, messages, answer, results } = panel(t);
  navigate(target + '#section');
  login();
  const prompt = messages[0];
  assert.deepEqual(messages, [{
    kind: 'request', webContentsId: guest.id, requestId: prompt.requestId, scheme: 'basic', origin: 'https://panel.test:8443', retry: false,
  }]);
  assert.equal(answer(prompt, fixtureCredentials, {}), false);
  assert.equal(answer(prompt, fixtureCredentials, host, { ...frame }), false);
  assert.equal(answer({ ...prompt, webContentsId: guest.id + 1 }), false);
  assert.equal(answer({ ...prompt, requestId: 'wrong' }), false);
  assert.deepEqual(results, []);
  assert.equal(answer(prompt), true);
  assert.equal(answer(prompt), false);
  assert.deepEqual(results, [[fixtureCredentials.username, fixtureCredentials.password]]);
  assert.deepEqual(messages[1], { kind: 'dismiss', webContentsId: guest.id, requestId: prompt.requestId });
  assert.equal(host.listenerCount('did-start-navigation'), 0);
});

test('a redirect and Digest retry get new, independent prompts; duplicates cannot inherit credentials', (t) => {
  const { guest, navigate, login, messages, answer, results } = panel(t);
  navigate('https://initial.test/');
  guest.emit('did-redirect-navigation', { isMainFrame: true, url: target });
  login({ scheme: 'digest' });
  login({ scheme: 'digest' });
  assert.deepEqual(results, [[]]);
  assert.equal(messages.length, 1);
  assert.equal(answer(messages[0]), true);
  login({ scheme: 'digest' }, { firstAuthAttempt: false });
  const retry = messages[2];
  assert.equal(retry.retry, true);
  assert.equal(retry.scheme, 'digest');
  assert.notEqual(retry.requestId, messages[0].requestId);
  assert.equal(answer(messages[0]), false);
  assert.equal(answer(retry, null), true);
  assert.deepEqual(results, [[], [fixtureCredentials.username, fixtureCredentials.password], []]);
});

test('rejects proxies, other schemes, subresources, unrelated navigations, userinfo and wrong hosts/ports', (t) => {
  const { navigate, login, messages, results } = panel(t);
  login();
  navigate(target, { isMainFrame: false });
  login();
  navigate();
  login({ isProxy: true });
  login({ scheme: 'negotiate' });
  login({}, { isRequestForNavigation: false });
  login({}, { url: 'https://panel.test:8443/other' });
  login({ host: 'wrong.test' });
  login({ port: 443 });
  for (const url of ['file:///private', 'https://fixture@panel.test:8443/', 'not a URL']) {
    navigate(url);
    login({}, { url });
  }
  assert.deepEqual(messages, []);
  assert.deepEqual(results, Array.from({ length: 11 }, () => []));
});

test('never attaches to non-panel contents or prompts in a foreign, subframed or hidden host', (t) => {
  const { auth, guest, frame, window, login, navigate, results, messages } = panel(t);
  for (const overrides of [{ getType: () => 'window' }, { session: {} }]) {
    const outsider = Object.assign(new EventEmitter(), { getType: guest.getType, session: guest.session }, overrides);
    auth.attach(outsider);
    assert.equal(outsider.listenerCount('login'), 0);
  }
  navigate();
  frame.parent = {};
  login();
  frame.parent = null;
  frame.url = 'https://other.test/';
  login();
  frame.url = appOrigin + '/index.html';
  window.isVisible = () => false;
  login();
  assert.deepEqual(results, [[], [], []]);
  assert.deepEqual(messages, []);
});

test('tears down pending challenges once on guest, navigation, frame, window and timer expiry', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const end of [
    (p) => p.navigate(),
    (p) => p.navigate(target, { isMainFrame: false }),
    (p) => p.guest.emit('did-fail-load', {}, -2, 'failed', target, true),
    (p) => p.guest.emit('did-navigate'),
    (p) => p.guest.emit('did-stop-loading'),
    (p) => p.guest.emit('render-process-gone'),
    (p) => p.guest.emit('destroyed'),
    (p) => p.host.emit('did-start-navigation', { isMainFrame: true }),
    (p) => p.host.emit('render-process-gone'),
    (p) => p.host.emit('destroyed'),
    (p) => p.window.emit('hide'),
    (p) => p.window.emit('minimize'),
    (p) => p.window.emit('closed'),
    () => t.mock.timers.tick(90_000),
  ]) {
    const p = panel(t);
    p.navigate();
    p.login();
    end(p);
    assert.deepEqual(p.results, [[]]);
    assert.equal(p.messages[1].kind, 'dismiss');
    assert.equal(p.answer(p.messages[0]), false);
    assert.equal(p.host.listenerCount('destroyed'), 0);
    assert.equal(p.window.listenerCount('hide'), 0);
  }
});

test('rechecks owner/session on submission and cancels invalid data or failed delivery without retrying elsewhere', (t) => {
  for (const invalidate of [
    (p) => { p.guest.hostWebContents = null; },
    (p) => { p.guest.session = {}; },
    (p) => { p.host.mainFrame = { ...p.frame }; },
    (p) => { p.frame.detached = true; },
    (p) => { p.frame.url = 'https://other.test/'; },
    (p) => { p.window.isMinimized = () => true; },
    (p) => { p.window.isFocused = () => false; },
  ]) {
    const p = panel(t);
    p.navigate();
    p.login();
    invalidate(p);
    assert.equal(p.answer(p.messages[0]), false);
    assert.deepEqual(p.results, [[]]);
  }
  const p = panel(t);
  p.navigate();
  p.login();
  assert.equal(p.answer(p.messages[0], { username: 'fixture', password: 7 }), false);
  p.frame.send = () => { throw new Error('frame went away'); };
  p.login();
  assert.deepEqual(p.results, [[], []]);
});
