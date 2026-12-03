# OhPiChamber Control Service

## Purpose

This module owns the typed control contract shared by the OhPiChamber CLI and the native Agent Service's Host tool boundary. Both adapters delegate to `createOhPiChamberControlService()`; neither adapter calls or spawns the other.

## Boundaries

Waiting render pages and secret requests share the Host's scoped queued-message check: an earlier queued user message blocks starting either wait, and a failed queue read fails closed rather than treating the queue as empty.

- `service.js` — validates and executes the project, model, session, and scheduled-task action allowlist. The per-tool action sets derive from the Host tool table (`packages/agent-contract/src/host-tools.ts`) rather than a hand-synced list: CLI-only actions are the rows the table marks `cliOnly` (`schedule.status`), and the agent-exposed sets match the worker schema exactly. A feature whose settings key resolves off is refused at `featurePolicy` dispatch with `403` for every tool, not merely hidden from the model. `schedule.toggle` requires `disabled` boolean; `schedule.list` also returns `scheduler` status.
- `routes.js` — authenticated CLI HTTP adapter forwarding one action, preserving status/partial-result details and request cancellation, and delivering chat answers to waiting pages.
- `render-page.js` — owns `render.page` (inline chat pages). Validates drawable pages, enforces `agentRenderToolEnabled`, and with `awaitAnswer` waits keyed by `(sessionId, toolCallId)` (`pageAnswers`). Unrendered `ui` programs or `html` script throws settle with `notDrawn` errors. Operator-child eligibility reads Host metadata via the Canonical metadata service (unavailable reads fail the wait rather than treating the child as human-facing). `answerLater` persists pages in `render-later-pages.json` (`field: 'html' | 'ui'`) served at `GET /api/ohpichamber/render/later`; `share` delegates to `../share-pages/runtime.js`.
- `synthetic-delivery.js` — posts later/shared page answers into the author's session as synthetic context via the Canonical session service (keyed send when idle, steer with its own command ID on `RUN_ACTIVE`; archived `resume: false` messages are not posted).
- `packages/agent-service/src/worker/host-tool.ts` — agent-side adapter that wraps service results in the versioned native-tool envelope (`envelopeFor`).
- `../ohpichamber-sessions/routes.js` and `../scheduled-tasks/service.js` — own their domain operations and compose into this service.

## Invariants

- **`usage.read` (`ohpichamber_usage`)** — disabled unless `agentUsageToolEnabled` is `true` (checked at dispatch). Uses calling session workspace/directory or explicit CLI scope. `usage-read.ts` strips account labels, preserves per-provider errors/timeouts, reports failed provider listing as `listError` while still trying supported providers, and reuses `quota/selected-usage.ts` without returning credentials.
- **`session.track` and `session.markDone`** — require In work to be enabled; default to the calling session. Root eligibility uses Canonical session open, Host scope/metadata, archive state, chat roots, and Git worktree pins (children, managed Chats, reviews, `/btw`, scheduled runs, and archived sessions cannot be tracked; pinned sessions/worktrees require `sessionWorkIncludesPinned`). `session.markDone` stays available to clear old membership. Both write `userStatePatch` through the queued metadata update owner, rechecking pins at write time.
- **`ohpichamber_secret`** — carries calling session and tool call id over the authenticated worker channel. `secret.run` obtains a one-shot receipt from the Canonical Bash approval owner for the exact command and reauthorizes against Host policy (public control calls cannot authorize execution). Host runs in the captured workspace, kills the process tree on cancellation/timeout, and redacts secret values from stdout, stderr, and errors. Secret card values travel only via `POST /api/ohpichamber/secret/answer` into memory and the approved child environment; the fields endpoint exposes only env var names for that `(session, callId)`. Optional 10-minute leases are session-scoped and memory-only (`secret.forget` clears them); `secret.request` file mode always refuses.
- **`terminal.list` and `terminal.read`** — use the Host terminal owner across all four client surfaces, gated by the default-off terminal reading preference. Agents cannot select another workspace; reads verify workspace membership, omit `cwd` fields, and redact captured Host paths. Missing panels fail with `503`.
- `host-tools.ts` — resolves Host tool enablement and the script-wait flag from the last valid settings snapshot through the contract resolver. `runtime.ts` feeds it `readValidSettingsSnapshot()` so a failed settings read keeps the previously accepted enablement instead of flipping defaults.
- **`project-actions.ts` (`ohpichamber_actions`)** — owns `actions.list`, `actions.run`, `actions.logs`, `actions.stop`, gated on `agentActionsToolEnabled === true` (checked at both `featurePolicy` dispatch before scope resolution and executor, returning `403`). `POST /api/ohpichamber/control` refuses these actions with `403`. Resolves project via `projectPathFor`, filters actions to server platform, computes folder (`runIn: parent` vs session folder) and interpolated `url` (`{worktree}`, `{branch}`), marks untrusted shared actions `needsTrust` and refuses running them (`403`). Starts runs via terminal runtime's `createSession` with `agentSessionId` (in-process only, never via HTTP), reports existing runs (`you`, `the user`, `another session`), stops only runs with matching `agentSessionId` (`403` otherwise), and reads logs for any owner. `stopSessionRuns` closes a session's runs on archive/delete (`onSessionsRetired`, `409` if still starting); server shutdown ends all terminals while idle sweeps leave running agent-owned terminals alive.
- **Canonical session reads and dispatch**:
  - Session status and messages come from the Canonical session service as status or text-only history (`contracts.ts`), without promising a directory.
  - Wait requires observed activity or a newly completed assistant message; timeouts and cancellations are failures, never authoritative idle results.
  - Validation precedes session creation/dispatch. Model, agent, and variant selection uses native catalogs and session options; configured model IDs and effort preferences survive missing catalog entries.
  - `promptDispatched` turns `true` only after a Canonical send acknowledgement or goal start.
  - Send/fork dispatches without explicit model/agent/variant reuse the session's last user-message selection before configured defaults; session creation resolves project → global → native defaults directly (resolving linked worktrees via Git primary worktree root).
  - Explicit `projectId`/`directory` takes precedence over managed-tool fallback without creating a second scope; failed directory lookups return `unknown` for that directory alone.
  - Usage errors name missing or conflicting parameters. Destructive session/worktree deletion and project-path registration are excluded from the action contract.
- **`file.open` (`file-open.js`)** — resolves relative paths against session/explicit directory (refusing relative paths without a directory), verifies an existing regular file, and emits `ohpichamber:file-open-request` `{ path, directory, sessionId }` to UI control streams. Allows paths outside the workspace (screenshots/recordings in temp dirs). Zero reached clients returns `503`.
- **`browser.capture` and `browser.close`** — `browser.capture` writes screenshots under `<project>/.ohpichamber/screenshots/` using sanitized labels and returns the project-relative path (plus presentation note) rather than base64 bytes. `browser.close` closes only tabs opened by the calling session via registered panel closers (`../browser-control/DOCUMENTATION.md`), never user-opened tabs.

## Decisions

### Dispatched sessions as root items

Dispatched sessions stay root entries in the sidebar rather than nesting under the caller (`originSessionID`), with a link back to the originating prompt and message.
