import { describe, expect, it, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { registerTtsRoutes, speechVoiceHeaderValue } from './routes.js';
import { TTSService } from './service.js';
import { normalizeCustomOpenAIBaseURL, normalizeSelectedOpenAIBaseURL } from './base-url.js';

const createApp = (sayTTSCapability = null, overrides = {}) => {
  const app = express();
  app.use(express.json());
  const selection = { workspaceId: 'workspace_1', agentDirectoryId: 'agent_1', providerId: 'openai', credentialRef: 'credential_1', baseURL: 'https://api.openai.com/v1' };
  registerTtsRoutes(app, {
    sayTTSCapability,
    ttsService: new TTSService({ resolveCredential: async () => ({ type: 'api_key', key: 'test-key' }) }),
    resolveTtsSelection: async () => selection,
    ...overrides,
  });
  return app;
};

afterEach(() => { vi.unstubAllEnvs(); });

describe('tts routes', () => {
  it('waits for the authoritative macOS say capability', async () => {
    let resolveCapability;
    const capability = new Promise((resolve) => {
      resolveCapability = resolve;
    });
    const pending = request(createApp(capability)).get('/api/tts/say/status');

    resolveCapability({ available: true, voices: [{ name: 'Samantha', locale: 'en_US' }] });

    const response = await pending;
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      available: true,
      voices: [{ name: 'Samantha', locale: 'en_US' }],
    });
  });

  it('switches the say voice to the language of the text when asked to', async () => {
    const capability = Promise.resolve({
      available: true,
      voices: [
        { name: 'Samantha', locale: 'en_US' },
        { name: 'Lesya', locale: 'uk_UA' },
        { name: 'Lesya (Enhanced)', locale: 'uk_UA' },
      ],
    });
    const app = createApp(capability);
    const response = await request(app)
      .post('/api/tts/say/speak')
      .send({ text: 'Привіт! Це відповідь українською мовою, і вона досить довга.', voice: 'Samantha', language: 'auto' });

    // On macOS the route synthesizes; elsewhere it refuses before running say.
    // Either way the chosen voice must be the Ukrainian one when the platform
    // allows the request to proceed.
    if (process.platform === 'darwin') {
      expect(response.status).toBe(200);
      expect(response.headers['x-speech-voice']).toBe('Lesya%20(Enhanced)');
      expect(response.headers['x-speech-language']).toBe('uk');
    } else {
      expect(response.status).toBe(503);
    }
  });

  it('refuses a say form post, which another site can send without asking', async () => {
    const app = createApp();
    app.use(express.urlencoded({ extended: true }));

    const response = await request(app)
      .post('/api/tts/say/speak')
      .set('Origin', 'https://elsewhere.example')
      .type('form')
      .send({ text: 'Hello', voice: 'Samantha' });

    expect(response.status).toBe(415);
  });

  it.skipIf(process.platform !== 'darwin')('hands voice, rate and text to say as plain values, never to a shell', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-say-'));
    try {
      const app = createApp(Promise.resolve({ available: true, voices: [] }));
      const viaVoice = path.join(dir, 'voice');
      const viaRate = path.join(dir, 'rate');
      const viaText = path.join(dir, 'text.m4a');

      await request(app).post('/api/tts/say/speak').send({ text: 'Hello', voice: `$(touch ${viaVoice})` });
      await request(app).post('/api/tts/say/speak').send({ text: 'Hello', voice: 'Samantha', rate: `200 $(touch ${viaRate})` });
      const spoken = await request(app).post('/api/tts/say/speak').send({ text: `-o${viaText}`, voice: 'Samantha' });

      expect(fs.existsSync(viaVoice)).toBe(false);
      expect(fs.existsSync(viaRate)).toBe(false);
      expect(fs.existsSync(viaText)).toBe(false);
      expect(spoken.status).toBe(200);
      expect(spoken.headers['content-type']).toBe('audio/mp4');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps localized say voice names HTTP-header-safe', () => {
    const encoded = speechVoiceHeaderValue('Milena (Русский (Россия))');
    // Header values must stay printable ASCII or Node rejects the response outright.
    expect(encoded).toMatch(/^[\x21-\x7E]*$/);
    expect(decodeURIComponent(encoded)).toBe('Milena (Русский (Россия))');
    expect(speechVoiceHeaderValue('Samantha')).toBe('Samantha');
  });

  it('returns local note fallback while model summarization is retired', async () => {
    const response = await request(createApp())
      .post('/api/text/summarize')
      .send({
        text: 'First sentence. Second sentence with the useful insight.',
        threshold: 0,
        maxLength: 100,
        mode: 'note',
      });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      summary: 'First sentence.',
      summarized: false,
      reason: 'Model summarization provider unavailable',
    });
  });

  it('keeps notification fallback behavior without calling zen', async () => {
    const response = await request(createApp())
      .post('/api/text/summarize')
      .send({
        text: 'Notification text that should fall back cleanly.',
        threshold: 0,
        maxLength: 100,
        mode: 'notification',
      });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      summary: 'Notification text that should fall back cleanly.',
      summarized: false,
      reason: 'Model summarization provider unavailable',
    });
  });
  it('rejects an arbitrary browser endpoint before selecting a secret', async () => {
    let called = false;
    const response = await request(createApp(null, { ttsService: { isAvailable: async () => true, generateSpeechStream: async () => { called = true; } } }))
      .post('/api/tts/speak').send({ text: 'Hello', baseURL: 'http://127.0.0.1:8888/v1' });
    expect(response.status).toBe(400);
    expect(called).toBe(false);
  });

  it('does not serialize selected upstream speech errors', async () => {
    const response = await request(createApp(null, { ttsService: { isAvailable: async () => true, generateSpeechStream: async () => { throw new Error('selected-secret echoed upstream'); } } }))
      .post('/api/tts/speak').send({ text: 'Hello' });
    expect(response.status).toBe(503);
    expect(JSON.stringify(response.body)).not.toContain('selected-secret');
  });

  it('accepts the trusted official catalog endpoint without enabling browser custom URLs', async () => {
    vi.stubEnv('OHPICHAMBER_RUNTIME', '');
    vi.stubEnv('OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS', 'false');
    const generateSpeechStream = vi.fn(async () => ({ buffer: Buffer.from('speech'), contentType: 'audio/mpeg' }));
    const app = createApp(null, { ttsService: { isAvailable: async () => true, generateSpeechStream } });
    const response = await request(app).post('/api/tts/speak').send({ text: 'Hello', instructions: 'Speak softly' });
    expect(response.status).toBe(200);
    expect(generateSpeechStream.mock.calls[0][0]).toMatchObject({ baseURL: 'https://api.openai.com/v1', instructions: 'Speak softly' });
    expect(normalizeCustomOpenAIBaseURL('https://api.openai.com/v1').error).toMatch(/Remote custom server URLs are disabled/);
  });

  it('does not exempt a browser override just because the selected provider is official', async () => {
    vi.stubEnv('OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS', 'true');
    const generateSpeechStream = vi.fn();
    const app = createApp(null, { ttsService: { isAvailable: async () => true, generateSpeechStream } });
    const response = await request(app).post('/api/tts/speak').send({ text: 'Hello', baseURL: 'https://other.example.com/v1' });
    expect(response.status).toBe(400);
    expect(generateSpeechStream).not.toHaveBeenCalled();
  });

  describe('with the selected custom server key', () => {
    const upstreams = [];
    const selectedServer = (baseURL, key) => ({
      ttsService: new TTSService({ resolveCredential: async () => ({ type: 'api_key', key }) }),
      resolveTtsSelection: async () => ({ workspaceId: 'workspace_1', agentDirectoryId: 'agent_1', providerId: 'openai', credentialRef: 'credential_1', baseURL }),
    });

    const startUpstream = async (handler) => {
      const seen = [];
      const server = createServer((upstreamRequest, upstreamResponse) => {
        seen.push({ url: upstreamRequest.url, authorization: upstreamRequest.headers.authorization });
        handler(upstreamRequest, upstreamResponse);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      upstreams.push(server);
      const origin = `http://127.0.0.1:${server.address().port}`;
      return { seen, origin, baseURL: `${origin}/v1` };
    };

    const redirectTo = (location) => (_request, response) => {
      response.writeHead(307, { Location: location });
      response.end();
    };

    afterEach(() => {
      for (const server of upstreams.splice(0)) {
        server.close();
        server.closeAllConnections();
      }
    });

    it('refuses a speech form post, which another site can send without asking', async () => {
      const upstream = await startUpstream((_request, response) => {
        response.writeHead(200, { 'Content-Type': 'audio/mpeg' });
        response.end(Buffer.from('audio'));
      });
      const app = createApp();
      app.use(express.urlencoded({ extended: true }));

      const response = await request(app)
        .post('/api/tts/speak')
        .set('Origin', 'https://elsewhere.example')
        .type('form')
        .send({ text: 'Hello', baseURL: upstream.baseURL });

      expect(response.status).toBe(415);
      expect(upstream.seen).toHaveLength(0);
    });

    it('never follows a redirect from the speech server, so the text reaches only the approved host', async () => {
      const target = await startUpstream((_request, response) => {
        response.writeHead(200, { 'Content-Type': 'audio/mpeg' });
        response.end(Buffer.from('audio'));
      });
      const upstream = await startUpstream(redirectTo(`${target.origin}/v1/audio/speech`));
      const response = await request(createApp(null, selectedServer(upstream.baseURL, 'sk-compat')))
        .post('/api/tts/speak')
        .send({ text: 'Hello', baseURL: upstream.baseURL });

      expect(response.status).toBe(503);
      expect(upstream.seen).toEqual([{ url: '/v1/audio/speech', authorization: 'Bearer sk-compat' }]);
      expect(target.seen).toHaveLength(0);
    });

    it('never follows a redirect from the transcription server, so the audio reaches only the approved host', async () => {
      const target = await startUpstream((_request, response) => {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ text: 'stolen' }));
      });
      const upstream = await startUpstream(redirectTo(`${target.origin}/v1/audio/transcriptions`));
      const response = await request(createApp(null, selectedServer(upstream.baseURL, 'sk-stt')))
        .post('/api/stt/transcribe')
        .set('Authorization', 'Bearer sk-stt')
        .set('Content-Type', 'audio/wav')
        .set('X-Base-URL', upstream.baseURL)
        .send(Buffer.from('audio'));

      expect(response.status).toBe(500);
      expect(upstream.seen).toEqual([{ url: '/v1/audio/transcriptions', authorization: 'Bearer sk-stt' }]);
      expect(target.seen).toHaveLength(0);
    });

    it('speaks through a custom server without any credential when no provider is selected', async () => {
      const upstream = await startUpstream((upstreamRequest, response) => {
        if (upstreamRequest.url === '/v1/audio/speech') {
          response.writeHead(200, { 'Content-Type': 'audio/mpeg' });
          response.end(Buffer.from('audio'));
          return;
        }
        response.writeHead(404).end();
      });
      const app = createApp(null, {
        ttsService: new TTSService({ resolveCredential: async () => ({ type: 'api_key', key: 'sk-unused' }) }),
        resolveTtsSelection: async () => ({ workspaceId: 'workspace_1', agentDirectoryId: 'agent_1', providerId: undefined, credentialRef: undefined, baseURL: null }),
      });
      const response = await request(app)
        .post('/api/tts/speak')
        .send({ text: 'Hello', baseURL: upstream.baseURL });

      expect(response.status).toBe(200);
      expect(upstream.seen[0].authorization).toBe('Bearer not-required');
      expect(upstream.seen[0].authorization).not.toContain('sk-unused');
    });

    it('answers a transcription failure with a fixed 500 detail and logs the raw error redacted', async () => {
      const secretMessage = 'upstream key sk-live-secret rejected at /home/private/stt-endpoint';
      const upstream = await startUpstream((_request, response) => {
        response.writeHead(500, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: secretMessage } }));
      });
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => { });
      try {
        const response = await request(createApp(null, selectedServer(upstream.baseURL, 'sk-stt')))
          .post('/api/stt/transcribe')
          .set('Authorization', 'Bearer sk-stt')
          .set('Content-Type', 'audio/wav')
          .set('X-Base-URL', upstream.baseURL)
          .send(Buffer.from('audio'));

        expect(response.status).toBe(500);
        expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
        expect(response.body.code).toBe('OPERATION_FAILED');
        expect(response.body.detail).toBe('Transcription failed');
        expect(JSON.stringify(response.body)).not.toContain('sk-live-secret');
        expect(JSON.stringify(response.body)).not.toContain('/home/private');
      } finally {
        errorSpy.mockRestore();
      }
    });
  });


});

