# Dictation module

Server-authoritative speech-to-text for the chat composer, plus local text-to-speech. The client streams 16 kHz mono PCM16 chunks (base64) over WebSocket; the server buffers them and transcribes each committed segment once (offline models such as Parakeet cost $O(n^2)$ on growing buffers, so incremental live decoding is omitted and the composer inserts the full transcript on stop).

Local TTS (Kokoro and Piper/VITS via sherpa-onnx `OfflineTts`) runs in the same worker process at `POST /api/dictation/tts/speak` (`{ text, speakerId?, speed?, model?, language?, languageSample? }` → WAV bytes; `503 SERVICE_UNAVAILABLE` problem with `details.reason` while downloading), using `local/model-catalog.js` (`LOCAL_TTS_MODEL_CATALOG`) and the same status/download/delete routes. With `language: 'auto'`, `../tts/language-detect.js` detects the language of `languageSample` (or `text`), keeping the requested model if its `languages` cover it or switching to a matching catalog model and its `defaultSpeakerByLanguage` speaker; responses include `X-Speech-Model` and `X-Speech-Language`.

## Error contract

`POST /api/dictation/tts/speak`, `GET /api/dictation/status`, `POST /api/dictation/models/:modelId/download`, and `DELETE /api/dictation/models/:modelId` answer failures as `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }`. Invalid input maps to `400 INVALID_REQUEST` (`'Text is required'`, model download/delete semantic rejections). Unexpected service failures map to `500 OPERATION_FAILED` with title `'Host operation failed'`; the `detail` is always the fixed fallback sentence (`'Failed to synthesize speech'`, `'Failed to read dictation status'`, `'Failed to start model download'`, `'Failed to delete model'`), never the caught error text, because filesystem and upstream error messages carry private absolute paths. The raw error is logged once server-side through `redactGitText` (`../git/redaction.ts`). The speak body is parsed with zod at the route boundary (`parseBody` in `../shared/http-problem.ts`): a non-object body or wrongly-typed field is a `400 INVALID_REQUEST` before the service runs. Speech-readiness refusals answer `503 SERVICE_UNAVAILABLE` with a fixed per-`reasonCode` sentence as `detail` (`'TTS model is downloading'` for `model_download_in_progress`, `'The TTS model download failed'` for `model_download_failed`, `'Speech synthesis is unavailable'` otherwise) and `details: { reason? }` carrying the service `reasonCode` as `reason`. The service never composes upstream download-failure text into `result.error` — a failed download answers the fixed `'The TTS model download failed'` (or `'The dictation model download failed'` for STT) and the raw cause is logged once server-side through `redactGitText`, because download errors carry endpoint URLs and private paths. The per-model `downloadError` in the status payload is likewise the fixed sentence, not the upstream text.

## Ownership

- `runtime.js`: registers `POST /api/dictation/tts/speak`, `GET /api/dictation/status`, `POST /api/dictation/models/:modelId/download`, `DELETE /api/dictation/models/:modelId`, and `/api/dictation/ws` (auth-gated via UI session token or `oc_url_token`, plus origin check). Correction options pass `workspaceId` to `../small-model/index.js`, authorized via the Host workspace resolver; missing/invalid scope or correction failure preserves the original transcript without falling back to global models.
- `stream-manager.ts`: `DictationStreamManager` — `seq` reordering + ack, resampling, segment splitting, silence suppression (PCM peak), partial concatenation, adaptive finalization timeout.
- `service.ts`: provider resolution (`local` default via `local/model-catalog.js` Parakeet TDT, Whisper, Qwen3-ASR in forked worker; missing models auto-download in background and fail with `reasonCode: 'model_download_in_progress'`). `openai-compatible` (`openai-compatible-session.js` + `../tts/stt.js`) validates `normalizeCustomOpenAIBaseURL` and `normalizeEndpointPath` in `connect()`, failing disallowed remote hosts or bad paths before recording; optional `endpointPath` overrides `/v1/audio/transcriptions`.
- `local/`: worker bootstrap + IPC client, sherpa engines, model catalog, and downloader. `sherpa-onnx-node` loads only inside the worker.
- `audio.js`: PCM16 format parsing, peak detection, WAV wrapping, linear resampler.

## WebSocket protocol (JSON text frames)

Client → server: `start { dictationId, format, options }`, `chunk { dictationId, seq, audio }`, `finish { dictationId, finalSeq }`, `cancel { dictationId }`, `ping`.
Server → client: `ready`, `ack { ackSeq }`, `partial { text }`, `finish_accepted { timeoutMs }`, `final { text }`, `error { error, retryable, reasonCode? }`, `pong`.

`start.options`: `{ provider: 'local' | 'openai-compatible', language?, localModel?, openaiCompatible?: { baseUrl, model, apiKey, endpointPath, prompt }, correct? }`. When `correct: true`, `finish_accepted.timeoutMs` includes `CORRECTION_TIMEOUT_MS` (`10 s`). Non-empty `prompt` is sent as multipart `prompt` per committed segment for `openai-compatible` (ignored by `local`).

