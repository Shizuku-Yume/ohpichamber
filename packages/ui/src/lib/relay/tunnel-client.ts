import { createClientHandshake } from './handshake';
import { RELAY_PROTOCOL_VERSION, RelayCloseCode } from './protocol';
import { DEFAULT_BATCH_WINDOW_MS } from './tunnel-codec';
import { bindTunnelWire, type TunnelAttemptState } from './tunnel-client-attempt';
import { abortError, toError, type ActiveChannel } from './tunnel-client-channel';
import { createTunnelStreams } from './tunnel-client-streams';
import { getClientPlatform } from '../platform';
import { version as appVersion } from '../../../package.json';

const toSendableFrame = (data: string | ArrayBuffer | ArrayBufferView): string | ArrayBuffer | Uint8Array<ArrayBuffer> => {
  if (!ArrayBuffer.isView(data)) return data;
  return data.buffer instanceof ArrayBuffer
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
};

export interface TunnelWireSocket {
  readonly readyState: number;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
}

const wrapNativeWebSocket = (ws: WebSocket): TunnelWireSocket => {
  ws.binaryType = 'arraybuffer';
  const wire: TunnelWireSocket = {
    get readyState() {
      return ws.readyState;
    },
    send(data) {
      ws.send(toSendableFrame(data));
    },
    close(code, reason) {
      ws.close(code, reason);
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  ws.onopen = () => wire.onopen?.();
  ws.onmessage = (event) => wire.onmessage?.({ data: event.data });
  ws.onclose = (event) => wire.onclose?.({ code: event.code, reason: event.reason });
  ws.onerror = () => wire.onerror?.();
  return wire;
};

export interface RelayTunnelSocketMessageEvent {
  data: string | ArrayBuffer;
}

export interface RelayTunnelSocketCloseEvent {
  code: number;
  reason: string;
}

export interface RelayTunnelWebSocket {
  readonly readyState: number;
  binaryType?: 'blob' | 'arraybuffer';
  onopen: (() => void) | null;
  onmessage: ((event: RelayTunnelSocketMessageEvent) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: RelayTunnelSocketCloseEvent) => void) | null;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export const wrapBrowserWebSocket = (ws: WebSocket): RelayTunnelWebSocket => {
  const socket: RelayTunnelWebSocket = {
    get readyState() {
      return ws.readyState;
    },
    get binaryType() {
      return ws.binaryType;
    },
    set binaryType(value) {
      if (value) ws.binaryType = value;
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data) {
      ws.send(toSendableFrame(data));
    },
    close(code, reason) {
      ws.close(code, reason);
    },
  };
  ws.onopen = () => socket.onopen?.();
  ws.onmessage = (event) => {
    const data: unknown = event.data;
    if (typeof data === 'string' || data instanceof ArrayBuffer) {
      socket.onmessage?.({ data });
    }
  };
  ws.onerror = () => socket.onerror?.();
  ws.onclose = (event) => socket.onclose?.({ code: event.code, reason: event.reason });
  return socket;
};

export type RelayTunnelState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface RelayTunnelStatus {
  state: RelayTunnelState;
  lastError?: string;
  terminal?: boolean;
  closeCode?: number;
}

export const isRelayLimitReached = (status: RelayTunnelStatus | null | undefined): boolean =>
  status?.state === 'error' && status.closeCode === RelayCloseCode.LimitExceeded;

interface RelayTunnelClientOptions {
  relayUrl: string;
  serverId: string;
  hostEncPubJwk: JsonWebKey;
  grant?: string;
  createWireSocket?: (url: string) => TunnelWireSocket;
  helloRetryMs?: number;
  helloTimeoutMs?: number;
  pingIntervalMs?: number;
  pingTimeoutMs?: number;
  batchWindowMs?: number;
  batch?: boolean;
  flowControl?: boolean;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  hiddenOrOfflineMaxDelayMs?: number;
}

export interface RelayTunnelClient {
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  openWebSocket(pathWithQuery: string, protocols?: string[]): RelayTunnelWebSocket;
  getStatus(): RelayTunnelStatus;
  subscribeStatus(listener: (status: RelayTunnelStatus) => void): () => void;
  retry(): void;
  close(): void;
}

type ChannelWaiter = {
  resolve(channel: ActiveChannel): void;
  reject(error: Error): void;
};

const isOfflineOrHidden = (): boolean => {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  return offline || hidden;
};

export const createRelayTunnelClient = (options: RelayTunnelClientOptions): RelayTunnelClient => {
  const helloRetryMs = options.helloRetryMs ?? 1_000;
  const helloTimeoutMs = options.helloTimeoutMs ?? 30_000;
  const pingIntervalMs = options.pingIntervalMs ?? 30_000;
  const pingTimeoutMs = options.pingTimeoutMs ?? 15_000;
  const batchWindowMs = options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS;
  const advertiseBatch = options.batch !== false;
  const reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 1_000;
  const reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 30_000;
  const hiddenOrOfflineMaxDelayMs = options.hiddenOrOfflineMaxDelayMs ?? 60_000;

  const createWire = options.createWireSocket ?? ((url: string) => wrapNativeWebSocket(new WebSocket(url)));

  const state: TunnelAttemptState = {
    closed: false,
    terminalError: null,
    activeChannel: null,
    currentWire: null,
    currentAttemptCleanup: null,
    attemptGeneration: 0,
    consecutiveFailures: 0,
  };
  let status: RelayTunnelStatus = { state: 'idle' };
  const statusListeners = new Set<(next: RelayTunnelStatus) => void>();
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let channelWaiters: ChannelWaiter[] = [];
  let wakeListenersInstalled = false;

  const setStatus = (next: RelayTunnelStatus): void => {
    if (
      status.state === next.state
      && status.lastError === next.lastError
      && status.terminal === next.terminal
      && status.closeCode === next.closeCode
    ) return;
    status = next;
    for (const listener of statusListeners) {
      try {
        listener(status);
      } catch {
        // A listener throwing must not break the tunnel.
      }
    }
  };

  const rejectWaiters = (error: Error): void => {
    const waiters = channelWaiters;
    channelWaiters = [];
    for (const waiter of waiters) waiter.reject(error);
  };

  const resolveWaiters = (channel: ActiveChannel): void => {
    const waiters = channelWaiters;
    channelWaiters = [];
    for (const waiter of waiters) waiter.resolve(channel);
  };

  const failChannelStreams = (channel: ActiveChannel, error: Error): void => {
    channel.dead = true;
    const handlers = Array.from(channel.streams.values());
    channel.streams.clear();
    for (const handler of handlers) {
      try {
        handler.fail(error);
      } catch {
        // Stream teardown must not block the rest.
      }
    }
  };

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const onWake = (): void => {
    if (state.closed) return;
    if (reconnectTimer !== null) {
      if (isOfflineOrHidden()) return;
      clearReconnectTimer();
      void connect();
      return;
    }
    if (!isOfflineOrHidden()) retryTerminal();
  };

  const retryTerminal = (): void => {
    if (state.closed || state.terminalError === null) return;
    state.terminalError = null;
    void connect();
  };

  const onVisibilityWake = (): void => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    state.consecutiveFailures = 0;
    onWake();
  };

  const addWakeListeners = (): void => {
    if (wakeListenersInstalled || typeof window === 'undefined') return;
    wakeListenersInstalled = true;
    window.addEventListener('online', onWake);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityWake);
  };

  const removeWakeListeners = (): void => {
    if (!wakeListenersInstalled || typeof window === 'undefined') return;
    wakeListenersInstalled = false;
    window.removeEventListener('online', onWake);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityWake);
  };

  const scheduleReconnect = (): void => {
    if (state.closed || reconnectTimer !== null) return;
    const attemptIndex = Math.max(0, state.consecutiveFailures - 1);
    const base = reconnectBaseDelayMs * 2 ** Math.min(attemptIndex, 10);
    const cap = isOfflineOrHidden() ? hiddenOrOfflineMaxDelayMs : reconnectMaxDelayMs;
    const delay = Math.min(cap, base);
    addWakeListeners();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  };

  const buildRelayWsUrl = (): string => {
    const url = new URL(options.relayUrl);
    url.searchParams.set('v', String(RELAY_PROTOCOL_VERSION));
    url.searchParams.set('role', 'client');
    url.searchParams.set('serverId', options.serverId);
    url.searchParams.set('appId', 'ohpichamber');
    url.searchParams.set('appVersion', appVersion);
    url.searchParams.set('platform', getClientPlatform());
    if (options.grant) url.searchParams.set('grant', options.grant);
    return url.toString();
  };

  const connect = async (): Promise<void> => {
    if (state.closed) return;
    clearReconnectTimer();
    state.attemptGeneration += 1;
    const generation = state.attemptGeneration;
    setStatus({ state: state.consecutiveFailures > 0 ? 'reconnecting' : 'connecting', lastError: status.lastError });

    let handshake;
    try {
      handshake = await createClientHandshake(options.hostEncPubJwk, { batch: advertiseBatch, flowControl: options.flowControl });
    } catch (error) {
      if (generation !== state.attemptGeneration || state.closed) return;
      failAttempt(generation, toError(error), true);
      return;
    }
    if (generation !== state.attemptGeneration || state.closed) return;

    let wire: TunnelWireSocket;
    try {
      wire = createWire(buildRelayWsUrl());
    } catch (error) {
      failAttempt(generation, toError(error));
      return;
    }
    state.currentWire = wire;

    bindTunnelWire({
      state, generation, wire, handshake,
      helloRetryMs, helloTimeoutMs, pingIntervalMs, pingTimeoutMs, batchWindowMs,
      setStatus, rejectWaiters, resolveWaiters, failChannelStreams,
      addWakeListeners, removeWakeListeners, scheduleReconnect,
    });

    function failAttempt(gen: number, error: Error, asErrorState = false): void {
      if (gen !== state.attemptGeneration || state.closed) return;
      rejectWaiters(error);
      state.consecutiveFailures += 1;
      setStatus({ state: asErrorState ? 'error' : 'reconnecting', lastError: error.message });
      scheduleReconnect();
    }
  };

  const waitForChannel = (signal?: AbortSignal): Promise<ActiveChannel> => {
    if (state.closed) return Promise.reject(new Error('relay tunnel closed'));
    if (signal?.aborted) return Promise.reject(abortError());
    if (state.terminalError) return Promise.reject(state.terminalError);
    if (state.activeChannel && !state.activeChannel.dead) return Promise.resolve(state.activeChannel);
    return new Promise<ActiveChannel>((resolve, reject) => {
      let onAbort: (() => void) | null = null;
      const waiter: ChannelWaiter = {
        resolve(channel) {
          if (onAbort && signal) signal.removeEventListener('abort', onAbort);
          resolve(channel);
        },
        reject(error) {
          if (onAbort && signal) signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      };
      if (signal) {
        onAbort = () => {
          channelWaiters = channelWaiters.filter((entry) => entry !== waiter);
          reject(abortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      channelWaiters.push(waiter);
    });
  };

  const { tunnelFetch, openTunnelWebSocket } = createTunnelStreams(waitForChannel);

  const close = (): void => {
    if (state.closed) return;
    state.closed = true;
    state.attemptGeneration += 1;
    clearReconnectTimer();
    removeWakeListeners();
    state.currentAttemptCleanup?.();
    state.currentAttemptCleanup = null;
    const channel = state.activeChannel;
    state.activeChannel = null;
    const error = new Error('relay tunnel closed');
    if (channel) failChannelStreams(channel, error);
    rejectWaiters(error);
    try {
      state.currentWire?.close();
    } catch {
      // Wire may already be closed.
    }
    state.currentWire = null;
    setStatus({ state: 'idle' });
  };

  void connect();

  return {
    fetch: tunnelFetch,
    openWebSocket: openTunnelWebSocket,
    getStatus: () => status,
    subscribeStatus(listener) {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    retry: retryTerminal,
    close,
  };
};
