import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNotificationTriggerRuntime } from './runtime.js';
import { createNotificationTemplateRuntime } from './template-runtime.js';
import { prepareNotificationLastMessage } from './message.js';
import { message, runtimeSession, scope, snapshot, turn } from '../event-stream/canonical-test-fixtures.js';

const disposers = [];
afterEach(() => { for (const stop of disposers.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllEnvs?.(); });

const fixture = ({ settings = {}, overrides = {}, sessionLookup } = {}) => {
  const web = []; const native = []; const ui = []; const desktop = [];
  const knownSessions = new Map();
  const sessionService = {
    open: async (sessionId) => {
      if (sessionLookup) return sessionLookup(sessionId);
      if (!knownSessions.has(sessionId)) throw new Error('unknown session');
      return snapshot([], [], { sessionId, title: knownSessions.get(sessionId) });
    },
    history: async () => { throw new Error('not expected'); },
    list: async () => ({ items: [{ ...runtimeSession(), metadata: null, metadataRevision: '0', archiveRevision: '0' }], errors: {} }),
    add: (sessionId, title) => knownSessions.set(sessionId, title),
  };
  const readSettingsFromDisk = async () => ({ nativeNotificationsEnabled: true, notificationMode: 'hidden-only', projects: [], ...settings });
  const template = createNotificationTemplateRuntime({
    sessionService, resolveSessionScope: async () => scope,
    readSettingsFromDisk, resolveGitBinaryForSpawn: () => 'git'
  });
  const runtime = createNotificationTriggerRuntime({
    sessionService, resolveSessionScope: async () => scope,
    readSettingsFromDisk, ...template, prepareNotificationLastMessage,
    emitDesktopNotification: (payload) => { desktop.push(payload); return true; }, broadcastUiNotification: (payload) => ui.push(payload),
    sendPushToAllUiSessions: (payload) => web.push(payload), sendApnsToAllUiSessions: (payload) => native.push(payload), ...overrides
  });
  disposers.push(runtime.stop);
  return { runtime, sessionService, web, native, ui, desktop };
};

describe('plugin notifications on devices away from OpenChamber', () => {
  it('pushes the text with the session to open, under a tag that hides the caller\'s', async () => {
    const f = fixture();
    f.sessionService.add('ses_1', 'Release check');
    await f.runtime.pushPluginNotification({ title: 'Release is out', body: 'v2.0.0', tag: 'release-acme', sessionId: 'ses_1' });
    expect(f.web).toHaveLength(1);
    expect(f.web[0]).toMatchObject({
      title: 'Release is out',
      body: 'v2.0.0',
      data: { url: '/?session=ses_1', sessionId: 'ses_1', sessionName: 'Release check', type: 'plugin' },
    });
    expect(f.web[0].tag).toMatch(/^plugin-[0-9a-f]{16}$/);
    expect(f.web[0].tag).not.toContain('release-acme');
    expect(f.native).toHaveLength(1);
    expect(f.native[0]).toMatchObject({ body: 'Release check', sealed: { title: 'Release check', body: 'Release is out: v2.0.0' } });
    expect(f.native[0].tag.startsWith(`${f.web[0].tag}@`)).toBe(true);
  });

  it('repeats the caller\'s tag as the same push tag and stacks tagless notices', async () => {
    const f = fixture();
    await f.runtime.pushPluginNotification({ title: 'One', tag: 'deploy' });
    await f.runtime.pushPluginNotification({ title: 'Two', tag: 'deploy' });
    await f.runtime.pushPluginNotification({ title: 'Three' });
    await f.runtime.pushPluginNotification({ title: 'Four' });
    expect(f.web[0].tag).toBe(f.web[1].tag);
    const tagless = new Set([f.web[2].tag, f.web[3].tag]);
    expect(tagless.size).toBe(2);
    expect(tagless.has(f.web[0].tag)).toBe(false);
  });

  it('clears a session\'s plugin banners when it is viewed or sent a message', async () => {
    const clearApnsNotifications = vi.fn(async () => { });
    const f = fixture({ overrides: { clearApnsNotifications } });
    f.sessionService.add('ses_1', 'Release check');
    await f.runtime.pushPluginNotification({ title: 'Release is out', tag: 'deploy', sessionId: 'ses_1' });
    const nativeTag = f.native[0].tag;
    await f.runtime.clearSessionPushNotifications('ses_1');
    expect(clearApnsNotifications).toHaveBeenCalledTimes(1);
    expect(clearApnsNotifications.mock.calls[0][0].tags).toEqual([`${nativeTag}@${f.native[0].data.nid}`]);
  });

  it('sends a session the service does not know as a generic notice without the forged id', async () => {
    const f = fixture();
    await f.runtime.pushPluginNotification({ title: 'Release is out', tag: 'deploy', sessionId: 'ses_forged' });
    expect(f.web).toHaveLength(1);
    expect(f.web[0].data).toMatchObject({ url: '/', type: 'plugin' });
    expect(f.web[0].data.sessionId).toBeUndefined();
    expect(JSON.stringify(f.web[0])).not.toContain('ses_forged');
    expect(JSON.stringify(f.native[0])).not.toContain('ses_forged');
    expect(f.native[0].data.sessionId).toBeUndefined();
    expect(f.native[0].body).toBe('');
    expect(f.native[0].title).toBe('Agent update');
  });

  it('attaches no session when the service answers a different session id', async () => {
    const f = fixture({
      sessionLookup: async () => snapshot([], [], { sessionId: 'ses_other', title: 'Other' }),
    });
    await f.runtime.pushPluginNotification({ title: 'Release is out', sessionId: 'ses_forged' });
    expect(f.web[0].data).toMatchObject({ url: '/', type: 'plugin' });
    expect(JSON.stringify(f.web[0])).not.toContain('ses_forged');
  });

  it('shows no session name on a phone for a notification without a session', async () => {
    const f = fixture();
    await f.runtime.pushPluginNotification({ title: 'Release is out', body: 'v2.0.0' });
    expect(f.native[0]).toMatchObject({ title: 'Agent update', body: '', sealed: { title: 'Agent update', body: 'Release is out: v2.0.0' } });
  });

  it('keeps the text out of push in enterprise mode', async () => {
    vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '1');
    const f = fixture();
    f.sessionService.add('ses_1', 'Release check');
    await f.runtime.pushPluginNotification({ title: 'Release is out', body: 'v2.0.0', sessionId: 'ses_1' });
    expect(f.web[0]).toMatchObject({ title: 'Agent update', body: '' });
    expect(f.web[0].data.sessionName).toBeUndefined();
    expect(f.native[0]).toMatchObject({ title: 'Agent update', body: '' });
    expect(f.native[0].sealed).toBeUndefined();
    expect(JSON.stringify(f.web[0])).not.toContain('Release');
  });

  it('pushes nothing while the desktop window is focused, unless notifications show in focus', async () => {
    const focused = fixture({ overrides: { getIsWindowFocused: () => true } });
    await focused.runtime.pushPluginNotification({ title: 'Release is out' });
    expect([focused.web, focused.native]).toEqual([[], []]);

    const always = fixture({ settings: { notificationMode: 'always' }, overrides: { getIsWindowFocused: () => true } });
    await always.runtime.pushPluginNotification({ title: 'Release is out' });
    expect(always.native[0]).toMatchObject({ sealed: expect.objectContaining({ body: 'Release is out' }) });
  });

  it('delivers to web push and the phones through one fanout call', async () => {
    // The emit route never awaits this promise; the assertion here is that one
    // call reaches both channels with the same tag family.
    const f = fixture();
    f.sessionService.add('ses_1', 'Release check');
    await f.runtime.pushPluginNotification({ title: 'Release is out', sessionId: 'ses_1' });
    expect(f.web).toHaveLength(1);
    expect(f.native).toHaveLength(1);
    expect(f.native[0].tag.startsWith(`${f.web[0].tag}@`)).toBe(true);
  });
});

