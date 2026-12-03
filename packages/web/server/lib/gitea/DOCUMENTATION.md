# Gitea module

## Ownership

This module implements Gitea as a source-control provider: instance validation, personal access token sign-in, `gt` CLI login (`gt-cli.ts`), remote resolution, REST v1 reads and writes, and mapping to neutral source-control DTOs. `resources.ts` orchestrates reads and writes; `item-writes.ts` manages issue assignees; `people.ts` reads repository reviewers or assignable users by requested role; `review-summaries.ts` and `review-dismiss.ts` handle review summaries and dismissal/undismissal.

It runs behind the shared route shell (`../source-control/provider-routes.ts`), which owns HTTP, read-context validation, the status cache, and the durable mutation executor. The descriptor is registered in `../source-control/provider-descriptors.ts` (after GitLab) and the implementation in `../source-control/provider-registry.ts`. The client renders purely from the published descriptor (including `icon.path`); Forgejo reuses this module via `createGiteaFamilyProvider` with `GITEA_EDITIONS.forgejo` (`../forgejo/DOCUMENTATION.md`), so code here takes `id` and `label` from the descriptor.

Minimum target: Gitea 1.21 (or Forgejo reporting a compatible `+gitea-` version, or `/api/forgejo/v1/version`).

## Invariants

- **Instance identity:** Normalized HTTP(S) origin; HTTP is allowed only on loopback hosts. Credentials, paths, queries, and fragments are rejected (sub-path installs like `ROOT_URL=https://host/gitea/` are unsupported because repositories resolve as `<origin>/<owner>/<name>`). There is no default instance; instances come from `section('gitea')` in `source-control-auth.json` or `gt` CLI discovery.
- **Auth and edition detection:** Sign-in uses a PAT or `gt` login (`authMethods.device: false`; device-flow routes return `501`). `/auth/token` verifies the token via `GET /user` and checks `GET /version`, rejecting instances older than 1.21 with `400 UNSUPPORTED_PROVIDER_VERSION` before storing anything (unparseable version strings are allowed).
  - `/version` is probed anonymously first; if the server rejects anonymous API reads (`401`/`403`, e.g., `REQUIRE_SIGNIN_VIEW = true`), capabilities probing lets it through so the token form renders, and `/auth/token` retries `/version` with the token.
  - Edition is determined from `/version` (`+gitea-` suffix indicates Forgejo) and, if ambiguous, by probing `/api/forgejo/v1/version`, which only Forgejo serves. Connecting an instance under the wrong card fails with `409 SOURCE_CONTROL_INSTANCE_OTHER_PROVIDER` and the target provider ID.
- **`gt` CLI login:** Follows GitLab's `glab` consent rule via `../source-control/pat-account-auth.ts`: offered when no stored account exists, used only after explicit user activation (`cliActive`), kept in memory per request without persistence or logging, and restricted to API access (`cliTransport: false`; Git transport requires a stored account).
  - `gt` instances come from `hosts.yml` (located once per process via `gt config path --no-input`, retried after 60 s if missing), skipping SSH/HTTPSign tokenless accounts and sub-path installs. Forgejo disables CLI login (`authMethods.cli: false`); `gt` requires Gitea 28 or newer.
  - Tokens come from `gt auth token --host <origin> --no-input` (shell-free). Because `gt` exits 4 for any auth failure (including a locked keyring), only exit 4 matching `"no account for "`, `"is not logged in on "`, `"no active account on "`, or `"signs requests with an SSH key and has no token"`, or a `401` from Gitea, clears `cliActive`. Timeouts, missing `gt`, and unreachable instances preserve the switch. Account IDs use `<origin>#cli:<user id>`; reads fail if `gt` switches users.
