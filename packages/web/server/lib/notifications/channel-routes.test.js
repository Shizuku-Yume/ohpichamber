import { describe, expect, it, vi } from 'vitest';

import { registerNotificationChannelRoutes } from './channel-routes.js';

const setup = () => {
  const handlers = new Map();
  const app = {
    get: (route, ...chain) => handlers.set(`GET ${route}`, chain.at(-1)),
    put: (route, ...chain) => handlers.set(`PUT ${route}`, chain.at(-1)),
    delete: (route, ...chain) => handlers.set(`DELETE ${route}`, chain.at(-1)),
  };
  const channels = {
    list: vi.fn(async () => []),
    connect: vi.fn(async () => ({ instance: 'https://example.org' })),
    disconnect: vi.fn(async () => ({ removed: false })),
  };
  const response = {
    status: vi.fn(function() { return this; }),
    header: vi.fn(function() { return this; }),
    type: vi.fn(function() { return this; }),
    json: vi.fn(),
  };
  registerNotificationChannelRoutes(app, { channels });
  return { handlers, channels, response };
};

describe('notification channel routes', () => {
  it.each([undefined, null, false, 42, 'token'])('passes missing fields for a non-object body %s', async (body) => {
    const { handlers, channels, response } = setup();
    await handlers.get('PUT /api/notifications/channels/:providerId/account')({
      params: { providerId: 'ext-test' }, body,
    }, response);
    expect(channels.connect).toHaveBeenCalledWith({
      providerId: 'ext-test', instance: undefined, token: undefined, username: undefined,
    });
    expect(response.json).toHaveBeenCalledWith({ channel: { instance: 'https://example.org' } });
  });

  it('passes unchecked object fields to the channel owner, including inherited fields', async () => {
    const { handlers, channels, response } = setup();
    const body = Object.assign(Object.create({ token: 'inherited' }), {
      instance: ['unchecked'], username: 7,
    });
    await handlers.get('PUT /api/notifications/channels/:providerId/account')({
      params: { providerId: 'ext-test' }, body,
    }, response);
    expect(channels.connect).toHaveBeenCalledWith({
      providerId: 'ext-test', instance: ['unchecked'], token: 'inherited', username: 7,
    });
  });

  it.each([
    [{ status: 401, message: 'Refused', code: 'TOKEN_REFUSED' }, 401, 'Refused', 'UNAUTHORIZED', 'TOKEN_REFUSED', 'Host request failed', false],
    [{ status: '401', message: '', code: false }, 500, 'The channel request failed', 'OPERATION_FAILED', undefined, 'Host operation failed', true],
    [{ status: 400.5 }, 500, 'The channel request failed', 'OPERATION_FAILED', undefined, 'Host operation failed', true],
    [{ status: 600 }, 500, 'The channel request failed', 'OPERATION_FAILED', undefined, 'Host operation failed', true],
    [null, 500, 'The channel request failed', 'OPERATION_FAILED', undefined, 'Host operation failed', true],
    ['failure', 500, 'The channel request failed', 'OPERATION_FAILED', undefined, 'Host operation failed', true],
    [{ status: 404, message: 'This notification channel is not available: the extension is paused, removed, or not approved.', code: 'CHANNEL_UNKNOWN' }, 404, 'This notification channel is not available: the extension is paused, removed, or not approved.', 'NOT_FOUND', 'CHANNEL_UNKNOWN', 'Host request failed', false],
    [{ status: 409, message: 'A newer account action replaced this connection.', code: 'CONNECT_SUPERSEDED' }, 409, 'A newer account action replaced this connection.', 'CONFLICT', 'CONNECT_SUPERSEDED', 'Host request failed', false],
    [{ status: 400, message: 'A token is required.', code: 'TOKEN_REQUIRED' }, 400, 'A token is required.', 'INVALID_REQUEST', 'TOKEN_REQUIRED', 'Host request failed', false],
    [{ status: 502, message: 'broken answer', code: 'MALFORMED_PROVIDER_RESPONSE' }, 502, 'broken answer', 'OPERATION_FAILED', 'MALFORMED_PROVIDER_RESPONSE', 'Host operation failed', true],
    [{ status: 503, message: 'The channel queue is full.', code: 'CHANNEL_BUSY' }, 503, 'The channel queue is full.', 'SERVICE_UNAVAILABLE', 'CHANNEL_BUSY', 'Host operation failed', true],
  ])('keeps failure status and fallback rules for %s', async (error, status, detail, code, reason, title, retryable) => {
    const { handlers, channels, response } = setup();
    channels.list.mockRejectedValue(error);
    await handlers.get('GET /api/notifications/channels')({}, response);
    expect(response.status).toHaveBeenCalledWith(status);
    expect(response.type).toHaveBeenCalledWith('application/problem+json');
    const expected = {
      type: `urn:ohpichamber:problem:${code}`,
      title,
      status,
      detail,
      code,
      retryable,
    };
    if (reason !== undefined) expected.details = { reason };
    expect(response.json).toHaveBeenCalledWith(expected);
  });
});
