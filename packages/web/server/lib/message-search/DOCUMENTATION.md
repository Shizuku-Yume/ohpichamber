# Message search

Full-text search is derived Host data over canonical conversations.

## What is indexed

Settled user messages and agent replies on the selected branch of root sessions are indexed. Tool output, system context, subagent conversations, and active assistant text are excluded. Reasoning is opt-in (`messageSearchReasoningEnabled`), stored in a separate row linked to its assistant message, and deleted when disabled. Trailing terminal-context attachments on user messages are stripped before indexing.

## Enablement and lifecycle

Search is enabled unless `messageSearchEnabled` (instance scope, `settings.json`) is explicitly `false` (`isMessageSearchEnabled` in `settings/settings-helpers.js`). The settings response includes the resolved value so clients match the server; the client's local default stays off until Host settings load. When disabled, no index file opens, events are ignored, no backfill runs, routes return `503`, and the UI hides message search.

Backfill starts from the newest sessions and yields between pages to bound event-loop blocking (~90 KB per conversation; reasoning stays opt-in because it multiplies index size).

`persistSettings` calls `setEnabled` on change. Disabling finishes the current session read and closes the file without deleting it; enabling opens the index and reconciles changed or deleted sessions. Start, stop, and delete transitions serialize on one queue, and `status` awaits that queue. Shutdown awaits in-flight reads and lifecycle overlays before closing SQLite.

## Ownership

- `sqlite.ts` — opens built-in Node/Electron or Bun SQLite; without either, state is `unsupported` and search returns `503`.
- `store.ts` — owns `<dataDir>/message-search.sqlite` (and `-wal` / `-shm`), session/message tables, and a trigram FTS5 index. Schema 5 replaces incompatible caches atomically with rollback on failure. Prepared statements are cached per SQL string.
- `indexer.ts` — reads canonical session snapshots and paginated selected-branch history through the Host session service. Directory filters use the registered Host scope's absolute cwd.
- `runtime.ts` — owns enablement, reasoning toggles, subscriptions, queries, size calculation (including `-wal` and `-shm`), and index deletion. Queries project current Host archive metadata into the cache: an absent archive record means active only after a complete metadata read; record errors leave that session's lifecycle unknown without blocking unrelated records; incomplete reads suppress `totals` and populate `errors` / `archiveError`; a failed archive read fails the query.
- `routes.ts` — validates HTTP filters and awaits query results.

## Keeping in step

Canonical run/turn completion and session updates queue debounced session syncs; authoritative session deletion drops the cache row. Reconnect walks the canonical session list without letting individual read errors erase unrelated sessions or failed listings act as empty.

Each sync stages the selected branch's complete history before committing, verifying snapshot and live revision so older reads cannot overwrite newer branches or deletions. Interrupted or malformed reads preserve the previous indexed selection; a confirmed empty selection removes old messages. Reasoning enablement is checked during processing and at commit.

## Queries

Hits carry the message id; pages cut by row id since a reply and its reasoning share a message id. Every query word must occur; words under 3 characters are ignored, and a query containing only short words returns `query-too-short`. Results default to newest first; `before` cursors use creation time and message/session id ties so pages never repeat or skip.

Snippets mark matches with plain-text private-use characters U+E000 / U+E001 (never HTML markup) cut in JS centered on the longest query term and expanded to word boundaries. Where lowercasing changes string length, snippets return unmarked to avoid offset drift.

The grouped endpoint filters lifecycle, directory, and role before grouping, picks the globally newest filtered match per session as representative, counts distinct message ids (so a reply and its reasoning count once), and stops after `limit + 1` distinct sessions before running a second indexed lookup for match counts. Unknown archive state appears only under `lifecycle=all`. `exclude` accepts up to 200 session ids (excluded from the first page's `totals` and directory counts). `totals` inspects at most 20,000 matching rows and returns `null` when that cap is reached.

## HTTP

- `GET /api/ohpichamber/message-search` — query params: `q` (required terms ≥ 3 chars), `session`, repeatable `directory`, `role` (`user | assistant | reasoning`), `lifecycle` (`active | archived | all`), `reasoning=0`, `order` (`desc | asc`), `before` (`<createdAt>:<id>`), `limit` (`1..200`, default `20`). Returns `{ status: 'ok', hits, next, index, errors, archiveError }` (each hit includes `matchCount`) or `{ status: 'query-too-short', hits: [] }`, or `503` when off/unsupported.
- `GET /api/ohpichamber/message-search/sessions` — grouped by session. Params: `q` (required), `directory`, `role`, `reasoning`, `lifecycle`, `before` (`<createdAt>:<sessionId>`), `exclude` (max 200), `limit` (`1..100`, default `20`). Returns `{ status, hits, next, totals, index, errors, archiveError }`.
- `GET /api/ohpichamber/message-search/status` — returns `{ state: 'unsupported' | 'off' | 'on' | 'failed', sizeBytes, index }`.
- `DELETE /api/ohpichamber/message-search/index` — deletes `<dataDir>/message-search.sqlite*` and returns the resulting status (restarting immediately when search is enabled).

Repeated query keys arrive as arrays and are normalized across all parameters.

Error responses use the shared Host problem shape (`problem()` in `../shared/http-problem.ts`): `application/problem+json` with generic `code` (`INVALID_REQUEST` for malformed grouped-search input, `OPERATION_FAILED` for 5xx) and the human message in `detail`.
