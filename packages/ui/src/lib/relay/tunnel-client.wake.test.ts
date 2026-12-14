import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { exportPublicKeyJwk, generateEcdhKeyPair } from './crypto';
import { createHostHandshake } from './handshake';
import { RelayCloseCode } from './protocol';
import { createRelayTunnelClient, type RelayTunnelClient, type TunnelWireSocket } from './tunnel-client';

describe('relay foreground recovery', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden', onLine: true });
  const originals = (['window', 'document', 'navigator'] as const)
    .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  let client: RelayTunnelClient;
  let hostKeys: CryptoKeyPair;
  let hello: string;
  let dials: number;
  let pending: PromiseWithResolvers<TunnelWireSocket>;
  const nextWire = async () => {
    const wire = await pending.promise;
    pending = Promise.withResolvers<TunnelWireSocket>();
    return wire;
  };
  const disconnect = (wire: TunnelWireSocket) => wire.onclose?.({ code: 1006, reason: '' });
  const reopen = () => {
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
  };
  const online = () => page.dispatchEvent(new Event('online'));
  const hostReply = () => createHostHandshake(hostKeys.privateKey).handleText(hello);
  const completeHandshake = async (wire: TunnelWireSocket) => {
    wire.onopen?.();
    const reply = await hostReply();
    if (reply.type !== 'established' || !reply.replyText) throw new Error('Missing host reply');
    wire.onmessage?.({ data: reply.replyText });
  };

  beforeEach(async () => {
    for (const [name] of originals) Object.defineProperty(globalThis, name, { configurable: true, value: page });
    page.visibilityState = 'hidden';
    page.onLine = true;
    dials = 0;
    hello = '';
    pending = Promise.withResolvers<TunnelWireSocket>();
    hostKeys = await generateEcdhKeyPair();
    const hostEncPubJwk = await exportPublicKeyJwk(hostKeys.publicKey);
    jest.useFakeTimers();
    client = createRelayTunnelClient({
      relayUrl: 'wss://relay.invalid/ws',
      serverId: 'server',
      hostEncPubJwk,
      createWireSocket: () => {
        const wire: TunnelWireSocket = {
          readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null,
          send: (data) => { hello = String(data); },
          close() {},
        };
        dials += 1;
        pending.resolve(wire);
        return wire;
      },
    });
    for (let failure = 0; failure < 3; failure += 1) {
      disconnect(await nextWire());
      jest.advanceTimersByTime(1_000 * 2 ** failure);
    }
  });

  afterEach(() => {
    client.close();
    jest.useRealTimers();
    for (const [name, original] of originals) {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  test('coalesces the pending retry and simultaneous wake events, then grows from the base delay', async () => {
    disconnect(await nextWire());
    online();
    expect(client.getStatus().state).toBe('reconnecting');
    reopen();
    online();
    reopen();
    expect(client.getStatus().state).toBe('connecting');
    const wire = await nextWire();
    expect(dials).toBe(5);
    jest.advanceTimersByTime(8_000);
    expect(client.getStatus().state).toBe('connecting');
    disconnect(wire);
    jest.advanceTimersByTime(999);
    expect(dials).toBe(5);
    jest.advanceTimersByTime(1);
    disconnect(await nextWire());
    jest.advanceTimersByTime(1_999);
    expect(dials).toBe(6);
    jest.advanceTimersByTime(1);
    await nextWire();
    expect(dials).toBe(7);
  });

  test('reopening during a dial leaves it in charge but clears its background backoff', async () => {
    const wire = await nextWire();
    reopen();
    online();
    expect(client.getStatus().state).toBe('reconnecting');
    disconnect(wire);
    jest.advanceTimersByTime(1_000);
    await nextWire();
    expect(dials).toBe(5);
  });

  test('offline foreground waits for online, and close retires the next pending wake', async () => {
    disconnect(await nextWire());
    page.onLine = false;
    reopen();
    expect(client.getStatus().state).toBe('reconnecting');
    page.onLine = true;
    online();
    disconnect(await nextWire());
    client.close();
    reopen();
    online();
    jest.advanceTimersByTime(60_000);
    expect(client.getStatus().state).toBe('idle');
    expect(dials).toBe(5);
  });

  test('an online-only wake keeps the accumulated failure count', async () => {
    disconnect(await nextWire());
    page.visibilityState = 'visible';
    online();
    disconnect(await nextWire());
    jest.advanceTimersByTime(15_999);
    expect(dials).toBe(5);
    jest.advanceTimersByTime(1);
    await nextWire();
    expect(dials).toBe(6);
  });

  test('a terminal refusal stays parked until a wake and cannot spawn overlapping retries', async () => {
    const wire = await nextWire();
    wire.onclose?.({ code: RelayCloseCode.LimitExceeded, reason: '' });
    jest.advanceTimersByTime(60_000);
    online();
    expect(client.getStatus()).toMatchObject({
      state: 'error', terminal: true, closeCode: RelayCloseCode.LimitExceeded,
    });
    expect(dials).toBe(4);
    reopen();
    online();
    client.retry();
    const connected = Promise.withResolvers<void>();
    client.subscribeStatus((status) => {
      if (status.state === 'connected') connected.resolve();
    });
    await completeHandshake(await nextWire());
    await connected.promise;
    reopen();
    online();
    client.retry();
    expect(client.getStatus()).toEqual({ state: 'connected' });
    expect(dials).toBe(5);
  });

  test('a late handshake cannot publish a closed wire or disarm its retry', async () => {
    const wire = await nextWire();
    await completeHandshake(wire);
    disconnect(wire);
    for (let turn = 0; turn < 5; turn += 1) await hostReply();
    expect(client.getStatus().state).toBe('reconnecting');
    reopen();
    await nextWire();
    expect(dials).toBe(5);
  });
});
