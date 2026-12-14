import { expect, test } from 'bun:test';

import { useInputStore } from '@/sync/input-store';
import { useSessionUIStore } from '@/sync/session-ui-store';

import type { DeepLinkIntent } from './deepLinks';
import { createDeepLinkQueue, notificationTapIntent, openShortcutSession, type NotificationTapData } from './deepLinkNavigation';
import type { SavedInstanceSwitchOutcome } from './mobileConnections';

test('a notification names its session and the server that sent it', () => {
  expect(notificationTapIntent({ serverId: 'srv-b', sessionId: 'ses-b' })).toEqual({ type: 'session', sessionId: 'ses-b', serverId: 'srv-b' });
  expect(notificationTapIntent({ sessionId: 'ses-old' })).toEqual({ type: 'session', sessionId: 'ses-old' });
  expect(notificationTapIntent({})).toBeNull();
});

test('a notification tap switches once, waits for the new runtime, then opens its session', async () => {
  const opened: string[] = [];
  const queue = createDeepLinkQueue<DeepLinkIntent>((intent) => {
    if (intent.type === 'session') opened.push(intent.sessionId);
    return true;
  });
  const switchCalls: string[] = [];
  let active = 'srv-a';
  const switchToServer = async (serverId: string): Promise<SavedInstanceSwitchOutcome> => {
    switchCalls.push(serverId);
    if (serverId === active) return 'active';
    if (serverId === 'srv-b') {
      active = serverId;
      return 'switched';
    }
    return 'unavailable';
  };
  const tap = (data: NotificationTapData) => {
    const intent = notificationTapIntent(data);
    if (!intent) throw new Error('no intent');
    return queue.apply(intent);
  };

  await queue.setReady(true, switchToServer);
  await tap({ serverId: 'srv-a', sessionId: 'ses-a' });
  expect(switchCalls).toEqual(['srv-a']);
  expect(opened).toEqual(['ses-a']);

  await tap({ serverId: 'srv-b', sessionId: 'ses-b' });
  expect(switchCalls).toEqual(['srv-a', 'srv-b']);
  expect(opened).toEqual(['ses-a']);

  await queue.setReady(false, switchToServer);
  await queue.setReady(true, switchToServer);
  expect(switchCalls).toEqual(['srv-a', 'srv-b', 'srv-b']);
  expect(opened).toEqual(['ses-a', 'ses-b']);

  await tap({ serverId: 'srv-gone', sessionId: 'ses-gone' });
  expect(opened).toEqual(['ses-a', 'ses-b']);
});

test('a tap on a cold start connects its own server instead of waiting for the last one', async () => {
  const opened: string[] = [];
  const queue = createDeepLinkQueue<DeepLinkIntent>((intent) => {
    if (intent.type === 'session') opened.push(intent.sessionId);
    return true;
  });
  const switchCalls: string[] = [];
  const switchToServer = async (serverId: string): Promise<SavedInstanceSwitchOutcome> => {
    switchCalls.push(serverId);
    return switchCalls.length === 1 ? 'switched' : 'active';
  };

  await queue.setReady(false, switchToServer);
  const intent = notificationTapIntent({ serverId: 'srv-b', sessionId: 'ses-b' });
  if (!intent) throw new Error('no intent');
  await queue.apply(intent);
  expect(switchCalls).toEqual(['srv-b']);
  expect(opened).toEqual([]);

  await queue.setReady(true, switchToServer);
  expect(opened).toEqual(['ses-b']);
});

test('the Dictate quick action asks only the draft it opens to record', () => {
  useInputStore.setState({ pendingDraftDictation: null });
  openShortcutSession({ type: 'shortcut-new-session' });
  expect(useInputStore.getState().pendingDraftDictation).toBeNull();

  openShortcutSession({ type: 'shortcut-new-session', dictate: true });
  const { draftId } = useSessionUIStore.getState().newSessionDraft;
  expect(useInputStore.getState().pendingDraftDictation).toEqual({ draftId });
  useInputStore.setState({ pendingDraftDictation: null });
});

