# Gerrit module

## Ownership

This module implements Gerrit (3.8+) as a source-control provider: instance
validation, username + HTTP password sign-in, remote resolution, REST reads and
writes, and mapping to neutral source-control DTOs plus change-review fields
(`voteLabels`, `submitRequirements`, `revisions`, `localRevision`). It runs
behind `source-control/provider-routes.ts` (HTTP, read-context validation,
`revision` checks, status cache, durable mutation executor). Change-Id trailer
reading lives in `source-control/change-id.ts`; pushing to `refs/for/<branch>`
and fetching `refs/changes/...` live in `git/network-operation-plan.ts`. The UI
renders strictly from the published descriptor (`change`, votes, revisions, push
to create, submit).

## Invariants

- An instance is a normalized origin: HTTPS, or HTTP on a loopback host (local
  `--dev` sites). Sub-path installs are refused because REST paths are
  `<origin>/a/...` and projects `<origin>/<name>`. Every instance comes from an
  account in `section('gerrit')` of `source-control-auth.json`.
- Sign-in uses a Gerrit username and HTTP password (`username` and
  `http-password`). `/auth/token` verifies them via `GET /a/accounts/self`
  (HTTP Basic), rejects accounts without a `username` (`400 GERRIT_ACCOUNT_WITHOUT_USERNAME`),
  then checks `/config/server/version` anonymously (falling back to credentials
  if anonymous reads are refused). Versions below 3.8 fail with
  `400 UNSUPPORTED_PROVIDER_VERSION` before storage. Without credentials
  (capability probes), a refused version read leaves version unknown and
  succeeds. `username` is stored as `login` for re-verification, `loginFor(session)`,
  and Git HTTP auth (`httpsUsername: { kind: 'login' }`).
- Credentials are sent only to `<origin>/a/...` as `Authorization: Basic`;
  anonymous requests never hit `/a/`. URLs are checked against the origin before
  dispatch, and `redirect: 'manual'` treats any 3xx or opaque redirect response
  as an error.
- JSON responses strip Gerrit's leading `)]}'` XSSI line. Errors (plain text or
  JSON `error` field) become `{ status, message }` capped at 500 characters.
  Reads retry `429` and `502` up to 3 attempts; writes never retry.
- `401` invalidates the account (`invalidated` then store invalidation); `403`
  and network errors leave it valid.
- Remotes: HTTPS matches exact authority, HTTP only for loopback HTTP instances,
  SSH (any port, typically 29418) and scp-like remotes match hostname. On
  HTTP(S), a leading `a/` prefix is dropped; over SSH it stays part of the
  path. `{ owner, name }` splits on the last slash (`splitProjectPath` /
  `joinProjectPath` in `source-control/project-path.ts`). Change URLs use
  `/c/{project+}/+/{number}`.
- Bound reads only accept the binding's primary remote project (`404` on other
  projects or mismatched change `project`). Gerrit has no forks
  (`projectUpstream` is never a fork).
- Project id is the full project name; change request id is `<project>#<number>`;
  REST paths use URL-encoded `<project>~<number>` from `project` and `_number`
  (never ChangeInfo `id`, which differs between 3.8 and 3.10). Changes sharing a
  Change-Id match on `change_id`.
- `ChangeRequest` mapping: `draft = work_in_progress`, `private`, `topic`,
  hashtags as read-only `labels`, `head` = current patchset ref
  (`refs/changes/NN/N/P`), `headLabel = Patchset P`, `revisionNumber`, and
  `mergeable = submittable` (open changes only; `mergeableState` `clean` or
  `blocked`).
- Status matches by the local branch tip's `Change-Id` trailer (`change:<id> project:<name>`,
  up to 10 candidates), never by branch name. Cherry-pick tie-breaking: open
  change on the local branch's upstream on the primary remote
  (`git rev-parse --symbolic-full-name <branch>@{upstream}` + `branch.<b>.remote`),
  then open on the project's default branch (`/projects/{name}/HEAD`), then the
  sole open change, then most recently updated open change, then newest merged
  or abandoned change. Missing `Change-Id` returns `changeRequest: null`
  without querying Gerrit. `localRevision.uploadedAs` is the patchset matching
  the local tip commit, or `null`; missing local branches fail the read.
