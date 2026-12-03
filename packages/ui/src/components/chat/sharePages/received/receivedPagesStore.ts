import React from 'react';
import { create } from 'zustand';

import { isVSCodeRuntime } from '@/lib/desktop';
import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { fetchReceivedPages, type ReceivedPageItem } from '@/lib/received-pages/api';
import { getRuntimeKey, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';

type ReceivedPagesState = {
  pages: ReceivedPageItem[] | null;
  error: string | null;
};

export const useReceivedPagesStore = create<ReceivedPagesState>()(() => ({ pages: null, error: null }));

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
  if (isVSCodeRuntime()) return;
  const key = getRuntimeKey();
  if (feedKey === key) return;
  stopFeed?.();
  feedKey = key;
  sequence += 1;
  useReceivedPagesStore.setState({ pages: null, error: null });
  void reload();
  let connected = false;
  const stopEvents = subscribeOhpichamberEvents((event) => {
    if (event.type === 'event-stream-ready') {
      if (connected || useReceivedPagesStore.getState().pages === null) void reload();
      connected = true;
    }
    // The host emits this event; the shared event union does not list it yet.
    if ((event as { type: string }).type === 'received-page-changed') void reload();
  });
  const stopSwitch = subscribeRuntimeEndpointWillChange(() => {
    stopFeed?.();
    stopFeed = null;
    feedKey = null;
  });
  stopFeed = () => {
    stopEvents();
    stopSwitch();
  };
};

export function useReceivedPages(): ReceivedPagesState {
  React.useEffect(() => { ensureReceivedPagesFeed(); }, []);
  return useReceivedPagesStore();
}

export const hasReceivedPages = (state: ReceivedPagesState): boolean => (state.pages?.length ?? 0) > 0;

export const reloadReceivedPages = () => { void reload(); };
