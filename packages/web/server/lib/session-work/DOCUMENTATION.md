# Session work ("In work")

## Purpose

Tracks active working sessions in the sidebar's "In work" section until the user marks them done. Sending a message opens an eligible session when Jev classifies the message (or turn) as project work; only the user closes it. While a session is open, turn-end Jev evaluation checks whether the work looks done (`suggestDoneAt`) and independently checks whether the turn produced edits worth reviewing (`reviewOffer`) and whether to gate session-assist recaps.

Eligibility reads Git worktree pins (`isWorktreePinned` / `isPinnedMetadata`). When `sessionWorkIncludesPinned` is off, pinned worktrees and sessions never open (`userStatePatch` and `openByJevPatch` refuse opens against pinned metadata at write time).

## Files

- `questions.ts` — turn-end and send Jev questions (`CHANGE`, `TOWARD_CHANGE`, `WRAP_UP`, `REVIEW_READY`, `RECAP`), thresholds, and decision functions.
- `state.ts` — `metadata.openchamber.work` and `metadata.openchamber.reviewOffer` merge patches.
- `settings.ts` — `sessionWorkEnabled` and `sessionWorkIncludesPinned` parser shared with the agent tool.
- `activity-probe.ts` — `createCanonicalActivityProbe` reading Canonical shell jobs and subagents.
- `runtime.ts` — `createSessionWorkRuntime`: `processCanonicalEvent`, `evaluateTurnEnd`, `stop`, and `flush` (drains in-flight async chains for tests).

## State

`metadata.openchamber.work`:

- `state`: `open` | `done`
- `openedAt`, `openedBy` (`jev` | `user`)
- `doneAt` once the user closed it
- `suggestDoneAt` while Jev thinks the last turn closed the work out

`metadata.openchamber.reviewOffer`: `{ at }` while Jev thinks the last turn
handed over changes the user could look over. It lives outside `work` so it
needs neither the In work block nor a session in work.

The UI parser is `packages/ui/src/lib/sessionWorkMetadata.ts`; the user's own
Track / Done go through the Host metadata route
(`setSessionWorkState` in `packages/ui/src/sync/session-actions.ts`). Host SQLite
is the metadata authority; execution session metadata is never a fallback.

## Invariants

The Host injects `activity-probe.ts` into turn-end evaluation. It reads the
Canonical session shell snapshot (`/api/agent/v1/sessions/:id/shell/jobs`) and
live subagent roster (`/api/agent/v1/sessions/:id/subagents`, backed by native
`subagents.list`). Only running background shell jobs and non-persisted running
children/descendants count. Foreground shells, ended jobs, unrelated sessions
and persisted roster rows do not establish live activity.

Background evaluation is tri-state: `true` when either source proves work is running, `false` only when both reads succeed and neither shows work, and `null` when unavailable. Shell jobs count only when started in this turn and younger than 30 minutes (`BACKGROUND_SHELL_WAIT_MS`); non-shell jobs and working children have no age limit. Proven background work suppresses `suggestDoneAt` and disables next-step suggestions (`suggestion: false`), even when classification fails. Unknown activity preserves normal classifier behavior. Native async work outside Canonical shell jobs or live subagents is not observed by this probe.
- Jev only opens. Nothing here ever writes `done`.
- Jev reopens a closed session only for a request sent after the user closed
  it (`openByJevPatch` compares the request's `createdAt` with `doneAt`).
- Writes go through `updateSessionMetadata`, which decides the patch inside the
  store's per-session write queue, so a user's Done written a moment earlier
  is seen and kept.
- A turn-end check is bound to its turn: every turn start and new user
  message advances a per-session counter, and a hint is written only if
  the counter is unchanged when the write runs (decided inside the store's
  queue). A late Jev answer about a turn the user already moved past writes
  nothing.
- A turn writes at most one hint: looks done wins over the review offer.
- A hint is current while its time `>= session.time.idle` (the assist's
  freshness rule). This runtime also deletes a hint it wrote when the next
  turn starts; the rule covers hints written by another process.
- Only top-level, unarchived project sessions (`session.rootSessionId === sessionId`, not under `chatRoots`, not `metadata.openchamber.kind === 'review'`) are eligible; known child sessions (`../session-lineage.js`) are skipped before any read or Jev call.
- Each classifier call resolves the session's Host scope first and passes `workspaceId` to `classifierEndpoint`; missing scope never selects a global endpoint. Canonical history pages are chronological, and `Turn.status === 'completed'` establishes a settled answer.
- Every failure (no classification provider, Jev error or timeout, unreadable session) leaves state unchanged and returns `null`, letting session assist proceed normally.

## When Jev is asked

- **On user message (`processCanonicalEvent`):** Listens for `message.created` (`role === 'user'`) and non-idle `session.status` (advances turn counter and retires hints). With `sessionWorkEnabled` and `sessionWorkAutoOpen` on, deduplicates by `messageId` (up to 500 tracked IDs), checks eligibility and that the session is not already `open`, loads up to 3 settled turns (`loadSettledTurns`), and asks Jev `change` (`>= 0.85`) and `toward_change` (`>= 0.9`). If either meets threshold, `openByJevPatch` opens the session (`openedBy: 'jev'`).
- **On turn end (`evaluateTurnEnd`):** Runs one combined Jev call with only applicable questions: `change`/`toward_change` (when `autoOpen` is on and not `open`), `wrap_up` (`>= 0.8`, when `open`), `review_ready` (`>= 0.7`, when `sessionReviewOfferEnabled` is on), and `recap` (`< 0.3` skips recap). `suggestDoneAt` wins over `reviewOffer` within the same turn.
- **Excerpt limits:** `REQUEST_CHARS = 1500` for the request, `ANSWER_EDGE_CHARS = 500` (head + tail) for the answer, and up to 3 earlier settled turns. Do not change question wording or thresholds without re-measuring against held-out sessions.

## Settings

Read from `settings.json` (`OPENCHAMBER_DATA_DIR` or `~/.config/ohpichamber/settings.json`):

- `sessionWorkEnabled`: enables In work and its actions (default `true`).
- `sessionWorkAutoOpen`: enables Jev auto-opening sessions on user messages/turns (default `true`; inert without a classification provider).
- `sessionReviewOfferEnabled`: enables post-turn review offers in Settings → Chat → Session Assistance (default `false`; inert without a classification provider).
- `sessionWorkIncludesPinned`: allows pinned sessions and worktrees in In work (default `false`). Server-wide setting shared across clients.

## Runtime parity

Web, desktop, hosted mobile, and Capacitor all share the server-owned Jev runtime.
## Tests

`state.test.js` (patches, reopen rule, hint lifecycle), `runtime.test.js`
(open on a sent message without Jev, the reopen rule, one handling per
message, ineligible sessions, the combined turn-end
call, the review offer with and without In work and looks done winning over
it, a late answer after the next turn started, never closing, failure as
unknown), plus the gate cases in
`../session-assist/runtime.test.js`, and `updateSessionMetadata` in
`../openchamber-sessions/session-metadata-store.test.js`.
