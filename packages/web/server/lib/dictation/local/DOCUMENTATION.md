# Local speech engines

## Ownership

Owns local speech model catalogs, installation/extraction, native addon loading (`sherpa-onnx-node`), speech engines, and forked-worker IPC. Provider selection and readiness belong to `../DOCUMENTATION.md`.

## Invariants

- Relative imports keep `.js` specifiers; `worker-process.js` stays a JS bootstrap that installs source resolution before importing `worker-runtime.ts` (listed in `scripts/node-source-entries.test.mjs`).
- Model-id guards accept only own catalog keys; catalog lookup, language fallback, and default-speaker checks enforce runtime guards including `Number.isInteger`.
- Linux cgroup CPU quota reads distinguish missing files from unreadable hierarchies; the tightest ancestor quota wins, falling back to `2` threads when unreadable.
- Native addon resolution checks `sherpa-onnx-node`'s own `createRequire` first (isolated installs), then this module, rewrites `app.asar` to `app.asar.unpacked`, and prepends the native library directory to the platform loader path (reusing Windows' existing case-matched `PATH` key).
- Model extraction verifies staged files before promotion, removes failed staging and cached archives, and on Windows uses bundled 7-Zip + system `tar` outside `app.asar`.

## Decisions

- **Unchecked native addon constructors (`sherpa-loader.ts`):** `sherpa-onnx-node` ships JS/JSDoc without `.d.ts` declarations, and the raw addon (`createOfflineRecognizer`/`createOfflineTts`) differs from the wrapper (`OfflineRecognizer`/`OfflineTts`). Both engines verify constructor functions before instantiating; `ttsConfigOf` and recognizer config builders validate required file roles (`model`, `tokens`, `voices`, optional `espeakData`, lexicons) explicitly before `path.join`.
- **Segment gain & commit order (`sherpa-recognizer.ts`):** Decodes whole segments, boosting quiet peaks up to `50x` toward `0.6`. `takePendingSegment` returns and acks the segment before synchronous decode so quadratic decode time does not blow IPC timeouts (`sherpa-recognizer.test.js`).
- **TTS buffer copy (`sherpa-tts.ts`):** Requests `enableExternalBuffer: false` and copies `Float32Array`/plain outputs before PCM16LE encoding to satisfy Electron's V8 memory cage; falls back to `24 kHz` if no positive sample rate is returned.
- **Bidirectional IPC validation (`worker-protocol.ts`):** Both ends parse worker messages with Zod schemas. Invalid requests return `Malformed dictation worker request: <type>` (append payloads validate before session lookup); invalid client responses reject pending timeout-less calls (`append`, `commit`, `clear`, `close`) or emit session errors rather than hanging the worker (`worker-ipc.test.js`).
- **Local Node fetch declaration (`node-fetch.d.ts`):** Scoped ambient binding in the downloader avoids DOM `ReadableStream` BYOB mismatches with `Readable.fromWeb` without altering global `fetch` types.
- **Language hints (`model-language.ts`):** Unknown Whisper codes are dropped (sherpa-onnx aborts the process on invalid codes); Cantonese is enabled only for large-v3 turbo; Qwen3-ASR uses language names; multi-language Kokoro defaults English to speaker `0` and Chinese to `3`.
