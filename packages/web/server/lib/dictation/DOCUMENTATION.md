# Dictation module

Server-authoritative speech-to-text for the chat composer, plus local
text-to-speech. The client streams 16 kHz mono PCM16 chunks (base64) over a
WebSocket while the user speaks; the server buffers them and transcribes each
segment exactly once, when the segment is committed.

Transcription is deliberately not incremental. Parakeet is an offline model
trained on whole utterances, so re-decoding the growing buffer to animate a
live transcript costs O(n^2) work for a result the final decode replaces. The
composer shows no text while recording and inserts the full transcript on
stop.

Local TTS (Kokoro and Piper/VITS via sherpa-onnx OfflineTts) runs in the same
worker process and is exposed as `POST /api/dictation/tts/speak` (JSON
`{text, speakerId?, speed?, model?, language?, languageSample?}` → WAV bytes; 503 with
`reasonCode` while the model is downloading). TTS models live in the same
catalog/downloader as STT models (`local/model-catalog.js`
`LOCAL_TTS_MODEL_CATALOG`) and are managed by the same status/download/delete
routes.

Each TTS catalog entry declares the `languages` it speaks. With
`language: 'auto'` the service detects the language of `languageSample` — the
whole message the chunk belongs to, sent by the client with every chunk — or
of `text` when no sample is given
(`../tts/language-detect.js`, script plus function-word scoring, no
dependencies) and keeps the caller's model when it speaks that language;
otherwise it switches to the catalog model for the language, downloading it on
first use like any other model, and starts from that model's default speaker
(`defaultSpeakerByLanguage`) instead of the caller's speaker id. A language no
catalog model covers keeps the caller's model, so text is always spoken. The
response carries `X-Speech-Model` and `X-Speech-Language`.

## Ownership

Correction start options carry `workspaceId` through the stream manager to the
native small-model generator. The existing Host workspace resolver authorizes
that identity before model discovery. Missing/invalid scope or correction failure
keeps the original transcript; no directory-derived identity or global model
fallback is synthesized. Recognition remains independent of Agent availability.

- `runtime.js` — registers `GET /api/dictation/status`,
  `POST /api/dictation/models/:modelId/download`, and the
  `/api/dictation/ws` WebSocket endpoint (auth-gated the same way as the
  terminal WS: UI session token or `oc_url_token`, plus origin check).
  Created from the startup pipeline (`startup-pipeline-runtime.js`) before
  the generic OpenCode proxy so routes are not shadowed.
- `stream-manager.ts` — `DictationStreamManager`, one per runtime.
  Chunk reordering by `seq` + ack, resampling to the provider rate, segment
  splitting, silence suppression by PCM peak, partial-transcript
  concatenation, adaptive finalization timeout.
- `service.ts` — provider resolution and readiness. Providers:
  - `local` (default): a sherpa-onnx model from `local/model-catalog.js`
    (Parakeet TDT, Whisper, Qwen3-ASR) in a forked worker process. A saved
    model id the catalog no longer has counts as no pick (see Decisions).
    Models auto-download in the background on first use; while missing, the
    stream fails with `reasonCode: 'model_download_in_progress'` and the
    status route reports per-model install/download state.
  - `openai-compatible`: buffered per-segment transcription against any
    OpenAI-compatible `/v1/audio/transcriptions` endpoint
    (`openai-compatible-session.js`, reuses `../tts/stt.js`). `connect()`
    runs the same URL check as every transcription
    (`normalizeCustomOpenAIBaseURL`) and the same endpoint path check
    (`normalizeEndpointPath`), so a refused host or a malformed path — any
    remote host in enterprise mode — fails before the user dictates. A
    configured `endpointPath` replaces the fixed resource path on each
    committed segment.
- `local/` — worker process + client (IPC, idle shutdown TTL), sherpa
  recognizer engine and segment session (one decode per committed segment),
  model catalog and downloader. The native `sherpa-onnx-node` addon is only
  ever loaded inside the worker process.
- `audio.js` — PCM16 helpers: format parsing, peak, WAV wrapping, streaming
  linear resampler.

## WebSocket protocol (JSON text frames)

