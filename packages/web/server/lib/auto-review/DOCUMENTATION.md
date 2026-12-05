# Auto-review

## Ownership

Runs the automatic review loop between a reviewed session and its review session in the web server so closed tabs or dropped connections do not interrupt it.

The UI (`packages/ui/src/lib/reviewFlow.ts`) creates or reuses the review session (title, metadata link, model, agent, permission mode), renders magic-prompt templates leaving `{{handoff}}`, `{{review_feedback}}`, and `{{implementation_response}}` intact, and starts the run via `POST /api/auto-review/runs`. Manual reviews and one-off send buttons stay in the UI.

Wired in `server/index.js` before the message queue, registered in `server-frame/feature-routes-runtime.js`, and stopped by `server-frame/shutdown-runtime.js`.

## Run

Keyed by `originalSessionID` (at most one active run per session): `{ originalSessionID, reviewSessionID, directory, status, step, round, prompts, send, awaiting, error?, dispute?, startedAt, updatedAt }`, stored file format `{ version: 1, revision, runs }`.

- `status`: `running`, `clean` (no findings left; final comment delivered to implementer if non-empty), `disputed` (only contested declines remain, with `dispute`), `limit` (`MAX_ROUNDS = 5` re-reviews reached), `failed` (with `error`), or `stopped` (user aborted the awaited turn; kept so the row explains why). `DELETE` removes the run row completely.
- `step`: `handoff`, `review`, or `implement`.

Persisted atomically in `<data-dir>/auto-review.json` (`0o600`) via a serialized write chain. A missing file loads empty; corrupt JSON/header is moved to `auto-review.json.corrupt-<timestamp>`, and failed reads block writes until a load succeeds. If the first write on `startRun` fails, the run is removed and the start fails; if the rollback write itself fails, that is logged through `warn`. `removeRun` restores the run in memory when its write fails, so memory never reports a removal the disk does not have; the failure of the fire-and-forget removal after `session.deleted` is logged through `warn` as well. One malformed run fails alone: if it still names its sessions and directory, it restores as `failed`; otherwise it is dropped. Capped at 100 runs (oldest finished runs evicted first). Start prompts cap at 100,000 chars; stored `error` caps at 500 chars and `dispute` at 2,000 chars. Timers and failure counts are memory-only; restarts re-arm all `running` runs.

## Loop

Each step delivers one prompt and waits for its turn to finish:

1. **Idle check:** Waits via `createCanonicalSessionState` until the target session's `runtimeStatus` is not `running`/`awaiting_approval`/`awaiting_input` and no subagent is active (`subagentRecheckMs` = 5 s). Read failures retry with exponential backoff (2 s to 60 s).
2. **Command admission:** Generates and persists a UUID `commandKey` and `dispatchedAt` in `run.send` before calling `sessionService.send(sessionID, { input: { text, attachments: [], context }, options: KEEP_SESSION_MODEL }, commandKey)` so retries reuse the same `commandKey`. Context entries are sent as `kind: 'synthetic'` (with `handoff.instructions` or `prompts.reviewRules` + `LOOP_RULES`); project knowledge sync runs through the Host send path without overriding the session's response style.
3. **Turn completion:** Watches canonical `session.status`, `run.completed`, `run.failed`, `run.cancelled`, and `session.deleted` events (`QUIET_MS` = 500 ms debounce; `SETTLE_RECHECKS` = 3 at 2 s if the terminal turn record lags the idle event). `readDispatchOutcome` (`../dispatch-results`) reads the newest terminal turn (`finishedAt >= dispatchedAt`) and its newest assistant reply. `cancelled` settles as `stopped`; `failed` or an empty reply settles as `failed`.
4. **Routing & verdicts:** `handoff` fills `{{handoff}}` into `reviewStart`. `review` parses trailing `FINAL_REVIEW_STATUS: disputed` (extracting text after the last `Disputed findings:` heading, or the whole feedback, into `dispute`) or `FINAL_REVIEW_STATUS: no_remaining_findings` (delivering preceding feedback to the implementer before settling as `clean`, or settling immediately if empty). Open findings return to the implementer (`{{review_feedback}}`), whose reply goes back to the reviewer (`{{implementation_response}}` + `LOOP_RULES`) up to `MAX_ROUNDS = 5`.

