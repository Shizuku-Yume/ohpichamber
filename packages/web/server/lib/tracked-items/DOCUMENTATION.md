# Tracked items

Server-owned live state of change requests, issues, discussions, and tracker work items shown by connected clients: linked items on sidebar rows, worktree headers, and session Context sources; open branch PRs/MRs on screen (sidebar, Git view); and open items listed by the issue picker, issues/PRs board, and Tracker tabs while visible.

## Contract

- `POST /api/tracked-items/interest` `{ connectionId, visible, items }` (128 KiB JSON limit) replaces the connection's set and returns known `{ states }`. `connectionId` names an `/api/ohpichamber/events` connection (`ohpichamber:event-stream-ready`); interest lasts until that connection closes. An unknown connection returns `409` in the Host problem shape (`application/problem+json`) with `details.reason: 'unknown-connection'`, and the client resends after its next `event-stream-ready`. Malformed bodies return 400 `INVALID_REQUEST` in the same shape.
- `POST /api/tracked-items/presence` `{ connectionId, visible }` updates window visibility; `POST /api/tracked-items/refresh` `{ items }` triggers an immediate refresh. Clients never poll.
- Changes arrive as `ohpichamber:tracked-items.changed` `{ states }` only on connections watching the item and only when its state changes. A state is `{ key, item, state, fetchedAt }`; `state` is `null` when unknown (never answered or dropped by provider), never a guessed closed state.
- Items (`items.ts`):
  - Source-control item: `{ provider, instance, kind: 'pull' | 'issue' | 'discussion', owner, repo, number, accountId? }`, parsed via the provider descriptor (`trackedItems.nestedOwners`, `instance.form`; missing host-form `instance` defaults to `trackedItems.defaultInstance`, `github.com` for GitHub). `discussion` is accepted only when `capabilities.discussions === true`. Unregistered source-control providers parse as `null` and are dropped from requests and persisted state.
  - Work item: `{ provider, kind: 'work-item', identifier }`. Legacy `{ provider: 'linear', identifier }` without `kind` is normalized to `{ provider: 'linear', kind: 'work-item', identifier }`. Any well-formed non-source-control, non-reserved provider ID is accepted at parse time; tracker availability is checked at read time.
- Item keys (`trackedItemKey` in `items.ts`, matching `packages/ui/src/lib/trackedItems/model.ts`): `${provider}|${IDENTIFIER}` for work items; `${provider}|${instance}|${kind}|${owner}/${repo}#${number}[@accountId]` for source-control items. On GitHub, `accountId` selects that bound account's Octokit (on `github.com` or a trusted enterprise host), falling back to the host's current account when absent or unresolved; omitting `accountId` uses the host's current account. The same item under two accounts produces two keys.
- Server interest: `setServerInterest(owner, items, { queueRemovals })` registers server-owned interest (`../pr-watch` with `queueRemovals: true`, `../github/merge-follow.js` without); an empty map clears it. `subscribe(listener)` receives `{ key, item, state, fetchedAt, requestedAt }` on state changes and on every successful fresh read for server-followed items (so restored watches with an older baseline catch up). Failed reads publish nothing. Server-followed items refresh regardless of client visibility and are never trimmed.
- PR/MR state includes `activity` when provided (GitHub conversation comments + reviews; GitLab user notes) so waiting agents detect new comments or reviews.
- `ohpichamber:source-control.activity` `{ directory }` broadcasts 3 s after an agent turn finishes in that directory so branches without a PR are re-checked via `pr/status`.

## Refresh

- Only items watched by at least one visible connection or followed by a server module are polled.
- Cadence: open PR/MR 60 s (30 s with pending checks); issues, discussions, and closed PRs 5 min; open work items 2 min; settled work items (`state.category` `'done'` or `'canceled'`) 5 min; merged PRs never; unknown state 60 s. Work-item states persisted before `state.category` (only Linear `state.type`) count as open until the next read.
- A connection becoming visible forces refresh on its items checked more than 15 s ago.
- When `globalEventHub` emits idle `session.status`, `run.completed`, `run.failed`, or `run.cancelled`, `noteTurnFinished()` refreshes live watched items after a 3 s coalesce timer.
- App provider mutations and `POST <provider>/read-cache/refresh` trigger `refreshProvider` via `provider-read-cache` `onChange`; `refreshItem(provider, item)` refreshes a single work item (`identifier`) or thread (`owner`, `repo`, `number`).
- Batches (`readers.ts`): source-control items batch per `(provider, instance, accountId)` up to `trackedItems.batchLimit` (GitHub 100; GitLab, Gitea, Gerrit, and Forgejo 50) through `readLiveSummaries` (`details: true` is reserved for single-PR `../pr-watch` calls, adding `failedChecks` and newest-first `recentActivity`). Work items batch per tracker up to 50 via `tracker.liveSummaries(identifiers)`, returning `disconnected` for unknown trackers. Both readers map results to `ok`, `disconnected`, or `unavailable`.
- Failed/rate-limited providers retain last-known state and back off exponentially from 30 s to 15 min (honouring provider `retryAfterMs`, such as GitHub's per-host cooldown); `disconnected` waits 2 min before retrying.

## Persistence and Runtimes

- `tracked-items.json` in the data directory stores `{ version: 1, items }` (12 h retention, max 500 entries, debounced 2 s after changes, written via same-directory temp file and atomic `rename`). Missing or malformed files restore nothing; unparseable entries (e.g. discussions on an older build) are skipped individually. Restored entries never overwrite newer entries already requested by a client after startup. Clients also persist received states in `useTrackedItemsStore`.
- Web, desktop, hosted, and mobile runtimes all use this service over the event stream (relayed on mobile).

## Invariants

- Work-item identifiers match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`; tracker-specific format validation stays in each tracker.
- Top-level project paths (`repositoryPath: 'path'`, e.g. Gerrit) allow an empty `owner`; `joinProjectPath` uses `repo` alone in the key.
- Item keys lowercase provider, instance, kind, and project path, but preserve `accountId` case.
- Each connection is capped at `MAX_ITEMS` = 300; larger payloads return `400` rather than truncating.
- Throwing server listeners are logged (`console.warn`) without interrupting other listeners or refresh ticks.
- `requestedAt` records when a read started so listeners with a newer baseline can discard stale in-flight answers.
- Trimming to 500 entries drops only entries with no interested connection or server owner, oldest `fetchedAt` first.

## Decisions

- **Single source-control reader:** Batching, grouping, and backoff live here; account selection, 401 handling, and per-host cooldowns stay inside source-control `readLiveSummaries` returning `{ status }` so this service remains provider-agnostic.
- **Legacy Linear wire shape:** `{ provider: 'linear', identifier }` without `kind` normalizes to `{ provider: 'linear', kind: 'work-item', identifier }`, preserving the key `linear|ENG-12` and avoiding duplicate tracking or migration.
- **Opaque cached state:** `CachedTrackedState` validates only the cadence fields (`state`, `checks`) and preserves unknown fields verbatim across persistence and broadcasts so newer provider fields and older work-item payloads survive round-trips.
- **Homogeneous batches:** Batch helpers assert non-empty, same-kind items before slicing, and `service.ts` uses `retainedEntry` so broadcasts and listener notifications only emit keys still present in memory.