Client → server: `start {dictationId, format, options}`,
`chunk {dictationId, seq, audio}`, `finish {dictationId, finalSeq}`,
`cancel {dictationId}`, `ping`.

Server → client: `ready`, `ack {ackSeq}`, `partial {text}`,
`finish_accepted {timeoutMs}`, `final {text}`,
`error {error, retryable, reasonCode?}`, `pong`.

`options` in `start` carries the client-selected provider config:
`{ provider: 'local' | 'openai-compatible', language?, localModel?,
openaiCompatible?: { baseUrl, model, apiKey, endpointPath, prompt }, correct? }`. With
`correct: true` the final text goes through the correction pass first, and
`finish_accepted.timeoutMs` includes its budget (`CORRECTION_TIMEOUT_MS`).
An empty or
absent `endpointPath` keeps the OpenAI `/v1/audio/transcriptions` path. A
non-empty `prompt` goes out as the multipart `prompt` field on every committed
segment; an empty or absent one sends no field. The local provider takes no
prompt.

### Resume after a dropped connection

A dictation outlives its socket. The runtime keeps one manager for all
connections, and a stream whose socket closed stays alive for
`DICTATION_RESUME_GRACE_MS` (30 s). The client reconnects within that window and
sends `start` again with the dictation id it already had and the same options;
the server answers with `ack {ackSeq}` carrying its last acked seq and creates
no new session. A `start` repeated while the first one is still creating its
session (a local model can take seconds to load) waits for that session's ack
instead of opening a second one; a cancel, a start with other options, the end
of the grace period or shutdown closes a session that finishes loading after
it. The client continues at `ackSeq + 1`, so only the audio sent
during the interruption is uploaded and nothing already decoded is decoded
again. A repeated `start` with changed options, a different `format`, or an id
the server no longer holds starts a fresh stream and acks `-1`, which makes the
client replay from the first segment.

A stream that already sealed its `finish` is resumed too: it is not done until
`final` went out, and resuming it keeps the finished audio instead of starting
an empty stream. Sealing and the final timeout are idempotent, so the repeated
`finish` the client sends after the reconnect only renews the wait.

A dictation that was already finished while the socket was gone is answered
from a small cache: the runtime keeps the last `final` texts for
`DICTATION_FINAL_CACHE_TTL_MS` (30 s, dropped on access and by an unref'd
timer). A `start` naming such an id gets `final` with the same text and no new
stream, so the text is not lost to a reconnect that came too late.

### Stream ownership across sockets

A stream belongs to the socket that started it. A `start`, `chunk`, `finish`
or `cancel` naming a live stream from a different socket is ignored while its
owning socket is still open: an id is a bearer secret only inside one
connection, not a capability any connected client can exercise. Because ids
are `crypto.randomUUID()`-based (`dic_<uuid>`) on the client, they carry 122
bits of entropy and no timestamp, so they are not enumerable in the first
place. Once the owning socket is gone — closed, or no longer open at the
transport level — the stream is adoptable again, which is exactly the
legitimate reconnect path above: the same client re-`start`s the id within
the grace window and the new socket becomes its owner. A repeated `start`
that merely resumes never re-points output routing at a stranger, because the
ownership check runs before the attach.

### Release of an abandoned stream

A stream that receives no `start`, `chunk` or `finish` for 5 minutes
(`DEFAULT_IDLE_RELEASE_MS`) is closed even while its socket lives, with a
retryable `error` whose `reasonCode` is `stream_released`. A `chunk` naming a
stream the server does not hold gets the same reason. The client opens a
stream under a new id when the microphone delivers or the user confirms, and
replays all of its buffered audio into it. The new id keeps late replies about
the released stream from touching its replacement. After `finish` the finalization timeout bounds the stream instead.

## Segmentation

A dictation is one segment unless it runs long. Past `segmentMinSeconds`
(60 s) the manager commits on the first silent chunk, so cuts land at a pause
rather than mid-word; `segmentMaxSeconds` (90 s) is a hard cap for speech with
no pause in it. Client chunks are ~1 s, so "silent chunk" is roughly a second
of silence.

