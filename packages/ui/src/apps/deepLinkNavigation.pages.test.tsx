import { expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';

import type { MobileWorkspaceTab } from '@/lib/mobileWorkspaceTabs';

type Tap = (event: { notification: { data: { url: string; receivedId?: string } } }) => void;

test('a native tap above Settings opens only a host-listed page, even if the list was cold', async () => {
  const dom = new Window({ url: 'http://localhost/' });
  const registered = Promise.withResolvers<Tap>();
  const launch = Promise.withResolvers<{ url: string }>();
  let reply = Promise.withResolvers<Response>();
  const globals = {
    Capacitor: {
      PluginHeaders: ['App', 'PushNotifications'].map((name) => ({ name, methods: [
        { name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'callback' }, { name: 'getLaunchUrl', rtype: 'promise' },
      ] })),
      nativeCallback: (plugin: string, method: string, options: { eventName: string }, callback: Tap) => {
        if (plugin === 'PushNotifications' && method === 'addListener' && options.eventName === 'pushNotificationActionPerformed') {
          registered.resolve(callback);
        }
        return Promise.resolve('fixture-listener');
      },
      nativePromise: async (_plugin: string, method: string) => method === 'getLaunchUrl' ? launch.promise : undefined,
    },
    window: Object.assign(dom, { Capacitor: { isNativePlatform: () => true } }),
    document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage, sessionStorage: dom.sessionStorage,
    Event: dom.Event, CustomEvent: dom.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: (url: string) => String(url).includes('/received-pages') ? reply.promise : Promise.resolve(Response.json({})),
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const { I18nProvider } = await import('@/lib/i18n');
  const { useReceivedPagesStore } = await import('@/components/chat/sharePages/received/receivedPagesStore');
  const board = await import('@/components/sourceBoard/boardRepository');
  const folder = spyOn(board, 'useFolderOfRepository').mockReturnValue(() => null);
  const { useDeepLinkSource } = await import('./deepLinkNavigation');
  const { useMobileDeepLinkHandlers } = await import('./useMobileDeepLinkHandlers');
  const host = document.createElement('div');
  const root = createRoot(host);
  const original = useReceivedPagesStore.getState();
  function Shell() {
    const [settings, setSettings] = React.useState(true);
    const [tab, setWorkspaceTab] = React.useState<MobileWorkspaceTab>('files');
    const [open, setWorkspaceOpen] = React.useState(false);
    useDeepLinkSource({ ready: true });
    const { openReceivedPage: page } = useMobileDeepLinkHandlers({
      pagesVisible: !settings && open && tab === 'pages',
      isTabletLayout: false, setWorkspaceOpen, setWorkspaceTab,
      closeSurface: () => setSettings(false), closeWorkspace: () => setWorkspaceOpen(false),
      setSidebarOpen() {}, setSessionsSheetOpen() {}, openSurface() {}, openFilesSurface() {},
      openChangesSurface() {}, openSettingsSurface: () => setSettings(true),
    });
    return <output>{page?.title ?? (settings ? 'settings' : open ? tab : 'chat')}</output>;
  }
  try {
    useReceivedPagesStore.setState({ pages: null });
    await act(async () => root.render(<I18nProvider><Shell /></I18nProvider>));
    const tap = await registered.promise;
    const receivedId = 'rp_' + 'c'.repeat(32);
    const pages = 'ohpichamber://pages';
    expect(host.textContent).toBe('settings');
    await act(async () => tap({ notification: { data: { url: pages, receivedId } } }));
    expect(host.textContent).toBe('pages');
    await act(async () => reply.resolve(Response.json({ pages: [{ receivedId, title: 'Host title', host: 'local', status: 'open' }] })));
    expect(host.textContent).toBe('Host title');
    await act(async () => launch.resolve({ url: pages }));
    expect(host.textContent).toBe('Host title');
    await act(async () => tap({ notification: { data: { url: pages } } }));
    expect(host.textContent).toBe('pages');
    await act(async () => tap({ notification: { data: { url: 'ohpichamber://settings' } } }));
    expect(host.textContent).toBe('settings');
    await act(async () => tap({ notification: { data: { url: pages + '/' + receivedId } } }));
    expect(host.textContent).toBe('Host title');
    reply = Promise.withResolvers<Response>();
    const later = 'rp_' + 'd'.repeat(32);
    await act(async () => tap({ notification: { data: { url: pages, receivedId: later } } }));
    expect(host.textContent).toBe('pages');
    await act(async () => tap({ notification: { data: { url: 'ohpichamber://settings' } } }));
    await act(async () => reply.resolve(Response.json({ pages: [{ receivedId: later, title: 'Stale', host: 'local', status: 'open' }] })));
    expect(useReceivedPagesStore.getState().pages?.[0]?.receivedId).toBe(later);
    expect(host.textContent).toBe('settings');
  } finally {
    await act(async () => root.unmount());
    folder.mockRestore();
    useReceivedPagesStore.setState(original, true);
    await dom.happyDOM.close();
    for (const name of Object.keys(globals)) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
