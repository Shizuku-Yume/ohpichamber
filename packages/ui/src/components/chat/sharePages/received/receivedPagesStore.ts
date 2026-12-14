import React from 'react';
import { create } from 'zustand';
import { z } from 'zod';
import { everyInterval } from '@/lib/timing/everyInterval';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { throwHostError } from '@/lib/hostProblem';

import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { fetchReceivedPages, type ReceivedPageItem } from '@/lib/received-pages/api';
import { getRuntimeKey, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';

const pathPart = z.string().min(1).refine((value) => value !== '.' && value !== '..');
const waitingSchema = z.object({ pages: z.array(z.object({
  sessionId: pathPart,
  callId: pathPart,
  title: z.string(),
  documentReady: z.boolean(),
  recipients: z.array(z.object({
    recipientId: pathPart,
    revision: z.string().regex(/^[0-9a-f]{64}$/),
    label: z.string(),
    status: z.enum(['open', 'locked', 'preparing', 'expired', 'failed']),
    expiresAt: z.number(),
  })),
})) });

export type WaitingPage = z.infer<typeof waitingSchema>['pages'][number];
export type WaitingRecipient = WaitingPage['recipients'][number];
export type WaitingAction = 'resend' | 'cancel' | 'dismiss';

const groupPath = (page: WaitingPage) => (
  `/api/ohpichamber/sessions/${encodeURIComponent(page.sessionId)}/share-pages/${encodeURIComponent(page.callId)}`
);

const credentials = z.object({ recipients: z.array(z.object({
  recipientId: z.string(), revision: z.string(), status: z.string(), link: z.string().nullable(), pin: z.string().nullable(),
})) });

export const readWaitingCredential = async (page: WaitingPage, recipient: WaitingRecipient, field: 'link' | 'pin') => {
  const response = await runtimeFetch(groupPath(page), { cache: 'no-store' });
  if (!response.ok) await throwHostError(response);
  const { recipients } = credentials.parse(await response.json());
  return recipients.find((entry) => entry.recipientId === recipient.recipientId && entry.revision === recipient.revision && entry.status === 'open')?.[field];
};

export const changeWaitingRecipient = async (page: WaitingPage, recipient: WaitingRecipient, action: WaitingAction) => {
  const response = await runtimeFetch(`${groupPath(page)}/recipients/${encodeURIComponent(recipient.recipientId)}/${action}`, {
    method: 'POST', headers: { 'If-Match': recipient.revision },
  });
  if (!response.ok) await throwHostError(response);
};

type ReceivedPagesState = {
  waiting: WaitingPage[];
  waitingError: boolean;
  pages: ReceivedPageItem[] | null;
  error: string | null;
};

export const useReceivedPagesStore = create<ReceivedPagesState>()(() => ({ pages: null, error: null, waiting: [], waitingError: false }));

let waitingSequence = 0;

export const reloadWaiting = async () => {
  const request = ++waitingSequence;
  try {
    const response = await runtimeFetch('/api/ohpichamber/share-pages/waiting', { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!response.ok) await throwHostError(response);
    const { pages: waiting } = waitingSchema.parse(await response.json());
    if (request === waitingSequence) useReceivedPagesStore.setState({ waiting, waitingError: false });
  } catch {
    if (request === waitingSequence) useReceivedPagesStore.setState({ waitingError: true });
  }
};

let sequence = 0;
let feedKey: string | null = null;
let stopFeed: (() => void) | null = null;

const reload = async () => {
  const request = ++sequence;
  try {
    const pages = await fetchReceivedPages();
    if (request === sequence) useReceivedPagesStore.setState({ pages, error: null });
  } catch (error) {
    if (request !== sequence) return;
    const failure = error instanceof Error ? error : new Error(String(error));
    useReceivedPagesStore.setState({ error: failure.message });
  }
};

export const ensureReceivedPagesFeed = () => {
  const key = getRuntimeKey();
  if (feedKey === key) return;
  stopFeed?.();
  feedKey = key;
  sequence += 1;
  useReceivedPagesStore.setState({ pages: null, error: null, waiting: [], waitingError: false });
  void reload();
  void reloadWaiting();
  const refresh = () => {
    if (document.visibilityState !== 'hidden') void reloadWaiting();
  };
  const stopPolling = globalThis.window ? everyInterval(60_000, refresh) : null;
  globalThis.window?.addEventListener('focus', refresh);
  let connected = false;
  const stopEvents = subscribeOhpichamberEvents((event) => {
    if (event.type === 'event-stream-ready') {
      if (connected || useReceivedPagesStore.getState().pages === null) void reload();
      if (connected || useReceivedPagesStore.getState().waitingError) void reloadWaiting();
      connected = true;
    }
    // The host emits this event; the shared event union does not list it yet.
    if ((event as { type: string }).type === 'received-page-changed') void reload();
  });
  const stopSwitch = subscribeRuntimeEndpointWillChange(() => {
    sequence += 1;
    waitingSequence += 1;
    useReceivedPagesStore.setState({ pages: null, error: null, waiting: [], waitingError: false });
    stopFeed?.();
    stopFeed = null;
    feedKey = null;
  });
  stopFeed = () => {
    stopPolling?.();
    globalThis.window?.removeEventListener('focus', refresh);
    stopEvents();
    stopSwitch();
  };
};

export function useReceivedPages(refreshWaiting = false): ReceivedPagesState {
  React.useEffect(() => {
    if (refreshWaiting && feedKey === getRuntimeKey()) void reloadWaiting();
    ensureReceivedPagesFeed();
  }, [refreshWaiting]);
  return useReceivedPagesStore();
}

export const hasReceivedPages = (state: ReceivedPagesState): boolean => (state.pages?.length ?? 0) > 0 || state.waiting.length > 0;

export const reloadReceivedPages = () => { void reload(); };