- **Transport and retries:** Tokens are sent only to `<origin>/api/v1/...` (or `<origin>/api/<namespace>/v1/...`) via `Authorization: token <pat>`, verified against the origin before dispatch. Fetch uses `redirect: 'manual'` and rejects 3xx and `opaqueredirect` responses so tokens never follow redirects.
  - `GET` requests retry on `429` and `502` up to 3 attempts; writes run once (ambiguous `502` responses are left to durable reconciliation).
  - A `401` response invalidates the acting stored account after moving bindings; `403` and network errors preserve account validity.
  - The shell holds a frozen session without the token; `provider.ts` stores the token in a module `WeakMap` keyed by session, and keeps one resource service per session. Errors leaving the service carry the acting account identity so the shell's `401` handling invalidates the right account.
- **Remotes and repository network:** Remotes match a known instance by host and HTTP(S) port (`auth.ownsHost`), or by an explicit `sshUrl` with matching `sshPort` (`POST /auth/ssh-url`; SCP, omitted SSH port, and port `22` are equivalent; web ports never grant SSH ownership). SSH aliases resolve via `../git/ssh-host-alias.ts` preserving explicit user for `Match user`, rejecting `HostKeyAlias` and shared resolved IPs. Without an explicit remote, remotes rank: tracking remote, `origin`, `upstream`, then remaining remotes. Repository paths must be `owner/name`.
  - Git transport uses the stored token as password and the account's login as username (`transport.httpsUsername: { kind: 'login' }`).
  - Bound reads resolve only the binding's primary remote and its fork parent (selectors outside that network return `404`). Pull requests require their base in that network, while heads may come from any fork; creating a pull request requires both head and base in the network. Worktrees created from a pull request clone the head repository on the instance's origin (supporting loopback HTTP via `../git/loopback-http.ts`).
- **DTO mapping and IDs:** Project IDs are numeric repository IDs as strings; change request and issue IDs are `<repo id>#<number>`. Payloads map to GitLab's DTO shapes. Repositories whose web or clone URL leaves the instance or names another repository are rejected as malformed. Closed issues map to `completed` (Gitea does not record close reasons).
  - Live summaries omit unreadable items (`unknown` state) except on `401`, which fails the read for account reconciliation. Unreadable fork parents are skipped unless a selector or mutation requires the complete network.
- **Status by branch:** Checks primary then parent repository: first `GET /repos/{o}/{r}/pulls/{defaultBranch}/{head}` (`owner:branch` for fork branches, branches percent-encoded), then up to 5 pages of 50 open PRs (`state=open`) matching `head.ref`, head repository ID, and base repository ID. Hitting the 5-page cap fails the read instead of reporting no PR. When no PR is open, history picks the highest-numbered closed/merged match from the direct lookup and the first page of `state=closed` (recently updated first) where the head is the primary repository.
- **CI and collections:** CI reads `/commits/{sha}/status` on the base repository. `success` and `skipped` count as success; `error`, `failure`, and `warning` count as failure. Failed CI reads yield `ci: null` except `401`.
  - Paged collections (reviews, changed files, branches, labels, collaborators) cap at 2000 items and fail if exceeded. Issue and PR comments ignore `page`/`limit` and arrive in one request.
- **Label filtering:** Issue and PR lists (`type=pulls` on `/issues`) send comma-joined label names (`AND` semantics) in input order; cross-repo search uses `OR` on the API and filters results client-side. Label names containing `,` are rejected before any provider call with `400 INVALID_SOURCE_CONTROL_READ_CONTEXT`.
- **Timeline, reviewers, and references:** Timeline commits reverse the first page of `/pulls/{n}/commits` (up to 50 newest, ordered oldest-first regardless of identical timestamps).
  - `reviewerStates` maps `APPROVED` → `approved`, `REQUEST_CHANGES` → `changes_requested`, `COMMENT` → `commented` (latest published review wins; `PENDING` drafts are skipped; `stale: true` keeps its state; `dismissed: true` resets to `pending`); requested reviewers without a review map to `pending`.
  - When `includeReferences` (`references=1`) is requested, `references` reads `/issues/{n}/timeline` (first page, plus last two pages if paginated) and extracts `issue_ref`, `pull_ref`, and `comment_ref` entries with readable `ref_issue`, omitting `commit_ref` and ignoring read failures.
