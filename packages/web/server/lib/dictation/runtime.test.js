import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createDictationRuntime } from './runtime.js';

let modelsDir;
const runtimes = [];

beforeEach(async () => {
  modelsDir = await mkdtemp(path.join(os.tmpdir(), 'dictation-runtime-'));
});

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) runtime.stop();
  await rm(modelsDir, { recursive: true, force: true });
});

function setup(service) {
  const routes = new Map();
  const app = {
    post: (path, ...handlers) => routes.set(path, handlers.at(-1)),
    get: (path, handler) => routes.set(path, handler),
    delete: (path, handler) => routes.set(`DELETE ${path}`, handler),
  };
  const server = new EventEmitter();
  const rejectWebSocketUpgrade = vi.fn();
  const runtime = createDictationRuntime({
    app,
    server,
    express: { json: () => () => { } },
    isRequestOriginAllowed: () => false,
    rejectWebSocketUpgrade,
    modelsDir,
    service,
  });
  runtimes.push(runtime);
  return { routes, server, rejectWebSocketUpgrade };
}

function response() {
  return {
    status: vi.fn().mockReturnThis(),
    type: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    header: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    send: vi.fn(),
  };
}

describe('dictation runtime boundaries', () => {
  it('answers a malformed speech body with a 400 problem', async () => {
    const { routes } = setup();
    const speak = routes.get('/api/dictation/tts/speak');
    for (const body of [null, undefined, false, 2, 'text', [], { text: 42 }, { text: 'hi', speed: 'fast' }]) {
      const res = response();
      await speak({ body }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.type).toHaveBeenCalledWith('application/problem+json');
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        code: 'INVALID_REQUEST',
        status: 400,
      }));
    }
    const res = response();
    await speak({ body: { text: '  ' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ detail: 'Text is required' }));
  });

  it('keeps inherited speech fields, and a 500 from synthesis is a fixed sentence', async () => {
    const secretMessage = 'ENOENT: /home/private/secret-model/config.json unreadable';
    const { routes } = setup({
      synthesizeSpeech: async () => { throw new Error(secretMessage); },
      shutdown: () => { },
    });
    const speak = routes.get('/api/dictation/tts/speak');
    const body = Object.create({ text: 'inherited' });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const res = response();
      await speak({ body }, res);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.type).toHaveBeenCalledWith('application/problem+json');
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        detail: 'Failed to synthesize speech',
        code: 'OPERATION_FAILED',
        status: 500,
      }));
      const payload = res.json.mock.calls[0][0];
      expect(JSON.stringify(payload)).not.toContain('/home/private');
      expect(JSON.stringify(payload)).not.toContain('ENOENT');
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][1]).toContain('ENOENT');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('answers failing status, download and delete operations with fixed sentences', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const failing = {
        getStatus: async () => { throw new Error('EIO: /home/private/models/hidden.bin'); },
        requestModelDownload: async () => { throw new Error('EIO: /home/private/models/hidden.bin'); },
        deleteModel: async () => { throw new Error('EIO: /home/private/models/hidden.bin'); },
        shutdown: () => { },
      };
      const { routes } = setup(failing);
      const cases = [
        [routes.get('/api/dictation/status'), { query: {} }, 'Failed to read dictation status'],
        [routes.get('/api/dictation/models/:modelId/download'), { params: { modelId: 'x' } }, 'Failed to start model download'],
        [routes.get('DELETE /api/dictation/models/:modelId'), { params: { modelId: 'x' } }, 'Failed to delete model'],
      ];
      for (const [handler, req, detail] of cases) {
        const res = response();
        await handler(req, res);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
          detail,
          code: 'OPERATION_FAILED',
          status: 500,
        }));
        expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('/home/private');
      }
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('answers TTS synthesis that is not ready yet with a retryable 503 problem', async () => {
    const { routes } = setup({
      synthesizeSpeech: async () => ({
        error: 'TTS model is downloading',
        retryable: true,
        reasonCode: 'model_download_in_progress',
      }),
      shutdown: () => { },
    });
    const speak = routes.get('/api/dictation/tts/speak');
    const res = response();
    await speak({ body: { text: 'hello' } }, res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.type).toHaveBeenCalledWith('application/problem+json');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      detail: 'TTS model is downloading',
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
      retryable: true,
      details: { reason: 'model_download_in_progress' },
    }));
  });

  it('keeps upstream download text out of the 503 detail and logs it redacted once', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      const secret = 'https://user:secret@downloads.example.com/model.tar.bz2';
      const { routes } = setup({
        synthesizeSpeech: async () => ({
          error: `The TTS model download failed`,
          retryable: true,
          reasonCode: 'model_download_failed',
          upstream: secret,
        }),
        shutdown: () => { },
      });
      const speak = routes.get('/api/dictation/tts/speak');
      const res = response();
      await speak({ body: { text: 'hello' } }, res);
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
        detail: 'The TTS model download failed',
        code: 'SERVICE_UNAVAILABLE',
        status: 503,
        details: { reason: 'model_download_failed' },
      }));
      expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('downloads.example.com');
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = errorSpy.mock.calls[0].map((part) => String(part)).join(' ');
      expect(logged).not.toContain('user:secret@');

      const verbose = response();
      const verboseService = setup({
        synthesizeSpeech: async () => ({
          error: `Failed to download TTS model: connect ECONNREFUSED 10.0.0.9:443 ${secret}`,
          retryable: true,
          reasonCode: 'model_download_failed',
        }),
        shutdown: () => { },
      });
      errorSpy.mockClear();
      await verboseService.routes.get('/api/dictation/tts/speak')({ body: { text: 'hello' } }, verbose);
      expect(verbose.json).toHaveBeenCalledWith(expect.objectContaining({
        detail: 'The TTS model download failed',
      }));
      expect(JSON.stringify(verbose.json.mock.calls[0][0])).not.toContain('10.0.0.9');
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const verboseLogged = errorSpy.mock.calls[0].map((part) => String(part)).join(' ');
      expect(verboseLogged).toContain('ECONNREFUSED');
      expect(verboseLogged).not.toContain('user:secret@');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('reads status with unchecked query values without downloading models', async () => {
    const { routes } = setup();
    const res = response();
    await routes.get('/api/dictation/status')({
      query: { provider: 'openai-compatible', localModel: ['not-a-model'] },
    }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'openai-compatible',
      available: true,
      models: expect.arrayContaining([expect.objectContaining({ installed: false })]),
    }));
  });

  it('keeps opaque-origin and refused-origin upgrade rejection', async () => {
    const { server, rejectWebSocketUpgrade } = setup();
    const socket = {};
    server.emit('upgrade', {
      url: '/api/dictation/ws', headers: { origin: 'null' },
    }, socket, Buffer.alloc(0));
    expect(rejectWebSocketUpgrade).toHaveBeenCalledWith(socket, 403, 'Invalid origin');
    rejectWebSocketUpgrade.mockClear();
    server.emit('upgrade', {
      url: '/api/dictation/ws', headers: { origin: 'https://refused.example' },
    }, socket, Buffer.alloc(0));
    await vi.waitFor(() => {
      expect(rejectWebSocketUpgrade).toHaveBeenCalledWith(socket, 403, 'Invalid origin');
    });
  });
});

