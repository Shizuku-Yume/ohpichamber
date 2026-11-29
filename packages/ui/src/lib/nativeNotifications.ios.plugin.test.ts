import { afterAll, expect, test } from 'bun:test';

import { canonicalSession } from '@/components/session/sidebar/test-utils/canonicalSession';

// Run the real session action on iOS through the real Capacitor plugin proxy,
// against an in-memory native bridge and Notification Center, as
// nativeNotifications.plugin.test.tsx does for Android. iOS keeps the push's
// own `nid` in userInfo, and the push plugin refuses to list until APNs
// registration ran, which never happens while the server is unreachable.
// This file runs in its own process.
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalCapacitor = Object.getOwnPropertyDescriptor(globalThis, 'Capacitor');
const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const originalFetch = globalThis.fetch;

type Delivered = { id: string; data: Record<string, string> };

let notificationCenter: Delivered[] = [];
let replaceBeforeRemoval: Delivered | null = null;
let onRemoval: (() => void) | null = null;
const storage = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });

Object.defineProperty(globalThis, 'Capacitor', {
  configurable: true,
  writable: true,
  value: {
    PluginHeaders: [
      { name: 'PushNotifications', methods: [{ name: 'getDeliveredNotifications', rtype: 'promise' }] },
      { name: 'PushBanners', methods: [{ name: 'list', rtype: 'promise' }, { name: 'remove', rtype: 'promise' }] },
    ],
    nativePromise: async (plugin: string, method: string, options: { banners?: Array<{ id: string; nid: string }> }) => {
      if (plugin === 'PushNotifications') throw new Error('event capacitorDidRegisterForRemoteNotifications not called.');
      if (plugin === 'PushBanners' && method === 'list') return { notifications: [...notificationCenter] };
      if (plugin === 'PushBanners' && method === 'remove') {
        // A newer push takes over a listed collapse id before the removal runs.
        if (replaceBeforeRemoval) {
          const replacement = replaceBeforeRemoval;
          notificationCenter = [replacement, ...notificationCenter.filter((shown) => shown.id !== replacement.id)];
          replaceBeforeRemoval = null;
        }
        // As PushBanners.swift: an identifier goes only while it still carries the listed nid.
        const seen = options.banners ?? [];
        notificationCenter = notificationCenter.filter((shown) => !seen.some((banner) => banner.id === shown.id && banner.nid === shown.data.nid));
        onRemoval?.();
        return undefined;
      }
      throw new Error(`${plugin}.${method} is not implemented on ios`);
    },
  },
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
    location: { protocol: 'capacitor:', origin: 'capacitor://localhost' },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    localStorage,
  }),
});
globalThis.fetch = Object.assign((input: string | URL | Request) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.endsWith('/view')) return new Promise<Response>(() => {});
  return Promise.reject(new TypeError('fetch failed'));
}, { preconnect: () => {} });

storage.set('openchamber.mobile.connections.v1', JSON.stringify([
  { id: 'a', label: 'A', candidates: [{ kind: 'direct', url: 'https://a.example' }], serverId: 'srv_a', lastUsedAt: 2 },
]));
const { initializeRuntimeEndpoint } = await import('@/lib/runtime-switch');
initializeRuntimeEndpoint({ apiBaseUrl: 'https://a.example', runtimeKey: 'server:srv_a' });
const { useGlobalSessionsStore } = await import('@/stores/useGlobalSessionsStore');
const { markSessionViewed } = await import('@/sync/notification-store');

afterAll(() => {
  globalThis.fetch = originalFetch;
  if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalCapacitor) Object.defineProperty(globalThis, 'Capacitor', originalCapacitor);
  else Reflect.deleteProperty(globalThis, 'Capacitor');
});

test('opening a session clears its iPhone banner without push registration', async () => {
  useGlobalSessionsStore.getState().applySnapshot([canonicalSession('parent')], [], 'ready');
  notificationCenter = [
    { id: 'ready-parent', data: { sessionId: 'parent', serverId: 'srv_a', nid: '41' } },
    { id: 'pr-12', data: { serverId: 'srv_a', nid: '900' } },
  ];
  // A newer push takes over the collapse id after the list read; it stays,
  // since removal takes the identifier only while it still carries the listed
  // push id. The pull-request banner carries no session and stays too.
  const removal = new Promise<void>((resolve) => { onRemoval = resolve; });
  markSessionViewed('parent');
  await removal;

  expect(notificationCenter.map((shown) => `${shown.id}:${shown.data.nid}`)).toEqual(['pr-12:900']);
});

test('a newer push that took over the collapse id survives the removal', async () => {
  useGlobalSessionsStore.getState().applySnapshot([canonicalSession('parent')], [], 'ready');
  notificationCenter = [
    { id: 'ready-parent', data: { sessionId: 'parent', serverId: 'srv_a', nid: '41' } },
  ];
  replaceBeforeRemoval = { id: 'ready-parent', data: { sessionId: 'parent', serverId: 'srv_a', nid: '43' } };

  const removal = new Promise<void>((resolve) => { onRemoval = resolve; });
  markSessionViewed('parent');
  await removal;

  expect(notificationCenter.map((shown) => `${shown.id}:${shown.data.nid}`)).toEqual(['ready-parent:43']);
});