- **Drafts:** Draft status uses `draft === true` or default title prefixes (`WIP:`, `[WIP]`, case-insensitive). Create-as-draft prepends `WIP: `; `ready` strips default prefixes and `draft` prepends `WIP: `. Instances with custom `WORK_IN_PROGRESS_PREFIXES` are detected via `draft` on read, though `ready` only strips default prefixes.
- **Mutations and reconciliation:** Mutation kinds (`change-request-create`, `issue-update`, etc.) and `digestMutationInput` fields match GitLab's persisted format; changing either breaks replay of stored records in `source-control-mutations.json`.
  - Only pre-write rejections (`requireExpected` with `beforeWrite`) or host `409`/`405` merge rejections with a moved head mark `notApplied` (`classifyNotAppliedMutationError` → definite failure); post-send response mismatches remain `outcome-unknown`.
  - `/issues/update` (`PATCH /issues/{n}`): requires exact title and body read-back to succeed on reconciliation.
  - `change-request-writes.ts`: `/pr/base` (`PATCH /pulls/{n}`) reconciles by matching base; the write takes no precondition, so a retarget landing between the target check and the `PATCH` is only caught by the read-back. `/pr/update-branch` (`POST /pulls/{n}/update?style=merge`) checks `headSha` beforehand (`GET`) and stays `outcome-unknown` on interruption because Gitea's update endpoint takes no expected-head precondition and merges in the background. `branchWriteAccess` derives from `permissions.push`.
  - `/pr/merge` sends `{ Do: merge|squash|rebase, head_commit_id }`. Because Gitea checks mergeability before `head_commit_id`, `409` and `405` re-read the PR: a moved head becomes `SOURCE_CONTROL_MUTATION_TARGET_MISMATCH`; otherwise Gitea's `405` stands.
  - `/pr/review` checks current head before pinning `commit_id`. `request-changes` without a body fails preflight with `400`.
  - `/pr/labels` and `/issues/labels` resolve names to repository label IDs (`PUT /issues/{n}/labels`, `422` for unknown names; org labels are not looked up) and reconcile only on exact set match.
  - `/pr/reviewers` maps numeric user IDs to logins across collaborators and current requests, then applies `POST`/`DELETE` on `requested_reviewers` (non-atomic; reconciles on exact set match). Because Gitea keeps reviewed users in `requested_reviewers` and ignores `DELETE` with `204`, removals preflight `/pulls/{n}/reviews` and reject with `400 GITEA_REVIEWER_HAS_REVIEWED` if any user to remove has a non-dismissed submitted review. `headLabel` is built as `owner:branch` from `head.repo`.
  - `/issues/assignees` resolves candidate IDs against current assignees then `/repos/{o}/{r}/assignees` (single-page endpoint ignoring `page`/`limit`; selected via `/references/reviewers?role=assignee`) and writes `PATCH /issues/{n}`. `null` assignees normalize to empty; missing field stays `outcome-unknown`. Issues carry no `writeAccess` because `permissions.push` governs Code rather than Issues.
- **Disabled capabilities:** Review threads (`start`, `reply`, `resolve`), `uploads`, `stacks`, and `referencePicker` are off and return `501`.

## Enterprise mode

Gitea and Forgejo are not gated by enterprise mode today: user-initiated connections to user-entered origins follow the same rule as self-hosted GitLab. Whether enterprise mode should gate or pin self-hosted source-control providers remains an open product decision.

## Verified against live instances

Behavior observed against live Gitea 1.21.11, 1.27.3, and 28.3.0 (with `gt` 1.1.0), recorded in `fixtures/api.json`:

- `GET /version` returns `{ version }` without auth; `GET /user` returns `id`, `login`, `full_name`, `email`, `avatar_url`. Repository payloads include `owner.login`, `html_url`, `clone_url`, `ssh_url`, `default_branch`, and nested `parent.id` on forks.
- `GET /pulls/{base}/{head}` exists on 1.27.3 (not 1.21.11, which returns `404`), accepts `owner:branch` and percent-encoded slashes, and returns closed/merged PRs as well (returning the oldest closed PR when multiple exist for a branch).
- `POST /pulls` takes `head: 'owner:branch'` and ignores `draft` (1.21.11 has no `draft` field at all); WIP PRs report `mergeable: false`.
- Merge returns `200` with an empty body on success, `409` on stale `head_commit_id`, `405` on WIP/unmergeable/already-merged (checked before `head_commit_id`), `422` on invalid `Do`, and `404` on closed PRs.
- `PATCH /issues/{n}` closes/reopens PRs; both it and `PATCH /pulls/{n}` return `201`.
- `PUT /issues/{n}/labels` accepts IDs on both versions (1.21.11 rejects names with `422`); unknown IDs/names are silently ignored by Gitea, so names are resolved client-side.
- Reviews: reviewing your own PR or sending `REQUEST_CHANGES` without `body` returns `422`; foreign `commit_id` values create `stale` reviews. Submitting a newer review marks older ones `dismissed` on 1.27.3 (not 1.21.11). `/pulls/{n}/reviews` includes bodyless `REQUEST_REVIEW` entries.
- `requested_reviewers` (`POST`/`DELETE` → `201`/`204`) rejects the PR author (`422`) and unknown users (`404`); `DELETE` on a user who already reviewed returns `204` without removing them.
- `/commits/{sha}/status` returns `{ state, sha, total_count, statuses }` (`statuses: null` when empty; `warning` on 1.21.11 vs `failure` on 1.27.3; `skipped` counts as success; fork commit statuses do not surface on base repo reads).
- `.diff` returns `text/plain` unified diffs; `/pulls/{n}/files` returns `added`, `deleted`, `renamed` (with `previous_filename`), and `changed`; `/pulls/{n}/commits` is newest-first; `/raw/{path}?ref=<sha>` on the base repo reads fork head and merge-base commits.
- Paging: `limit` caps at `50` (`MAX_RESPONSE_ITEMS`, default `30`). Pulls, issues, search, branches, files, and commits send `Link`; labels, collaborators, and reviews send `x-total-count` only; issue comments ignore paging. On 1.21.11, newly pushed branches appear in `/branches` asynchronously after queue sync.
- `gt` 1.1.0 against Gitea 28.3.0: reads instances from `hosts.yml` and tokens from file store even when Gitea is unreachable; `gt auth logout` clears the switch and removes the instance from listing.

Known unverified cases:

- Gitea 1.22–1.26, MySQL/PostgreSQL ordering for `/pulls/{base}/{head}`, sub-path installs, instances with `MAX_RESPONSE_ITEMS < 50`, custom `WORK_IN_PROGRESS_PREFIXES`, `409` on merge/rebase conflicts, live Gitea Actions statuses, and review drafts / review dismissal against a live server.
- Review-requested lists filter owner-wide search to the target repository after paging, so individual pages can be short or empty while further pages exist.

## Decisions

### Why the provider icon is OhPiChamber's own mark

The descriptor draws a 24×24 teacup-on-saucer path (`TEACUP_PATH`) instead of bundling Gitea's logo artwork.

### Why a fetch client and not a Gitea SDK

REST v1 calls need exact control over manual redirects, retries, and origin pinning without adding a dependency.

### Why `gt`'s exit code alone never undoes the switch

`gt` exits 4 for locked keyrings as well as missing logins. Matching explicit no-login stderr messages avoids dropping the user's connection when the keychain is locked.

### Why `gt` names its `hosts.yml` via `gt config path`

Computing `GITEA_CLI_CONFIG_DIR`/XDG/platform paths locally risks drifting from `gt`; querying `gt config path` once per process lets listings read `hosts.yml` directly without spawning `gt` per listing.

### Why client payloads and user IDs keep permissive bounds