describe('push delivery identity and clearing', () => {
  it('carries a rising per-delivery nid in every web and phone payload so phones can match removals', async () => {
    const f = fixture();
    f.sessionService.add('ses_1', 'Release check');
    await f.runtime.pushPluginNotification({ title: 'One', sessionId: 'ses_1' });
    await f.runtime.pushPluginNotification({ title: 'Two', sessionId: 'ses_1' });
    expect(f.web[0].data.nid).toMatch(/^\d+$/);
    expect(Number(f.native[0].data.nid)).toBeLessThan(Number(f.native[1].data.nid));
    expect(f.native[0].data.nid).toBe(f.web[0].data.nid);
    expect(f.native[0].data.tag).toBe(f.web[0].tag);
  });

  it('clears session banners by exact tag@nid entries and repeats them on later pushes', async () => {
    const clearApnsNotifications = vi.fn(async () => { });
    const f = fixture({ overrides: { clearApnsNotifications } });
    f.sessionService.add('ses_1', 'Release check');
    f.sessionService.add('ses_2', 'Other work');
    await f.runtime.pushPluginNotification({ title: 'One', sessionId: 'ses_1' });
    const nid = f.native[0].data.nid;
    const expectedEntry = `${f.native[0].tag}@${nid}`;
    await f.runtime.clearSessionPushNotifications('ses_1');
    expect(clearApnsNotifications).toHaveBeenCalledTimes(1);
    expect(clearApnsNotifications.mock.calls[0][0].tags).toEqual([expectedEntry]);
    expect(Number(nid) > 0).toBe(true);
    await f.runtime.pushPluginNotification({ title: 'Two', sessionId: 'ses_2' });
    const latest = f.web.at(-1);
    expect(latest.clear).toContain(expectedEntry);
    expect(f.native.at(-1).data.clear.split(',')).toContain(expectedEntry);
    expect(f.native.at(-1).data.clear.split(',').some((entry) => entry.startsWith(f.web.at(-1).tag))).toBe(false);
  });

  it('bounds plugin claims to ten per session and keeps other kinds deliverable', async () => {
    const clearApnsNotifications = vi.fn(async () => { });
    const f = fixture({ overrides: { clearApnsNotifications } });
    f.sessionService.add('ses_1', 'Release check');
    for (let n = 0; n < 12; n += 1) await f.runtime.pushPluginNotification({ title: `Note ${n}`, sessionId: 'ses_1' });
    expect(f.web).toHaveLength(12);
    await f.runtime.clearSessionPushNotifications('ses_1');
    expect(clearApnsNotifications).toHaveBeenCalledTimes(1);
    expect(clearApnsNotifications.mock.calls[0][0].tags.length).toBeLessThanOrEqual(10);
    expect(clearApnsNotifications.mock.calls[0][0].tags.length).toBeGreaterThan(0);
    for (const entry of clearApnsNotifications.mock.calls[0][0].tags) {
      expect(entry).toMatch(/^plugin-[0-9a-f]{16}@[0-9a-f-]+@\d+$/);
    }
  });
});
