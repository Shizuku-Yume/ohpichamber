import { describe, expect, it, vi } from 'vitest';
import { registerNotificationRoutes } from './routes.js';
import { createPushRuntime } from './push-runtime.js';

const visibilityRoutes = () => {
  const posts = new Map();
  const gets = new Map();
  const runtime = createPushRuntime({});
  const updateUiVisibility = vi.fn(runtime.updateUiVisibility);
  registerNotificationRoutes({
    get: (path, handle) => gets.set(path, handle),
    post: (path, handle) => posts.set(path, handle),
    delete: () => {},
  }, {
    uiAuthController: { ensureSessionToken: (req) => req.owner },
    getUiSessionTokenFromRequest: (req) => req.owner,
    updateUiVisibility,
    isUiVisible: runtime.isUiVisible,
  });
  const request = async (owner, body) => {
    const response = {
      header: vi.fn().mockReturnThis(),
      status: vi.fn().mockReturnThis(),
      type: vi.fn().mockReturnThis(),
      json: (value) => value,
    };
    const handler = (body ? posts : gets).get('/api/push/visibility');
    return handler({ owner, body }, response);
  };
  return { request, updateUiVisibility };
};

describe('window visibility route', () => {
  it('requires an authenticated owner, even when the payload names a window and a session', async () => {
    const { request, updateUiVisibility } = visibilityRoutes();
    const reply = await request(null, { visible: true, windowId: 'one', uiToken: 'alice' });
    expect(reply).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(updateUiVisibility).not.toHaveBeenCalled();
    expect(await request(null)).toMatchObject({ status: 401 });
  });

  it('scopes both the update and the aggregate read to the session, never to a body field', async () => {
    const { request, updateUiVisibility } = visibilityRoutes();
    await request('alice', { visible: true, platform: 'web', windowId: '  one  ', uiToken: 'bob' });
    expect(updateUiVisibility).toHaveBeenCalledWith('alice', true, 'web', 'one');
    await request('alice', { visible: false, windowId: 'two' });
    await request('bob', { visible: false, windowId: 'one' });
    expect(await request('alice')).toEqual({ ok: true, visible: true });
    expect(await request('bob')).toEqual({ ok: true, visible: false });
    await request('alice', { visible: false, windowId: 'one' });
    expect(await request('alice')).toEqual({ ok: true, visible: false });
  });

  it('accepts bounded window ids, isolating missing and malformed ids in the legacy slot', async () => {
    const { request, updateUiVisibility } = visibilityRoutes();
    const id = 'x'.repeat(128);
    await request('alice', { visible: true, windowId: id });
    expect(updateUiVisibility).toHaveBeenCalledWith('alice', true, undefined, id);
    for (const windowId of [undefined, ' ', 42, {}, 'x'.repeat(129)]) {
      expect(await request('alice', { visible: false, windowId })).toEqual({ ok: true });
      expect(updateUiVisibility).toHaveBeenLastCalledWith('alice', false, undefined, undefined);
    }
    expect(await request('alice')).toEqual({ ok: true, visible: true });
  });
});