- **Reconnect & resume:** Disconnected streams stay alive for `DICTATION_RESUME_GRACE_MS` (`30 s`). Re-sending `start` with the same `dictationId`, `format`, and `options` resumes from `ack { ackSeq }` (or waits if the session is still loading; changed options/format or expired IDs start fresh at `ack -1`). Sealed `finish` streams also resume without dropping audio, and recently completed `final` texts stay cached for `DICTATION_FINAL_CACHE_TTL_MS` (`30 s`) so late reconnects still receive `final`.
- **Socket ownership:** While an owning socket stays open, `start`/`chunk`/`finish`/`cancel` from another socket for that `dictationId` (`dic_<uuid>`) are ignored; ownership transfers only after the owning socket closes.
- **Idle release:** Streams with no `start`/`chunk`/`finish` for `5` minutes (`DEFAULT_IDLE_RELEASE_MS`, counted in received chunks so silent pauses keep the stream) close with `reasonCode: 'stream_released'`; late `chunk` calls get the same error so the client replays under a new `dictationId`.

## Segmentation

Past `segmentMinSeconds` (`60 s`), the manager commits a segment at the first quiet pause: frames are `50 ms`, a pause needs `PAUSE_MIN_FRAMES = 4` consecutive quiet frames (`200 ms`), and quietness is adaptive (`rms ≤ min(3 × noise floor, loudest / 6)` with an absolute floor of `200`). `segmentMaxSeconds` (`90 s`) is a hard cap for speech with no pause, cutting at the quietest frame. Client chunks are ~1 s. Full-attention conformer decode cost and peak memory grow quadratically with segment length (measured on Parakeet v3 int8, 2 threads: `60 s` → `2.1 s` / `+90 MB`; `180 s` → `9.3 s` / `+490 MB`; `300 s` → `21.3 s` / `+1.5 GB`). Committed segments decode while the user is still speaking, so only the tail remains on stop.

## Invariants

- `local/worker-process.js` stays a plain JS bootstrap that registers the source resolver before importing `worker-runtime.js`; never load `sherpa-onnx-node` in the main server process.
- Decoding runs on commit only; `partial` emits concatenated already-committed segments.
- `StreamManager` acks only the highest contiguous `seq`; the client retains unacked audio for replay.
- Silence-only segments (`peak < 300`) are cleared without committing to avoid Whisper hallucinations.
- Models live under `~/.config/ohpichamber/speech-models`, verified in staging before promotion (extraction failures delete staging and cached archive).
- Open sessions keep the worker (~`1 GB` model) alive until idle TTL shutdown; closing a session never spawns a worker, and a dead worker fails before respawning.

## Decisions

- **Default STT model:** `parakeet-tdt-0.6b-v3-int8` (25 European languages) is the default when no model is chosen; users with `parakeet-tdt-0.6b-v2-int8` installed keep `v2`.
- **Small-model transcript correction (`transcript-correction.ts`):** Off by default (`correct: true`). Calls the Small Model once (`10 s` cap), preserving colloquial forms (`"шо"`, `"gonna"`), and accepts the result only when its length ratio is `0.6–1.5x` the original; any error or missing model returns the raw transcript.
- **OpenAI-compatible prompts:** Sent verbatim whenever non-empty rather than gated by model name.
- **Language hints (`local/model-language.js`):** Part of the Whisper/Qwen3-ASR engine cache key (unsupported Whisper codes are dropped because sherpa-onnx exits on them); Parakeet ignores hints. Qwen3-ASR sets `maxNewTokens: 512` (sherpa's `128` truncates fast `25 s` segments).
- **Catalog trade-offs:** Whisper large-v3 turbo (99 languages, ~`330 ms`/s audio) and Qwen3-ASR (Asian languages, ~`120 ms`/s, no Ukrainian) peak around `2 GB` vs Parakeet (~`37 ms`/s), so they remain opt-in. Ukrainian TTS uses Lada (`piper-uk_UA-lada-x_low`) because larger models corrupt Latin words or produce espeak noise.
- **Threads & platform packaging:** Worker thread count (`engine-threads.js`) follows `min(affinity, cgroupQuota, 8)` with a `2`-thread fallback when Linux cgroup quotas are unreadable; memory figures in this document were measured at 2 threads. `sherpa-onnx-node` stays on `1.x` because `2.0` removed `espeak-ng`/`piper-phonemize` needed for Kokoro/Piper. Platform packages resolve from `sherpa-onnx-node`'s `createRequire` first (for isolated bun/pnpm stores), rewrite `app.asar` to `app.asar.unpacked`, and prepend native shared-library paths to the dynamic-loader env var before loading. Windows extracts `.tar.bz2` via bundled 7-Zip + system `tar`. `RETIRED_LOCAL_MODEL_DIRS` are deleted at startup.
- **Commit ordering:** The worker opens the next segment and acks the committed one before running synchronous decode on the next tick so IPC calls do not time out.
- **Idleness counting:** A live recording sends a chunk every second, silence included, so a pause in speech of any length keeps the stream; requiring speech instead would cut off someone who stopped to think.
- **Worker idle shutdown:** The worker shuts down when idle to release ONNX runtime memory while speech is unused; TTS uses a longer request budget because long text on slow hardware can exceed the ordinary IPC deadline.
- **Pause detection rationale:** A 200 ms quiet run exceeds closures inside words while still detecting short sentence pauses; the absolute quietness floor tolerates small nonzero samples in digitally silent input.
