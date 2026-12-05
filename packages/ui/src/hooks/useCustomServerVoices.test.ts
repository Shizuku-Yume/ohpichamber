import { describe, expect, test } from 'bun:test';

import { readVoiceListAnswer } from './useCustomServerVoices';

const problemBody = (status: number, detail: string, reason: string) => JSON.stringify({
  type: 'urn:ohpichamber:problem:OPERATION_FAILED',
  title: 'Host operation failed',
  status,
  detail,
  code: 'OPERATION_FAILED',
  retryable: status >= 500,
  details: { reason },
});

const invalidBody = (status: number, detail: string, reason: string) => JSON.stringify({
  type: 'urn:ohpichamber:problem:INVALID_REQUEST',
  title: 'Host request failed',
  status,
  detail,
  code: 'INVALID_REQUEST',
  retryable: false,
  details: { reason },
});

const unprocessableBody = (status: number, detail: string, reason: string) => JSON.stringify({
  type: 'urn:ohpichamber:problem:UNPROCESSABLE_CONTENT',
  title: 'Host request failed',
  status,
  detail,
  code: 'UNPROCESSABLE_CONTENT',
  retryable: false,
  details: { reason },
});

describe('readVoiceListAnswer', () => {
  test('a list of voices is listed', () => {
    expect(readVoiceListAnswer(200, '{"voices":["af_bella","af_sky"]}')).toEqual({ kind: 'listed', voices: ['af_bella', 'af_sky'] });
  });

  test('an empty list means the server has none, so free text stays the only control', () => {
    expect(readVoiceListAnswer(200, '{"voices":[]}')).toEqual({ kind: 'none' });
  });

  test('a known failure keeps its reason', () => {
    for (const code of ['rejected_key', 'unreachable', 'redirected', 'list_too_large', 'upstream_error'] as const) {
      expect(readVoiceListAnswer(502, problemBody(502, 'The voice list could not be read from the custom server', code))).toEqual({ kind: 'failed', code });
    }
    expect(readVoiceListAnswer(503, problemBody(503, 'TTS service unavailable', 'upstream_error'))).toEqual({ kind: 'failed', code: 'upstream_error' });
    expect(readVoiceListAnswer(400, invalidBody(400, 'A custom server URL is required', 'invalid_base_url'))).toEqual({ kind: 'failed', code: 'invalid_base_url' });
    expect(readVoiceListAnswer(422, unprocessableBody(422, 'The selected provider credential is unavailable', 'credential_unavailable'))).toEqual({ kind: 'failed', code: 'credential_unavailable' });
  });

  test('an unreadable answer is a failure, never an authoritative empty list', () => {
    for (const [status, text] of [[502, '{"code":"something_new"}'], [200, '<html></html>'], [500, ''], [502, '{"error":"Bad gateway"}'], [200, '{"voices":"not-an-array"}']] as const) {
      expect(readVoiceListAnswer(status, text)).toEqual({ kind: 'failed', code: 'upstream_error' });
    }
  });

  test('a failure never presents voices: a failed answer cannot parse as listed', () => {
    // The voices schema reads {voices}; a problem body whose details smuggle a
    // voices array must not silently become a picker list, because the server
    // only sends a failure reason when the upstream answer cannot be trusted.
    const body = JSON.stringify({
      type: 'urn:ohpichamber:problem:OPERATION_FAILED',
      title: 'Host operation failed',
      status: 502,
      detail: 'The voice list could not be read from the custom server',
      code: 'OPERATION_FAILED',
      retryable: true,
      details: { reason: 'rejected_key', voices: ['stolen'] },
    });
    expect(readVoiceListAnswer(502, body)).toEqual({ kind: 'failed', code: 'rejected_key' });
  });

  test('a problem whose type does not match its code is not a trusted failure answer', () => {
    const mismatched = JSON.stringify({
      type: 'urn:ohpichamber:problem:OPERATION_FAILED',
      title: 'Host operation failed',
      status: 502,
      detail: 'The voice list could not be read from the custom server',
      code: 'INVALID_REQUEST',
      retryable: true,
      details: { reason: 'rejected_key' },
    });
    expect(readVoiceListAnswer(502, mismatched)).toEqual({ kind: 'failed', code: 'upstream_error' });
  });

  test('a server too old to have the route has no list to offer', () => {
    expect(readVoiceListAnswer(404, '{"error":"Not found"}')).toEqual({ kind: 'none' });
    expect(readVoiceListAnswer(405, '')).toEqual({ kind: 'none' });
  });
});