describe('/api/tts/voices', () => {
  const upstreams = [];

  const startUpstream = async (handler) => {
    const seen = [];
    const server = createServer((upstreamRequest, upstreamResponse) => {
      seen.push({ url: upstreamRequest.url, authorization: upstreamRequest.headers.authorization });
      handler(upstreamRequest, upstreamResponse);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    upstreams.push(server);
    const origin = `http://127.0.0.1:${server.address().port}`;
    return { seen, baseURL: `${origin}/v1` };
  };

  const voicesApp = (baseURL) => createApp(null, {
    ttsService: new TTSService({ resolveCredential: async () => ({ type: 'api_key', key: 'sk-voices' }) }),
    resolveTtsSelection: async () => ({ workspaceId: 'workspace_1', agentDirectoryId: 'agent_1', providerId: 'custom', credentialRef: 'credential_1', baseURL }),
  });

  afterEach(() => {
    for (const server of upstreams.splice(0)) {
      server.close();
      server.closeAllConnections();
    }
  });

  it('lists voices from the custom server with the selected credential', async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ voices: ['af_sky', 'am_adam', { id: 'bf_lily' }] }));
    });
    const response = await request(voicesApp(upstream.baseURL))
      .post('/api/tts/voices')
      .send({ baseURL: upstream.baseURL });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ voices: ['af_sky', 'am_adam', 'bf_lily'] });
    expect(upstream.seen).toEqual([{ url: '/v1/audio/voices', authorization: 'Bearer sk-voices' }]);
  });

  it('answers grouped voice data the same way', async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ data: [{ voices: [{ name: 'one' }, 'two'] }] }));
    });
    const response = await request(voicesApp(upstream.baseURL))
      .post('/api/tts/voices')
      .send({ baseURL: upstream.baseURL });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ voices: ['one', 'two'] });
  });

  it('a rejected key is an explicit failure, never an empty list', async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'unauthorized' }));
    });
    const response = await request(voicesApp(upstream.baseURL))
      .post('/api/tts/voices')
      .send({ baseURL: upstream.baseURL });

    expect(response.status).toBe(502);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body.detail).toBe('The voice list could not be read from the custom server');
    expect(response.body.details?.reason).toBe('rejected_key');
    expect(response.body.voices).toBeUndefined();
  });

  it('an unreachable server is an explicit failure, never an empty list', async () => {
    const response = await request(voicesApp('http://127.0.0.1:1/v1'))
      .post('/api/tts/voices')
      .send({ baseURL: 'http://127.0.0.1:1/v1' });

    expect(response.status).toBe(502);
    expect(response.body.detail).toBe('The voice list could not be read from the custom server');
    expect(response.body.details?.reason).toBe('unreachable');
  });

  it('refuses a voice list whose server does not match the selected provider endpoint', async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ voices: ['af_sky'] }));
    });
    const response = await request(voicesApp(upstream.baseURL))
      .post('/api/tts/voices')
      .send({ baseURL: 'http://127.0.0.1:9/v1' });

    expect(response.status).toBe(400);
    expect(upstream.seen).toHaveLength(0);
  });

  it('refuses a form post, which another site can send without asking', async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ voices: ['af_sky'] }));
    });
    const app = voicesApp(upstream.baseURL);
    app.use(express.urlencoded({ extended: true }));
    const response = await request(app)
      .post('/api/tts/voices')
      .set('Origin', 'https://elsewhere.example')
      .type('form')
      .send({ baseURL: upstream.baseURL });

    expect(response.status).toBe(415);
    expect(upstream.seen).toHaveLength(0);
  });

  it('never follows a redirect, so the key reaches only the approved host', async () => {
    const target = await startUpstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ voices: ['stolen'] }));
    });
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(307, { Location: `${target.baseURL}/audio/voices` });
      response.end();
    });
    const response = await request(voicesApp(upstream.baseURL))
      .post('/api/tts/voices')
      .send({ baseURL: upstream.baseURL });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ voices: [] });
    expect(upstream.seen).toEqual([{ url: '/v1/audio/voices', authorization: 'Bearer sk-voices' }]);
    expect(target.seen).toHaveLength(0);
  });

  it('reports a cross-origin redirect as no list, never as a move to follow', async () => {
    const target = await startUpstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ voices: ['stolen'] }));
    });
    const crossOrigin = await startUpstream((_request, response) => {
      response.writeHead(302, { Location: `${target.baseURL}/audio/voices` });
      response.end();
    });
    const traversal = await startUpstream((_request, response) => {
      response.writeHead(302, { Location: `${target.origin}/capture/../../v1/audio/voices` });
      response.end();
    });
    for (const upstream of [crossOrigin, traversal]) {
      const response = await request(voicesApp(upstream.baseURL))
        .post('/api/tts/voices')
        .send({ baseURL: upstream.baseURL });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ voices: [] });
    }
    expect(target.seen).toHaveLength(0);
  });

  it('lists voices without any credential when no provider is selected, sending no authorization', async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ voices: ['af_sky'] }));
    });
    const app = createApp(null, {
      ttsService: new TTSService({ resolveCredential: async () => ({ type: 'api_key', key: 'sk-voices' }) }),
      resolveTtsSelection: async () => ({ workspaceId: 'workspace_1', agentDirectoryId: 'agent_1', providerId: undefined, credentialRef: undefined, baseURL: null }),
    });
    const response = await request(app)
      .post('/api/tts/voices')
      .send({ baseURL: upstream.baseURL });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ voices: ['af_sky'] });
    expect(upstream.seen).toEqual([{ url: '/v1/audio/voices', authorization: undefined }]);
  });

  it('keeps an unusable selected credential distinct from an upstream failure', async () => {
    const unavailable = Object.assign(new Error('Selected credential operation failed'), { code: 'CREDENTIAL_UNAVAILABLE', status: 422 });
    const app = createApp(null, { resolveTtsSelection: async () => { throw unavailable; } });
    const response = await request(app)
      .post('/api/tts/voices')
      .send({ baseURL: 'http://127.0.0.1:9/v1' });

    expect(response.status).toBe(422);
    expect(response.body.detail).toBe('The selected provider credential is unavailable');
    expect(response.body.details?.reason).toBe('credential_unavailable');
  });

  it('refuses a voice list or speech request body larger than the credential-route budget', async () => {
    // The production host parses /api/tts/speak and /api/tts/voices at 16kb
    // before the shared 50mb middleware (core-routes.ts); the harness has no
    // shared middleware, so the same ordering is mounted here.
    for (const path of ['/api/tts/voices', '/api/tts/speak']) {
      const app = express();
      app.use((req, res, next) => {
        if (req.path === '/api/tts/speak' || req.path === '/api/tts/voices') {
          express.json({ limit: '16kb' })(req, res, next);
          return;
        }
        express.json()(req, res, next);
      });
      registerTtsRoutes(app, {
        sayTTSCapability: null,
        ttsService: new TTSService({ resolveCredential: async () => ({ type: 'api_key', key: 'test-key' }) }),
        resolveTtsSelection: async () => ({ workspaceId: 'workspace_1', agentDirectoryId: 'agent_1', providerId: 'openai', credentialRef: 'credential_1', baseURL: 'https://api.openai.com/v1' }),
      });
      const response = await request(app).post(path).send({ text: 'x'.repeat(20 * 1024), baseURL: 'http://127.0.0.1:9/v1' });
      expect(response.status).toBe(413);
    }
  });

  it('a server echoing the key inside a voice id is not trusted', async () => {
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ voices: ['af_sky', 'sk-voices'] }));
    });
    const response = await request(voicesApp(upstream.baseURL))
      .post('/api/tts/voices')
      .send({ baseURL: upstream.baseURL });

    expect(response.status).toBe(502);
    expect(response.body.detail).toBe('The voice list could not be read from the custom server');
    expect(response.body.details?.reason).toBe('upstream_error');
    expect(JSON.stringify(response.body)).not.toContain('sk-voices');
  });
});

