import type { createClientHandshake, EstablishedChannelCrypto } from './handshake';
import { RelayCloseCode, parseRelayRetire, TunnelFrameType } from './protocol';
import {
  createFragmentAssembler,
  createOutboundFrameBatcher,
  createStreamIdAllocator,
  decodeFrameBatch,
  decodeTunnelFrame,
  encodeTunnelFrame,
  encodeDeliveryAck,
  type OutboundFrameBatcher,
  type TunnelFrame,
} from './tunnel-codec';
import { EMPTY_PAYLOAD, toError, type ActiveChannel } from './tunnel-client-channel';
import type { RelayTunnelStatus, TunnelWireSocket } from './tunnel-client';

const TERMINAL_RELAY_CLOSE_CODES = new Set<number>([
  RelayCloseCode.AuthFailed,
  RelayCloseCode.DuplicateClient,
  RelayCloseCode.LimitExceeded,
]);

const RELAY_CLOSE_MESSAGES: Record<number, string> = {
  [RelayCloseCode.AuthFailed]: 'relay authentication failed',
  [RelayCloseCode.DuplicateClient]: 'relay connection replaced by another client',
  [RelayCloseCode.LimitExceeded]: 'relay connection limit reached',
};

export interface TunnelAttemptState {
  closed: boolean;
  terminalError: Error | null;
  activeChannel: ActiveChannel | null;
  currentWire: TunnelWireSocket | null;
  currentAttemptCleanup: (() => void) | null;
  attemptGeneration: number;
  consecutiveFailures: number;
}

interface WireAttempt {
  state: TunnelAttemptState;
  generation: number;
  wire: TunnelWireSocket;
  handshake: Awaited<ReturnType<typeof createClientHandshake>>;
  helloRetryMs: number;
  helloTimeoutMs: number;
  pingIntervalMs: number;
  pingTimeoutMs: number;
  batchWindowMs: number;
  setStatus(next: RelayTunnelStatus): void;
  rejectWaiters(error: Error): void;
  resolveWaiters(channel: ActiveChannel): void;
  failChannelStreams(channel: ActiveChannel, error: Error): void;
  addWakeListeners(): void;
  removeWakeListeners(): void;
  scheduleReconnect(): void;
}

