import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { I18nContext, type I18nContextValue } from '@/lib/i18n/react-context';
import { dict } from '@/lib/i18n/messages/en';
import { githubLikeDescriptor } from '@/lib/source-control/providers/descriptor.fixture';
import { useSourceControlProviderRegistry } from '@/lib/source-control/providers/registry';
import { useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import { usePrWatchStore, type PrWatch } from '@/sync/pr-watch';
import { Toaster } from '@/components/ui/sonner';
import { PullRequestWatchStrip } from './PullRequestWatchStrip';

const SENTINEL = 'REFUSED_SENTINEL_5c3a91e7';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  HTMLElement: browser.HTMLElement,
  Element: browser.Element,
  Node: browser.Node,
  MutationObserver: browser.MutationObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
});

const i18n: I18nContextValue = {
  locale: 'en',
  direction: 'ltr',
  locales: ['en'],
  setLocale: () => undefined,
  label: (locale) => locale,
  t: (key) => dict[key],
};

const sessionID = 'ses_pr_watch_strip';
const watchFixture: PrWatch = {
  sessionID,
  directory: '/repo',
  url: 'https://github.com/acme/app/pull/7',
  number: 7,
  title: 'Fix',
  status: 'pending',
  startedAt: 1,
};

const flushMicrotasks = async (turns = 20) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

describe('PullRequestWatchStrip stop failure toast', () => {
  const originalFetch = globalThis.fetch;
  const originalRegistry = useSourceControlProviderRegistry.getState();
  const originalAuth = useSourceControlAuthStore.getState();
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    usePrWatchStore.setState({ bySession: new Map(), status: 'idle' });
    const descriptor = githubLikeDescriptor();
    useSourceControlProviderRegistry.setState({
      ordered: [descriptor],
      byId: new Map([[descriptor.id, descriptor]]),
      status: 'ready',
      holdsList: true,
    });
    useSourceControlAuthStore.setState({ identities: [{ provider: descriptor.id, instance: 'github.com' }] });
    container = document.createElement('div') as unknown as HTMLDivElement;
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    usePrWatchStore.setState({ bySession: new Map(), status: 'idle' });
    useSourceControlProviderRegistry.setState(originalRegistry);
    useSourceControlAuthStore.setState(originalAuth);
    globalThis.fetch = originalFetch;
  });

  const renderStrip = async () => {
    usePrWatchStore.setState({ bySession: new Map([[sessionID, [watchFixture]]]), status: 'ready' });
    await act(async () => {
      root.render(
        <I18nContext.Provider value={i18n}>
          <PullRequestWatchStrip sessionId={sessionID} />
          <Toaster />
        </I18nContext.Provider>,
      );
    });
  };

  test('the toast carries the problem detail the Host wrote for a refused stop', async () => {
    globalThis.fetch = async () => new Response(
      JSON.stringify({
        type: 'urn:ohpichamber:problem:CONFLICT',
        title: 'Watch refused',
        status: 409,
        detail: `The host refused: ${SENTINEL}`,
        code: 'CONFLICT',
        retryable: false,
      }),
      { status: 409, headers: { 'content-type': 'application/problem+json' } },
    );

    await renderStrip();
    const stopButton = container.querySelector('button');
    expect(stopButton).not.toBeNull();

    await act(async () => {
      stopButton?.click();
      await flushMicrotasks();
    });
    for (let round = 0; round < 50 && !document.querySelector('[data-sonner-toast]'); round += 1) {
      await act(async () => { await flushMicrotasks(); });
    }

    const text = document.querySelector('[data-sonner-toast]')?.textContent ?? '';
    expect(text).toContain(SENTINEL);
    expect(text).not.toContain(dict['chat.prWatch.toast.stopFailed']);
  });
});
