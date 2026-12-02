# Text Module

## Purpose

Shared text sanitization and local fallback summarization helpers (`tts`, `notification`, `note`). `summarization.ts` has no imports, environment reads, file reads, or external model calls.

## Exports (`summarization.ts`)

Consumers import via `.js` specifiers.

- `summarizeText({ text, threshold = 200, maxLength = 500, zenModel, mode = 'tts' })`: Returns `{ summary, summarized: false, reason, originalLength?, summaryLength? }`. `zenModel` is ignored. `originalLength` and `summaryLength` are omitted when `text` is missing or `text.length <= threshold` (`reason`: `'No text provided'` or `'Text under threshold'`); above threshold, `reason` is `'Model summarization provider unavailable'`.
- `sanitizeForTTS(text)`: Strips markdown, URLs, file paths, and non-speakable punctuation. Returns `''` for non-string input.
- `sanitizeForNote(text)`: Strips markdown, URLs, and quotes for short project-memory notes. Returns `''` for non-string input.
- `sanitizeForNotification` and mode distillation (`note`, `notification`) are private helpers invoked by `summarizeText`. Unknown `mode` values fall back to TTS sanitization.

## Invariants

- Keep this module neutral; do not couple it to TTS-specific naming or routing.
- `notification` distillation floors non-finite `maxLength` to `100` and clamps finite values to at least `20`.
- `note` distillation caps fallback length at `min(maxLength, max(32, floor(normalized.length * 0.65)))`.
- `POST /api/text/summarize` (`../tts/routes.ts`) parses requests through `summarizeBodySchema` in both its normal and error-fallback handlers.
