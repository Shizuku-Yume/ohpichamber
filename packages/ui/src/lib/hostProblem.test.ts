import { describe, expect, test } from 'bun:test';
import {
  HostRequestError,
  hostErrorMessage,
  hostProblemMessage,
  readHostProblem,
  throwHostError,
} from './hostProblem';
import { formatMessage, useI18nStore } from '@/lib/i18n/store';

const generic = formatMessage(useI18nStore.getState().dictionary, 'hostRequestError.generic');

const problemResponse = (problem: string, status = 400) =>
  new Response(problem, { status, headers: { 'content-type': 'application/problem+json' } });

const validProblemJson = (extra = '', status = 400) => problemResponse(
  `{"type":"urn:ohpichamber:problem:INVALID_REQUEST","title":"Host request failed","status":${status},`
  + `"detail":"directory must be a string","code":"INVALID_REQUEST","retryable":false${extra}}`,
  status >= 400 ? status : 400,
);

const validProblem = (extra = '', status = 400) => validProblemJson(extra, status);

describe('readHostProblem', () => {
  test('reads a problem document from a response', async () => {
    const problem = await readHostProblem(validProblem(',"details":{"path":"options.recursive"}'));
    expect(problem?.code).toBe('INVALID_REQUEST');
    expect(problem?.detail).toBe('directory must be a string');
    expect(problem?.status).toBe(400);
  });

  test('returns undefined for a legacy error body', async () => {
    expect(await readHostProblem(problemResponse('{"error":"legacy shape"}'))).toBeUndefined();
  });

  test('returns undefined for an HTML body, plain text, and an empty body', async () => {
    expect(await readHostProblem(new Response('<html><body>Bad Gateway</body></html>', { status: 502 }))).toBeUndefined();
    expect(await readHostProblem(new Response('not json at all', { status: 500 }))).toBeUndefined();
    expect(await readHostProblem(new Response(null, { status: 500 }))).toBeUndefined();
  });

  test('returns undefined when required fields are missing or the type does not match the code', async () => {
    const missingDetail = problemResponse(
      '{"type":"urn:ohpichamber:problem:INVALID_REQUEST","title":"Host request failed","status":400,'
      + '"code":"INVALID_REQUEST","retryable":false}',
    );
    expect(await readHostProblem(missingDetail)).toBeUndefined();
    const wrongType = problemResponse(
      '{"type":"urn:ohpichamber:problem:WRONG","title":"Host request failed","status":400,'
      + '"detail":"directory must be a string","code":"INVALID_REQUEST","retryable":false}',
    );
    expect(await readHostProblem(wrongType)).toBeUndefined();
    expect(await readHostProblem(validProblem('', 200))).toBeUndefined();
  });
});

describe('hostProblemMessage', () => {
  test('uses the server detail when a problem document is present', async () => {
    expect(await hostProblemMessage(validProblem())).toBe('directory must be a string');
  });

  test('falls back to the translated generic message for a non-problem body', async () => {
    expect(await hostProblemMessage(new Response('<html>proxy error</html>', { status: 502 }))).toBe(generic);
    expect(await hostProblemMessage(new Response(null, { status: 500 }))).toBe(generic);
  });
});

describe('throwHostError', () => {
  test('throws a HostRequestError carrying the problem status, code, and detail', async () => {
    const failure = await throwHostError(validProblem()).catch((cause) => cause);
    expect(failure).toBeInstanceOf(HostRequestError);
    expect(failure.status).toBe(400);
    expect(failure.code).toBe('INVALID_REQUEST');
    expect(failure.message).toBe('directory must be a string');
  });

  test('exposes the zod input path from details', async () => {
    const failure = await throwHostError(validProblem(',"details":{"path":"options.recursive"}')).catch((cause) => cause);
    expect(failure.path).toBe('options.recursive');
  });

  test('exposes the domain reason from details.reason', async () => {
    const failure = await throwHostError(validProblem(',"details":{"reason":"path_not_found"}')).catch((cause) => cause);
    expect(failure.reason).toBe('path_not_found');
  });

  test('omits path and reason when details do not carry them', async () => {
    const failure = await throwHostError(validProblem()).catch((cause) => cause);
    expect(failure.path).toBeUndefined();
    expect(failure.reason).toBeUndefined();
  });

  test('synthesizes a generic problem when the body is not a problem document', async () => {
    const failure = await throwHostError(new Response('<html>proxy</html>', { status: 502 })).catch((cause) => cause);
    expect(failure).toBeInstanceOf(HostRequestError);
    expect(failure.message).toBe(generic);
    expect(failure.status).toBe(502);
    expect(failure.code).toBe('OPERATION_FAILED');
  });
});

describe('hostErrorMessage', () => {
  test('prefers the problem detail of a HostRequestError', async () => {
    const failure = await throwHostError(validProblem()).catch((cause) => cause);
    expect(hostErrorMessage(failure)).toBe('directory must be a string');
  });

  test('keeps the message of an ordinary Error', () => {
    expect(hostErrorMessage(new Error('network down'))).toBe('network down');
  });

  test('falls back to the generic message for a non-error or empty message', () => {
    expect(hostErrorMessage('a string')).toBe(generic);
    expect(hostErrorMessage(new Error('   '))).toBe(generic);
    expect(hostErrorMessage(undefined)).toBe(generic);
  });
});