const FORMAT = 'audio/pcm;rate=16000;bits=16';

const sessions = [];
let sessionCreations = 0;

class FakeSttSession extends EventEmitter {
  constructor() {
    super();
    this.requiredSampleRate = 16000;
    this.commits = 0;
    this.closed = false;
    this.segmentCounter = 0;
  }

  appendPcm16() { }

  commit() {
    const segmentId = `seg-${this.segmentCounter}`;
    this.segmentCounter += 1;
    this.commits += 1;
    this.emit('committed', { segmentId, previousSegmentId: null });
    setImmediate(() => {
      this.emit('transcript', { segmentId, transcript: 'hello world', isFinal: true });
    });
  }

  clear() { }

  close() {
    this.closed = true;
  }
}

// The runtime is tested over its real WebSocket route, with only the speech
// provider replaced: no model, no worker, no network.
const fakeService = {
  createSttSession: async () => {
    sessionCreations += 1;
    const session = new FakeSttSession();
    sessions.push(session);
    return { session };
  },
  shutdown: () => { },
};

function loudChunkBase64(samples = 1600, amplitude = 8000) {
  const arr = new Int16Array(samples);
  for (let i = 0; i < samples; i += 1) {
    arr[i] = i % 2 === 0 ? amplitude : -amplitude;
  }
  return Buffer.from(arr.buffer).toString('base64');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const messages = [];
    socket.on('message', (raw) => {
      messages.push(JSON.parse(raw.toString('utf8')));
    });
    socket.on('error', reject);
    socket.on('open', () => resolve({ socket, messages }));
  });
}

