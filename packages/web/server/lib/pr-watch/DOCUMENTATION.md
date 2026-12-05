# Pull request watch

## Ownership

Owns an agent waiting on its pull request (GitHub, GitHub Enterprise, or GitLab merge request). The agent calls the `ohpichamber` tool's `pr.watch` and continues or ends its turn — the call only subscribes; this module tracks the pull request even with no client window open and wakes the session with one synthetic message when an actionable change occurs.

Wiring: created in `server/runtime.ts`, passed to `ohpichamber-control/service.ts` as `prWatch` (`pr.watch` and `pr.unwatch`), attached to `tracked-items` (`setServerInterest` / `subscribe`), routes registered in `server-frame/feature-routes-runtime.ts`, and stopped by `server-frame/shutdown-runtime.ts`.

## Invariants

- Every awaited read whose result mutates a watch checks `isCurrent(watch)` afterwards (`watches.get(sessionID) === watch`) so a stop, deletion, or replacement mid-await never lets an older attempt wake or drop the newer watch.
- Tracked-items updates whose read began (`requestedAt`) before the watch's `baselineAt` or last accepted read are dropped; accepted reads advance the ordering cursor even when nothing changed. Unchanged state with no cursor/event change skips broadcast and disk write.
- `merged` and `closed` fire even without a baseline because ended pull requests are not polled again.
- A wake stays excluded from delivery (`enriching`) until its `details: true` read finishes so an idle event mid-read cannot send a wake missing failed-check names or comment authors. Detail enrichment stays in memory if persistence fails. The fire-and-forget writes behind the detail enrichment, the command-key reset after a steerless `RUN_ACTIVE`, and the drop on `session.deleted` have no awaiting caller, so their failures are logged through `warn` instead of vanishing; each write failure produces exactly one warning, at the tail that applied it.

## Watch

Each session holds at most one active watch (`Map<sessionID, PrWatchRecord>`): `{ sessionID, directory, url, item, startedAt, baselineAt, last, queueRemoval?, wake }`. Calling `pr.watch` replaces any existing watch for that session; `pr.unwatch` (or `DELETE /api/pr-watch/sessions/:sessionID`) stops the session's watch without waking it.

`parsePullRequestUrl` accepts GitHub, GitHub Enterprise, and GitLab merge request URLs and rejects other providers (`400`). `pr.watch` performs an initial read before returning so missing accounts (`400`), unknown/invisible PRs (`404`), and already-merged/closed PRs (`409`) fail immediately; transient provider errors (e.g., rate limits) still start the watch. Only active watches request GitHub `queueRemoval` / `queueRemovals`.

State is persisted atomically (`0600`) in `<data-dir>/pr-watch.json`, capped at 200 watches. Corrupt files are renamed aside; invalid entries are dropped individually; read errors block writes until a load succeeds.

## What wakes the session

Active watches register under `setServerInterest('pr-watch', items, { queueRemovals: true })` in `../tracked-items` (polled every 60 s, or 30 s while checks run). Events:

- `merged`, `closed`
- `checks-failed` (turned `failure`, or failed again on a new `headSha`)
- `checks-passed` (turned `success`, or passed again on a new `headSha`)
- `conflict` (`mergeableState` turned `dirty`)
- `behind` (`mergeableState` turned `behind`; GitHub reports it only where the base branch requires up-to-date branches, GitLab not at all)
- `queue-removed` (new GitHub merge queue removal; `merged` and `closed` take precedence)
- `activity` (`activity` count increased: comments + reviews on GitHub, user notes on GitLab)

Initial check, conflict, and activity states set baselines. A merge while `mergedWorktreeCleanupEnabled` is enabled ends the watch without waking because the UI is about to archive that worktree and its sessions.

## Wake

Once triggered, the watch ends (`pr.watch` must be called again for further waiting). Wakes deliver immediately (without waiting for the session or subagents to become idle): `sessionService.send` is called first with `KEEP_SESSION_MODEL`, and on `RUN_ACTIVE` the Host immediately steers via `sessionService.steer` with a derived `commandId`. Archived sessions are not woken and drop their watches.

