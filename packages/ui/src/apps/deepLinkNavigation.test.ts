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
