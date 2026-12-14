import { expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { PushAPI } from '@/lib/api/push';
import { usePushVisibilityBeacon } from './usePushVisibilityBeacon';

const Beacon = () => {
  usePushVisibilityBeacon();
  return null;
};

test('focus, heartbeat, pagehide, restore and unmount all report for the same window', async () => {
  const dom = new Window({ url: 'http://localhost/' });
  const calls: Parameters<PushAPI['setVisibility']>[0][] = [];
  const setVisibility: PushAPI['setVisibility'] = async (payload) => {
    calls.push(payload);
    return { ok: true };
  };
  Object.assign(dom, { __OHPICHAMBER_RUNTIME_APIS__: { runtime: { platform: 'web' }, push: { setVisibility } } });
  let focused = true;
  Object.defineProperty(dom.document, 'hasFocus', { value: () => focused });
  Object.defineProperty(dom.document, 'visibilityState', { value: 'visible' });
  const globals = { window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  const interval = spyOn(window, 'setInterval');
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Beacon />));
    const tick = interval.mock.calls[0]?.[0];
    if (!(tick instanceof Function)) throw new Error('Missing heartbeat');
    focused = false;
    dom.dispatchEvent(new dom.Event('blur'));
    focused = true;
    dom.dispatchEvent(new dom.Event('focus'));
    tick();
    dom.dispatchEvent(new dom.Event('pagehide'));
    tick();
    dom.dispatchEvent(new dom.Event('pageshow'));
    await act(async () => root.render(null));
    expect(calls.map((call) => call.visible)).toEqual([true, false, true, true, false, true, false]);
    expect(calls[0]?.platform).toBe('web');
    expect(calls[0]?.windowId).toBeTruthy();
    expect(new Set(calls.map((call) => call.windowId)).size).toBe(1);
  } finally {
    await act(async () => root.unmount());
    interval.mockRestore();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await dom.happyDOM.close();
  }
});
