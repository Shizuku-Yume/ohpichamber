# TTS Module Documentation

## Purpose
This module provides server-side Text-to-Speech (OpenAI-compatible APIs and macOS `say`) and Speech-to-Text proxying. Text summarization lives in `../text/summarization.ts` as a no-model fallback stub.

## Entrypoints and structure
- `packages/web/server/lib/tts/routes.ts`: Express routes for `/api/voice/*`, `/api/tts/*`, `/api/stt/*`, and `/api/text/summarize`.
- `packages/web/server/lib/tts/service.ts`: `TTSService` for OpenAI-compatible audio generation using selected provider credentials (`../quota/providers/selected-credential.ts`) or keyless custom servers (`!options.providerId`).
- `packages/web/server/lib/tts/voices.ts`: custom server voice listing (`listCustomServerVoices`, `parseVoiceList`) used by `POST /api/tts/voices`.
- `packages/web/server/lib/tts/capability-runtime.ts`: probes local macOS `say -v "?"` support (`detectSayTtsCapability`).
- `packages/web/server/lib/tts/stt.ts`: `transcribeAudio` proxy for OpenAI-compatible transcription endpoints.
- `packages/web/server/lib/tts/openai-sdk.ts`: lazy loader for the `openai` SDK (`loadOpenAI`).
- `packages/web/server/lib/tts/voice-keys.ts`: stores only the custom transcription key (`stt`) in `{dataDir}/voice-keys.json` (mode `0o600`). `GET /api/voice/keys` and `PUT /api/voice/keys` return `{ stt: boolean }`, never the key itself; `PUT` accepts a non-empty string (`max 1024`), `null`, or `''` and rejects unknown fields. Speech uses selected provider credentials instead of this store.
- `packages/web/server/lib/tts/base-url.ts`: base URL validation and normalization (`normalizeCustomOpenAIBaseURL`, `normalizeSelectedOpenAIBaseURL`).
- `packages/web/server/lib/tts/endpoint-path.ts`: custom resource path validation (`normalizeEndpointPath`: rejects absolute or protocol-relative URLs, query/fragment, backslash, whitespace, control characters, dot segments, bare `/`, and values over 1024 characters) and fetch wrapper (`createEndpointPathFetch`) that rewrites only string/`URL` requests whose pathname ends with the default segment (`/audio/speech` or `/audio/transcriptions`), preserving origin, base URL prefix, query, and options. The dictation module's OpenAI-compatible session passes it through; `/api/tts/speak` and `/api/stt/transcribe` parse an endpoint path but do not forward it.
- `packages/web/server/lib/tts/language-detect.ts`: dependency-free language detection (`detectTextLanguage`, `pickVoiceForLanguage`, `languageOfLocale`) used by macOS `say` (`language: 'auto'`) and dictation local TTS.

## Constants and defaults
- `/api/tts/status` reports the OpenAI voice list: `['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar']`.
- `TTSService.generateSpeechStream` / `generateSpeechBuffer` defaults: `voice = 'coral'`, `model = 'gpt-4o-mini-tts'`, `speed = 1.0`. Upstream `/audio/speech` requests always send `response_format: 'mp3'`; custom `baseURL` requests omit `instructions`.
- `POST /api/tts/speak` route defaults: `voice = 'nova'`, `model = 'gpt-4o-mini-tts'`, `speed = 0.9`.
- `TTSService.generateSpeechStream(options)` returns `{ buffer: Buffer, contentType: string }` (`contentType` defaults to `'audio/mpeg'` when omitted upstream). `TTSService.generateSpeechBuffer(options)` returns `Buffer`.
- `TTSService.isAvailable(options)` returns whether `_getClient(options)` can resolve a valid base URL and selected API-key credential (or keyless custom server).

The server-side TTS approach bypasses mobile Safari's audio context restrictions by generating audio on the server and streaming to clients.

## Invariants