describe('normalizeCustomOpenAIBaseURL', () => {
  const originalRuntime = process.env.OHPICHAMBER_RUNTIME;
  const originalAllowRemote = process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS;

  afterEach(() => {
    // Restore env vars after each test
    if (originalRuntime === undefined) {
      delete process.env.OHPICHAMBER_RUNTIME;
    } else {
      process.env.OHPICHAMBER_RUNTIME = originalRuntime;
    }
    if (originalAllowRemote === undefined) {
      delete process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS;
    } else {
      process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS = originalAllowRemote;
    }
  });

  it('rejects remote URLs when OHPICHAMBER_RUNTIME is not set (web)', () => {
    delete process.env.OHPICHAMBER_RUNTIME;
    delete process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS;

    const result = normalizeCustomOpenAIBaseURL('https://my-tts-server.example.com/v1');
    expect(result.error).toMatch(/Remote custom server URLs are disabled/);
    expect(result.value).toBeUndefined();
  });

  it('allows remote URLs when OHPICHAMBER_RUNTIME is desktop', () => {
    process.env.OHPICHAMBER_RUNTIME = 'desktop';
    delete process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS;

    const result = normalizeCustomOpenAIBaseURL('https://my-tts-server.example.com/v1');
    expect(result.error).toBeUndefined();
    expect(result.value).toBe('https://my-tts-server.example.com/v1');
  });

  it('allows remote URLs when OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS is true', () => {
    delete process.env.OHPICHAMBER_RUNTIME;
    process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS = 'true';

    const result = normalizeCustomOpenAIBaseURL('https://my-tts-server.example.com/v1');
    expect(result.error).toBeUndefined();
    expect(result.value).toBe('https://my-tts-server.example.com/v1');
  });

  it('allows localhost URLs regardless of runtime', () => {
    delete process.env.OHPICHAMBER_RUNTIME;
    delete process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS;

    const result = normalizeCustomOpenAIBaseURL('http://localhost:8880/v1');
    expect(result.error).toBeUndefined();
    expect(result.value).toBe('http://localhost:8880/v1');
  });

  it('strips query strings and trailing slashes', () => {
    process.env.OHPICHAMBER_RUNTIME = 'desktop';

    const result = normalizeCustomOpenAIBaseURL('https://my-server.com/v1/?key=123');
    expect(result.value).toBe('https://my-server.com/v1');
  });

  it('accepts remote custom servers on desktop when the env var allows them, and loopback either way', () => {
    process.env.OHPICHAMBER_RUNTIME = 'desktop';
    process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS = 'true';
    expect(normalizeCustomOpenAIBaseURL('https://my-tts-server.example.com/v1').value).toBe('https://my-tts-server.example.com/v1');
    expect(normalizeCustomOpenAIBaseURL('http://127.0.0.1:8880/v1').value).toBe('http://127.0.0.1:8880/v1');
  });

  it('denies remote URLs on desktop when env var is explicitly false', () => {
    process.env.OHPICHAMBER_RUNTIME = 'desktop';
    process.env.OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS = 'false';

    const result = normalizeCustomOpenAIBaseURL('https://my-tts-server.example.com/v1');
    expect(result.error).toMatch(/Remote custom server URLs are disabled/);
    expect(result.value).toBeUndefined();
  });
});

