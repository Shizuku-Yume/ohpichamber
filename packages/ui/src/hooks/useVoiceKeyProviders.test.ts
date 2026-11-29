import { describe, expect, test } from 'bun:test';

import { autoSelectedKeyProvider, voiceKeyProvidersFor, type VoiceKeyProviderSource } from './useVoiceKeyProviders';

const keyed = (providerId: string, endpoint: string | null, over: Partial<VoiceKeyProviderSource['auth']> = {}): VoiceKeyProviderSource => ({
  providerId,
  name: providerId,
  endpoint,
  auth: { status: 'configured', method: 'api-key', ...over },
});

describe('voiceKeyProvidersFor', () => {
  test('only configured api-key providers are ever offered', () => {
    const catalog = [
      keyed('api-key-provider', 'http://127.0.0.1:9/v1'),
      keyed('oauth-only', 'http://127.0.0.1:9/v1', { method: 'oauth' }),
      keyed('missing-key', 'http://127.0.0.1:9/v1', { status: 'missing' }),
    ];
    const rows = voiceKeyProvidersFor(catalog, 'http://127.0.0.1:9/v1');
    expect(rows.map((row) => row.providerId)).toEqual(['api-key-provider']);
  });

  test('a provider matches only when its endpoint is the custom server', () => {
    const catalog = [
      keyed('same-server', 'http://127.0.0.1:9/v1'),
      keyed('other-server', 'https://other.example/v1'),
    ];
    const rows = voiceKeyProvidersFor(catalog, 'http://127.0.0.1:9/v1');
    expect(rows.find((row) => row.providerId === 'same-server')?.matches).toBe(true);
    expect(rows.find((row) => row.providerId === 'other-server')?.matches).toBe(false);
  });

  test('endpoint comparison ignores trailing slashes, query and hash', () => {
    const catalog = [keyed('noise', 'http://127.0.0.1:9/v1/?key=redacted#fragment')];
    const rows = voiceKeyProvidersFor(catalog, 'http://127.0.0.1:9/v1');
    expect(rows[0]?.matches).toBe(true);
  });

  test('a provider whose endpoint differs by host or port never matches', () => {
    const catalog = [
      keyed('other-host', 'http://192.168.1.1:9/v1'),
      keyed('other-port', 'http://127.0.0.1:10/v1'),
      keyed('other-scheme', 'https://127.0.0.1:9/v1'),
    ];
    const rows = voiceKeyProvidersFor(catalog, 'http://127.0.0.1:9/v1');
    expect(rows.every((row) => !row.matches)).toBe(true);
  });

  test('unparseable or missing endpoints never match and never throw', () => {
    const catalog = [
      keyed('no-endpoint', null),
      keyed('garbage-endpoint', 'not a url'),
    ];
    const rows = voiceKeyProvidersFor(catalog, 'http://127.0.0.1:9/v1');
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => !row.matches)).toBe(true);
    expect(voiceKeyProvidersFor(catalog, 'not a url either').every((row) => !row.matches)).toBe(true);
  });
});

describe('autoSelectedKeyProvider', () => {
  test('the single matching provider auto-selects', () => {
    const rows = voiceKeyProvidersFor([keyed('one', 'http://127.0.0.1:9/v1'), keyed('two', 'https://elsewhere.example/v1')], 'http://127.0.0.1:9/v1');
    expect(autoSelectedKeyProvider(rows)?.providerId).toBe('one');
  });

  test('two providers on the same server never auto-select — the user picks', () => {
    const rows = voiceKeyProvidersFor([keyed('one', 'http://127.0.0.1:9/v1'), keyed('two', 'http://127.0.0.1:9/v1')], 'http://127.0.0.1:9/v1');
    expect(autoSelectedKeyProvider(rows)).toBeNull();
  });

  test('no match means no auto-selection', () => {
    const rows = voiceKeyProvidersFor([keyed('one', 'https://elsewhere.example/v1')], 'http://127.0.0.1:9/v1');
    expect(autoSelectedKeyProvider(rows)).toBeNull();
    expect(autoSelectedKeyProvider([])).toBeNull();
  });
});
