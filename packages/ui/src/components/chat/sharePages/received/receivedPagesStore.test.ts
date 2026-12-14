import { afterAll, describe, expect, mock, test } from 'bun:test';
import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';

import type { ReceivedPageItem } from '@/lib/received-pages/api';

/** The feed behind the rail's Pages icon and the list: when it reads the server's pages. */

type FeedEvent = { type: 'event-stream-ready' } | { type: 'received-page-changed'; receivedId: string };

const listeners = new Set<(event: FeedEvent) => void>();
const reads: Array<() => Promise<ReceivedPageItem[]>> = [];
const page: ReceivedPageItem = {
  receivedId: 'rp_1', host: 'share.openchamber.dev', title: 'Pick', status: 'open', kind: 'questionnaire', opened: true, wantsAnswer: true,
  expiresAt: null, attemptsLeft: null, createdAt: 1, answer: null,
};

const requests: { path: string; init?: RequestInit }[] = [];
const recipient = { recipientId: 'r1', revision: 'a'.repeat(64), label: 'A', status: 'open' as const, expiresAt: 5 };
const pending = { sessionId: 's/a', callId: 'c?', title: 'Plan', documentReady: true, recipients: [recipient] };
installFakeRuntimeFetch(async (path, init) => {
  requests.push({ path: new URL(path, 'http://localhost').pathname, init });
  return Response.json({ pages: [pending] });
});
afterAll(resetFakeRuntimeFetch);
mock.module('@/lib/received-pages/api', () => ({ fetchReceivedPages: () => (reads.shift() ?? (async () => []))() }));
mock.module('@/lib/ohpichamberEvents', () => ({
  subscribeOhpichamberEvents: (listener: (event: FeedEvent) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

const { ensureReceivedPagesFeed, useReceivedPagesStore, changeWaitingRecipient, hasReceivedPages, reloadWaiting } = await import('./receivedPagesStore');

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const emit = (event: FeedEvent) => listeners.forEach((listener) => listener(event));

describe('the received pages feed', () => {
  test('reads again when the event stream first connects after a failed first read, and keeps rows when a later read fails', async () => {
    reads.push(async () => { throw new Error('server not up yet'); });
    reads.push(async () => [page]);
    ensureReceivedPagesFeed();
    await settle();
    expect(useReceivedPagesStore.getState()).toMatchObject({ pages: null, error: 'server not up yet' });

    emit({ type: 'event-stream-ready' });
    await settle();
    expect(useReceivedPagesStore.getState().pages).toHaveLength(1);

    reads.push(async () => { throw new Error('offline'); });
    emit({ type: 'received-page-changed', receivedId: 'rp_1' });
    await settle();
    expect(useReceivedPagesStore.getState()).toMatchObject({ error: 'offline' });
    expect(useReceivedPagesStore.getState().pages).toHaveLength(1);
  });
});

test('waiting alone reveals Pages; only an explicit action writes a scoped request', async () => {
  await reloadWaiting();
  expect(hasReceivedPages({ ...useReceivedPagesStore.getState(), pages: [] })).toBe(true);
  expect(requests.every(({ init }) => !init?.method)).toBe(true);
  await changeWaitingRecipient(pending, recipient, 'resend');
  expect(requests.at(-1)).toMatchObject({
    path: '/api/ohpichamber/sessions/s%2Fa/share-pages/c%3F/recipients/r1/resend',
    init: { method: 'POST' },
  });
  expect(new Headers(requests.at(-1)?.init?.headers).get('If-Match')).toBe(recipient.revision);
});