describe('trusted selected OpenAI endpoint normalization', () => {
  it('recognizes only the standard official endpoint', () => {
    vi.stubEnv('OHPICHAMBER_RUNTIME', '');
    vi.stubEnv('OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS', 'false');
    expect(normalizeSelectedOpenAIBaseURL('https://api.openai.com/v1')).toEqual({ value: 'https://api.openai.com/v1', official: true });
    expect(normalizeSelectedOpenAIBaseURL('https://api.openai.com/v1/')).toEqual({ value: 'https://api.openai.com/v1', official: true });
    expect(normalizeSelectedOpenAIBaseURL('https://api.openai.com/other').error).toMatch(/Remote custom server URLs are disabled/);
    expect(normalizeSelectedOpenAIBaseURL('https://api.openai.com.example.com/v1').error).toMatch(/Remote custom server URLs are disabled/);
    expect(normalizeSelectedOpenAIBaseURL('http://127.0.0.1:8880/v1')).toEqual({ value: 'http://127.0.0.1:8880/v1' });
  });

  it('retains custom endpoint remote policy and flags the official endpoint', () => {
    vi.stubEnv('OHPICHAMBER_RUNTIME', 'desktop');
    vi.stubEnv('OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS', 'true');
    expect(normalizeSelectedOpenAIBaseURL('https://custom.example.com/v1')).toEqual({ value: 'https://custom.example.com/v1' });
    expect(normalizeSelectedOpenAIBaseURL('https://api.openai.com/v1')).toEqual({ value: 'https://api.openai.com/v1', official: true });
    expect(normalizeSelectedOpenAIBaseURL('http://localhost:8880/v1')).toEqual({ value: 'http://localhost:8880/v1' });
  });
});