Per-session wake delivery serializes (`delivering` / `deferred`), coalescing idle-event bursts over `QUIET_MS` (500 ms); a wake surfacing while delivery is in flight is deferred and runs when the current attempt finishes. `wake.commandKey` is minted and persisted before the first send attempt so a restart cannot double-send; `404` on `send` (or non-`RUN_NOT_FOUND` `404` on `steer`) drops the watch, other failures retry with exponential backoff (`2 s` doubling to `60 s`) and drop the watch after 8 failures (`MAX_DELIVERY_FAILURES`). When neither `send` nor `steer` can carry the wake (`RUN_ACTIVE` with no steer transport), the command key is cleared and delivery retries every `BUSY_RECHECK_MS` (5 s).

The wake payload is a `synthetic` context (`<ohpichamber-pull-request url number>` envelope naming every event, including the merge-queue removal reason) sent through `sessionService`, recorded as a hidden synthetic user message so only the resulting agent turn appears in chat. For `checks-failed` and `activity`, a single `details: true` read populates up to 8 sanitized failed check names or newest commenter/reviewer logins, newest first (`<`, `>`, and newlines stripped); a failed details read delivers the wake without names. `session.deleted` drops the session's watch.

## Routes and events

| Route | Purpose |
|---|---|
| `GET /api/pr-watch` | `{ revision, watches[] }`: `sessionID`, `directory`, `url`, `number`, `title`, `status` (`unknown`, `pending`, `passed`, `failed`, `open`, `waking`), `startedAt` |
| `DELETE /api/pr-watch/sessions/:sessionID` | Stops the session's watch without waking the session |

Mutations broadcast `ohpichamber:pr-watch.updated` `{ revision, sessionID, watch: PublicPrWatch | null }` on the control stream. The UI projection lives in `packages/ui/src/sync/pr-watch.ts`.

Route errors use the shared `application/problem+json` Host problem shape (`../shared/http-problem.ts`). A control error carrying an integer status in 400–499 and a message answers with that status, the message verbatim in `detail`, and the generic code matching the status (`NOT_FOUND` for 404, `CONFLICT` for 409, otherwise `INVALID_REQUEST`). Anything else — unexpected exceptions, 5xx control errors, or causes without a usable status — is logged and answers `500 OPERATION_FAILED` (`Host operation failed` title) with the fixed fallback sentence (`Failed to load pull request watches` / `Failed to stop watching the pull request`); raw exception text never enters the response body.

## Runtime parity

Web, desktop, and both mobile clients render the composer row and working mark for watches on the connected server.

## Decisions

### Why failure fields stay opaque

Caught values may be errors, plain objects, functions, or primitives. Guards in `controlErrorFields` and `httpStatusOf` require `Number.isInteger` status codes and non-null string messages without assuming `Error` instances.

### Why wakes deliver immediately rather than waiting for idle

Holding wakes until turn/subagent completion delayed time-sensitive PR updates behind long-running background work. Steered into a running turn the agent reads the message at its next step; in an idle session it starts a turn (`../extension-waits` follows the same rule).

### Why PR watches stay separate from `extension-waits`

PR watches share `tracked-items` batching/backoff, have replace-per-session semantics, and feed PR check status to the composer row. Keeping the store here avoids duplicating tracked-items integration across `extension-waits`.

### Why one wake ends the watch

Stopping the watch after one wake ensures one message per wait and lets the agent establish a fresh baseline after pushing fixes or replying.

### Why detail enrichment runs only on wake

Fetching failed checks and comment authors only once when a wake fires (`details: true`) avoids extra per-MR calls during routine sidebar polling (especially on GitLab, where jobs and notes require separate requests).

### Why queue removals use a timeline cursor

Because an enqueue and removal can occur between polls, watches track the latest GitHub removal as a timeline cursor ordered by creation time. An empty confirmed timeline sets a baseline without erasing a known cursor; malformed or omitted removal fields leave the cursor intact. Re-watching the same pull request keeps the previous watch's cursor; a different one starts fresh. When no timeline read exists, `baselineAt` filters out historical removals; because GitHub timestamps have one-second resolution, removals stamped in the same second as the watch start are treated as history and logged as degraded. The cursor and pending wake persist in the same write, so a restart cannot retain one without the other.