- Open change status and context include `stack` from `/revisions/current/related`,
  reversed bottom-first (`number: null`, `base` = change branch, each `head` =
  layer's current patchset ref), omitting entries without a number or from other
  projects. Single-entry chains yield `null`. Non-401 chain read failures omit
  `stack`; `401` fails the read.
- Context requests `ALL_REVISIONS`, `CURRENT_COMMIT`, `LABELS`, `DETAILED_LABELS`,
  `DETAILED_ACCOUNTS`, `MESSAGES`, `SUBMITTABLE`, `SUBMIT_REQUIREMENTS`. `LABELS`
  is requested alongside `DETAILED_LABELS` because Gerrit 3.8 omits label
  summaries and `reviewers` without it. `voteLabels` expose values, permitted
  values, `blocking`, status (`rejected > approved > disliked > recommended`),
  and non-zero votes. `reviewerStates` derives from `Code-Review` votes (top
  value or `+2` = `approved`, lower positive = `commented`, negative =
  `changes_requested`, zero or missing value = `pending`; `pending_reviewers`
  and `reviewers.REVIEWER` accounts without a vote also read `pending`, one
  entry per account, excluding the change owner; omitted if no `Code-Review`
  label). Change messages map to `issueComments`
  (with `revision`); published inline comments map to `reviewComments`.
  `verdicts` are omitted and `ci` is `null`.
- Files, diff, patch, and file contents resolve for `revision` (patchset commit
  SHA, `404` if not on the change) or the current patchset. Diff comes from
  base64 `/revisions/{rev}/patch` with headers and signature stripped; because
  that endpoint lacks rename detection, renamed files appear as delete + add in
  the patch while the file list reports `renamed` with `previousPath`.
  `/COMMIT_MSG`, `/MERGE_LIST`, and `/PATCHSET_LEVEL` are omitted from file
  lists (`/COMMIT_MSG` remains readable, with no earlier side). Earlier file
  sides use `parent=1`. Files over 5 MiB return `413 file-too-large`.
- Mutation kinds and digests follow `source-control/standard-mutations.ts`:
  `/pr/review` takes `{ votes, body? }` (`change-request-review`) and
  `/pr/merge` takes `{ method: 'submit' }` (`change-request-merge`), both frozen
  in `provider.test.js` and `source-control/mutation-digest-freeze.test.js`.
  Supported routes: merge (submit), ready, draft, review (votes), comment,
  thread reply, state, reviewers. Unsupported routes (`/pr/create`, update,
  labels, thread start, review dismissal, issue routes) return `501`. Votes are
  withdrawn by voting `0`.
- Submit and votes require `target.headSha` (`400` without it; `submit()` also
  enforces it) and verify the current patchset SHA first (`SOURCE_CONTROL_MUTATION_TARGET_MISMATCH`
  on mismatch), posting votes to `/revisions/{sha}/review`. Reconciliation:
  submit checks `status === 'MERGED'`, ready checks `!work_in_progress`, draft
  checks `work_in_progress`, state checks open/abandoned status; votes and
  comments remain `outcome-unknown`.
- Thread replies follow `reviewState` grouping (`in_reply_to` chains share the
  root's file and line). `/pr/thread/reply` posts `{ message, in_reply_to, unresolved }`
  to `/revisions/{headSha}/review` (never `current`), repeating `unresolved`
  from the newest comment so Gerrit does not revert to the root's state. Reply
  writes stay `outcome-unknown` (Gerrit returns no created comment id). Roots
  from older patchsets have no current line, so `reviewState` omits Reply and
  the server refuses replies (`SOURCE_CONTROL_MUTATION_TARGET_INVALID`, `409`).
  `canReply` comes from `capabilities.reviewThreads`; board previews read flat
  `changeRequestContext` comments and are read-only.
- `reviewThreads.resolve` is `false` and `/pr/thread/resolve` returns `501`
  because Gerrit does not persist thread resolution flags sent on reply/root
  reviews.
- Threads rooted on older patchsets stay visible with `outdated: true` and no
  line; only `drafts` and `reviewComments` follow the current patchset. `reviews`
  is omitted.
- Reviewers update as a whole set of numeric account ids from `reviewers.REVIEWER`:
  additions (`POST /reviewers`) then removals (`POST /reviewers/{id}/delete`),
  one call per account. `ReviewerResult.error` returns `400`; reconciliation
  requires an exact set match.
- Reviewer candidates come from owners and reviewers of the project's 25 most
  recent changes.
- A change worktree uses branch `change-<number>`, the current patchset ref as
  `headRef`, `same-repository`, and `<origin>/a/<project>`.
- List filters: `open = status:open`, `closed = status:closed`,
  `merged = status:merged`; `created = owner:self`,
  `reviewRequested = reviewer:self -owner:self`, `assigned = attention:self`;
  numeric queries match change number, others match quoted `message:`. Pages use
  20 changes with offset `S` while `_more_changes` is set.
- Upstream lookup (`<branch>@{upstream}`) rejects option, range, and revision
  syntax so `rev-parse` receives one branch argument.
- Tracking refs strip the full configured remote name (remote names may contain
  slashes).
- Branch collections paginate until complete; hitting the collection bound
  (2000 items) fails the read rather than returning a truncated list.
- Live summaries omit unreadable individual changes (`unknown` state) and fail
  the whole read on `401`.
- Linked reads may select a project outside the binding's primary project;
  ordinary bound reads reject other projects.
- Change timelines always describe the current patchset even when viewing an
  older revision's diff.
- Published messages and inline comments cannot be edited or deleted through
  this provider. Only the viewer's own drafts can change.
- Discarding a review deletes draft comments individually; failures leave
  remaining drafts intact for retry.

## Enterprise mode

User-initiated Gerrit actions toward a connected origin are outside enterprise
mode gating.

## Gerrit 3.8 / 3.10 API behavior

- ChangeInfo `id` is `project~branch~Change-Id` on 3.8 and `project~number` plus
  `triplet_id` on 3.10; 3.8 omits `current_revision_number` (derived from
  `revisions`) and omits label summaries under `DETAILED_LABELS` alone.
- Review responses include `change_info` on 3.10 and omit it on 3.8 (accepted
  either way unless `error` is present). Unknown reviewers return a `ReviewerResult`
  with `error` under `400` on 3.10 and `200` on 3.8.
- `/revisions/{rev}/patch` and `/files/{path}/content` return base64 text without
  the XSSI prefix for `Accept: text/plain` (`x-fyi-content-encoding: base64`).
  File statuses are `A`, `D`, `R` (with `old_path`), or omitted for modified.
- Common Gerrit errors: `401 Unauthorized`, `404 Not found: <project>~<number>`,
  blocked submit `409 Failed to submit N changes...`, `409 change is not work in progress`,
  and `400 Comment size exceeds limit` above 16,384 characters.
- Push options `%topic=`, `wip`, `private`, and `t=` are supported via the
  network operation route; missing `Change-Id` trailers or pushes to closed
  changes fail at the remote.

## Limitations

- Loopback HTTP Git transfers (worktree creation and review push without TLS),
  LFS over loopback HTTP (`GIT_ALLOW_PROTOCOL=https` in `git/network-operations.ts`),
  non-`MERGED` submit states (`SUBMITTED`), newer Gerrit authentication tokens,
  SSH daemon transfers on port 29418, and proxies blocking anonymous
  `/config/server/version` are unverified or unsupported.
- `.gitcookies` and `googlesource.com`-style hosts (where the review host
  differs from the Git host) are unsupported.
- Editing a change's description (`/pr/update` via `PUT /changes/{id}/message`)
  is omitted (`501`) because it creates a new patchset.

## Registration

Gerrit is registered in `BUILT_IN_DESCRIPTORS` (`source-control/provider-descriptors.ts`)
and `BUILT_IN_LOADERS` (`source-control/provider-registry.ts`) after GitHub,
GitLab, and Gitea so older-server fallbacks keep the leading entries. Submit and
votes digests are frozen in `provider.test.js` and
`source-control/mutation-digest-freeze.test.js`; `source-control/provider-routes.gerrit.test.js`
exercises all routes through the shell.

## Decisions

### Why wire values retain their JSON type

The REST client parses JSON without per-endpoint runtime validation, so mapper
inputs preserve the JSON schema types until individual checks extract fields:
- `ChangeRequestRevision` timestamps and local-tip SHAs can be `null` here; the
  provider publishes a frozen mutation-route collection.
- `client.ts` passes explicit `body: undefined` on bodyless fetch calls and omits
  `GerritRequestError.status` when no status exists.
- Published comment copies preserve own `__proto__` properties without mutating
  the object prototype; null drafts reject before sending deletions.

### Why optional property probes retain their runtime checks

Dictionary lookups keep `Array.isArray` and `Object.hasOwn` checks so lookup
names cannot select inherited `Object` properties; string, integer, and object
guards validate provider JSON and Git output before mapping.

### Why Gerrit defaults remain explicit

- The 16 KiB comment limit matches Gerrit's [`change.commentSizeLimit`](https://gerrit-review.googlesource.com/Documentation/config-gerrit.html#change.commentSizeLimit) default.
- [Related changes](https://gerrit-review.googlesource.com/Documentation/rest-api-changes.html#related-change-and-commit-info) omit work-in-progress status, so stack layers retain `draft: false`.
- `redirect: 'manual'` rejects opaque redirect responses alongside 3xx responses before reading the body.

### Why writes are sent once and not retried

A write returning `502` may already have succeeded on Gerrit; the durable
executor handles uncertain outcomes, whereas client retries risk duplicate writes.

### Why reconciliation requires evidence and not a matching value alone

A matching vote can predate the call and comment creation returns no id, so
votes and comments remain `outcome-unknown`. Reviewer reconciliation requires an
exact set match because concurrent edits can change membership in either
direction.

### Why one resource service per session and not per operation

One client serves a session's reads, target resolution, and provider calls so
errors retain the acting account identity for `401` invalidation.

### Why the icon uses fewer lines than the original logo

A 24x24 icon with one removed line and one added line matching sibling provider
line weights stays legible at 16 px.

### Why a fetch client and not a Gerrit SDK

Plain `fetch` avoids adding an SDK dependency and gives exact control over
redirects, retry policy, credential scoping (`/a/...`), XSSI prefix stripping,
and plain-text error parsing.

### Why status reads the Change-Id and not the branch

Gerrit changes target `refs/for/<target>` and match via the commit's `Change-Id`
trailer rather than the local branch name.

### Why cherry-picks are chosen by tracked branch first

Because one `Change-Id` can span multiple target branches, the local branch's
configured upstream selects the intended change before falling back to the
default branch and recency.

### Why votes are pinned to the read patchset and not `current`

Posting to `revisions/current/review` would vote on an unreviewed newer
patchset, and Gerrit accepts votes on older patchsets without copying them
forward. Checking the current SHA first and posting to that SHA turns races into
target mismatches.

### Why candidates come from recent changes

Gerrit exposes no readable project-member list for normal users, and instance
account search can enumerate unrelated accounts; owners and reviewers of the 25
most recent changes reflect active reviewers.

## Review drafts

A review holds the viewer's draft comments. `/pr/review` always sends
`drafts: PUBLISH_ALL_REVISIONS` (`publishDrafts: true` publishes drafts with no
votes). Old file sides come from `PARENT`. Threads follow `in_reply_to` from
published comments; threads or drafts rooted on older patchsets stay visible
without a diff line and without a reply control.