The bounds exist because Parakeet is a full-attention conformer: decode cost
and peak memory grow quadratically with segment length. Measured on Parakeet
v3 int8 with 2 threads: 60 s took 2.1 s and +90 MB, 180 s took 9.3 s and
+490 MB, 300 s took 21.3 s and +1.5 GB. Committed segments decode while the
user is still speaking, so only the tail is left to transcribe on stop.

## Invariants

- The fork target `local/worker-process.js` stays a JavaScript bootstrap and
  registers the source resolver before loading `worker-runtime.js`. Forked
  processes have their own resolver state even when the parent loaded the hook.

- Never load `sherpa-onnx-node` in the main server process.
- Transcription happens on commit only; sessions never emit non-final
  transcripts. The `partial` messages a client receives are the concatenation
  of already-committed segments, and exist so a dictation that fails partway
  can be salvaged instead of losing minutes of speech.
- The stream manager acks only the highest contiguous seq; the client is
  expected to retain unacked segments for retry/replay.
- Silence-only segments (peak < 300) are cleared, never committed, so
  Whisper-style providers do not hallucinate on silence.
- Model files live under `~/.config/ohpichamber/speech-models`.
- Model installation verifies required files in a staging directory before promotion. Extraction failures remove the staging directory and cached archive.
- An open stream keeps its worker session, and any open session keeps the
  worker and about 1 GB of model alive. Closing a session never starts a
  worker, and a session whose worker is gone fails before a new worker starts,
  so neither holds the next worker past its idle TTL.

## Decisions

### Why Parakeet TDT v3 is the default model and not v2

v2 knows English only and turns any other language into garbage, while v3
decodes 25 European languages at the same speed. The default applies only
while the user has not picked a model (the client sends an empty
`localModel`). Someone who already has v2 installed keeps v2: v2 was the
default before, so an installed copy means they dictate with it, and switching
would cost them a download and English accuracy.

A failed background Ultra upgrade waits for the next server start, so each
dictation does not restart the same failing download.

### Why misheard words are fixed by the Small Model, after the speech model

A speech model writes what a word sounded like; with unclear pronunciation it
picks a real word that makes no sense ("таку з дибав" for "такий і здибав").
A language model reading the whole sentence knows which word was meant, and
no speech model, local or hosted, sees the sentence that way.
`transcript-correction.js` sends the finished text to the Small Model once,
off by default because the text then leaves the machine. Its answer replaces
the text only when it is about as long as the input (0.6 to 1.5 times):
anything else is a model that answered or summarized instead of fixing. Any
failure, a missing Small Model or the 10 s cap returns the text as heard, so
the pass never costs the user the dictation. The prompt names colloquial
forms ("шо", "gonna") as speech to keep, because small models otherwise
"correct" them into the literary form.

### Why the transcription prompt is sent to any model and not gated by model name

The server model is free text, and the same name can mean different engines on
different servers, so OpenChamber cannot tell which models accept a prompt.
The prompt goes out whenever the user filled it; a model without prompt
support ignores it or the server rejects the request, and that error reaches
the user like any other transcription error. A model catalog or an automatic
retry without the prompt would guess and hide what the server answered.

### Why the language hint is part of the engine key

The client sends the user's dictation language with every session. Whisper
and Qwen3-ASR take it as a hint (`local/model-language.js`), which stops
Whisper from taking a short Ukrainian phrase for Russian; Parakeet ignores it.
Whisper reads the language from the recognizer config, not per stream, so the
worker keeps one engine per model and language and frees the copy for the
previous language unless a running dictation still uses it. A code Whisper
does not know is dropped, because sherpa-onnx exits the process on it.

### Why the catalog offers Whisper turbo and Qwen3-ASR next to Parakeet

They cover languages Parakeet does not: Whisper large-v3 turbo detects 99
languages, Qwen3-ASR covers Chinese, Japanese, Korean, Arabic, Hindi and other
Asian languages. Both are slower than Parakeet (measured on an M-series Mac with
2 threads: Parakeet decodes 1 s of audio in ~37 ms, Qwen3-ASR in ~120 ms,
Whisper turbo in ~330 ms) and peak around 2 GB of memory, so they are options
and never the default. Without a language hint Whisper detects the language
per segment and can take a short Ukrainian phrase for Russian. Qwen3-ASR has
no Ukrainian.