- `normalizeCustomOpenAIBaseURL` refuses non-local hosts unless `OHPICHAMBER_ALLOW_REMOTE_OPENAI_COMPAT_URLS` is enabled or the desktop runtime allows them, because the audio carries conversation content.
- `/api/tts/speak` and `/api/tts/say/speak` answer 415 to any body that is not JSON, before reading it. The STT route needs no such check: its server URL comes in the `X-Base-URL` header and its body must be `audio/*`, and a page on another site can send neither without a CORS preflight, which the server grants only to its own clients.
- `/api/tts/say/speak` runs `say` with `execFile`, never a shell, and puts `--` before the text. Voice and rate reach `say` as plain arguments, and a text starting with `-` is spoken rather than read as an option such as `-o <file>`.
- Speech and transcription requests to a custom server never follow a redirect (`fetchOptions: { redirect: 'manual' }` in `service.ts` and `stt.ts`), and the SDK fails a 3xx like any other error status. `base-url.ts` approved only the configured host, and a 307 or 308 would resend the text or audio, with the stored key on a same-origin hop, to a URL nobody checked. Dictation's custom STT server goes through `transcribeAudio`, so it holds there too.
- A custom endpoint path is judged on its decoded segments. The URL parser collapses `%2e%2e` into a parent segment when a pathname is assigned, so an encoded dot segment is rejected before it can walk out of the configured base path.
- The endpoint-path fetch rewrites a string or `URL` input whose pathname ends in the default resource path, and leaves a `Request` untouched: a `Request` carries its own body, which a URL rewrite would drop.
- Every `STOPWORDS` list in `language-detect.ts` has the same length, so scores are comparable across languages.
- For Cyrillic text the letter markers decide Ukrainian or Russian; function words only settle text that shows neither marker set, and a tie with no Russian-only letter goes to Ukrainian.
- `X-Speech-Voice` is percent-encoded: HTTP header values must be printable latin1, Node rejects non-latin1 header content, and macOS voice names can be localized (`Milena (Русский (Россия))`).
- The startup `say` capability probe is a promise shared with `/api/tts/say/status`; an early status request awaits that result rather than starting another probe.
- `/api/tts/speak` ignores any extra summarization fields; text summarization is a no-model fallback in `../text/summarization.ts`.
- `PUT /api/voice/keys`: a string sets a key, `null` or `''` removes it, and an absent kind stays as it is.
- STT derives the upload filename extension from the MIME type so a Whisper server can infer the codec when the stream header does not say.
- A custom OpenAI-compatible speech server may be used without any credential: when the request names no `providerId` — the user picked **None** or no configured provider's endpoint is the custom server — the selection resolves keyless (`baseURL: null`), the endpoint-equality check does not apply because there is no key to protect, and the upstream request carries only the placeholder `Bearer not-required` the OpenAI SDK requires, never a real credential. The browser never falls back to the chat model's provider for a custom server: that provider's endpoint is not the custom server, so its key would be rejected by the equality check anyway. With a provider selected the invariant is unchanged: the key only ever flows to the endpoint equal to the selected provider's catalog endpoint.
- `/api/tts/voices` answers a cross-origin redirect — including one whose path ends in `/audio/voices` through dot-segment trickery — as an empty list, never as `redirected`. The `redirected` answer is the UI's cue to re-point the server URL at the redirect target, so it requires the target's origin to be the request origin and its path to be exactly the requested voice-list path; anything else is indistinguishable from a hostile server walking the user, and with them the credential, onto an attacker host.
- `/api/tts/voices` answers 422 with `details.reason: 'credential_unavailable'` when the selected provider's credential cannot be resolved (the provider is not configured, is OAuth-only, or does not speak a compatible protocol), distinct from a 503 `upstream_error`, because the user can fix the first by picking another credential. All module error responses are `application/problem+json` in the shared Host problem shape (`problem()` in `../shared/http-problem.ts`): fixed human `detail` sentence, generic `code` (`INVALID_REQUEST`, `UNSUPPORTED_MEDIA_TYPE`, `UNPROCESSABLE_CONTENT`, `SERVICE_UNAVAILABLE`, `OPERATION_FAILED`), and machine context under `details`. The voice-list failure kinds (`invalid_base_url`, `rejected_key`, `unreachable`, `redirected`, `list_too_large`, `credential_unavailable`, `upstream_error`) live in `details.reason`; an untrusted upstream voice list answers 502 with `details.reason` carrying the kind and the fixed detail `The voice list could not be read from the custom server`, so upstream content — including a voice id echoing the credential — never enters the response. `/api/voice/token` failures carry `details.allowed: false`, mirroring the legacy `allowed` flag clients read. `/api/tts/say/speak` and `/api/stt/transcribe` 500s follow the same rule: the `detail` is the fixed sentence (`'Say command failed'`, `'Transcription failed'`), never the caught error text, because upstream and shell error messages can echo credentials or private paths; the raw error is logged once server-side through `redactGitText` (`../git/redaction.ts`).
- `/api/tts/speak` and `/api/tts/voices` parse their JSON bodies at 16 kb, registered in `../server-frame/core-routes.ts` ahead of the shared 50 mb middleware — the same pattern as the neighboring `/api/voice/keys` routes. Both payloads are bounded (the voices request is a URL and selection fields; the speech text is short prose), and the routes resolve credentials, so they do not inherit the large allowance the media-adjacent `/api/tts` prefix otherwise carries.

