# Tracked items

Server-owned live state of change requests, issues, and discussions shown by connected clients: linked items on sidebar rows, worktree headers, and session Context sources; open branch pull requests on screen (sidebar, Git view); and open items listed by the issue picker and issues/PRs board while visible.

## Contract

- `POST /api/tracked-items/interest` `{ connectionId, visible, items }` (128 KiB JSON limit) replaces the connection's set and returns known `{ states }`. `connectionId` names an `/api/ohpichamber/events` connection (`ohpichamber:event-stream-ready`); interest lasts until that connection closes. An unknown connection returns `409` in the Host problem shape (`application/problem+json`) with `details.reason: 'unknown-connection'`, and the client resends after its next `event-stream-ready`. Malformed bodies return 400 `INVALID_REQUEST` in the same shape.
- `POST /api/tracked-items/presence` `{ connectionId, visible }` updates window visibility; `POST /api/tracked-items/refresh` `{ items }` triggers an immediate refresh. Clients never poll.
- Changes arrive as `ohpichamber:tracked-items.changed` `{ states }` only on connections watching the item and only when its state changes. A state is `{ key, item, state, fetchedAt }`; `state` is `null` when unknown (never answered or dropped by provider), never a guessed closed state.
- Items (`items.ts`): `{ provider, instance, kind: 'pull' | 'issue' | 'discussion', owner, repo, number, accountId? }`, parsed via the provider descriptor (`trackedItems.nestedOwners`, `instance.form`; missing host-form `instance` defaults to `trackedItems.defaultInstance`, `github.com` for GitHub). `discussion` is accepted only when `capabilities.discussions === true`. Anything else parses as `null` and is dropped from requests and persisted state — including legacy tracker work items (`{ provider, kind: 'work-item', identifier }` and the legacy Linear shape `{ provider: 'linear', identifier }`) stored or sent by earlier builds, which are inert data and never crash a read.
- Item keys (`trackedItemKey` in `items.ts`, matching `packages/ui/src/lib/trackedItems/model.ts`): `${provider}|${instance}|${kind}|${owner}/${repo}#${number}[@accountId]`. On GitHub, `accountId` selects that bound account's Octokit (on `github.com` or a trusted enterprise host), falling back to the host's current account when absent or unresolved; omitting `accountId` uses the host's current account. The same item under two accounts produces two keys.
- Server interest: `setServerInterest(owner, items, { queueRemovals })` registers server-owned interest (`../pr-watch` with `queueRemovals: true`, `../github/merge-follow.js` without); an empty map clears it. `subscribe(listener)` receives `{ key, item, state, fetchedAt, requestedAt }` on state changes and on every successful fresh read for server-followed items (so restored watches with an older baseline catch up). Failed reads publish nothing. Server-followed items refresh regardless of client visibility and are never trimmed.
- PR state includes `activity` when provided (GitHub conversation comments and reviews) so waiting agents detect new comments or reviews.
- `ohpichamber:source-control.activity` `{ directory }` broadcasts 3 s after an agent turn finishes in that directory so branches without a PR are re-checked via `pr/status`.

## Refresh

- Only items watched by at least one visible connection or followed by a server module are polled.
- Cadence: open pull requests 60 s (30 s with pending checks); issues, discussions, and closed PRs 5 min; merged PRs never; unknown state 60 s.
- A connection becoming visible forces refresh on its items checked more than 15 s ago.
- When `globalEventHub` emits idle `session.status`, `run.completed`, `run.failed`, or `run.cancelled`, `noteTurnFinished()` refreshes live watched items after a 3 s coalesce timer.
- App provider mutations and `POST <provider>/read-cache/refresh` trigger `refreshProvider` via `provider-read-cache` `onChange`; `refreshItem(provider, item)` refreshes a single thread (`owner`, `repo`, `number`).
- Batches (`readers.ts`): items batch per `(provider, instance, accountId)` up to the descriptor's `trackedItems.batchLimit` through `readLiveSummaries` (`details: true` is reserved for single-PR `../pr-watch` calls, adding `failedChecks` and newest-first `recentActivity`). The reader maps results to `ok`, `disconnected`, or `unavailable`.
- Failed/rate-limited providers retain last-known state and back off exponentially from 30 s to 15 min (honouring provider `retryAfterMs`, such as GitHub's per-host cooldown); `disconnected` waits 2 min before retrying.

## Persistence and Runtimes

- `tracked-items.json` in the data directory stores `{ version: 1, items }` (12 h retention, max 500 entries, debounced 2 s after changes, written via same-directory temp file and atomic `rename`). Missing or malformed files restore nothing; unparseable entries (work items persisted by earlier builds, discussions on an older build) are skipped individually. Restored entries never overwrite newer entries already requested by a client after startup. Clients also persist received states in `useTrackedItemsStore`.
- Web, desktop, hosted, and mobile runtimes all use this service over the event stream (relayed on mobile).

## Invariants

- Top-level project paths (`repositoryPath: 'path'`) allow an empty `owner`; `joinProjectPath` uses `repo` alone in the key.
- Item keys lowercase provider, instance, kind, and project path, but preserve `accountId` case.
- Each connection is capped at `MAX_ITEMS` = 300; larger payloads return `400` rather than truncating.
- Throwing server listeners are logged (`console.warn`) without interrupting other listeners or refresh ticks.
- `requestedAt` records when a read started so listeners with a newer baseline can discard stale in-flight answers.
- Trimming to 500 entries drops only entries with no interested connection or server owner, oldest `fetchedAt` first.

## Decisions

- **Single source-control reader:** Batching, grouping, and backoff live here; account selection, 401 handling, and per-host cooldowns stay inside source-control `readLiveSummaries` returning `{ status }` so this service remains provider-agnostic.
- **Tracker work items dropped, not migrated:** Tracker support is removed. Records that earlier builds stored or transmitted (`kind: 'work-item'`, or the kindless legacy Linear shape) parse to `null` like any other unparseable input, so loading `tracked-items.json` and client interest payloads never crash; the entries simply never revive.
- **Opaque cached state:** `CachedTrackedState` validates only the cadence fields (`state`, `checks`) and preserves unknown fields verbatim across persistence and broadcasts so newer provider fields survive round-trips.
- **Homogeneous batches:** Batch helpers assert non-empty, same-kind items before slicing, and `service.ts` uses `retainedEntry` so broadcasts and listener notifications only emit keys still present in memory.
