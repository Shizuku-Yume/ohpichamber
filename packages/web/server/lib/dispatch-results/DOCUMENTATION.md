# Dispatch Results

## Purpose

Delivers the final result of a session dispatched with `returnResult` back into its calling (`parentSessionId`) session when the dispatched turn ends. `session.create`, `session.send`, and `session.fork` return immediately while this module tracks completion in the background. The CLI keeps `--wait` because a terminal has no calling session.

## Files

- `runtime.ts`: `createDispatchResultsRuntime`, pending entry store, delivery loop, `readDispatchOutcome`, `buildDispatchResultMessage`, `createMessageId`, and `escapeAttribute`. `../workflows` reuses `readDispatchOutcome`, `createMessageId`, and `escapeAttribute`; `../auto-review` reuses `readDispatchOutcome(..., { withText: true })`.
- `runtime.test.js`: unit tests for delivery, active subagents, archived/deleted parents, deleted dispatched sessions, grouping, retries, restart recovery, and corrupt-file recovery.

Wired in `server/index.js` after the message queue, passed to `ohpichamber-control` as `dispatchResults`, and stopped in `host/shutdown-runtime.js`.

## Entry and persistence

`<data-dir>/dispatch-results.json` (`0o600`, atomic temp-write + rename, serialized write chain): `{ version: 1, entries: [{ id, parentSessionId, sessionId, dispatchedAt, afterIdleId?, messageId? }] }`.

- `register` persists before resolving; failed writes drop the entry and propagate so the caller knows no result will arrive. The fire-and-forget write that clears a deleted parent's entries inside `processCanonicalEvent` has no awaiting caller, so its failure is caught and logged rather than left as an unhandled rejection; because that clearing never reached the disk, the entries survive for a restart and are never reported durable.
- Missing files load empty; non-JSON or missing `entries` arrays move aside to `dispatch-results.json.corrupt-<timestamp>`; failed reads hold writes off until a load succeeds; malformed individual entries are dropped alone.
- Capped at `200` entries (oldest by `dispatchedAt` evicted with a warning). Timers, retry counts, and in-flight flags are memory-only; `start()` re-arms pending entries on startup.

## Turn completion

`processCanonicalEvent` listens to `session.deleted`, `session.status` (`idle`/`unavailable` arm `QUIET_MS = 500 ms`; active states clear the timer), `run.completed`, `run.failed`, and `run.cancelled`. Each tick checks `resolveSessionScope` and `sessionService`:

1. `sessionService.open(sessionId)` missing or `404` → `deleted` (delivered as cancelled).
2. `runtimeStatus` in `running` / `awaiting_approval` / `awaiting_input` → waits for next idle event.
3. Active subagent in `sessionService.list(scope.workspaceId)` (same `rootSessionId`, active `runtimeStatus`) → rechecks after `SUBAGENT_RECHECK_MS` (`5 s`); inventory errors retry with backoff.
4. `sessionService.history(sessionId, 'limit=50')` → `readDispatchOutcome` matches canonical terminal `turns` (`completed`, `failed`, `cancelled`) with `finishedAt >= dispatchedAt` after optional `afterIdleId`, taking the newest assistant text reply (also handles legacy `{ type: 'idle' }` record arrays). Missing terminal turn triggers up to `SETTLE_RECHECKS` (`3`) rechecks `2 s` apart before waiting on events. Read/delivery errors retry with exponential backoff (`2 s` to `60 s`).

## Delivery and grouping

- `buildDispatchResultMessage` wraps the body in `<ohpichamber-session sessionID="…" state="…" title="…">…</ohpichamber-session>`, cutting text at `50,000` chars with a `session.messages` pointer, and surfacing error/stopped states even when no assistant text exists.
- Ready entries in a tick for the same `parentSessionId` that do not yet have a `messageId` share one minted `msg_<uuid>` ID (`createMessageId()`) and deliver once, preventing duplicate receipts when multiple prompts steer into one active run. Entries that already persisted a `messageId` from an earlier attempt stay isolated so retries keep the same idempotency key.
- `messageId` is persisted before calling `sessionService.send(parentSessionId, { input: { text: '', attachments: [], context: [{ kind: 'synthetic', text }] }, options: { providerId, modelId, ... } }, entry.messageId)` (resolved from the parent's latest assistant message in `history(..., 'limit=20')`; `503` if unavailable).
- Archived parents (`isSessionArchived(parentSessionId) === true`) and `404` responses drop the entry without waking the parent; `session.deleted` for `parentSessionId` clears its entries immediately.
- **Message metadata:** `metadata: { source: 'ohpichamber-session', sessionID, state, title? }` with `state` one of `completed`, `error`, `cancelled`; the UI renders it as a compact "Session finished: <title>" row.

- **Grouping rationale:** An entry whose `messageId` persisted earlier is never grouped with newer entries, because that ID may already have landed with a run whose response was lost — grouping a newer run under it would produce a `409` and drop the newer result.
