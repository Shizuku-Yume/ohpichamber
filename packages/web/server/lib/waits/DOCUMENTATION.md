# Waits

## Ownership

Owns session waits for the two built-in Host sources: `timer` (`{ minutes }`) and `script` (`{ code, minutes, hours? }`). Agents subscribe through the `ohpichamber` tool's `wait.list`, `wait.start`, and `wait.stop`, then end their turn; this module fires the timer (or runs the sandboxed script on its interval) and wakes the session with one synthetic message when it fires. One wake ends the wait.

`wait-args.ts` owns `waitArgsSchema` and `WAIT_SUMMARY_MAX`, the validation and cap every wait this module starts or polls shares. `WAIT_SUMMARY_MAX` (`2,000`) and the string-argument cap (`2,000`) bound anything a wake message quotes.

The `script` source is off by default (`agentScriptWaitsEnabled`): `wait.start` refuses it with `403` and `wait.list` omits it while off. Existing script waits never execute while the setting is off, remaining paused and re-checked each minute until re-enabled.

Wired in `server/runtime.ts` after `../pr-watch`, passed to `ohpichamber-control` (`waits`), and stopped in `server-frame/shutdown-runtime.ts`. The runtime takes no extension inputs: the Guest SDK extension wait sources it once proxied are gone with the guest runtime, and `wait.start` accepts only `timer` and `script`.

## Invariants

- **Creation & validation:** Waits validate args against `waitArgsSchema`. `timer` validates whole `minutes` (`1`–`1440`); `script` validates through `parseScriptArgs` in `script-wait.ts`.
- **Explicit termination:** Waits never vanish silently. `6` consecutive hours of check failures end a script wait with an `ended` wake explaining why. `wait.stop`, `session.deleted`, and archived sessions drop waits without waking. `wait.start` racing `session.deleted` returns `404` using a temporary deleted-session guard cleared once the session's waits are gone.
- **Check scheduling & fault isolation:** A single check timer tracks the earliest due wait; in-flight waits are excluded before the first `await` so concurrent events cannot double-check.
- **Wake formatting & delivery:** Script summaries cap at `WAIT_SUMMARY_MAX` (`2,000` chars) inside `<ohpichamber-wait source="…">`; timers emit Host-authored text (`Timer (N min) fired: …`). Delivery sends immediately via `sessionService.send` (or `sessionService.steer` on `RUN_ACTIVE`), retrying up to `8` times spaced by `QUIET_MS` (`500 ms`). `404` ends the session's waits. `wake.messageID` is persisted before sending so retries reuse the same admission.

## Persistence

`<data-dir>/extension-waits.json` (`0o600`, atomic temp-write + rename, serialized writes): `{ version: 1, revision, waits: [{ id, sessionID, directory, guestId, extensionName, type, title, label, args, state, startedAt, nextCheckAt, failingSince, wake }] }`. The file keeps its original name and shape so existing waits survive the cutover; entries left over from removed extension sources (`guestId` non-null) are never restored to memory, but their raw entries are re-appended verbatim on every write so nothing is lost on disk.

- `state` is opaque JSON handed back to the script; `failingSince` survives restarts so the `6`-hour window spans restarts. Timers fire on startup if due while offline.
- Corrupt files move aside; unreadable waits drop individually; failed reads hold writes off until load succeeds.
- Starts, removals, and `wake.messageID` updates take effect only after persisting: failed writes roll back memory state, re-bump `revision` (clock-seeded on load so clients drop stale snapshots), broadcast `ohpichamber:extension-waits.updated`, and reschedule checks/wakes on removal failures. Fired/ended state updates whose write fails remain in memory and catch up on the next write; every such failure is logged through `warn` at the tail that applied it (check pass or session-deleted drop) so a memory/disk divergence is never silent.
- Capped at `200` waits total and `20` per session (`409` when full, never evicted). Pending `wait.start` calls reserve capacity slots for their duration. Timers, failure counts, and in-flight sets are memory-only.

## Routes and events

| Route | Purpose |
|---|---|
| `GET /api/extension-waits` | `{ revision, waits[] }` (`status`: `'waiting' \| 'waking'`) |
| `DELETE /api/extension-waits/sessions/:sessionID` | Stop `?waitId=` or all waits for session without waking |

Visible state changes bump `revision` and broadcast `ohpichamber:extension-waits.updated` `{ revision, sessionID, waits[] }` on the control stream (`packages/ui/src/sync/extension-waits.ts`). Route paths and event names keep the `extension-waits` label for client compatibility; the module itself is `waits`.

## Error contract

Every `/api/extension-waits` error response is `application/problem+json` in
the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title,
status, detail, code, retryable }`. `respondError` reads the control-layer
error's `statusCode` / `status` through `controlErrorFields` and answers
through `controlErrorProblem` (`../shared/http-problem.ts`): a resolved
status below 500 keeps the failure's own message, or the route's fallback
sentence when the error has no usable message, while a resolved status of
500 or above answers the fixed fallback sentence as `detail` — never the
caught message — and logs the raw cause server-side once, redacted. An
integer control status in the 400–599 range is passed through unchanged (the
control layer uses `404` for a session that is gone and `409` when the wait
capacity caps are full); anything else answers `500`.

The status picks the problem `code`: `400 INVALID_REQUEST`, `403 FORBIDDEN`,
`404 NOT_FOUND`, `409 CONFLICT`, `413 PAYLOAD_TOO_LARGE`,
`415 UNSUPPORTED_MEDIA_TYPE`, `422 UNPROCESSABLE_CONTENT`,
`503 SERVICE_UNAVAILABLE`; other 5xx statuses answer `OPERATION_FAILED` with
`title: 'Host operation failed'` (`retryable: true`), and any other 4xx falls
back to `INVALID_REQUEST`.

## Runtime parity and decisions

- **Host-driven polling:** Keeping wait state and timers on the Host lets waits survive restarts and keeps the wake path identical for every source (`../pr-watch` follows the same pattern).
- **Multiple timers per session:** Allowed up to the 20-wait session cap rather than replacing prior timers so concurrent background waits stay independent.
- **Sandboxed `script` waits (`script-wait.ts`):** Runs each pass in a fresh `node:worker_threads` Worker (`eval: true`, `128 MB` heap cap, `30 s` hard timeout, empty env) with a null-prototype `vm.createContext(Object.create(null))`. State enters and exits strictly as JSON strings parsed inside/outside the VM—never host-realm objects or structured clones—preventing `constructor.constructor` or `Error.prepareStackTrace` escapes to `process`/`require` (`script-wait.test.js`). Workers terminate on settle/timeout or process exit, leaving no external orphans.
- **Script capability & resource caps:** Max `SCRIPT_RUN_CONCURRENCY = 2` workers across passes; `code` max `8,000` chars; `minutes` `1`–`1440`; `hours` `1`–`168` (default `24`); `state` serialized max `8 KiB` (unserializable/oversized state dropped); wake text capped at `WAIT_SUMMARY_MAX` (`2,000` chars); thrown errors end the wait so the agent can fix the script. Context exposes no `fetch` or tools (pure computation over `state`).
- **Script opt-in:** Requires `agentScriptWaitsEnabled` (Settings → General → OhPiChamber Tools), refreshed once per check pass and on start/list.