## Decisions

### Why request fields that are the wrong type count as absent

`routes.ts` parses each request body and the transcription headers with a Zod
schema at the route. A field of the wrong type is treated as missing and takes
the route's default, the way the say route already treated a voice that was
not text. Before, the speech route forwarded any JSON `voice`, `model`, `speed`
and `instructions` to the upstream request, and the summary route passed
`threshold` and `maxLength` on to coercions that disagreed with each other (a
string threshold compared as a number, a string limit was ignored in
notification mode and used by `Math.min` in note mode). Refusing such requests
with 400 was weighed and rejected: no client in this repository sends them,
and the lenient default keeps every request that worked before working.
`URL` and endpoint-path values stay unknown here, because their normalizers
own those checks.

### Why the say route runs `say` without a shell

`/api/tts/say/speak` runs `say` with `execFile` and an argument list. It used
to build one shell command from the request's voice and rate inside double
quotes and a bare word, so a voice holding a quote or a rate holding `;` ran
another command; the text's quote escaping also left literal backslashes in
what was spoken. A test on macOS sends both and checks that no command ran.

### Why boundary validation stays at use time

Custom URLs and endpoint paths accept unknown HTTP/configuration values and validate at use time against the current runtime environment. Endpoint control-character detection checks code units 0 through 31 and 127 on both raw and decoded segments.

`voice-keys.ts` returns `{}` for missing, unreadable, or malformed files, drops malformed individual fields, and enforces a strict patch schema on writes via tmp-file + rename (`0o600`).

### Why the OpenAI SDK loads on first call
The SDK is about 200 modules and only speech and transcription use it. Loading it lazily keeps server startup light.

### Why the endpoint path rewrites only the last segment
A compatible server can copy OpenAI's request body, auth, and response while naming the resource differently. Replacing only `/audio/speech` or `/audio/transcriptions` leaves origin, base URL prefix, query, and request options intact. `Request` inputs are left untouched so their body is never dropped.

### Why speech takes only JSON
`/api/tts/speak` and `/api/tts/say/speak` enforce `req.is('application/json')` (415 otherwise) so cross-site form posts (`express.urlencoded` in `../server-frame/core-routes.ts`) cannot trigger speech synthesis or macOS `say` without a CORS preflight.

### Why language detection is local and dependency free
Writing system decides most cases outright, and Latin-script languages use equal-length stopword lists and characteristic letters, falling back to English when unknown. Kana settles Japanese even when Han characters dominate; text with no kana and at least 30% Han is Chinese.

### Why macOS `say` output is m4a and `language: 'auto'` preserves fallback voices
`/api/tts/say/speak` passes `--data-format=aac` to write `.m4a` audio that browsers decode, and switches the voice only when an installed voice matches the detected language.