Five consecutive send failures settle as `failed` because the loop cannot move further; a `404` settles immediately (the session is gone). A failed read is unknown, never idle, and retries with backoff (`2 s` doubling to `60 s`). A tick that finds another tick reading the same run re-arms so an idle event landing mid-read is not lost.

## Message queue and notifications

- `holdsDelivery(sessionID)` holds the reviewed session's `../message-queue` while a run is `running` and until `startupLoad` settles (a failed load releases the hold). Settling or removing a run releases the queue.
- `speaksFor(sessionID, turnEndedAt)` suppresses per-step "ready" notifications in `../notifications/runtime.js` while a run is `running` or settled at/after `turnEndedAt`. Self-ending statuses (`clean`, `disputed`, `limit`, `failed`) trigger one `onRunEnded` notification under the completion toggle; `stopped` notifies nothing.

## Routes and events

| Route | Purpose |
|---|---|
| `GET /api/auto-review` | `{ revision, runs[] }` without prompt templates |
| `POST /api/auto-review/runs` | Start `{ originalSessionID, reviewSessionID, directory, handoff?, prompts }`; `409` if already running |
| `DELETE /api/auto-review/runs/:originalSessionID` | Stop a running run or dismiss a finished one |

Mutations bump `revision` and broadcast `ohpichamber:auto-review.updated` (`{ revision, originalSessionID, directory, run | null }`) on the control stream and WS fan-out (`packages/ui/src/stores/useAutoReviewStore.ts`).

## Error contract

Every `/api/auto-review` error response is `application/problem+json` in the
shared Host problem shape (`../shared/http-problem.ts`): `{ type, title,
status, detail, code, retryable }`. Route handlers never inspect errors
themselves; `respondError` reads the control-layer error's `statusCode` /
`status` through `controlErrorFields` and answers through
`controlErrorProblem` (`../shared/http-problem.ts`): a resolved status below
500 keeps the failure's own message (or the route's fallback sentence when
the error has no usable message), while a resolved status of 500 or above
answers the fixed fallback sentence as `detail` — never the caught message,
which can embed upstream URLs, credentials, or paths — and logs the raw cause
server-side once, redacted. A `TypeError` means a malformed input and
answers `400`; an integer control status in the 400–599 range is passed
through unchanged; anything else is a `500`.

The status picks the problem `code`: `400 INVALID_REQUEST`, `403 FORBIDDEN`,
`404 NOT_FOUND`, `409 CONFLICT` (an active run already exists for the
session), `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`,
`422 UNPROCESSABLE_CONTENT`, `503 SERVICE_UNAVAILABLE`; other 5xx statuses
answer `500`-family `OPERATION_FAILED` with `title: 'Host operation failed'`
(`retryable: true`), and any other 4xx falls back to `INVALID_REQUEST`.

## Invariants and decisions

- All external inputs (store file, HTTP bodies, canonical payloads) are validated via zod in `runtime.ts`.
- A tick arriving while another tick is reading the same run re-arms instead of dropping the event.
- `fill` uses a replacer function in one pass so `$&` patterns and placeholder strings inside reply text remain literal.
- `flush()` drains pending writes and `stop()` halts timers/subscriptions cleanly for shutdown and tests.
- `POST /api/auto-review/runs` accepts a JSON body up to `64 kb` (`express.json({ limit: '64kb' })`).
- The loop runs on the server rather than in the starting window so a closed tab, locked phone, or dropped connection never stops it mid-review.
- The UI renders prompts once at start with placeholders intact so one read of the magic-prompt overrides serves the whole run and the server needs no copy of the client-side defaults.
- The knowledge sync skips response style so the send does not overwrite the session's existing style entry.
