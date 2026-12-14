# GitHub module

## Purpose

This module owns GitHub authentication, Octokit access, repository resolution, PR status resolution, and source-control resources/mutations for `github.com` and GitHub Enterprise.

## Entrypoints and structure

GitHub sits behind the shared source-control route shell (`../source-control/provider-routes.ts`), which owns `/api/source-control/github/*` HTTP routing, read-context validation, the status cache, the durable mutation executor, and error mapping.

- `descriptor.ts`: static, SDK-free descriptor (host-form instances, capabilities, transport username `x-access-token`, client presentation, and declarative `routeAliases` under `/api/github/*`).
- `provider.ts`: lazy provider loaded through the provider registry (`createProvider`); keeps per-session Octokit instances private to this module, exposes neutral transport credentials, enterprise instances, connected accounts, and live summaries.
- `accounts.ts`: per-instance auth status (`SourceControlAuthStatus`), device flow, PATs, `gh` switch activation, and account removal.
- `auth.ts`: `github.com` token store (`github-auth.json`), enterprise routing to `source-control-auth.json`, multi-account storage, client ID, and scope resolution.
- `device-flow.ts`: OAuth device flow against `github.com`.
- `gh-config.ts`, `gh-cli-credential.ts`, `gh-cli-logins.ts`, `host-trust.ts`: `gh` CLI config discovery, host-scoped token/login caching, and host trust gates.
- `api-host.ts`, `octokit.ts`, `rate-limit.ts`, `contracts.ts`: Octokit factories (`getOctokitOrNull`, `getOctokitForAccountId`), ETag response caching, and rate-limit cooldowns.
- `repo/index.ts`, `repo/fork-detection.ts`: remote parsing, SSH alias resolution, and fork-network metadata (`repo/DOCUMENTATION.md`).
- `resources.ts`, `pull-context-reads.ts`, `context-cache.ts`, `context-reviewers.ts`, `mappers.ts`: bound reads, 30 s pull-context cache, and strict payload-to-DTO mapping.
- `pr-status.ts`, `pr-summaries.ts`, `checks-summary.ts`, `pull-stack.ts`, `reference-search.ts`, `detail-query.ts`, `references.ts`, `reference-links.ts`: PR branch discovery, batched live summaries, CI rollup checks, GraphQL stacks, reference picker/detail queries, and cross-references.
- `mutations.ts`, `mutation-routes.ts`, `mutations-change-request.ts`, `mutations-items.ts`, `mutations-labels.ts`, `merge-follow.ts`, `merge-when-ready.ts`, `record-kinds.ts`, `people.ts`: durable mutations, preflight, reconciliation, async/queue merge following, and repository people lists.
- `review-draft.ts`, `review-summaries.ts`, `reviewer-states.ts`, `review-dismiss.ts`, `review-thread-actions.ts`, `viewer-access.ts`: pending review drafts, review rosters, dismissal, and GraphQL thread actions.
- `change-request-patch.ts`, `media.ts`: PR diff/file side loading and private Markdown image/video streaming.

## Public exports

### Auth (`auth.ts`)

- `getGitHubAuthForHost(host)` returns the active credential for `github.com` (from `github-auth.json`) or a named enterprise host (from `source-control-auth.json`), caller-scoped so `github.com` tokens never leak to other hosts.
- `getGitHubAuthByAccountId(credentialId, revision?)` performs exact valid credential lookup with optional revision pinning and no active-account or CLI fallback, keeping `credentialId` separate from `providerUserId`.
- `setGitHubAuthForHost(host, credential)` / `setGitHubAuth(...)` / `activateGitHubAuth(accountId)` save or activate a credential and clear `github.com` `gh` CLI activation when saving/activating on `github.com`.
- `isGhCliActiveForHost(host)` / `setGhCliActiveForHost(host, active, login?)` / `getGhCliLoginForHost(host)` / `isGhCliDisabledForHost(host)` manage per-instance `gh` switches (`settings.json` for `github.com`, `source-control-auth.json` per enterprise host). Omitting `login` keeps the existing pin; `null` follows `gh`'s active account. `POST /auth/cli` toggles enterprise hosts; `POST /auth/gh-cli` toggles `github.com`.
- `markGitHubAuthAccountInvalid(accountId)` marks a credential invalid while retaining its metadata; `removeGitHubAuthAccount(accountId)` deletes a single account.

### Device flow (`device-flow.ts`)

- `startDeviceFlow({ clientId, scope, fetch, timeoutMs })` requests a device grant with a bounded non-redirecting request.
- `exchangeDeviceCode({ clientId, deviceCode, fetch, timeoutMs })` polls server-internally; the raw provider device code never crosses HTTP.

### Octokit and `gh` CLI (`octokit.ts`, `gh-cli-credential.ts`, `gh-cli-logins.ts`)