`client.ts` returns unchecked `JsonValue` (admitting `null` for `204`) and mappers validate only consumed fields; `verify.ts` accepts any non-negative integer user ID without clamping to `MAX_SAFE_INTEGER`.

### Why reviewers are numeric IDs

GitLab's reviewer contract uses numeric IDs and the UI compares reviewer IDs against candidate IDs, so Gitea translates IDs to usernames at write time.

### Why the status scan fails past its bound

Reporting "no pull request" when a branch's PR sits beyond 5 pages would prompt the user to create duplicates. Failing preserves the shell's cached status and surfaces the incomplete read.

### Why history comes from the closed list and timeline trusts API commit order

The direct `/pulls/{base}/{head}` endpoint can return the oldest closed PR when multiple exist and does not exist on 1.21; reading page 1 of `state=closed` avoids stale history. Similarly, trusting Gitea's newest-first commit order avoids misordering same-second commits from rebases or scripts.

### Why a warning fails CI and details links allow external URLs

Gitea's combined status treats `warning` (1.21) / `failure` (1.27) as non-passing, so treating `warning` as failure matches Gitea's badge. `target_url` resolves relative links (Gitea Actions) against the instance origin and preserves external HTTP(S) links (third-party CI), omitting only malformed or non-HTTP(S) `detailsUrl` values.

### Why removing a reviewer who already reviewed is refused

Gitea returns `204` while leaving the user in `requested_reviewers`, so preflight rejects with `400` before any partial add/remove writes occur. Dismissed reviews and unreviewed requests still allow removal.

### Why `/version` is read anonymously before sending the token

Capabilities reads have no token and open instances answer `/version` anonymously; locked instances (`401`/`403`) pass capability probing so the UI still shows the PAT form, and `/auth/token` retries `/version` with the token before saving. Non-Gitea servers returning `401`/`403` fail later at token verification with nothing stored.

### Why Forgejo's namespace decides the edition

Forgejo 16 dropped `+gitea-` from the compatible `/version` endpoint, so probing `/api/forgejo/v1/version` when `/version` has no `+gitea-` suffix reliably separates Forgejo from Gitea without an extra request on `+gitea-` releases.

### Why the SSH address lives on the instance

Remote recognition runs before repository API reads, so custom `SSH_DOMAIN` hosts/ports are saved per instance via `POST /auth/ssh-url` (bumping `source-control-auth.json` to version 5 only while present) under an `instance-url` setting field.

### Why comments, reviews, and drafts stay `outcome-unknown`

Gitea returns no idempotency key on created comments or reviews, so matching by body text on replay cannot distinguish duplicates from lost writes.

## Review drafts and comments

- **Drafts and verdicts:** A draft is the viewer's `PENDING` review; `/pr/review` submits it with the verdict. Comments attach to one side and line (`new_position` or `old_position`); `reviewDraftFileComments`, replies, and thread resolution are off (`canReply: false`, `canResolve: false`). Adding a draft comment posts `POST /reviews` with `event: PENDING`; editing or deleting a draft comment calls the issue comment routes (Gitea versions returning `204` without changes fail with `422`). Submitting a verdict (`approve`/`request-changes`) against a draft started on an older commit fails with `409`; sending as `comment` succeeds.
- **Review dismissal:** `review-dismiss.ts` supports dismissing and undismissing reviews (`reviewDismiss: 'others'`, `reviewUndismiss: true`; `canDismissReviews` requires `permissions.admin` on an open PR) via `POST /reviews/{id}/dismissals|undismissals`, reconciling via `GET /reviews/{id}`.
- **Conversation comment edit/delete:** `/pr/comment/update|delete` and `/issues/comment/update|delete` (`PATCH`/`DELETE /issues/comments/{id}`) preflight the comment and verify its `issue_url` or `pull_request_url` matches the target before editing/deleting. `canUpdate`/`canDelete` are true only when the author matches the connected account. Edits reconcile on exact body match; deletes succeed on `404` and stay `outcome-unknown` if still readable.
