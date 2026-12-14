import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNotificationTriggerRuntime } from './runtime.js';

afterEach(() => { vi.unstubAllEnvs(); });
const item = { provider: 'github', instance: 'github.com', owner: 'acme', repo: 'private', number: 7 };
const harness = (settings = {}, visible = false) => {
  const native = vi.fn(() => true);
  const ui = vi.fn(); const push = vi.fn(); const apns = vi.fn();
  const runtime = createNotificationTriggerRuntime({
    readSettingsFromDisk: async () => ({ nativeNotificationsEnabled: true, notificationMode: 'always', locale: 'zh-CN', ...settings }),
    emitDesktopNotification: native, broadcastUiNotification: ui, sendPushToAllUiSessions: push,
    sendApnsToAllUiSessions: apns, isAnyInteractiveClientVisible: () => visible,
    sessionService: { open: async () => null, list: async () => [] },
    resolveSessionScope: () => ({ kind: 'workspace' }),
    buildOpenCodeUrl: (value) => `http://localhost${value}`, getOpenCodeAuthHeaders: () => ({}),
  });
  return { runtime, native, ui, push, apns };
};

describe('pull request notifications', () => {
  it('uses the same native, UI and push channels as session notifications', async () => {
    const h = harness();
    await h.runtime.notifyPullRequest({ item, event: 'checks-failed' });
    expect(h.native.mock.calls[0][0]).toMatchObject({ kind: 'pull-request', title: '拉取请求检查失败', body: 'acme/private#7' });
    expect(h.ui).toHaveBeenCalledTimes(1);
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.apns).toHaveBeenCalledTimes(1);
  });
  it('respects the profile toggle for all delivery channels', async () => {
    const h = harness({ notifyOnPullRequests: false });
    await h.runtime.notifyPullRequest({ item, event: 'merged' });
    for (const sink of [h.native, h.ui, h.push, h.apns]) expect(sink).not.toHaveBeenCalled();
  });
});

it('sends canonical GitHub links to native and UI only, never a supplied origin or path', async () => {
  const h = harness();
  await h.runtime.notifyPullRequest({ item, event: 'merged' });
  const url = 'https://github.com/acme/private/pull/7';
  expect(h.native.mock.calls[0][0].itemUrl).toBe(url);
  expect(h.ui.mock.calls[0][0].itemUrl).toBe(url);
  expect(JSON.stringify(h.apns.mock.calls)).not.toContain(url);
  for (const invalid of [{ instance: 'unrecognized.invalid' }, { repo: '../admin' }, { number: 0 }]) {
    await h.runtime.notifyPullRequest({ item: { ...item, ...invalid }, event: 'closed' });
    expect(h.native.mock.calls.at(-1)[0]).not.toHaveProperty('itemUrl');
  }
});