- `getOctokitOrNull(host)` returns the active Octokit scoped to `host` (caches and rate-limit cooldowns are keyed by host) or `null` if the host fails the trust gate.
- `getOctokitForAccountId(accountId)` resolves an exact persisted or `#cli:` Octokit with credential revision and provider-user identity, with no fallback. `<host>#cli:<id>` resolves only while that host's `gh` switch is active and `gh` holds that login; otherwise it returns `null` (routes answer `401 SOURCE_CONTROL_ACCOUNT_UNAVAILABLE`).
- `getGitHubCliCredential(accountId, revision?)` returns the same consented `#cli:` account shaped as a credential record (`credentialRevision: 1`) for Git transport (fork PR worktrees, managed clones, credential helper).
- `getGhCliToken(host, login?)` runs `gh auth token` (passing `--user <login>` when named, `GH_HOST` pinned to `host`). Answers are cached per host and case-folded login (stamped by `ghConfigDir()` + `hosts.yml` `mtimeMs:size:ino`, 5 min for tokens, 30 s for missing tokens, invalidated on `401` via `forgetGhCliToken`). Concurrent callers share one lookup; process/start/timeout failures are never cached, while non-zero `gh` exits cache as "no token".
- `readGhCliLogins(host, { createOctokit })` / `findGhCliLogin(host, accountId, { createOctokit })` enumerate logins from `hosts.yml` (`user` and `users`) plus any `GH_TOKEN` override (`selector: null` for `gh`'s unnamed default/active login or `GH_TOKEN`, stored login name otherwise, deduplicated by GitHub user ID). Identity results cache until `hosts.yml` changes (5 min complete, 30 s incomplete). `401` or missing tokens omit that login; network/5xx/rate-limit errors omit it from uncached listings and cause `findGhCliLogin` to throw for the missing ID. `storedGhLogins(host)` in `host-trust.ts` reads `hosts.yml` without running `gh` or network calls.

### Repo (`repo/index.ts`)

- `parseGitHubRemoteUrl(raw)` parses SSH (`git@host:owner/repo`, `ssh://git@host/owner/repo`) and HTTP(S) remotes into `{ owner, repo, host, url }`.
- `resolveGitHubRepoFromDirectory(directory, remoteName)` resolves local remotes; untrusted hosts return `{ repo: null, remoteUrl }`. SCP remotes using SSH aliases resolve their effective `HostName` via `ssh -G` (`../git/ssh-host-alias.ts`) and accept the alias only when the target host is trusted.

## Host trust

- `api-host.ts` maps the bound host to its REST root: `api.github.com` for public GitHub, `api.<tenant>.ghe.com` for Enterprise Cloud, and `<host>/api/v3` for Enterprise Server. This is routing, not trust. Cloud API cooldowns belong to the web tenant. A Cloud SSH remote may use its tenant name as the SSH user, checked against the resolved host even for SCP aliases.
- Pull and issue search hits must match both that API root and a complete owner/repository pair in the network. Branch-search misses use the same owner/repository scope.

- `github.com` and `process.env.GH_HOST` are always trusted. Any other host is trusted only if `gh` `hosts.yml` has a login for it (`oauth_token`, bare `user`, or non-empty `users` map) or a per-host PAT is stored (`isTrustedGitHubHostOrStored` async; `isTrustedGitHubHost` sync env/gh-only).
- `ghConfigDir()` in `gh-config.ts` selects the first non-empty path in `gh`'s order (`GH_CONFIG_DIR`, `$XDG_CONFIG_HOME/gh`, `%APPDATA%/GitHub CLI`, `~/.config/gh`) with no fallback if unreadable or malformed.
- Enforcement is two-layer: `resolveGitHubRepoFromDirectory` rejects untrusted hosts before remote ranking (`repo: null`), and `getOctokitOrNull(host)` re-checks before token lookup.
- `listTrustedGitHubHosts()` enumerates `GH_HOST` and `hosts.yml` hosts so `GET /api/source-control/github/auth/status?instance=<host>` exposes enterprise `<host>#cli:<id>` accounts without a `github.com` OAuth account.

## Authentication

- `GET /api/source-control/github/capabilities?instance=<host>` reports device flow + `gh` CLI for `github.com` (`pat: { available: false, reason: 'unsupported' }`) and PAT + `gh` CLI for enterprise hosts (`device: { available: false, reason: 'invalid-client' }`, `pat: { available: true }`).
- `POST /api/source-control/github/auth/token?instance=<host>` verifies an enterprise PAT via `users.getAuthenticated()` pinned to `host`, stores it in `source-control-auth.json` (which marks that host trusted), and rejects `github.com` PAT entry. Invalid tokens return `401 INVALID_TOKEN`.
- On enterprise hosts, `<host>#cli:` accounts stay inactive until `setGhCliActiveForHost` enables the switch. While inactive, `auth/status` reads only `hosts.yml` and emits placeholder ID `0` (never running `gh` or hitting the host); activating that placeholder turns the switch on.
- Multi-login hosts list every `gh` login as its own `<host>#cli:<id>` row (`usable: true`) once the instance's `gh` switch is active. Activating a non-default row pins `cliLogin`/`ghCliLogin` to its `selector`; activating `gh`'s active login or `GH_TOKEN` clears the pin. While the switch is off, `github.com` lists only `gh`'s active login as an offer row, and when `ghCliDisabled` is set it reads `cli.available` from `hosts.yml` or `GH_TOKEN`/`GITHUB_TOKEN` without spawning `gh`.
- Auth responses use `SourceControlAuthStatus` (`{ provider, instance, status, connected, user, scope, accounts, cli }`).

## Auth storage and config

- `github.com` OAuth accounts live in `~/.config/ohpichamber/github-auth.json` (or `$OHPICHAMBER_DATA_DIR/github-auth.json`, path resolved at module load; file mode `0o600`, atomic writes). Version 3 adds `cliLogin` only when a login is pinned; v1/v2 flat files migrate into `github.com` on first write.
- Enterprise PATs and per-host `gh` settings (`activeCredentialId`, `credentials`, `cliDisabled`, `cliActive`, `cliLogin`) live in `source-control-auth.json` (resolving `OHPICHAMBER_DATA_DIR` at call time and sharing `source-control-auth.json.lock`). `github.com`'s `ghCliActive`, `ghCliDisabled`, and `ghCliLogin` live in `settings.json` (also module-load path).
- Resolution order: client ID (`OHPICHAMBER_GITHUB_CLIENT_ID` → `settings.json` → default); scopes (`OHPICHAMBER_GITHUB_SCOPES` → `settings.json` → default).
- New credentials use opaque `occred:v1:github:<uuid>:r1` IDs with separate `providerUserId` (`<host>#<userId>`). Legacy migrated entries keep their provider-user ID as credential ID for `ocgit:v1` transport compatibility; explicit transport saves write `ocgit:v2` with credential revision.
- Provider `401` responses invalidate only the acting account; network errors and `403` leave account validity unchanged.

## HTTP routes

- The shared route shell serves `/api/source-control/github/*` with neutral DTOs carrying their source `instance`.
- `descriptor.routeAliases` exposes `/api/github/*` account aliases, `/auth/gh-cli` → `/auth/cli`, `410 SOURCE_CONTROL_CONTEXT_REQUIRED` for retired `/api/github` PR/repo/issue/pull-context routes, and `410 SOURCE_CONTROL_ACCOUNT_CONTEXT_REQUIRED` for `/api/github/me`. Requests without `instance` default to `github.com`. `/auth/accounts` returns the token-free persisted account inventory. The descriptor publishes `absoluteProjectUploads: true` beside `projectUploads`, marking this provider's attachment URLs as absolute for the shared UI.
- **Device flow:** Start returns `{ flowId, userCode, verificationUrl, expiresIn, interval }` while keeping the provider device code and client ID process-local. `pending`/`slow_down` keep `flowId` pollable; terminal states consume it (`410` on restart/unknown/consumed ID; `409` on concurrent polls).
- **Bound reads:** Canonical issue, upstream, branch, and pull reads require repository binding validation (`501` if absent) before credential lookup, network resolution, or cache reads. Invalid/missing accounts return `401`; `403` and network failures propagate with GitHub's status without invalidating the account.
- **Uploads (`GET /uploads/:secret/:filename`):** Streams private Markdown images/videos from `media.ts`. Accepts only HTTPS URLs on the bound instance's hosts; translates repository `blob`/`raw` and `raw.githubusercontent.com` URLs to the Contents API (trying slash-containing ref prefixes in turn on `404`), fetches `user-attachments/assets` on `github.com` with the token, and leaves signed `private-user-images.githubusercontent.com` URLs untouched. Repository links must match the preview's `owner`/`repo` (checked against the checkout's network unless `linked`). Generic content types are sniffed from initial bytes (requiring whole-file read without `Range`); only raster images and video are served with `nosniff` and sandboxing CSP, following one redirect without credentials. Request timeout stops once headers arrive.
- **Pull reads:** Open pull status reads merge permission alongside CI. After the pull itself, context reads issue comments, review comments, files, checks, optional diff and reviews concurrently. Required failures surface in that order, regardless of completion order. CI details start only after this step succeeds.
- **Caching:** `GET /pr/status` uses the shell's 90 s cache (`../source-control/status-cache.ts`). Pull context caches for 30 s (`context-cache.ts`; detail-inclusive cache entries also serve detail-free requests). Discovery and repo metadata caches (`pr-status.ts`, `repo/fork-detection.ts`) also key by account and credential.
- **Canonical mutations:** Validate binding context before credential, Git, cache, or provider access; never accept client-supplied `providerAccountId` (derived server-side from the resolved credential). Terminal durable records replay after exact credential/revision lookup without provider preflight (changed input, credential, revision, or binding authority conflicts). Running records reconcile lazily without repeating writes. Provider `4xx` rejections are definite failures (`403`/`404`/`405`/`409`/`422` during preflight or write return GitHub's reason under `SOURCE_CONTROL_MUTATION_REJECTED`, persisting only status/code); `5xx`/transport failures after dispatch stay `outcome-unknown`. Titles, bodies, and raw payloads are never persisted or logged.
  - Lock exclusion and orphan recovery follow `../source-control/DOCUMENTATION.md#cross-process-locks-and-recovery`.
  - Successful non-replay mutations invalidate status cache entries for that account+repo and pull-context entries across linked worktrees sharing credential, repo ID, binding revision, and primary remote; list/history/search-miss invalidation scopes to the repo. In-flight reads started before invalidation do not refill dropped cache entries.
- **Mutation routes and reconciliation:**
  - `/pr/comment`, `/pr/review` (`approve` or `request-changes` pinned to `headSha`; `request-changes` requires text), `/issues/comment` (rejects PR numbers): reconcile as `outcome-unknown`.
  - `/issues/update` (rejects PR numbers) and `/discussions/update` (GraphQL `updateDiscussion`): replace title and body (`viewerCanUpdate`, full body in detail, list body truncated at 20,000 chars); reconcile `succeeded` only on exact title+body match.
  - `/pr/comment/update|delete`, `/issues/comment/update|delete`, `/discussions/comment/update|delete`: preflight comment ownership against the target (`issues.getComment` `issue_url` or GraphQL discussion node), emit `canUpdate`/`canDelete` on conversation comments (not review-thread comments), reconcile edits on exact match and deletes on `404`/null node.
  - `/pr/base`, `/pr/update-branch` (`expected_head_sha`), `/pr/rebase` (GraphQL `updatePullRequestBranch(updateMethod: REBASE)` with `expectedHeadOid`): `branchWriteAccess` requires `ADMIN`, `MAINTAIN`, or `WRITE` (`TRIAGE` grants `writeAccess` for labels/assignees only). Update-branch and rebase run asynchronously on GitHub and stay `outcome-unknown` on reconciliation even if head moves.
  - `/pr/thread/reply` and `/pr/thread/resolve`: preflight thread membership on the target PR (`SOURCE_CONTROL_MUTATION_TARGET_INVALID` if mismatched); GraphQL `200` errors map to `422`. Detail queries (`detail-query.ts`) fetch review threads separately so unsupported fields (e.g., `isOutdated` on older GHES) leave comments/checks/stack intact and set `threadsUnavailable: true` (or `readFailed` in `GET /pr/review/state`). Thread actions follow each thread's `canReply`/`canResolve`.
  - **Review roster and dismissal:** `review-summaries.ts` runs alongside detail/context queries (`reviews(last: 100)`, `latestOpinionatedReviews(first: 100)`, `latestReviews(first: 100)` merged by `databaseId`, newest first). Failures, paginated `latest*` connections (> 100 reviewers), or unparseable non-empty sets omit `reviews` and `reviewerStates`. `reviewerStates` prioritizes newest opinionated reviews (`APPROVED`, `CHANGES_REQUESTED`), ignoring later `COMMENTED`/`PENDING`; dismissed reviews reset the author's opinion to `pending` (UI displays `Dismissed` from `reviews[0]`); team requests are omitted from `reviewerStates`.
  - `/pr/review/dismiss` (`reviewId`, `message`; rejects `dismissed: false` since GitHub has no undismiss API) calls `pulls.dismissReview` and reconciles by reading `pulls.getReview` for `state === 'DISMISSED'`. `canDismissReviews` requires `ADMIN`/`MAINTAIN`/`WRITE` on an open PR.
  - **Review drafts:** `GET /pr/review/state` reads the viewer's single pending review plus up to 1,000 open threads (`truncated` if exceeded; outdated threads stay on the board with `outdated: true`). `/pr/review/comment` creates a pending review on `headSha` if needed and adds a thread (single line, range via `startLine`, or file-level); `/pr/review/comment/update|delete` validate viewer pending ownership; `/pr/review/discard` deletes the pending review; `/pr/review` submits any pending review via `submitPullRequestReview` (reusing the draft's original commit for `comment` verdicts). All draft mutations reconcile as `outcome-unknown`.
  - `/pr/state` and `/issues/state` (refuses PRs with `409`): `/issues/state` supports `reason: 'completed' | 'not_planned'` (`duplicate` counts as `not_planned`; disallowed on reopen or `/pr/state` with `400`) and reconciles both state and close reason.
  - `/pr/labels`, `/issues/labels` and `/discussions/labels` accept disjoint `add` and `remove` name lists. If either is present, only that delta is written and reconciled. An interrupted sequence after a successful write stays `outcome-unknown`. A legacy `labels`-only body still replaces the set and requires exact reconciliation. Reference queries read up to 100 labels per item.
  - `/pr/reviewers`, `/issues/assignees`: deduplicated, sorted sets; reconcile only on exact set match. `GET /references/labels` and `/references/reviewers` fetch one page of 100 (`?role=assignee` fetches all pages). Issue detail reads `assignees(first: 30)` and `writeAccess` (`Triage`+); checks summary in detail omits closed/merged PRs.
- **Auth removal (`DELETE /auth`):** Requires exact `accountId` (`400` if missing); reconciles repository bindings before deleting the credential.

## Rate limiting

- GitHub rate limits surface as thrown `403`/`429` (`rate-limit.ts`, no Octokit throttling plugin). `noteGitHubRateLimit`/`noteIfGitHubRateLimit` records a cooldown per host (`github.com` and `api.github.com` share one key) from `retry-after`/`x-ratelimit-reset` headers (default 60 s, capped at 15 min); when the host is not passed it is derived from the error's request URL.
- `isGitHubRateLimited(host)` short-circuits status/summary reads on that host until the cooldown passes; rate-limited reads surface as transient failures the shell serves from last-known status or `503`, so a burst does not pile more failing calls onto an instance. Enterprise instance cooldowns never pause `github.com` polling or vice versa.
- A GraphQL `RATE_LIMITED` error (HTTP 200) records the same shared cooldown as a REST `403`/`429`.

## Batched live summaries

- `fetchPrSummaries` (`pr-summaries.ts`) reads live state for PRs/issues/discussions already known by number (at most `MAX_SUMMARY_REFS = 100` refs) for the tracked-items service; it has no route of its own. Refs are grouped by `host` (missing means `github.com`); each group is read with its own Octokit and rate-limit gate, a host without a trusted credential is skipped rather than failing the batch, and `connected` is true when at least one group had an Octokit. `auth.resolveAccount` honors `orCurrent` for these live summaries only (a bound branch whose account is gone falls back to the host's current account); bound route reads never fall back and answer `401`.
- One GraphQL document per 25 PRs, read sequentially; each alias reads state, draft, title, head SHA, base branch (so a retargeted PR reaches status within one follow), `mergeable`, `mergeStateStatus`, and up to 100 check contexts of the head commit. Checks go through the same summarizer as the REST routes (`checks-summary.ts`), counting check runs and commit statuses together and ignoring superseded failed runs; a not-yet-reported required context (`EXPECTED`) counts as nothing. Do not switch to the rollup `state`/`checkRunCountsByState`: both still count a failed run a later re-run superseded.
- A PR GitHub cannot resolve is omitted from `summaries` (absence means unknown, never closed); partial GraphQL answers keep resolved aliases. A ref with `queueRemoval: true` (set only by an active PR wait) also reads its latest `REMOVED_FROM_MERGE_QUEUE_EVENT` as `latestQueueRemoval` — `null` for a confirmed empty timeline, absent when the timeline is unavailable. When GitHub rejects the whole document with errors and no data, or answers `502`/`504`, the chunk is re-read without the timeline so the summaries survive.

## Reference picker lists

- `GET /references` answers one page (30) of issues/PRs/discussions across the repo network (origin plus parent/source) with the read context's account: `{ connected, repo, items, cursor, hasMore, total }`; `repo: null` means no GitHub remote. Items carry state, author, labels, comment count, body cut at 20,000 chars (`bodyTruncated`), and for PRs draft/head/base/head repo with `cloneUrl` for fork worktrees.
- `POST /references/across` accepts `{ contexts, kind, state?, people?, query?, cursor? }` for at most 100 unique directories. Every context passes binding validation before account lookup or repo resolution; a repository is read only with its folder's validated account and searches group by account, never combining repos across accounts. Chunks of 40 repositories run at most 4 searches concurrently; every page merges newest-`updatedAt`-first across all searches through a strictly parsed base64url cursor pinned to the ordered accounts, binding authority, and filters (a mismatched cursor is `400`). `repositories` reports each requested folder as `included`/`no-repo`/`disconnected`/`invalid-context`/`error`; folder and account failures retain successful siblings, while a rate limit fails the whole request with `503`.
- `state` (`open` default, `closed`, `merged`, `all`) and `people` (`any` default, `assigned`/`created`/`reviewRequested` mapped to `@me` qualifiers) combine with user text appended as-is; state and sort qualifiers are added only when the text sets none. Label filters are AND-ed as quoted `label:"<name>"` qualifiers (dropped entirely for discussions, which have categories not labels; REST issue lists send them comma-joined instead).
- The pull board list (`/pulls/list`) reads REST `pulls.list` once per repository for a plain open/closed/all state without text or labels (search would lag a write just made); everything else uses search. `merged`, people, text, and labels always search.
- A pasted `#123`, `123`, or issue/PR link on the checkout's host skips search and reads that number directly in every network repo (a link: only its own repo). A link counts only when its full hostname matches the connected instance (`reference-links.ts`; `www.github.com` aliases public GitHub alone). In across-search a recognized link queries only the account groups on its host.
- Review-thread comments carry `excerpt` (`{ startLine, lines }`): the new-side lines the comment sits on, cut from its `diffHunk` (`reviewCommentExcerpt`; outdated comments read their original range); a hunk not covering the range or a range over 200 lines leaves it out.
- `GET /references/detail` adds for one item the newest 50 comments (oldest first) plus, for a PR, reviews, review line comments, newest 50 commits with `commitTotal`, size, and review decision. These stay off the page query because page-size review+check reads exceeded GitHub's 10 s search timeout. With `references=1` the detail also carries cross-referencing items (`references.ts`, `timelineItems(itemTypes: [CROSS_REFERENCED_EVENT], last: 20)` in its own query).
- `GET /references/status?pulls=owner/repo#n,...` answers mergeability and checks for at most 30 PRs from `fetchPrSummaries` so the picker and sidebar color a PR the same way; mergeability is most of its cost, so it is a separate request after the page.
- Picker failures are errors, never empty pages; GraphQL `RATE_LIMITED` records the shared cooldown and answers `503`.

## Discussions

- The descriptor declares `capabilities.discussions` with `urls.discussion` (`/{owner}/{repo}/discussions/{number}`); discussions live in GitHub's GraphQL API only, so every read and write goes through it, covered by the `repo` scope.
- `kind=discussion` list/search runs `search(type: DISCUSSION)` with `state` `open`/`closed`/`all`/`unanswered` (`is:open is:unanswered` only counts in answerable categories) and `people` `any`/`created`. Items add `state` (`open`/`resolved`/`outdated`/`duplicate`), `answered` (null outside answerable categories), `upvotes`, `locked`, and `category { name, emoji, answerable }` (emoji read from `emojiHTML`, dropped when not plain text).
- Detail answers the newest 50 comments (oldest first), each a thread `{ id, canReply, replies }` of its first 50 replies, plus `answer: { chosen, canChange }` in answerable categories and `discussion: { canComment, canClose, canReopen }` permissions; a locked discussion takes comments only from someone who may update it.
- Writes: `/discussions/comment` (`body`, optional `replyTo` top-level comment id), `/discussions/state` (close with reason `resolved`/`outdated`/`duplicate` or reopen), `/discussions/answer` (mark/unmark), `/discussions/labels` (name delta or whole set). Every write resolves the discussion by number first (no node IDs in records); a named comment must belong to that discussion and a reply must target a top-level comment, else `SOURCE_CONTROL_MUTATION_TARGET_INVALID` before any write.

## Shared client state

The client store is `useGitHubPrStatusStore` (provider-neutral despite the transitional name; contract owned by `packages/ui/src/stores/DOCUMENTATION.md`). Facts this module relies on:

- Entries key by runtime, provider instance, account, repository, binding revision, directory, branch, and primary remote; requests deduplicate by that signature so sidebar and Git view share one read.
- Nothing polls: a watched branch reads on watch start, retries after 2 s and 5 s while no PR is known, and re-reads when an agent turn finishes in its directory or when the window regains focus with an answer older than 60 s. Non-forced refreshes (failures included) keep a 90 s TTL; forced user actions bypass it.
- The status cache persists in `localStorage` as `ohpichamber.source-control-status` for 12 hours, accepted on hydration only when every authority dimension matches the embedded identity (the older `ohpichamber.github-pr-status` key is read as fallback). Open PRs are followed server-side as tracked items, so their state and checks arrive pushed.
- Sidebar rows are not watched individually; the tracked set is the visible worktree branches (at most 50 directories) read through `refreshTargets` under each binding's read context.

## Merge follows and auto-merge

- `merge-follow.ts` owns user notifications for merges initiated here, independent of agent `pr.watch`. A successful `queued`/`auto-merge`/`merging` receipt registers server interest in `github-merge-follow.json` (mode `0600`, atomic writes, at most 200 active entries, surviving restarts; malformed entries drop individually, an unreadable file blocks replacement writes, failed writes restore the prior in-memory snapshot). Replay receipts do not restart follows. The serialization queue tail swallows rejected operations only so the chain itself stays usable, and because fire-and-forget triggers (the tracked-items subscription, the cancel-release closure) hand their failures to no one, the tail logs exactly one warning per failure — the in-memory change was already rolled back — so a follow dropped by the queue is never silent.
- Follows notify on merged, closed, leaving both queue and auto-merge, and checks becoming failing (including a failure on a new head). A terminal state wins over simultaneous queue disappearance and ends the follow; removal and failing checks leave it active until merged/closed. A cancel made here ends the follow without a removal notification (`onMutationStarting` runs before the provider write). Unknown reads and reads begun before the merge request never imply removal.
- Live summaries carry `isInMergeQueue`, `mergeQueueEntry { state, position }`, and `autoMergeRequest { enabledAt, mergeMethod }`; the shared cancel action dequeues and disables any auto-merge through the same durable merge route with `cancel: true` (a digest distinct from merging). Reconciliation reads waiting state before claiming a lost enable/cancel succeeded.
- After a refused or failed async merge, `merge-when-ready.ts` reads GitHub's authoritative state: an open, unchanged, non-conflicting PR in `BLOCKED`/`UNSTABLE` whose target branch has no merge queue gets auto-merge enabled with the selected method and `expectedHeadOid`; a queue branch keeps the async queue path. Authentication failures, moved heads, conflicts, and unreadable state never become auto-merge requests.
- Merge-permission refusals (`403` non-rate-limit from `getCollaboratorPermissionLevel`) are remembered for 5 minutes per host/account/credential revision/repository (`CAN_MERGE_REFUSAL_TTL_MS`, at most 1000 entries with oldest-first eviction) to suppress log noise; rate limits are never stored as refusals, a successful check clears the entry, and a new credential revision bypasses an old refusal.

## PR integration overview

- UI status reads resolve the repository binding and send its read context to `GET /api/source-control/github/pr/status` (the shell validates context before credential lookup).
- `resources.changeRequestStatus` delegates to `resolveGitHubPrStatus(...)` in `pr-status.ts`, enriching the best-matching PR with checks, mergeability, and permission flags as a `ChangeRequestStatus`.

## Stacked pull requests

- `references/detail` (`fetchPullStack`, separate GraphQL query so older GHES without `stackEntry` fails only stacks) and `pulls/context` return `{ number, base, layers }` bottom-first (`null` if unstacked, omitted on error). Default branches never act as stack layers.
- Merges prefer `PUT /pulls/{n}/merge-async` with `bypass_rules: true` and follow for up to 20 s (`{ merged: true }`, `{ merged: false, outcome: 'queued' | 'merging' }`, or error); `404` falls back to `PUT /merge`. Failed follow-up reads after accepted async merges leave status pending for live polling.
- Creating a PR targeting another open PR's branch joins or creates a stack (`POST /stacks/{n}/add` or `POST /stacks`), setting `stacked: true` (or `false` if refused). Interrupted creates reconcile stack membership idempotently.
- Rebase-stack is not automated via API (rebasing layer-by-layer can replay rewritten lower commits); the UI links to GitHub instead.

## Bound issues and repository metadata

- Canonical issue/upstream reads start at the trusted primary remote; branch and optional issue selectors must belong to the primary/parent/source network. Outside-network selectors return empty/not-found without calling GitHub unless `linked` (`parseReferenceLink` resolves only the explicit link).
- Canonical issue lists/search retain sibling successes with `failedRepos` and reject if every repo/enrichment fails. Search rejects malformed or out-of-network `repository_url` values.
- Head-repository web and clone URLs must match the reported repo on its GitHub host. Failure on the primary remote fails pull lists. Upstream reads fail closed on metadata, ref, rate-limit, or network errors.
- REST CI reads fetch check runs and commit statuses together (`checks-summary.ts`). When either fails, existing failures/pending states still show, while otherwise-clean partial reads report `unknown` rather than all-passed or zero checks.

## Consumers of PR data

List/search errors propagate so comparison pickers offer retry instead of claiming zero PRs; any failed repo in a multi-repo listing fails that page.

- `packages/ui/src/components/session/SessionSidebar.tsx`: maps PR entries to `directory::branch`.
- `packages/ui/src/components/session/sidebar/SessionGroupSection.tsx`: renders compact PR badges, numbers, titles, checks summary, and links.
- `packages/ui/src/components/views/git/PullRequestSection.tsx`: full PR workflow.
- `packages/ui/src/components/ui/MemoryDebugPanel.tsx`: request counters.
- Session rows show worktree branch PRs plus `ohpichamber.linked_issues` PRs deduplicated and ordered by urgency (`blocked`, `open`, `draft`, `merged`, `closed`). Links come from composer attachments, PR worktrees, chat links, Git-view PR creation, and `session.link` (`../ohpichamber-sessions/session-link.ts` / `session-linked-issues.ts`, queued server-side to prevent concurrent overwrites). Linked items share live-summary polling (`../tracked-items/DOCUMENTATION.md`; merged PRs stop polling, closed PRs keep polling).
- Visual health (`blocked` orange) triggers only on failing checks (`"Checks failing"`) or merge conflicts (`mergeable: false`, `dirty` → `"Merge conflicts"`), independent of merge permissions. Running checks keep the open color (`"Checks running"`); `blocked` merge state from missing reviews also keeps the open color.

## How PR resolution works

1. Reads local Git status and remotes, ranking: explicit remote, tracking remote, `origin`, `upstream`, then remaining remotes. If the worktree was checked out from a contributor's fork PR without an upstream (`readContributorProvenance` matching the current branch), uses that fork remote as `sourceRemoteName`.
2. Scopes requests to the requested remote's host (filtering/deduplicating candidate remotes by host so same-named repos on other instances never mix) and expands `parent`/`source` within that host.
3. Skips lookup when on the repo's default branch.
4. Searches open PRs by source owner + exact head branch, then broader GitHub search on the branch name. Open PRs always beat closed/merged ones.
5. Falls back to closed/merged PR history only when no candidate has an open PR, and only when the PR's head commit is an ancestor of `HEAD` or patch-equivalent after rebase. History is looked up only for the branch's own name within the ranked-first remote's fork network (repository plus `parent`/`source` targets, at most three), never for a default branch.
6. History answers cache per repo, branch, and ordered source-owner set: a found closed/merged record for 6 h, absence for 10 min (bounded at 500 entries). Creating, merging, or closing a PR invalidates the shared repo pull list, search misses, and history. The status read skips the checks summary and merge-permission lookup for a closed/merged PR.
7. A `404` during repo lookups is an expected gap, not an error; a `403` skips that remote while another resolves, and when none resolves `/pr/status` answers `403` with GitHub's own message (e.g., an organization restricting OAuth apps) while a `404` keeps the quiet `project: null` answer.

## Git view and failure handling

- Git view watches one branch via the shared store, supports create/edit/ready/merge, and probes alternate remotes for fork setups.
- Refused bound credentials return `401`; reference picker returns `connected: false` on host credential refusal. Sidebar stays quiet on inaccessible PRs; Git view surfaces explicit PR errors.
- Keep `repoCacheKey` and rate-limit cooldowns host-aware so separate instances never share data or cooldowns.

## Invariants

- TypeScript implementations retain `.js` import specifiers; tests remain `.js`.
- Mutation digest inputs preserve exact field names, insertion order, and stored operation kind strings (`record-kinds.ts`) so retained `running` records never conflict on replay.
- `hosts.yml` entries validate independently; one malformed entry cannot invalidate another host's logins.
- Transient failures identifying a selected `gh` login preserve `cliActive`; only missing, disabled, or `401`-refused logins clear it.
- `gh` token cache stamps include `ghConfigDir()` alongside `mtimeMs:size:ino` so `GH_CONFIG_DIR` switches and Windows files invalidate reliably; cache keys fold login case while `--user` preserves stored casing.
- Repository cache invalidation matches normalized `::`-delimited segments case-insensitively across hosts within the credential scope (`foo/bar` never matches `xfoo/bar`).
- Concurrent remote/metadata lookups fold in candidate priority order so completion timing never changes PR selection; already-fetched metadata supplies default-branch checks without extra requests.
- Shared repository pull lists prove branch absence only when page 1 has `< 100` entries; `100`-entry lists never suppress per-head or search fallbacks.
- Partial GraphQL alias responses keep resolved siblings on per-alias errors; errors with no data fail the read.
- Across-search with an explicit user `sort:` returns read items without waiting for the newest-first merge frontier.
- Cancellation re-reads waiting state after dequeue (which can clear auto-merge) and marks local cancel in flight until follow removal is queued so live polling does not notify on the user's own action.

## Decisions

### Why Octokit bounds requests, rejects enterprise redirects, and caches ETags

An 8 s fetch timeout prevents a stalled call from exhausting the status budget and lets callers fall back to cache. Enterprise hosts reject redirects so tokens never leave the host (`github.com` keeps default redirects). Conditional ETag responses cache keyed by credential digest and URL so quota is conserved without mixing tokens or instances.

### Why branch discovery shares lists and caches search misses

Worktrees of a repo share an in-flight pull list and its 45 s cache to avoid duplicate list calls. Search API misses cache for 10 minutes per branch and search refusals back off for 5 minutes.

### Why file context uses the merge base and blob fallback

Three-dot PR diffs compare against the merge base rather than base tip. Provider reads cover unfetched commits/fork heads; because the Contents API omits files over 1 MB, binary/large-blob reads decode base64 from Git blobs (`/git/blobs/{sha}`), capped at 5 MB (`MAX_FULL_FILE_BYTES`) for full-text views.

### Why patch reads resolve the checkout first and descriptors stay SDK-free

`sourceRepo` carries only `owner`/`repo`, so the local checkout establishes the host before selecting a credential (exact read-context account for `github.com`, pinned host credential for enterprise). `descriptor.ts` stays SDK-free so Git transport, bindings, and clients read metadata synchronously without loading Octokit.

### Why commit statuses and queue removal history are fetched

Commit statuses (`statuses` API) count alongside Check Runs because external CI and branch protection can require either (`pr.watch` would otherwise treat pending required statuses as passed). For actively watched PRs only (`queueRemoval: true`), live summaries fetch the last `REMOVED_FROM_MERGE_QUEUE_EVENT` in an isolated nullable GraphQL alias so queue exits between polls are detected without failing the batch if that field errors.

### Why boundary payloads keep localized runtime checks

`auth.ts` forwards `access_token` as received and omits `cliLogin` unless pinned; `rate-limit.ts` and `gh-cli-credential.ts` access thrown error properties and header getters defensively without assuming `Error` instances; `change-request-patch.ts` asserts string content via `typeof content === 'string'` and passes `String(ref)` validation; `mappers.ts` validates consumed fields (`id`, `name`, `status`, mergeability booleans, review line numbers) without claiming full Octokit schema validation.

### Why reviewer pickers list individual users only

Requested teams are omitted from reviewer pickers and `reviewerStates` because the board submits individual user logins.