test('a push opens the notified reply, never borrowing a message from a different session', () => {
  expect(notificationTapIntent({ sessionId: 's-1', messageId: 'm_2', serverId: 'host-a' }))
    .toEqual({ type: 'session', sessionId: 's-1', messageId: 'm_2', serverId: 'host-a' });
  expect(notificationTapIntent({ deeplink: 'ohpichamber://session/s-1', messageId: 'reply' }))
    .toMatchObject({ sessionId: 's-1', messageId: 'reply' });
  expect(notificationTapIntent({ url: 'ohpichamber://session/s-2', sessionId: 's-1', messageId: 'reply' }))
    .not.toHaveProperty('messageId');
  expect(notificationTapIntent({ sessionId: 's-1', messageId: '../invalid' })).toEqual({ type: 'session', sessionId: 's-1' });
  expect(notificationTapIntent({ sessionId: 's/other' })).toBeNull();
});

test('PR taps validate the exact target and wait for their own runtime', async () => {
  const url = 'https://github.com/acme/repo/pull/57';
  const intent = notificationTapIntent({ serverId: 'remote', url: 'ohpichamber://tracker-item?url=' + encodeURIComponent(url) });
  if (!intent) throw new Error('missing tracker item');
  expect(intent).toEqual({ type: 'tracker-item', url, serverId: 'remote' });
  const opened: DeepLinkIntent[] = [];
  const queue = createDeepLinkQueue<DeepLinkIntent>((target) => { opened.push(target); return true; });
  await queue.setReady(true, async () => 'switched');
  await queue.apply(intent);
  expect(opened).toEqual([]);
  await queue.setReady(true, async () => 'active');
  expect(opened).toHaveLength(1);
  for (const itemUrl of ['javascript:alert(0)', 'https://github.com.evil.invalid/acme/repo/pull/57',
    url + '?token=secret', url.replace('repo', '..'), url.replace('/pull/', '/issues/')]) {
    expect(notificationTapIntent({ itemUrl })).toBeNull();
  }
});

test('a page tap uses the push owner, does not redirect reply taps, and waits for the correct runtime', async () => {
  const receivedId = 'rp_' + 'a'.repeat(32);
  expect(notificationTapIntent({ receivedId })).toEqual({ type: 'pages', receivedId });
  expect(notificationTapIntent({ receivedId, sessionId: 'ses-1' })).toEqual({ type: 'session', sessionId: 'ses-1' });
  expect(notificationTapIntent({ receivedId: '../secret' })).toBeNull();
  expect(notificationTapIntent({ receivedId, serverId: 'bad/host' })).toBeNull();
  expect(notificationTapIntent({ receivedId, url: 'https://elsewhere.invalid' })).toBeNull();
  const tap = notificationTapIntent({ deeplink: 'ohpichamber://pages?serverId=other', receivedId, serverId: 'owner' });
  expect(tap).toEqual({ type: 'pages', receivedId, serverId: 'owner' });
  if (!tap) throw new Error('missing page tap');
  const calls: string[] = [];
  const opened: DeepLinkIntent[] = [];
  const queue = createDeepLinkQueue<DeepLinkIntent>((intent) => { opened.push(intent); return true; }, async (server) => {
    calls.push(server);
    if (server !== 'owner') return 'unavailable';
    return calls.length === 1 ? 'switched' : 'active';
  });
  await queue.apply(tap);
  expect(opened).toEqual([]);
  await queue.setReady(true, null);
  await queue.apply({ type: 'pages', serverId: 'removed' });
  expect(calls).toEqual(['owner', 'owner', 'removed']);
  expect(opened).toMatchObject([{ type: 'pages', receivedId }]);
});

test('a page waiting on shell mount cannot escape to the next host', async () => {
  const opened: string[] = [];
  let mounted = false;
  let active = 'owner';
  const queue = createDeepLinkQueue<DeepLinkIntent>((intent) => {
    if (!mounted) return false;
    opened.push(intent.type);
    return true;
  }, async (server) => server === active ? 'active' : 'unavailable');
  await queue.setReady(true, null);
  await queue.apply({ type: 'pages', serverId: active });
  mounted = true;
  active = 'other';
  await queue.flush();
  expect(opened).toEqual([]);
});
