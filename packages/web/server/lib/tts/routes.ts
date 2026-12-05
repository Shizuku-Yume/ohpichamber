import express from 'express';
import { z } from 'zod';
import { normalizeCustomOpenAIBaseURL, normalizeSelectedOpenAIBaseURL } from './base-url.js';
import { summarizeText, sanitizeForTTS, sanitizeForNote } from '../text/summarization.js';
import { detectTextLanguage, languageOfLocale, pickVoiceForLanguage } from './language-detect.js';
import { listCustomServerVoices } from './voices.js';
import { describeVoiceKeys, readVoiceKey, updateVoiceKeys, voiceKeysPatchSchema } from './voice-keys.js';
import { isRecord } from '../shared/guards.js';
import { problem } from '../shared/http-problem.js';
import { redactGitText } from '../git/redaction.js';
import type { Application, Request } from '../shared/http-contracts.js';
import type { SayTtsCapability } from './capability-runtime.js';
import type { TTSSelectionOptions, TTSService } from './service.js';

export interface TtsRoutesDependencies {
  sayTTSCapability: Promise<SayTtsCapability> | SayTtsCapability | null;
  ttsService: Pick<TTSService, 'isAvailable' | 'generateSpeechStream' | 'resolveSpeechKey'>;
  resolveTtsSelection: (req: Request) => Promise<TTSSelectionOptions>;
}

const optionalText = z.string().optional().catch(undefined);
const optionalNumber = z.number().optional().catch(undefined);

const speakBodySchema = z.object({
  text: optionalText,
  voice: optionalText,
  model: optionalText,
  speed: optionalNumber,
  instructions: optionalText,
  apiKey: optionalText,
  baseURL: z.unknown().optional(),
  endpointPath: z.unknown().optional(),
}).catch({});

const summarizeBodySchema = z.object({
  text: optionalText,
  threshold: optionalNumber,
  maxLength: optionalNumber,
  mode: optionalText,
}).catch({});

const sayBodySchema = z.object({
  text: optionalText,
  voice: optionalText,
  rate: optionalNumber,
  language: z.unknown().optional(),
  languageSample: optionalText,
}).catch({});

const sttHeadersSchema = z.object({
  'content-type': optionalText,
  'x-base-url': optionalText,
  'x-model': optionalText,
  'x-language': optionalText,
  'x-endpoint-path': z.unknown().optional(),
  authorization: optionalText,
}).catch({});

const voicesBodySchema = z.object({
  baseURL: z.unknown().optional(),
}).catch({});



const bodyOf = <Body>(body: Body): Body | Record<string, never> => body || {};

export function speechVoiceHeaderValue(voice: string): string {
  return encodeURIComponent(voice);
}

