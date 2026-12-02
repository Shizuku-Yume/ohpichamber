# Extension waits

## Ownership

Owns session waits for extension services (`contributes.waits`, contract in `packages/sdk/src/waits.ts`) plus two built-in Host sources: `timer` (`{ minutes }`) and `script` (`{ code, minutes, hours? }`). Agents subscribe via the `openchamber` tool's `wait.list`, `wait.start`, and `wait.stop`, then end their turn; this module polls `/waits/check` on the type's interval (or runs the timer/sandboxed script) and wakes the session with one synthetic message when it fires. One wake ends the wait.

The `script` source is off by default (`agentScriptWaitsEnabled`): `wait.start` refuses it with `403` and `wait.list` omits it while off. Existing script waits never execute while the setting is off, remaining paused and re-checked each minute until re-enabled.

Wired in `server/index.js` after `../pr-watch`, passed to `openchamber-control` (`extensionWaits`), reconciled on extension activation/deactivation (`onExtensionWaitsChanged` in `server-frame/feature-routes-runtime.ts`), and stopped in `server-frame/shutdown-runtime.ts` alongside guest admission close. Extension services are called via `../guests/service.js` (`proxyGuestServiceRequest`) with `10`-minute idle stop (`SERVICE_IDLE_STOP_MS`).

## Invariants

- **Creation & validation:** Extension waits validate args against `waitArgsSchema` and exist only after `POST /waits/start` succeeds; refusals/unreachable services fail without storing. Built-in `timer` validates whole `minutes` (`1`–`1440`) and cannot collide with `<extension>/<wait>` slash-separated IDs.
- **Timer independence:** Starting or checking timers never reads the extension catalog (so catalog errors/changes cannot drop timers). Due timers mark fired before catalog reads and `reconcile` skips them. (`wait.list` still returns `503` if the catalog fails to read.)
- **Provider admission (`isWaitProvider`):** Requires an enabled, fully approved guest with both `service` and `wake` grants (`../guests/grant-scope.js`, scoped to declared wait IDs so new IDs require re-approval).
- **Explicit termination:** Waits never vanish silently. Paused/removed extensions, withdrawn approvals, dropped wait types, unparseable check entries, or `6` consecutive hours of check failures end the wait with an `ended` wake explaining why. `wait.stop`, `session.deleted`, and archived sessions drop waits without waking. `wait.start` racing `session.deleted` returns `404` using a temporary deleted-session guard cleared once the session's waits are gone.
- **Check scheduling & fault isolation:** Unparseable check envelopes fail without advancing state and back off exponentially per type up to `10` minutes. Inside a valid envelope, malformed entries end only their own wait. A single check timer tracks the earliest due wait; in-flight waits are excluded before the first `await` so concurrent events cannot double-check.
- **Wake formatting & delivery:** Extension summaries strip `<`/`>` and cap at `WAIT_SUMMARY_MAX` (`2,000` chars) inside `<openchamber-wait source="…">`; timers emit Host-authored text (`Timer (N min) fired: …`). Delivery sends immediately via `sessionService.send` (or `sessionService.steer` on `RUN_ACTIVE`), retrying up to `8` times spaced by `QUIET_MS` (`500 ms`). `404` ends the session's waits. `wake.messageID` is persisted before sending so retries reuse the same admission.

## Persistence

`<data-dir>/extension-waits.json` (`0o600`, atomic temp-write + rename, serialized writes): `{ version: 1, revision, waits: [{ id, sessionID, directory, guestId, extensionName, type, title, label, args, state, startedAt, nextCheckAt, failingSince, wake }] }`.

- `state` is opaque JSON echoed to `/waits/check`; `failingSince` survives restarts so the `6`-hour window spans restarts. Timers carry `guestId: null` and fire on startup if due while offline.
- Corrupt files move aside; unreadable waits drop individually; failed reads hold writes off until load succeeds.
- Starts, removals, and `wake.messageID` updates take effect only after persisting: failed writes roll back memory state, re-bump `revision` (clock-seeded on load so clients drop stale snapshots), broadcast `openchamber:extension-waits.updated`, and reschedule checks/wakes on removal failures. Fired/ended state updates whose write fails remain in memory and catch up on the next write.
- Capped at `200` waits total and `20` per session (`409` when full, never evicted). Pending `wait.start` calls reserve capacity slots across the `/waits/start` call. Timers, failure counts, and in-flight sets are memory-only.

## Routes and events

| Route | Purpose |
|---|---|
| `GET /api/extension-waits` | `{ revision, waits[] }` (`status`: `'waiting' \| 'waking'`) |
| `DELETE /api/extension-waits/sessions/:sessionID` | Stop `?waitId=` or all waits for session without waking |

Visible state changes bump `revision` and broadcast `openchamber:extension-waits.updated` `{ revision, sessionID, waits[] }` on the control stream (`packages/ui/src/sync/extension-waits.ts`).

## Runtime parity and decisions

- **Isolated spaces:** `wait.start` refuses with `400` and `wait.list` offers no sources inside an isolated space (no extensions, and idle-stop would terminate timers early).
- **Host-driven polling:** Keeping wait state and timers on the Host lets extension services stay stateless across idle-stops (`../pr-watch` follows the same pattern; `wake` capability grants one-shot wake rights without `sessionControl` arbitrary-send access).
- **Multiple timers per session:** Allowed up to the 20-wait session cap rather than replacing prior timers so concurrent background waits stay independent.
- **Sandboxed `script` waits (`script-wait.ts`):** Runs each pass in a fresh `node:worker_threads` Worker (`eval: true`, `128 MB` heap cap, `30 s` hard timeout, empty env) with a null-prototype `vm.createContext(Object.create(null))`. State enters and exits strictly as JSON strings parsed inside/outside the VM—never host-realm objects or structured clones—preventing `constructor.constructor` or `Error.prepareStackTrace` escapes to `process`/`require` (`script-wait.test.js`). Workers terminate on settle/timeout or process exit, leaving no external orphans.
- **Script capability & resource caps:** Max `SCRIPT_RUN_CONCURRENCY = 2` workers across passes; `code` max `8,000` chars; `minutes` `1`–`1440`; `hours` `1`–`168` (default `24`); `state` serialized max `8 KiB` (unserializable/oversized state dropped); wake text capped at `WAIT_SUMMARY_MAX` (`2,000` chars); thrown errors end the wait so the agent can fix the script. Context exposes no `fetch` or tools (pure computation over `state` to preserve the enterprise boundary).
- **Script opt-in & enterprise policy:** Requires `agentScriptWaitsEnabled` (Settings → General → OpenChamber Tools), refreshed once per check pass and on start/list. In enterprise mode, script waits stay disabled unless `"allowScriptWaits": true` in policy (or `OPENCHAMBER_ALLOW_SCRIPT_WAITS=1`).
