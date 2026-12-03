import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isPackagedUiDocumentUrl, isPackagedUiRuntimeRequest } from './packaged-ui-routing.mjs';

describe('packaged UI runtime routing', () => {
  it('recognizes runtime paths without treating packaged assets as runtime requests', () => {
    for (const path of ['/api', '/api/session/ses_1', '//api/session/ses_1', '/%61pi/session/ses_1', '/auth', '/auth/session', '/health']) {
      assert.equal(isPackagedUiRuntimeRequest(`ohpichamber-ui://app${path}`), true);
    }
    for (const path of ['/assets/main.js', '/index.html', '/healthy']) {
      assert.equal(isPackagedUiRuntimeRequest(`ohpichamber-ui://app${path}`), false);
    }
  });
});

describe('packaged UI document identity', () => {
  it('recognizes application-shell documents by scheme and host, not by origin', () => {
    // WHATWG URL reports an opaque origin ("null") for a custom scheme, so an
    // origin comparison could never match the packaged shell.
    assert.equal(new URL('ohpichamber-ui://app/index.html').origin, 'null');
    for (const url of [
      'ohpichamber-ui://app',
      'ohpichamber-ui://app/',
      'ohpichamber-ui://app/index.html',
      'ohpichamber-ui://app/mini-chat.html?mode=draft',
      'ohpichamber-ui://app/__splash',
    ]) {
      assert.equal(isPackagedUiDocumentUrl(url), true, url);
    }
  });

  it('refuses remote pages, another packaged host, and non-URL navigation targets', () => {
    for (const url of [
      'http://127.0.0.1:57123/index.html',
      'https://remote.example/index.html',
      'ohpichamber-ui://evil/index.html',
      'ohpichamber-ui://app.evil/index.html',
      'ohpichamber-ui://user@app.example/index.html',
      'file:///opt/OhPiChamber/resources/web-dist/index.html',
      'data:text/html,<p>splash</p>',
      'about:blank',
      'not a url',
      '',
    ]) {
      assert.equal(isPackagedUiDocumentUrl(url), false, url);
    }
  });
});