export const bindTunnelWire = ({
  state, generation, wire, handshake,
  helloRetryMs, helloTimeoutMs, pingIntervalMs, pingTimeoutMs, batchWindowMs,
  setStatus, rejectWaiters, resolveWaiters, failChannelStreams,
  addWakeListeners, removeWakeListeners, scheduleReconnect,
}: WireAttempt): void => {
  let settled = false;
  let helloInterval: ReturnType<typeof setInterval> | null = null;
  let helloDeadline: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let pongDeadline: ReturnType<typeof setTimeout> | null = null;
  let recvChain: Promise<void> = Promise.resolve();
  let channel: ActiveChannel | null = null;
  let cryptoChannel: EstablishedChannelCrypto | null = null;
  let batchNegotiated = false;
  let flowControlNegotiated = false;
  let receivedBytes = 0;
  let acknowledgedBytes = 0;
  let ackTimer: ReturnType<typeof setTimeout> | null = null;
  let batcher: OutboundFrameBatcher | null = null;
  let lastReceivedAt = Date.now();

  const cleanupTimers = (): void => {
    if (ackTimer !== null) {
      clearTimeout(ackTimer);
      ackTimer = null;
    }
    if (helloInterval !== null) {
      clearInterval(helloInterval);
      helloInterval = null;
    }
    if (helloDeadline !== null) {
      clearTimeout(helloDeadline);
      helloDeadline = null;
    }
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (pongDeadline !== null) {
      clearTimeout(pongDeadline);
      pongDeadline = null;
    }
    if (batcher !== null) {
      batcher.dispose();
      batcher = null;
    }
  };
  state.currentAttemptCleanup = cleanupTimers;

  function failAttemptLocal(error: Error, asErrorState = false, terminalCloseCode: number | null = null): void {
    if (settled || generation !== state.attemptGeneration) return;
    settled = true;
    if (terminalCloseCode !== null) state.terminalError = error;
    cleanupTimers();
    if (channel) {
      state.activeChannel = null;
      failChannelStreams(channel, new Error(`relay tunnel reset: ${error.message}`));
    }
    rejectWaiters(error);
    try {
      wire.close();
    } catch {
      // Wire may already be closed.
    }
    if (state.currentWire === wire) state.currentWire = null;
    if (state.closed) return;
    state.consecutiveFailures += 1;
    if (terminalCloseCode !== null) {
      addWakeListeners();
      setStatus({ state: 'error', lastError: error.message, terminal: true, closeCode: terminalCloseCode });
      return;
    }
    setStatus({ state: asErrorState ? 'error' : 'reconnecting', lastError: error.message });
    scheduleReconnect();
  }

  const sendHello = (): void => {
    try {
      wire.send(handshake.helloText);
    } catch {
      // Socket not ready; the retry interval covers it.
    }
  };

  const establish = (crypto: EstablishedChannelCrypto, batch: boolean, flowControl: boolean): void => {
    cryptoChannel = crypto;
    batchNegotiated = batch;
    flowControlNegotiated = flowControl;
    if (helloInterval !== null) {
      clearInterval(helloInterval);
      helloInterval = null;
    }
    if (helloDeadline !== null) {
      clearTimeout(helloDeadline);
      helloDeadline = null;
    }
    const streams: ActiveChannel['streams'] = new Map();
    const allocator = createStreamIdAllocator();
    const assembler = createFragmentAssembler();
    let sendChain: Promise<void> = Promise.resolve();
    const sendEncryptedPlaintext = (plaintext: Uint8Array): void => {
      sendChain = sendChain
        .then(async () => {
          if (channelObj.dead) return;
          const encrypted = await crypto.encryptor.encrypt(plaintext);
          if (channelObj.dead) return;
          wire.send(encrypted);
        })
        .catch(() => {
          failAttemptLocal(new Error('relay encrypt/send failed'));
        });
    };
    const localBatcher = batch
      ? createOutboundFrameBatcher({ windowMs: batchWindowMs, sendBatch: sendEncryptedPlaintext })
      : null;
    batcher = localBatcher;
    const channelObj: ActiveChannel = {
      streams,
      assembler,
      nextStreamId: () => allocator.next(),
      dead: false,
      send(frame: Uint8Array): void {
        if (channelObj.dead) return;
        if (localBatcher) localBatcher.enqueue(frame);
        else sendEncryptedPlaintext(frame);
      },
    };
    channel = channelObj;
    state.activeChannel = channelObj;
    state.consecutiveFailures = 0;
    removeWakeListeners();
    lastReceivedAt = Date.now();
    setStatus({ state: 'connected' });
    resolveWaiters(channelObj);
    pingTimer = setInterval(() => {
      const now = Date.now();
      if (now - lastReceivedAt < pingIntervalMs) return;
      channelObj.send(encodeTunnelFrame(TunnelFrameType.Ping, 0, EMPTY_PAYLOAD));
      if (pongDeadline === null) {
        pongDeadline = setTimeout(() => {
          pongDeadline = null;
          failAttemptLocal(new Error('relay keepalive timeout'));
        }, pingTimeoutMs);
      }
    }, pingIntervalMs);
  };

  const acknowledgeDelivery = (): void => {
    if (ackTimer !== null) clearTimeout(ackTimer);
    ackTimer = null;
    if (!channel || channel.dead || receivedBytes === acknowledgedBytes) return;
    acknowledgedBytes = receivedBytes;
    channel.send(encodeTunnelFrame(TunnelFrameType.DeliveryAck, 0, encodeDeliveryAck(receivedBytes)));
  };

  const handleTunnelFrame = (channelObj: ActiveChannel, plaintext: Uint8Array): void => {
    let frame: TunnelFrame;
    try {
      frame = decodeTunnelFrame(plaintext);
    } catch (error) {
      failAttemptLocal(toError(error));
      return;
    }
    if (frame.frameType === TunnelFrameType.DeliveryAck) {
      failAttemptLocal(new Error('unexpected downstream delivery acknowledgement'));
      return;
    }
    if (flowControlNegotiated && frame.streamId !== 0) {
      receivedBytes += plaintext.length;
      if (ackTimer === null) ackTimer = setTimeout(acknowledgeDelivery, 10);
    }
    lastReceivedAt = Date.now();
    if (pongDeadline !== null) {
      clearTimeout(pongDeadline);
      pongDeadline = null;
    }
    if (frame.frameType === TunnelFrameType.Ping) {
      channelObj.send(encodeTunnelFrame(TunnelFrameType.Pong, frame.streamId, EMPTY_PAYLOAD));
      return;
    }
    if (frame.frameType === TunnelFrameType.Pong) return;

    let payload = frame.payload;
    if (frame.frameType === TunnelFrameType.WsText || frame.frameType === TunnelFrameType.WsBinary) {
      let complete: Uint8Array | null;
      try {
        complete = channelObj.assembler.push(frame);
      } catch (error) {
        failAttemptLocal(toError(error));
        return;
      }
      if (complete === null) return;
      payload = complete;
    } else if (frame.hasMoreFragments) {
      failAttemptLocal(new Error('unexpected fragmented tunnel frame'));
      return;
    }

    const handler = channelObj.streams.get(frame.streamId);
    if (!handler) return;
    handler.handleFrame(frame.frameType, payload);
  };

  wire.onopen = () => {
    if (settled || generation !== state.attemptGeneration) return;
    sendHello();
    helloInterval = setInterval(sendHello, helloRetryMs);
  };

  const handleRelayClose = (code: number): void => {
    const terminal = TERMINAL_RELAY_CLOSE_CODES.has(code);
    failAttemptLocal(
      new Error(RELAY_CLOSE_MESSAGES[code] ?? `relay socket closed (code ${code})`),
      terminal,
      terminal ? code : null,
    );
  };

  wire.onmessage = (event) => {
    if (settled || generation !== state.attemptGeneration) return;
    const data = event.data;
    if (typeof data === 'string') {
      const retire = parseRelayRetire(data);
      if (retire) {
        handleRelayClose(retire.code);
        return;
      }
      recvChain = recvChain
        .then(async () => {
          if (settled || generation !== state.attemptGeneration) return;
          const action = await handshake.handleText(data);
          if (action.type === 'established') {
            if (cryptoChannel || settled || generation !== state.attemptGeneration) return;
            establish(action.channel, action.batch, action.flowControl);
          } else if (action.type === 'fail') {
            failAttemptLocal(new Error(`relay handshake failed: ${action.reason}`));
          }
        })
        .catch((error: unknown) => {
          failAttemptLocal(toError(error));
        });
      return;
    }
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data instanceof Uint8Array ? data : null;
    if (!bytes) return;
    recvChain = recvChain
      .then(async () => {
        if (settled || generation !== state.attemptGeneration) return;
        const currentChannel = channel;
        const currentCrypto = cryptoChannel;
        if (!currentChannel || !currentCrypto) {
          failAttemptLocal(new Error('encrypted frame before handshake completed'));
          return;
        }
        let plaintext: Uint8Array;
        try {
          plaintext = await currentCrypto.decryptor.decrypt(bytes);
        } catch (error) {
          failAttemptLocal(toError(error));
          return;
        }
        let frames: Uint8Array[];
        try {
          frames = batchNegotiated ? decodeFrameBatch(plaintext) : [plaintext];
        } catch (error) {
          failAttemptLocal(toError(error));
          return;
        }
        for (const frame of frames) {
          if (settled || generation !== state.attemptGeneration || currentChannel.dead) return;
          handleTunnelFrame(currentChannel, frame);
        }
        if (flowControlNegotiated && receivedBytes - acknowledgedBytes >= 16 * 1024) acknowledgeDelivery();
      })
      .catch((error: unknown) => {
        failAttemptLocal(toError(error));
      });
  };

  wire.onclose = (event) => handleRelayClose(event.code);

  wire.onerror = () => {
    // onclose follows with the failure path.
  };

  helloDeadline = setTimeout(() => {
    helloDeadline = null;
    failAttemptLocal(new Error('relay handshake timeout'), true);
  }, helloTimeoutMs);
};