### Why Qwen3-ASR runs with `maxNewTokens: 512`

sherpa's default of 128 generated tokens can cut off a 25 s segment of fast
speech. With 512, 25 s segments of English and Ukrainian speech decoded in
full.

### Why engine threads follow the CPU quota and not only the core count

The worker is its own process and exits after its idle TTL, so a decode can use
the host's cores without slowing the server's event loop: on a 32-core host a
7.4 s Parakeet clip decoded in 409 ms at 2 threads and ~200 ms at 8. The count
is the CPUs the process may run on, capped at 8 (`engine-threads.js`).
`availableParallelism()` alone reports the affinity mask, not a Linux cgroup
CPU quota, so a container limited to 2 CPUs on a many-core host would run 8
threads and be throttled; the quota bounds the count too. When a Linux host's
quota cannot be read, the worker keeps the old 2 threads. The memory figures in
this document were measured at 2 threads.

### Why retired models are deleted on startup

A model removed from the catalog (`RETIRED_LOCAL_MODEL_DIRS`) no longer shows
in Settings, so its files could not be deleted from there and would stay on
disk forever.

### Why `sherpa-onnx-node` stays on 1.x

The sherpa-onnx 2.0 release removed espeak-ng and piper-phonemize (k2-fsa/sherpa-onnx#4055),
which the Kokoro and Piper voices of local read-aloud use to turn text into
phonemes (`files.espeakData`). An upgrade has to bring those voices back first.

### Why the platform package is resolved from `sherpa-onnx-node`'s own tree

The platform package is an optional dependency of `sherpa-onnx-node`, so an
isolated install (bun's default layout, pnpm) keeps it inside that package's
`node_modules`, where resolving from `local/` fails. The fallback that loads
`sherpa-onnx.node` directly runs only after `require('sherpa-onnx-node')`
throws, so a resolver that gives up there leaves the fallback unable to find
the addon. Resolving from the wrapper's own `createRequire` first, then from
this module, keeps the hoisted npm layout working and makes the fallback
reachable in the isolated one. The Electron `app.asar` to `app.asar.unpacked`
rewrite applies to whichever directory comes back.

### Why native Windows decompression and not a JavaScript extractor

Windows' bundled tar can delegate bzip2 to an external program that the OS does not ship. On Windows, bundled 7-Zip decodes to a temporary tar file inside staging, then system tar extracts it. This keeps decompression out of the server's main thread and avoids the MSYS bzip2-to-tar pipe. macOS and Linux keep direct system-tar extraction. The temporary tar needs additional disk space and disappears with staging.

### Why commits are acknowledged before decoding and not after it

The worker opens the next segment and acknowledges the committed one before
scheduling synchronous inference on the next event-loop turn. Waiting for decode
would consume the parent's IPC request deadline and hold later audio packets;
audio and commit requests have no per-request timeout, their results arrive as
session events, and worker exit rejects pending requests.

### Why pauses require 200 ms and not a single quiet frame

A 200 ms quiet run exceeds closures inside words while still detecting short
sentence pauses. An absolute quietness minimum tolerates small nonzero samples
in digitally silent input.

### Why Ukrainian speech uses Lada and not a larger model

Lada handles mixed Cyrillic and Latin text, including file and product names.
The larger `ukrainian_tts-medium` character model produces noise through Piper's
espeak phonemization, and `vits-coqui-uk-mai` drops Latin words.

### Why native library paths are set explicitly and not left to system lookup

The native addon depends on shared libraries in its platform package, so the
loader prepends that directory to the platform's dynamic-loader search path
before requiring the addon. Finding the addon alone does not make its shared
libraries discoverable.

### Why idleness is counted in chunks and not in speech

A live recording sends a chunk every second, silence included, so a pause in
speech of any length keeps the stream. No chunks for 5 minutes means the
client lost the stream or the system suspended its microphone. The first has
nobody to notify; the second loses nothing, because the client keeps every
segment until the final text. Requiring speech instead would cut off someone
who stopped to think.

### Why the worker shuts down while idle and not only on server exit

Idle shutdown releases the ONNX runtime's memory while speech is unused. TTS
uses a longer request budget because long text on slow hardware can exceed the
ordinary IPC deadline.