export function registerTtsRoutes(app: Application, { sayTTSCapability, ttsService, resolveTtsSelection }: TtsRoutesDependencies): void {
  if (!ttsService || !z.function().safeParse(ttsService.isAvailable).success) throw new TypeError('TTS routes require the configured TTS service');
  if (!z.function().safeParse(resolveTtsSelection).success) throw new TypeError('TTS routes require selected credential context');
  const selectionFor = async (req: Request): Promise<TTSSelectionOptions> => {
    const selection = await resolveTtsSelection(req);
    if (!selection || !isRecord(selection)) throw new Error('Selected TTS credential is unavailable');
    return selection;
  };

  app.get('/api/voice/keys', (_req, res) => {
    res.json(describeVoiceKeys());
  });

  app.put('/api/voice/keys', express.json({ limit: '16kb' }), (req, res) => {
    try {
      res.json(updateVoiceKeys(voiceKeysPatchSchema.parse(req.body)));
    } catch {
      return problem(res, 400, 'INVALID_REQUEST', 'Invalid transcription key request');
    }
  });

  app.post('/api/voice/token', async (req, res) => {
    try {
      const selection = await selectionFor(req);
      if (!await ttsService.isAvailable(selection)) return problem(res, 503, 'SERVICE_UNAVAILABLE', 'Voice service unavailable', { title: 'Host operation failed', details: { allowed: false } });
      return res.json({ allowed: true, provider: 'openai', message: 'OpenAI TTS is available' });
    } catch {
      return problem(res, 503, 'SERVICE_UNAVAILABLE', 'Voice service unavailable', { title: 'Host operation failed', details: { allowed: false } });
    }
  });

  app.post('/api/tts/speak', async (req, res) => {
    if (!req.is('application/json')) {
      return problem(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the speech request as JSON');
    }
    try {
      const { text, voice = 'nova', model = 'gpt-4o-mini-tts', speed = 0.9, instructions, baseURL } = speakBodySchema.parse(bodyOf(req.body));
      if (!text || !text.trim()) return problem(res, 400, 'INVALID_REQUEST', 'Text is required');
      const requested = normalizeCustomOpenAIBaseURL(baseURL);
      if (requested.error) return problem(res, 400, 'INVALID_REQUEST', requested.error);
      const selection = await selectionFor(req);
      const normalized = normalizeSelectedOpenAIBaseURL(selection.baseURL ?? undefined);
      if (normalized.error || (selection.providerId !== undefined && !normalized.value)) return problem(res, 503, 'SERVICE_UNAVAILABLE', 'Selected TTS provider unavailable', { title: 'Host operation failed' });
      if (requested.value && selection.providerId !== undefined && requested.value !== normalized.value) return problem(res, 400, 'INVALID_REQUEST', 'TTS endpoint must match the selected provider');
      const result = await ttsService.generateSpeechStream({ ...selection, text: text.trim(), voice, model, speed, instructions, baseURL: normalized.value ?? requested.value });
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Content-Length', result.buffer.length);
      return res.send(result.buffer);
    } catch {
      if (!res.headersSent) return problem(res, 503, 'SERVICE_UNAVAILABLE', 'TTS service unavailable', { title: 'Host operation failed' });
      return undefined;
    }
  });

  app.post('/api/tts/voices', async (req, res) => {
    if (!req.is('application/json')) {
      return problem(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the voice list request as JSON');
    }
    try {
      const { baseURL } = voicesBodySchema.parse(bodyOf(req.body));
      const requested = normalizeCustomOpenAIBaseURL(baseURL);
      if (requested.error) {
        return problem(res, 400, 'INVALID_REQUEST', requested.error, { details: { reason: 'invalid_base_url' } });
      }
      if (!requested.value) return problem(res, 400, 'INVALID_REQUEST', 'A custom server URL is required', { details: { reason: 'invalid_base_url' } });
      const selection = await selectionFor(req);
      const normalized = normalizeSelectedOpenAIBaseURL(selection.baseURL ?? undefined);
      if (normalized.error || (selection.providerId !== undefined && !normalized.value)) return problem(res, 503, 'SERVICE_UNAVAILABLE', 'Selected TTS provider unavailable', { title: 'Host operation failed', details: { reason: 'upstream_error' } });
      if (selection.providerId !== undefined && requested.value !== normalized.value) return problem(res, 400, 'INVALID_REQUEST', 'TTS endpoint must match the selected provider', { details: { reason: 'invalid_base_url' } });
      const apiKey = await ttsService.resolveSpeechKey(selection) ?? undefined;
      const result = await listCustomServerVoices(requested.value, apiKey);
      if (result.code) return problem(res, 502, 'OPERATION_FAILED', 'The voice list could not be read from the custom server', { title: 'Host operation failed', details: { reason: result.code } });
      return res.json({ voices: result.voices });
    } catch (error) {
      const failure = z.object({ code: z.string().optional(), status: z.number().optional() }).safeParse(error);
      if (!res.headersSent && failure.success && failure.data.code === 'CREDENTIAL_UNAVAILABLE' && failure.data.status === 422) {
        return problem(res, 422, 'UNPROCESSABLE_CONTENT', 'The selected provider credential is unavailable', { details: { reason: 'credential_unavailable' } });
      }
      if (!res.headersSent) return problem(res, 503, 'SERVICE_UNAVAILABLE', 'TTS service unavailable', { title: 'Host operation failed', details: { reason: 'upstream_error' } });
      return undefined;
    }
  });

  app.post('/api/text/summarize', async (req, res) => {
    try {
      const { text, threshold = 200, maxLength = 500, mode = 'tts' } = summarizeBodySchema.parse(bodyOf(req.body));

      if (!text || !text.trim()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Text is required');
      }

      const result = await summarizeText({
        text,
        threshold,
        maxLength,
        mode,
      });

      return res.json(result);
    } catch {
      const fallback = summarizeBodySchema.parse(bodyOf(req.body));
      const sanitized = fallback.mode === 'note'
        ? sanitizeForNote(fallback.text ?? '')
        : sanitizeForTTS(fallback.text ?? '');
      return res.json({ summary: sanitized, summarized: false, reason: 'Summarization unavailable' });
    }
  });

  app.get('/api/tts/status', async (req, res) => {
    try {
      const selection = await selectionFor(req);
      return res.json({ available: await ttsService.isAvailable(selection), voices: ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'] });
    } catch {
      return problem(res, 503, 'SERVICE_UNAVAILABLE', 'TTS service unavailable', { title: 'Host operation failed' });
    }
  });

  app.get('/api/tts/say/status', async (_req, res) => {
    res.json(await sayTTSCapability);
  });

  app.post('/api/tts/say/speak', async (req, res) => {
    if (!req.is('application/json')) {
      return problem(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the speech request as JSON');
    }
    try {
      const { text, rate = 200, language, languageSample, voice: requestedVoice } = sayBodySchema.parse(bodyOf(req.body));
      let voice = requestedVoice?.trim() ? requestedVoice.trim() : 'Samantha';

      if (!text || !text.trim()) {
        return problem(res, 400, 'INVALID_REQUEST', 'Text is required');
      }

      if (process.platform !== 'darwin') {
        return problem(res, 503, 'SERVICE_UNAVAILABLE', 'macOS say command not available on this platform', { title: 'Host operation failed' });
      }

      let resolvedLanguage: string | null = null;
      if (language === 'auto') {
        const capability = await sayTTSCapability;
        const voices = Array.isArray(capability?.voices) ? capability.voices : [];
        const sample = languageSample?.trim() ? languageSample.slice(0, 4000) : text;
        resolvedLanguage = detectTextLanguage(sample).language;
        const chosen = voices.find((entry) => entry.name === voice);
        if (languageOfLocale(chosen?.locale) !== resolvedLanguage) {
          const match = pickVoiceForLanguage(resolvedLanguage, voices);
          if (match) voice = match;
        }
      }

      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const fs = await import('node:fs');
      const os = await import('node:os');
      const path = await import('node:path');
      const execFileAsync = promisify(execFile);

      const tempFile = path.join(os.tmpdir(), `say-${Date.now()}-${Math.random().toString(36).slice(2)}.m4a`);

      console.log('[TTS-Say] Generating speech:', { textLength: text.length, voice, rate });

      let audioBuffer: Buffer;
      try {
        await execFileAsync('say', ['-v', voice, '-r', String(rate), '-o', tempFile, '--data-format=aac', '--', text.trim()]);

        audioBuffer = await fs.promises.readFile(tempFile);
      } finally {
        fs.promises.unlink(tempFile).catch(() => { });
      }

      res.setHeader('Content-Type', 'audio/mp4');
      res.setHeader('X-Speech-Voice', speechVoiceHeaderValue(voice));
      if (resolvedLanguage) res.setHeader('X-Speech-Language', resolvedLanguage);
      res.setHeader('Content-Length', audioBuffer.length);
      res.send(audioBuffer);
    } catch (error) {
      console.error('[TTS-Say] Error:', redactGitText(error));
      return problem(res, 500, 'OPERATION_FAILED', 'Say command failed', { title: 'Host operation failed' });
    }
  });

  app.post(
    '/api/stt/transcribe',
    express.raw({ type: (req) => (req.headers['content-type'] || '').startsWith('audio/'), limit: '20mb' }),
    async (req, res) => {
      try {
        const { transcribeAudio } = await import('./stt.js');

        const headers = sttHeadersSchema.parse(req.headers);
        const mimeType = (headers['content-type'] || 'audio/webm').split(',')[0]?.trim() || 'audio/webm';
        const baseURL = (headers['x-base-url'] ?? '').trim();
        const model = headers['x-model']?.trim() || 'deepdml/faster-whisper-large-v3-turbo-ct2';
        const language = headers['x-language']?.trim() || undefined;
        const authHeader = (headers.authorization ?? '').trim();
        const apiKey = (authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined) || readVoiceKey('stt');

        if (!req.body || !Buffer.isBuffer(req.body) || req.body.length === 0) {
          return problem(res, 400, 'INVALID_REQUEST', 'Audio data is required');
        }

        if (!baseURL) {
          return problem(res, 400, 'INVALID_REQUEST', 'X-Base-URL header is required');
        }

        console.log('[STT] Transcribing audio:', {
          bytes: req.body.length,
          mimeType,
          model,
          baseURL,
          language,
          hasApiKey: !!apiKey,
        });

        const transcript = await transcribeAudio({
          audioBuffer: req.body,
          mimeType,
          model,
          baseURL,
          apiKey,
          language,
        });

        console.log('[STT] Transcript:', transcript?.slice(0, 120));
        res.json({ transcript: transcript ?? '' });
      } catch (error) {
        console.error('[STT] Error:', redactGitText(error));
        if (!res.headersSent) {
          problem(res, 500, 'OPERATION_FAILED', 'Transcription failed', { title: 'Host operation failed' });
        }
      }
    },
  );
}
