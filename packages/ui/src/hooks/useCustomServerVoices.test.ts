import { describe, expect, test } from 'bun:test';

import { readVoiceListAnswer } from './useCustomServerVoices';

describe('readVoiceListAnswer', () => {
  test('a list of voices is listed', () => {
    expect(readVoiceListAnswer(200, '{"voices":["af_bella","af_sky"]}')).toEqual({ kind: 'listed', voices: ['af_bella', 'af_sky'] });
  });

  test('an empty list means the server has none, so free text stays the only control', () => {
    expect(readVoiceListAnswer(200, '{"voices":[]}')).toEqual({ kind: 'none' });
  });

  test('a known failure keeps its reason', () => {
    for (const code of ['rejected_key', 'remote_disabled', 'enterprise_mode', 'invalid_base_url', 'unreachable', 'redirected', 'list_too_large', 'credential_unavailable', 'upstream_error'] as const) {
      expect(readVoiceListAnswer(502, JSON.stringify({ code }))).toEqual({ kind: 'failed', code });
    }
  });

  test('an unreadable answer is a failure, never an authoritative empty list', () => {
    for (const [status, text] of [[502, '{"code":"something_new"}'], [200, '<html></html>'], [500, ''], [502, '{"error":"Bad gateway"}'], [200, '{"voices":"not-an-array"}']] as const) {
      expect(readVoiceListAnswer(status, text)).toEqual({ kind: 'failed', code: 'upstream_error' });
    }
  });

  test('a failure never presents voices: a failed answer cannot parse as listed', () => {
    // The schema union reads either {voices} or {code}; a body carrying both a
    // code and voices must not silently become a picker list, because the
    // server only sends `code` when the upstream answer cannot be trusted.
    const answer = readVoiceListAnswer(502, '{"code":"rejected_key","voices":["stolen"]}');
    expect(answer).toEqual({ kind: 'failed', code: 'rejected_key' });
  });

  test('a server too old to have the route has no list to offer', () => {
    expect(readVoiceListAnswer(404, '{"error":"Not found"}')).toEqual({ kind: 'none' });
    expect(readVoiceListAnswer(405, '')).toEqual({ kind: 'none' });
  });
});