const send = (socket, message) => socket.send(JSON.stringify(message));

describe('dictation runtime', () => {
  let server;
  let runtime;
  let url;

  beforeAll(async () => {
    const app = express();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    url = `ws://127.0.0.1:${port}/api/dictation/ws`;
    runtime = createDictationRuntime({
      app,
      server,
      express,
      uiAuthController: null,
      isRequestOriginAllowed: async () => true,
      rejectWebSocketUpgrade: (socket, status, message) => {
        socket.write(`HTTP/1.1 ${status} ${message}\r\n\r\n`);
        socket.destroy();
      },
      modelsDir: path.join(os.tmpdir(), 'ohpichamber-dictation-runtime-test'),
      service: fakeService,
    });
  });

  afterAll(() => {
    runtime?.stop();
    server?.close();
  });

  it('answers a repeated start of a finished dictation with the same final', async () => {
    const { socket, messages } = await connect(url);
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ready')).toBe(true));

    send(socket, { type: 'start', dictationId: 'd1', format: FORMAT, options: { provider: 'local' } });
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ack')).toBe(true));
    send(socket, { type: 'chunk', dictationId: 'd1', seq: 0, audio: loudChunkBase64() });
    send(socket, { type: 'finish', dictationId: 'd1', finalSeq: 0 });

    await vi.waitFor(() => expect(messages.some((m) => m.type === 'final')).toBe(true));
    const first = messages.find((m) => m.type === 'final');
    expect(first.text).toBe('hello world');
    expect(sessionCreations).toBe(1);

    const closed = once(socket, 'close');
    socket.terminate();
    await closed;
    const reconnected = await connect(url);
    send(reconnected.socket, { type: 'start', dictationId: 'd1', format: FORMAT, options: { provider: 'local' } });

    await vi.waitFor(() => expect(reconnected.messages.some((m) => m.type === 'final')).toBe(true));
    const second = reconnected.messages.find((m) => m.type === 'final');
    expect(second.dictationId).toBe('d1');
    expect(second.text).toBe('hello world');
    // No second stream, no second transcription session.
    expect(sessionCreations).toBe(1);
    expect(reconnected.messages.some((m) => m.type === 'error')).toBe(false);

    reconnected.socket.close();
  });

  it('does not answer a different id from the cache', async () => {
    const { socket, messages } = await connect(url);
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ready')).toBe(true));

    // Finish d5 so the runtime holds its final in the cache.
    send(socket, { type: 'start', dictationId: 'd5', format: FORMAT, options: { provider: 'local' } });
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ack')).toBe(true));
    send(socket, { type: 'chunk', dictationId: 'd5', seq: 0, audio: loudChunkBase64() });
    send(socket, { type: 'finish', dictationId: 'd5', finalSeq: 0 });
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'final')).toBe(true));
    const creationsBefore = sessionCreations;

    send(socket, { type: 'start', dictationId: 'd2', format: FORMAT, options: { provider: 'local' } });
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ack' && m.dictationId === 'd2')).toBe(true));

    // A fresh id gets a fresh stream, not the finished text of d5.
    expect(sessionCreations).toBe(creationsBefore + 1);
    expect(messages.filter((m) => m.type === 'final').map((m) => m.dictationId)).toEqual(['d5']);

    send(socket, { type: 'cancel', dictationId: 'd2' });
    socket.close();
  });

  it('forgets a finished dictation when the client cancels it', async () => {
    const { socket, messages } = await connect(url);
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ready')).toBe(true));

    send(socket, { type: 'start', dictationId: 'd4', format: FORMAT, options: { provider: 'local' } });
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ack')).toBe(true));
    send(socket, { type: 'chunk', dictationId: 'd4', seq: 0, audio: loudChunkBase64() });
    send(socket, { type: 'finish', dictationId: 'd4', finalSeq: 0 });
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'final')).toBe(true));

    const creationsBefore = sessionCreations;
    send(socket, { type: 'cancel', dictationId: 'd4' });
    send(socket, { type: 'start', dictationId: 'd4', format: FORMAT, options: { provider: 'local' } });

    // The cancel dropped the cached text, so the start opens a fresh stream
    // instead of answering with the old final.
    await vi.waitFor(() => expect(sessionCreations).toBe(creationsBefore + 1));
    expect(messages.filter((m) => m.type === 'final').length).toBe(1);

    send(socket, { type: 'cancel', dictationId: 'd4' });
    socket.close();
  });

  it('tells a client that its stream is gone, on whichever socket asks', async () => {
    const { socket, messages } = await connect(url);
    const released = () => messages.filter((m) => m.reasonCode === 'stream_released').length;
    send(socket, { type: 'finish', dictationId: 'gone', finalSeq: 0 });
    await vi.waitFor(() => expect(released()).toBe(1));
    send(socket, { type: 'chunk', dictationId: 'gone', seq: 0, audio: loudChunkBase64() });
    await vi.waitFor(() => expect(released()).toBe(2));
    socket.close();
  });

  it('refuses a finish or cancel from a different socket while the owner is live', async () => {
    const owner = await connect(url);
    await vi.waitFor(() => expect(owner.messages.some((m) => m.type === 'ready')).toBe(true));
    send(owner.socket, { type: 'start', dictationId: 'owned', format: FORMAT, options: { provider: 'local' } });
    await vi.waitFor(() => expect(owner.messages.some((m) => m.type === 'ack')).toBe(true));
    const creationsBefore = sessionCreations;

    const intruder = await connect(url);
    await vi.waitFor(() => expect(intruder.messages.some((m) => m.type === 'ready')).toBe(true));
    send(intruder.socket, { type: 'cancel', dictationId: 'owned' });
    send(intruder.socket, { type: 'finish', dictationId: 'owned', finalSeq: 0 });
    send(intruder.socket, { type: 'chunk', dictationId: 'owned', seq: 0, audio: loudChunkBase64() });
    // A guessed start must not re-point output routing at the intruder either.
    send(intruder.socket, { type: 'start', dictationId: 'owned', format: FORMAT, options: { provider: 'local' } });
    // The server answers a ping in order, so its pong proves the refused
    // messages above were all processed; refused work answers nothing.
    send(intruder.socket, { type: 'ping' });
    await vi.waitFor(() => expect(intruder.messages.some((m) => m.type === 'pong')).toBe(true));

    // The stream survived: the owner can still finish it and receives the final itself.
    send(owner.socket, { type: 'chunk', dictationId: 'owned', seq: 0, audio: loudChunkBase64() });
    send(owner.socket, { type: 'finish', dictationId: 'owned', finalSeq: 0 });
    await vi.waitFor(() => expect(owner.messages.some((m) => m.type === 'final')).toBe(true));
    expect(owner.messages.find((m) => m.type === 'final').text).toBe('hello world');
    expect(sessionCreations).toBe(creationsBefore);
    expect(intruder.messages.some((m) => m.type === 'final' || m.type === 'partial')).toBe(false);

    intruder.socket.close();
    owner.socket.close();
  });

  it('lets a client re-adopt its stream from a new socket after the owner socket closed', async () => {
    const owner = await connect(url);
    await vi.waitFor(() => expect(owner.messages.some((m) => m.type === 'ready')).toBe(true));
    send(owner.socket, { type: 'start', dictationId: 'resumable', format: FORMAT, options: { provider: 'local' } });
    await vi.waitFor(() => expect(owner.messages.some((m) => m.type === 'ack')).toBe(true));
    send(owner.socket, { type: 'chunk', dictationId: 'resumable', seq: 0, audio: loudChunkBase64() });

    const closed = once(owner.socket, 'close');
    owner.socket.terminate();
    await closed;

    const reconnected = await connect(url);
    send(reconnected.socket, { type: 'start', dictationId: 'resumable', format: FORMAT, options: { provider: 'local' } });
    await vi.waitFor(() => expect(reconnected.messages.some((m) => m.type === 'ack')).toBe(true));
    send(reconnected.socket, { type: 'finish', dictationId: 'resumable', finalSeq: 0 });
    await vi.waitFor(() => expect(reconnected.messages.some((m) => m.type === 'final')).toBe(true));
    expect(reconnected.messages.find((m) => m.type === 'final').text).toBe('hello world');

    reconnected.socket.close();
  });

  // Last: it shuts the runtime down.
  it('closes the open transcription sessions when the runtime stops', async () => {
    const { socket, messages } = await connect(url);
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ready')).toBe(true));

    send(socket, { type: 'start', dictationId: 'd3', format: FORMAT, options: { provider: 'local' } });
    await vi.waitFor(() => expect(messages.some((m) => m.type === 'ack')).toBe(true));
    const session = sessions[sessions.length - 1];
    expect(session.closed).toBe(false);

    runtime.stop();

    expect(session.closed).toBe(true);
    socket.close();
  });
});
