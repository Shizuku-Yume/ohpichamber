import { describe, expect, test } from 'bun:test';
import { parseDeepLink } from './deepLinks';

test('retains rejected pairing intents without treating them as navigation', () => {
  const payload = {
    v: 2,
    pairingId: 'pair_expired',
    secret: 'synthetic-expired',
    expiresAt: '2000-01-01T00:00:00.000Z',
    candidates: [{ type: 'lan', url: 'http://127.0.0.1:3901', priority: 10 }],
  };
  const expired = `ohpichamber://connect?v=2&p=${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  expect(parseDeepLink(expired)).toEqual({ type: 'pairing', payload: null });
  expect(parseDeepLink('ohpichamber://connect?v=2&p=malformed')).toEqual({ type: 'pairing', payload: null });
  expect(parseDeepLink('')).toBeNull();
  expect(parseDeepLink('https://example.com')).toBeNull();
});

describe('Usage provider deep-links for Android home widgets', () => {
  test('opens a built-in quota provider', () => {
    expect(parseDeepLink('ohpichamber://settings/usage?provider=cursor')).toEqual({
      type: 'settings', section: 'usage', providerId: 'cursor',
    });
  });

  test('opens a hyphenated custom quota provider id', () => {
    expect(parseDeepLink('ohpichamber://settings/usage?provider=my-custom-provider')).toEqual({
      type: 'settings', section: 'usage', providerId: 'my-custom-provider',
    });
  });

  test('keeps the ordinary Usage destination without a provider', () => {
    expect(parseDeepLink('ohpichamber://settings/usage')).toEqual({
      type: 'settings', section: 'usage',
    });
  });

  test('ignores provider selection outside Usage and malformed provider ids', () => {
    expect(parseDeepLink('ohpichamber://settings/appearance?provider=cursor')).toEqual({
      type: 'settings', section: 'appearance',
    });
    expect(parseDeepLink('ohpichamber://settings/usage?provider=..%2Fsecrets')).toEqual({
      type: 'settings', section: 'usage',
    });
  });
});

describe('New session deep-links', () => {
  test('a link cannot ask the new draft to record', () => {
    // Any app or web page can open a link; the app icon's Dictate action uses the native shortcut channel.
    expect(parseDeepLink('ohpichamber://new-session?dictate=1')).toEqual({
      type: 'new-session', directory: undefined, projectId: undefined, agent: undefined, model: undefined,
    });
  });
});

test('pages links select a received id, never a host, a share URL, or arbitrary paths', () => {
  const receivedId = 'rp_' + '0a'.repeat(16);
  expect(parseDeepLink('ohpichamber://pages')).toEqual({ type: 'pages' });
  expect(parseDeepLink('ohpichamber:/pages?serverId=another')).toEqual({ type: 'pages' });
  for (const link of ['/' + receivedId, '?receivedId=' + receivedId, '?id=' + receivedId]) {
    expect(parseDeepLink('ohpichamber://pages' + link)).toEqual({ type: 'pages', receivedId });
  }
  for (const link of ['?receivedId=..%2Fsecret', '?id=rp_1234', '/' + receivedId + '/edit',
    '?id=' + receivedId + '&receivedId=' + receivedId, '?id=https://example.invalid']) {
    expect(parseDeepLink('ohpichamber://pages' + link)).toBeNull();
  }
});
