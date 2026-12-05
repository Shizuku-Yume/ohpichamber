import { describe, expect, test } from 'bun:test';

import type { HostProblemDetails } from '@ohpichamber/agent-contract';

import { parseGuestRequestProxyResponse } from './oauth.ts';

const jsonResponse = (status: number, body: string): Response => (
  new Response(body, {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
);

const problemResponse = (status: number, code: HostProblemDetails['code'], detail: string, reason?: string): Response => {
  const problem: HostProblemDetails = {
    type: `urn:ohpichamber:problem:${code}`,
    title: 'Host operation failed',
    status,
    detail,
    code,
    retryable: status >= 500,
  };
  if (reason !== undefined) problem.details = { reason };
  return new Response(JSON.stringify(problem), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });
};

describe('parseGuestRequestProxyResponse', () => {
  test('keeps a successful payload', async () => {
    expect(await parseGuestRequestProxyResponse(jsonResponse(200, '{"status":200,"body":"{\\"ok\\":true}"}'))).toEqual({
      ok: true,
      result: { status: 200, body: '{"ok":true}' },
    });
  });

  test('forwards DISCONNECTED, BAD_PATH, and NO_INTEGRATION', async () => {
    expect(await parseGuestRequestProxyResponse(problemResponse(409, 'CONFLICT', 'Not connected.', 'DISCONNECTED'))).toEqual({
      ok: false,
      code: 'DISCONNECTED',
      message: 'Not connected.',
    });
    expect(await parseGuestRequestProxyResponse(problemResponse(400, 'INVALID_REQUEST', 'Request path must stay on the declared apiOrigin.', 'BAD_PATH'))).toEqual({
      ok: false,
      code: 'BAD_PATH',
      message: 'Request path must stay on the declared apiOrigin.',
    });
    expect(await parseGuestRequestProxyResponse(problemResponse(400, 'INVALID_REQUEST', 'This guest does not declare an API origin.', 'NO_INTEGRATION'))).toEqual({
      ok: false,
      code: 'NO_INTEGRATION',
      message: 'This guest does not declare an API origin.',
    });
  });

  test('unknown or empty failure bodies become HOST_REJECTED', async () => {
    expect(await parseGuestRequestProxyResponse(problemResponse(400, 'INVALID_REQUEST', 'That API token was refused.', 'TOKEN_INVALID'))).toEqual({
      ok: false,
      code: 'HOST_REJECTED',
      message: 'That API token was refused.',
    });
    expect(await parseGuestRequestProxyResponse(new Response('not-json', { status: 500 }))).toEqual({
      ok: false,
      code: 'HOST_REJECTED',
      message: 'Request failed.',
    });
    expect(await parseGuestRequestProxyResponse(jsonResponse(200, '{"status":200}'))).toEqual({
      ok: false,
      code: 'HOST_REJECTED',
      message: 'Request failed.',
    });
  });
});
