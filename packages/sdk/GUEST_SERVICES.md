# Guest local services

Contract for extensions that need a local host process (Docker CLI, engine sockets, `kubectl`, DB sockets). The panel stays in a sandboxed iframe; the host owns spawning and the loopback proxy.

HTML guests only reach the network via `connectHost.request` onto a declared HTTPS `apiOrigin`. Services add a host-owned child process from the same package so the panel never touches sockets or local binaries directly. Never add product-specific methods (like `host.docker`) to `connectHost`; keep that logic inside the package.

Declare `engines.openchamber` (`1.0.0` or `>=1.0.0`) and a semver `package.json` `version` (required by install and shown on the Settings → Extensions card).

## Model

```
panel (iframe) --serviceRequest--> host --HTTP 127.0.0.1:port--> service process --> socket / CLI
                     ^
                     spawn / kill / grant
```

1. Package ships `panel/index.html` and classic IIFE `panel/main.js`.
2. Optional `contributes.service` names a compiled JS entry the host spawns using the app runtime (`process.execPath` + `ELECTRON_RUN_AS_NODE` on desktop; system `node` is not required).
3. After the user approves the extension in Settings → Extensions, the first `serviceRequest` starts the service bound to `127.0.0.1` on an ephemeral port with `OPENCHAMBER_SERVICE_PORT` and `OPENCHAMBER_SERVICE_TOKEN`. Only `PATH`, `HOME`, temp, locale, and Windows system variables are inherited—no API keys or host secrets.
4. The panel calls `serviceRequest({ method, path, query?, body? })`; the host proxies only to that guest's loopback listener.

## Permissions: `exec` vs `sockets`

| Declare | Means | Service does |
|---|---|---|
| `exec` | Named binaries on `PATH` | `child_process` / CLI |
| `sockets` | Unix socket or named pipe | Dials daemon endpoint directly |

Do not list a socket path for a CLI-only service.

## Manifest

```json
{
  "apiVersion": 1,
  "engines": {
    "openchamber": ">=1.0.0"
  },
  "contributes": {
    "panel": {
      "id": "docker-sock",
      "name": "Docker (socket)",
      "icon": "icon.svg",
      "entry": "panel/index.html"
    },
    "service": {
      "entry": "service/main.js",
      "runtime": "host",
      "permissions": {
        "sockets": [{
          "id": "docker",
          "candidates": {
            "linux": ["/var/run/docker.sock", "/run/user/1000/docker.sock"],
            "darwin": ["~/.docker/run/docker.sock", "~/.colima/default/docker.sock"],
            "win32": ["//./pipe/docker_engine"]
          }
        }]
      }
    },
    "attach": false
  }
}
```

A CLI service looks the same except `permissions.exec: ["docker"]` and no `sockets`.

Socket entry shapes: `string` (legacy cross-OS path), `{ id, path }`, or `{ id, candidates: { linux?, darwin?, win32? } }` (`~` expands).

Parse rules:

- `apiVersion` is `1` (manifest); wire `v` on the private port is `2` (v1 `hello` handshakes and bootstrap announcements are refused).
- `engines.openchamber`: optional `1.0.0` or `>=1.0.0`; older hosts return `host-too-old`.
- `contributes.panel`: required unless a standalone `service` role/feature applies (`id`, `name`, `icon`, `entry`).
- `contributes.service`: optional (omitting leaves an HTML-only guest). `service.entry` must be compiled JS inside the package; `service.runtime` accepts only `"host"`.
- `service.provides`: optional roles `"browser"`, `"source-control"`, `"notifications"`, `"tracker"`, `"quota"`. Role services need no `panel.entry` or `background.entry`. An extension cannot declare both `source-control` and `tracker` (both share `ext-<panel.id>`).
- `service.keepRunning`: optional `true`; starts with OpenChamber and restarts on stop (listed in approval dialog).
- `service.schedule`: optional array up to `SERVICE_SCHEDULE_MAX` (8) of `{ id, cron, timezone? }` (listed in approval dialog).
- `service.surface`: optional `true`; renders a live host-drawn canvas in the rail panel with input forwarding. With `panel.entry`, docks the page via `panel.dock` (`top` | `bottom` | `left` | `right`, default `top`) and `panel.size` (24–480 CSS px, default 40).
- `service.permissions.sockets` / `exec`: displayed in the approval dialog as advisory intent only; an approved service runs unsandboxed with full user privileges. Declaring `contributes.service` adds the `service` capability; unapproved `serviceRequest` calls fail with `NO_SERVICE`.
- Catalog adds `service.socketBindings`: `{ id, candidates, resolved, override }` for user overrides in Extensions (clearing an override re-resolves on next spawn).
- `contributes.integration` and `service` may coexist. Unknown manifest keys are dropped.

## Host hole

| Method | Role |
|---|---|
| `serviceRequest` | `{ method, path, query?, body? }` → `{ status, body }`. Proxies to this guest's service loopback (`path` starts with `/`, no scheme). |
| `serviceStatus` | `stopped` \| `starting` \| `ready` \| `failed`. |

Error codes:

- `NO_SERVICE` — undeclared, unapproved, not started, or torn down
- `DISABLED` — paused in Settings → Extensions (service stopped; grants/tokens kept)
- `SERVICE_FAILED` — crashed or failed readiness check; request was not sent
- `REQUEST_FAILED` — sent, but timed out or dropped; service may have acted
- `RESPONSE_TOO_LARGE` — response exceeded `GUEST_REQUEST_RESPONSE_MAX` bytes; service acted, body dropped
- Shared codes: `HOST_TIMEOUT`, `HOST_REJECTED`, `HOST_UNAVAILABLE`, `BAD_PATH`

Authenticated UI routes:

- `POST /api/guests/:id/service/request`
- `GET /api/guests/:id/service/status`
- `PUT /api/guests/:id/capabilities` — `{ granted }` (full requested list, or `[]` to withdraw)
- `PUT /api/guests/:id/service/sockets` — `{ id, path }` (empty/`null` clears override; stops running service so next request respawns)

The panel never receives `OPENCHAMBER_SERVICE_TOKEN` and never dials loopback directly; the iframe keeps an opaque origin.

| Runtime | Extension services |
|---|---|
| Web | Supported on the connected OpenChamber server |
| Electron desktop | Supported through the connected OpenChamber server |
| Hosted mobile | Guest catalog marked `unsupported`; does not load extensions, expose extension setup, or spawn services |
| Capacitor mobile | Guest catalog marked `unsupported`; does not load extensions, expose extension setup, or spawn services |

Services approved on Web or Electron desktop continue running on the server regardless of which clients are connected.

## Service process contract

Host environment variables:

- `OPENCHAMBER_SERVICE_PORT` — loopback port to bind (`127.0.0.1` only; never `0.0.0.0`)
- `OPENCHAMBER_SERVICE_TOKEN` — shared secret
- `OPENCHAMBER_SERVICE_DATA_DIR` — persistent extension directory (`OPENCHAMBER_SERVICE_DATA_DIR` in `ohpichamber-sdk`), created before start, kept across restarts/updates, deleted on uninstall (never store data beside OpenChamber's own files)
- `OPENCHAMBER_SERVICE_SOCKETS` — JSON `{ [socketId]: absolutePath }` for resolved bindings
- `OPENCHAMBER_HOST_CALLBACK_URL` — host callback listener for `createServiceHost` and outbound role relays (`source-control`, `notifications`, `tracker`)

Every inbound request (including `GET /health`) must carry `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>`. The host polls `GET /health` for HTTP 200 (15 s timeout) before marking `ready`. Ship compiled `service/main.js`.

## Lifecycle

| Event | Host behavior |
|---|---|
| Install | Catalog exposes `service` (`runtime`, `permissions`, `socketBindings`, `granted: false`) and `capabilities.requested` containing `service`. No spawn yet. |
| Approve | `PUT .../capabilities` persists `capabilityGrants[id]` in `extensions.json` (must match requested list). |
| Socket override | `PUT .../service/sockets` writes `serviceSocketOverrides` and stops the running service. |
| First `serviceRequest` | Missing grant → `NO_SERVICE`; otherwise spawns with resolved sockets, waits for `/health`, proxies. |
| Panel open | Reads `serviceStatus`; a dead service restarts on the next `serviceRequest`. |
| Uninstall | `SIGTERM`, then kill after timeout; clears grant and socket overrides (path installs keep user folder). |
| Host quit / crash | Quit kills every guest service; after a crash, next host startup sends `SIGTERM`/kill to orphaned services before spawning new ones. |
| Crash | Status becomes `failed` (`SERVICE_FAILED`); manual retry only, no restart loop. |

## Security invariants

- Panel → host proxy → service loopback only; no raw socket, `spawn`, or `host.docker` in the panel.
- `serviceRequest` is pinned to the host-allocated loopback port for that guest id after an explicit `service` grant.
- Permissions are advisory and displayed in the approval dialog; approved services run with full user access.

## Example

`examples/service-echo` implements a loopback Node HTTP server called via `serviceRequest`. Bundle with `--node`, install the folder in Settings → Extensions, approve the service, and open the rail panel. Services do not stream directly to panels; use `emit` (up to `SERVICE_EVENT_DATA_MAX` JSON chars per event).

## Calling OpenChamber

`createServiceHost({ env: process.env })` calls `POST ${OPENCHAMBER_HOST_CALLBACK_URL}${SERVICE_HOST_PATH}` with `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>`. The host checks the catalog on every call, rejecting paused or unapproved extensions with `ServiceHostError` (`code`).

| Call | Needs | Behavior |
|---|---|---|
| `sessions.start({ prompt, projectId?, directory?, title?, model?, variant?, agent? })` | `contributes.sessionControl` | Creates session and sends prompt; returns `{ sessionId, directory }`. |
| `sessions.send(sessionId, prompt)` | `sessionControl` | Closes any blocking form/page first and sends prompt. |
| `sessions.retry(sessionId)` | `sessionControl` | Retries the session's last message after a failed turn. |
| `sessions.status(sessionId)` | `sessionControl` | Returns `idle`, `busy`, or `waiting`. |
| `sessions.lastReply(sessionId)` | `sessionControl: { content: true }` | Last assistant reply or `null`. |
| `sessions.stop(sessionId)` | `sessionControl` | Stops running turn (`{ stopped }`); stopped turns emit no `turn-finished`. |
| `sessions.answerPermission(sessionId, requestId, { decision, message? })` | `sessionControl: { answers: true }` | Answers `permission-asked` (`allow` \| `deny`; `message` ≤ `SERVICE_ANSWER_MESSAGE_MAX`, 2,000). "Always allow" stays UI-only. |
| `sessions.answerForm(sessionId, formId, values, message?)` | `sessionControl: { answers: true }` | Answers `question-asked` (`kind: "form"`), keyed by field `key` (`null` dismisses). Cannot answer `page` asks (use `sessions.send`). |
| `setInstructions(directory, text)` | `contributes.instructions` | Sets persistent server instructions for `directory` (`null` = global), ≤ `SERVICE_INSTRUCTIONS_MAX` (4,096); empty clears. |
| `setMark(target, mark)` | `contributes.marks` | Sets or clears (`null`) a sidebar row mark (`{ sessionId }`, `{ directory, branch }`, `{ directory }`). Returns `{ saved: true }`. |
| `emit(topic, data?)` | — | Pushes event to open frames (`host.onServiceEvent`); ≤ `SERVICE_EVENT_RATE_MAX` (30/s), `SERVICE_EVENT_DATA_MAX` (64,000 chars), 256,000 chars/s. No replay. |
| `readSettings()` | — | Returns `contributes.integration.settings` including `secret` fields. |
| `needsConfiguration(message)` | — | Shows `message` on the extension card until cleared with `null`. |

Rate limits (excess returns 429 without acting): 60 prompts/hour (`start` + `send` + `retry`), 30 status calls/minute, `SERVICE_MARK_RATE_MAX` (60/min), and `SERVICE_EVENT_RATE_MAX` (30/s, 256,000 chars/s).

`sessionControl` (`content: true` adds `transcript`; `answers: true` adds `sessionAnswers`) gets separate approval lines. Answering an already-settled permission/form returns 404. Failed session calls surface only the session service's public error.

## Marks on sidebar rows (`contributes.marks`)

Requires `contributes.service` and `contributes.marks: true` (shown as "Show marks in the sidebar" in the approval dialog).

```ts
await host.setMark({ directory: '/repo', branch: 'feature/login' }, { icon: 'close-circle', tone: 'error', text: 'Checks failed' });
await host.setMark({ sessionId }, { icon: 'robot-2', tone: 'info', text: 'Started from the desk' });
await host.setMark({ sessionId }, null);
```

| Target | Rows |
|---|---|
| `{ sessionId }` | That session's row |
| `{ directory, branch }` | Sessions and worktree row on `branch` in the repo containing `directory` (omitted where branch is unknown) |
| `{ directory }` | Sessions in `directory` or its worktree, plus that worktree row |

`mark` fields: `icon` (Remixicon kebab name; unknown names draw a generic glyph), `tone` (`neutral` | `info` | `success` | `warning` | `error`), `text` (plain text ≤ `SERVICE_MARK_TEXT_MAX`, 200; prefixed with extension name), optional `url` (`https` without credentials, ≤ `SERVICE_MARK_URL_MAX`, 2,048). Invalid values return 400. Clicking opens the extension's panel in that session (ignoring `url`), else opens `url`, else shows tooltip only (on one-line rows hover buttons cover marks; clicks work on two-line rows and touch).

Per-row priority is session → branch → folder; rows show up to 2 marks (one per extension in catalog order; tooltip lists all). Marks live in memory for the current process only (re-apply on start with `keepRunning`). Target existence is not validated; max `SERVICE_MARKS_MAX` (200) marks (`409 TOO_MANY_MARKS`; identical re-sets do not count). Isolated-space rows show no marks. Declare `engines.openchamber: ">=1.0.0"`.

## Running with nobody asking

Idle services stop after 10 minutes (`SERVICE_SCHEDULE_IDLE_MS` for scheduled runs) unless `service.keepRunning: true` is declared. With `keepRunning`, the host starts the service on launch/approval and checks every 15 s to restart crashed processes (exponential backoff up to 5 minutes). Services needing external events hold their own outbound connections or poll.

`service.schedule` posts `POST /schedule` (`SERVICE_SCHEDULE_PATH`) using five-field cron in the host timezone (or entry `timezone`):

```json
{ "v": 1, "requestId": "…", "id": "nightly", "at": 1730000000000 }
```

Parse with `readServiceScheduleRequest` (`null` → HTTP 400) and respond 2xx within `SERVICE_SCHEDULE_TIMEOUT_MS` (10 s). Missed or failed runs are not retried.

## Rows in the `@` menu (`contributes.mentions`)

`contributes.mentions: { label }` adds a section to the composer `@` menu. On input, OpenChamber posts `{ query, directory }` to `MENTIONS_SEARCH_PATH` (`MENTIONS_SEARCH_TIMEOUT_MS` 2 s) and renders `{ items: [{ id, title, subtitle?, url? }] }` up to `MENTIONS_ITEMS_MAX` (20); slow or failing searches are ignored. Picking a row posts `{ id }` to `MENTIONS_RESOLVE_PATH` and attaches `{ text }` (≤ `MENTION_TEXT_MAX`, 16,000) as a message chip; resolve failures drop the chip and show an error. The approval dialog warns that typed queries reach the service.

## Browser provider (`provides: ["browser"]`)

`provides: ["browser"]` lets a service back the agent's 12 `browser.*` actions (`openchamber_web` tool) when chosen in Settings → General → OpenChamber Tools → Browser provider (`browserProvider` in `settings.json`, `builtin` or extension id, applied on next action). Pausing, removing, unapproving, or breaking the provider reverts to `builtin` with a toast.

The host starts the service on the first action and stops it after `BROWSER_PROVIDER_IDLE_MS` (10 min) idle. Timeouts: `BROWSER_PROVIDER_OPEN_TIMEOUT_MS` (45 s) for `browser.open`, `BROWSER_PROVIDER_ACTION_TIMEOUT_MS` (20 s) for others; max response `BROWSER_PROVIDER_RESPONSE_MAX` (12 MB).

### Wire

`POST /browser-control` with service bearer and JSON `{ requestId, action, parameters, context: { directory, sessionId } }`. Parse with `readBrowserProviderRequest` (`null` → HTTP 400); `parameters` are pre-validated. `context` fields may be `null` (e.g. CLI calls)—treat `null` as unknown, not a shared scope.

Respond HTTP 200 `{ "ok": true, "data": { … } }` or `{ "ok": false, "error": "…" }` (`error` is shown to the agent); invalid responses report "unknown page state".

### Actions

Types are exported from `ohpichamber-sdk` (`BrowserOpenParameters`, `BrowserOpenData`, …):

| Action | Parameters | `data` |
|---|---|---|
| `browser.open` | `url` (`http`/`https`), `viewport?` | `url`, `title`, `opened: true`, `settled` (`false` = still loading), `viewport`, `tabId?` |
| `browser.snapshot` | `selector?` | `url`, `title`, `scope`, `scrollY`, `maxScrollY`, `text`, `elements[]`, `viewport`, `tabs?`, `textTruncated?`, `textTotalChars?`, `elementsTruncated?`, `interactiveElementsOnPage?`, `consoleProblems[]?` |
| `browser.click` | `selector?` or `text?` | `clicked`, `label`, `url` |
| `browser.type` | `selector`, `value`, `submit` | `selector`, `url` |
| `browser.select` | `selector`, `label` XOR `value` | `selector`, `label`, `value`, `url` |
| `browser.scroll` | `direction?` (`up`/`down`/`top`/`bottom`) or `selector?` | `scrollY`, `maxScrollY`, `atTop`, `atBottom`, `scrolledTo?`, `direction?` |
| `browser.back` / `browser.forward` | — | `url`, `title` |
| `browser.inspect` | `selector` | `selector`, `tag`, `label`, `bounds`, `inViewport`, `styles` |
| `browser.capture` | `label?` | `base64`, `mime`, `width`, `height`, `url`, `title`, `viewport` (host writes file and returns path) |
| `browser.resize` | `viewport` (`mobile`/`tablet`/`desktop`/`fill`) | `viewport` |
| `browser.close` | none (`tabId?`) | `closed: true`, `tabId?` (single-page providers return `ok: false`) |

Any action may include `tabId` (`BrowserTabTarget` from snapshot `tabs`: `[{ id, title, url, active }]`). Without `tabId`, act on the active tab—except `browser.open` (opens a background tab and returns `tabId`) and `browser.close` (closes the most recently opened agent tab and refuses a tab the caller did not open). Unknown `tabId`s must return `ok: false`; single-page providers list no tabs and refuse any `tabId`.

`viewport` is `{ mode, width, height }` (`fill` has `null` sizes). Snapshot `elements` carry `selector`, `tag`, `bounds`, and applicable flags (`inViewport`, `type`, `role`, `label`, `disabled`, `missingAccessibleName`); native `<select>` elements include `multiple` and `options[]` (≤ 32 items in DOM order, labels/values ≤ 80 chars, `optionsTruncated: true` if capped; do not reorder out-of-cap selected options). Keep snapshot fields bounded and set truncation flags.

`browser.select` targets native single-value `<select>` elements by exact string match, rejecting custom controls, `<select multiple>`, disabled elements/options, and missing/ambiguous matches without mutating the page.

`examples/browser-provider-stub` is a checked-in in-memory reference provider.

## Source-control provider (`provides: ["source-control"]`)

Exposes a Git host next to GitHub, GitLab, Gitea, and Gerrit (Integrations card, board PRs/issues, branch badges, PR worktrees). Requires `contributes.sourceControl` iff `provides: ["source-control"]` (`invalid-service` otherwise); declare an `engines.openchamber` floor.

Host provider id is `ext-<panel.id>` (`panel.id` ≤ `SOURCE_CONTROL_GUEST_ID_MAX`, 28; `sourceControlProviderIdOf(guestId)`), stable across versions for accounts, bindings, and mutations.

### `contributes.sourceControl`

Optional `presentation.urls.resolve` (e.g. `"/handle-url"`) runs before native templates on `instanceAlias`, and after a template miss on the canonical instance. Host calls `POST` with `{ "url", "instance" }` via the service proxy; return HTTP 200 `{ "url": "<canonical change request URL>" }` (matched by this provider's `changeRequest` templates on that instance) or `null`. Invoked on composer paste only (not hand-typed text, send, queue, or tools) and not cached by OpenChamber—deduplicate/cache in the service if expensive.

Strict manifest object (unknown keys fail):

| Field | Contents |
|---|---|
| `wire` | `1` |
| `label` | Product name, 1–64 chars (untranslated) |
| `terminology` | `{ changeRequest: "pullRequest" \| "mergeRequest" \| "change", ci: "checks" \| "pipeline" }` |
| `referencePrefix` | `{ changeRequest, issue }`, 1–4 chars each (`#`, `!`) |
| `repositoryPath` | `"owner/name"` or `"namespace/name"` (nested groups) |
| `instances` | `{ defaultInstances (≤ 4 https origins), custom, allowLoopbackHttp, allowPort, placeholder }`; `custom: false` requires ≥ 1 default instance |
| `capabilities` | Flags (omitted = off): `projects`, `issues`, `changeRequests`, `draftChangeRequests`, `draftConversion?` (`/pr/draft`), `merge` (`false` \| `{ methods: ["merge" \| "squash" \| "rebase" \| "submit"] }`, `submit` solo), `ci`, `comments`, `commentEdit` (`/issues/comment/{update,delete}`, `/pr/comment/{update,delete}`), `reviews`, `reviewDrafts` (`{ fileComments }` with `reviewState` and `/pr/review/{comment*,discard}`), `state`, `labels`, `reviewers`, `reviewThreads` (`{ reply, resolve }`; start not declarable), `reviewDismiss?` (`"others"` \| `"own"`), `reviewUndismiss?` (`{ dismissed: false }`), `changeRequestPatch`, `liveSummaries`, `reviewModel?` (`"verdict"` default \| `"votes"`), `revisions?`. |
| `login` | Optional `{ kind: "service", hint }` (`hint` 1–2000 chars); `login` or `token` required |
| `token` | Optional `{ header: "authorization" \| "private-token", scheme: "bearer" \| "token" \| "basic" \| "none", username?, scopes, createPath? }`; `private-token` requires `"none"`, `basic` requires `username: true` |
| `transport` | `{ httpsUsername: { kind: "login" } \| { kind: "fixed", value }, appendDotGitToHttpsClone }` |
| `limits` | `{ commentMaxLength (≤ 1,000,000), reviewerId: "numeric" \| "login", labelsMax (≤ 100), reviewersMax (≤ 50) }` |
| `trackedItems` | `{ batchLimit }` (1–50 per `liveSummaries`) |
| `presentation` | `{ abbreviation (1–8), promptNoun, sharedNumberSpace, iconPath? (24×24 SVG path), urls: { changeRequest[], issue[] }, features: { authorCanReview, issueCloseReason, issueAssignees?, issueEdit?, changeRequestEdit?, baseChange?, updateBranch?, rebase?, submitRequirements? }, changeRequestTemplates[] }` |

`presentation.urls` uses path templates (`/{owner}/{repo}/pulls/{number}`): literal `[A-Za-z0-9._~-]` segments or `SOURCE_CONTROL_URL_TOKENS` (`{repo}`, `{number}`, and `{owner}` or `{namespace+}` once each; no regexes). `changeRequestTemplates` lists repo file paths, first match wins.

### Change-based hosts

Optional fields (declare `engines.openchamber: ">=1.0.0"`, as older hosts reject unknown keys with `invalid-service`):

| Field | Effect |
|---|---|
| `terminology.changeRequest: "change"` | UI says "change" instead of pull/merge request |
| `capabilities.reviewModel: "votes"` | `/pr/review` takes `{ votes, body? }` instead of a verdict (`voteLabels` returned in context; mismatch → 400) |
| `capabilities.revisions: true` | Enables 40-hex `revision` parameter on `changeRequestContext`, `readChangeRequestPatch`, `readChangeRequestFile` (`revisions` oldest first; unflagged → 400) |
| `capabilities.merge: { methods: ["submit"] }` | Merge button reads Submit (`/pr/merge` sends `{ method: "submit" }`) |
| `presentation.features.submitRequirements: true` | Context carries `submitRequirements: [{ name, status, description? }]` |
| `token: { header: "authorization", scheme: "basic", username: true }` | Prompts for username; sends `Authorization: Basic base64(<login>:<token>)` (`:` or control chars in login refused) |

`changeRequestStatus` may add `localRevision: { sha, changeId, uploadedAs }` and `stack: { number: null, base, layers }` (bottom first). Pushing to `refs/for/<branch>` stays host-only; extensions create changes via `/pr/create`. `auth.probe` carries no token (return `{ supported: true }` if anonymous reads fail and decide in `auth.verify`). `toPublicSourceControl(contribution)` returns `{ label, defaultInstances, custom }` for the approval dialog.

### Service-owned sign-in

Declare `login: { kind: "service", hint }` (with `engines.openchamber: ">=1.0.0"` for `login` or string IDs) when delegating auth to a local CLI. OpenChamber calls `auth.status` with normalized `session.instance`, `session.user: null`, empty `input`, and a no-token handle; return `{ user: null }` only when that instance has no login (errors preserve the account and bindings).

`auth.verify` and `auth.status` return `{ id, login, name?, email?, avatarUrl? }`. `id` is a positive safe integer or non-empty string ≤ 256 chars, kept verbatim without numeric conversion; compare via `String(current.id) === String(session.user.id)`.

OpenChamber binds `<instance>#cli:<user.id>` without storing tokens, re-checking on resolution. Declare known origins in `instances.defaultInstances`. On every resource call, check the CLI identity before and after reading; on mismatch return `{ ok: false, error: { code: "ACCOUNT_CHANGED", message: "The CLI account changed", status: 409 } }` (invalidates that account/bindings; trusted only on service-login calls).

Service-login handles cannot use the forge proxy: read via the CLI and leave clone/fetch/push on system Git (`mode: 'system'`). Failed CLI writes after reaching the service have an unknown outcome.

### Lifecycle

Registered when installed, enabled, `service`-approved, and declaring the role; pausing, withdrawing approval, or dropping the role unregisters it (routes return 404). Tokens survive pause and clear on uninstall. Spawns on first call and stops after `SOURCE_CONTROL_PROVIDER_IDLE_MS` (10 min) idle. Do not cache across calls (host caches status and invalidates on write).

### Calls

`POST /source-control` (`SOURCE_CONTROL_PROVIDER_PATH`), bearer token, parsed with `readSourceControlProviderRequest(body)` (`null` → HTTP 400). `provider` must appear in every DTO; `session.user` is `null` in `auth.*`; `input` follows `SourceControlProviderInputs`. Respond HTTP 200 `{ ok: true, data }` or `{ ok: false, error: { message (≤ 2000), status? (400–599), code? ([A-Z_]{1,64}) } }`.

| Method | Response `data` |
|---|---|
| `auth.verify` | `{ user: { id, login, name?, email?, avatarUrl? } }` |
| `auth.probe` | `{ supported, version?, message? }` (no token) |
| `auth.status` | `{ user: { id, login, name?, email?, avatarUrl? } \| null }` (only with `login`, no token) |
| `changeRequestStatus` | `ChangeRequestStatus` (open PR, else latest closed/merged) |
| `listChangeRequests`, `listIssues`, `issueComments`, `projectUpstream`, `projectBranches`, `listLabels`, `listReviewerCandidates` | JSON object/array ≤ `SOURCE_CONTROL_PROVIDER_RESPONSE_MAX` (`role: "assignee"` on `listReviewerCandidates` with `issueAssignees`) |
| `changeRequestContext` | `ChangeRequestContext`; with `includeTimeline`, adds `verdicts`, `reviewers`, `reviewerStates`, and `reviewComments[].thread` (`id`, `resolved`, `resolvable`, `first`, `outdated?`, `canReply?`, `canResolve?`); with `includeReferences`, adds `references` (`[{ kind, number, url, createdAt, title?, repo?, author? }]`). May include `reviews` (omit if unknown; `[]` means none) and `canDismissReviews`. |
| `getIssue` | UI issue DTO (supports `includeReferences`) |
| `reviewState` | `{ connected: true, viewerIsAuthor, headSha, draft: { id, body, comments: [{ id, path, side: "old" \| "new", line \| null, startLine \| null, body, author }] } \| null, threads, truncated }` |
| `readChangeRequestPatch` | `{ patch, meta: { owner, repo, number } }` (`capabilities.changeRequestPatch`; `sourceRepo` must stay in repo network) |
| `readChangeRequestFile` | `{ original, modified }` (`A` → empty `original`, `D` → empty `modified`) |
| `liveSummaries` | `{ summaries, issueSummaries }` (omit missing items; 401 fails batch) |
| `readChangeRequestHead` | `{ project: { id, owner, name }, headSha (40 hex), headBranch, headOwner }` |
| `resolveChangeRequestSource` | `{ sourceProject, targetProject, classification, headSha, headRef, endpoint }` (validated against instance/sha) |
| `mutation.resolveTarget` | `{ providerTarget (≤ 4 KB JSON), target }` (return `replayOf.target` on replay) |
| `mutation.perform` | Stored result keys (`number`, `merged`, `state`, `ready`, …) |
| `mutation.reconcile` | `{ state: "succeeded" \| "failed" \| "outcome-unknown", result? }` |

Target repositories must lie in the context's repository network (primary remote and fork parent; head may come from an external fork, except `/pr/create` where `headRemote` must be in the network).

Unflagged capabilities answer 501 (`/pr/thread/start` always answers 501); enabled capabilities should implement all their routes rather than returning `UNSUPPORTED` (501). `mutation.*` calls carry the route's `kind` and its normalized `input` with the `digest` stripped:

| Capability | Route | `kind` | Normalized `input` |
|---|---|---|---|
| `changeRequests` | `/pr/create` | `change-request-create` | `{ title, draft, body?, remote?, headRemote? }` |
| `changeRequests` | `/pr/update` | `change-request-update` | `{ title, body? }` |
| `changeRequests` (`presentation.features.baseChange`) | `/pr/base` | `change-request-base` | `{ base }` |
| `changeRequests` (`presentation.features.updateBranch`) | `/pr/update-branch` | `change-request-update-branch` | `{ expectedHeadSha }` |
| `changeRequests` (`presentation.features.rebase`) | `/pr/rebase` | `change-request-rebase` | `{ expectedHeadSha }` |
| `merge` | `/pr/merge` | `change-request-merge` | `{ method }` |
| `draftChangeRequests` | `/pr/ready` | `change-request-ready` | `{}` |
| `comments` | `/pr/comment`, `/issues/comment` | `change-request-comment`, `issue-comment` | `{ body }` |
| `commentEdit` | `/pr/comment/{update,delete}`, `/issues/comment/{update,delete}` | `change-request-comment-{update,delete}`, `issue-comment-{update,delete}` | `{ commentId, body }` / `{ commentId }` (verify item ownership) |
| `state` | `/pr/state`, `/issues/state` | `change-request-state`, `issue-state` | `{ state: "open" \| "closed" }` |
| `issues` (`presentation.features.issueAssignees`) | `/issues/assignees` | `issue-assignees` | `{ names }` (unflagged → 400) |
| `labels` | `/pr/labels`, `/issues/labels` | `change-request-labels`, `issue-labels` | `{ names }` |
| `reviewers` | `/pr/reviewers` | `change-request-reviewers` | `{ names }` (per `limits.reviewerId`) |
| `reviews` | `/pr/review` | `change-request-review` | `{ verdict, body? }` or `{ votes, body? }` |
| `reviewThreads.reply` | `/pr/thread/reply` | `change-request-thread-reply` | `{ threadId, body }` |
| `reviewThreads.resolve` | `/pr/thread/resolve` | `change-request-thread-resolve` | `{ threadId, resolved }` |
| `reviewDismiss` | `/pr/review/dismiss` | `change-request-review-dismiss` | `"others"`: `{ reviewId, dismissed?, message? }` (`dismissed` defaults true; dismissal requires a nonblank `message`; `dismissed: false` requires `reviewUndismiss`); `"own"`: `{ dismissed: true }` (no id or message) |

Branch writes (`baseChange`, `updateBranch`, `rebase`) default to `false` (`400 INVALID_SOURCE_CONTROL_MUTATION_CONTEXT` when off); `updateBranch` and `rebase` check `headSha === expectedHeadSha` (`409 SOURCE_CONTROL_MUTATION_TARGET_MISMATCH`). `reviewId` must be a positive decimal integer ≤ 16 digits (`400` otherwise).

Deadlines: `changeRequestStatus` 12 s, other reads 20 s, mutations 30 s, `auth.*` 15 s (`sourceControlProviderTimeoutMs`). Token-account writes count as definitely failed only when unreached or all proxy writes returned 4xx; otherwise `outcome-unknown`. `401` invalidates the account only when observed by OpenChamber's outbound proxy.

### Reaching the forge

`createSourceControlForge({ env: process.env })` posts to `${OPENCHAMBER_HOST_CALLBACK_URL}/source-control/outbound` with `Authorization: Bearer <handle>` (`SourceControlOutboundRequest`: `{ method, path, query?, headers?, body? }`). `path` stays on the instance origin, allowed `headers` are `accept`, `content-type`, `if-none-match`, and `range`, and `body` ≤ `SOURCE_CONTROL_OUTBOUND_BODY_MAX` (1 MB). Host injects auth, blocks redirects, and returns `{ status, headers, body }` (`SOURCE_CONTROL_OUTBOUND_RESPONSE_HEADERS` + `x-ratelimit-*`, body ≤ `SOURCE_CONTROL_OUTBOUND_RESPONSE_MAX`, 8 MB), throwing `SourceControlForgeError` (`HOST_UNAVAILABLE` on transport failure). Handles are single-call; never store them. Reference: `examples/source-control-provider`.

## Notification channel (`provides: ["notifications"]`)

Delivers notifications to external channels (Slack, Matrix, webhooks). Requires `contributes.notifications` iff `provides: ["notifications"]` (`invalid-service`). Channel id is `ext-<panel.id>` (`panel.id` ≤ `NOTIFICATIONS_GUEST_ID_MAX`, 28).

```json
"service": { "entry": "service/main.js", "runtime": "host", "provides": ["notifications"] },
"notifications": {
  "label": "Slack",
  "instances": { "kind": "fixed", "origin": "https://slack.com" },
  "token": { "header": "authorization", "scheme": "bearer", "scopes": ["chat:write"], "createPath": "/apps" }
}
```

| Field | Rules |
|---|---|
| `label` | Untranslated card name, 1–64 chars |
| `instances` | `{ kind: "fixed", origin }` (`https`) or `{ kind: "user", label, placeholder? }` (`https`, or loopback `http` for local dev; no paths/queries/credentials) |
| `token` | Same shape as source-control `token` (`header`, `scheme`, `username?`, `scopes?`, `createPath?`) |

Receives `GUEST_NOTIFICATION_KINDS` (`ready`, `error`, `question`, `permission`, `review`, `goal_complete`, `goal_blocked`, `goal_budget`) governed by existing Notification settings. Pausing stops delivery; uninstalling forgets accounts. In enterprise mode, channels receive only generic kind titles (no body, session name, or directory, matching mobile push redaction) and require allowed-repo installation.

### Calls

`POST /notifications` (`NOTIFICATIONS_PROVIDER_PATH`), service bearer, one call at a time (`NotificationsProviderRequest` parsed via `readNotificationsProviderRequest`, `null` → 400; `NotificationsProviderResult` validated via `notificationsProviderSchemasV1`):

| Method | Deadline | `data` |
|---|---|---|
| `auth.probe` | 15 s | `{ supported, message? }` (no token, `account: null`) |
| `auth.verify` | 15 s | `{ account: { id, login, name? } }` (token handle, `account: null`) |
| `notify` | 10 s | `{ delivered: true }` (account handle) |

Invalid responses count as failed deliveries (never retried; logged rate-limited without notification text). Only proxy-observed 401s invalidate the account.

### Reaching the server

`createNotificationsOutbound({ env: process.env })` posts to `${OPENCHAMBER_HOST_CALLBACK_URL}/notifications/outbound` with `Authorization: Bearer <handle>` (same path/header/1 MB body rules as source-control; throws `NotificationsOutboundError`). Never store handles. Stops after `NOTIFICATIONS_PROVIDER_IDLE_MS` (10 min) idle. Calls share a 200-item ordered queue per channel (excess dropped; pause cancels in-flight and clears queue; disconnect supersedes pending connect; enterprise mode is re-checked immediately before send). Reference: `examples/notification-webhook`.

## Tracker (`provides: ["tracker"]`)

Integrates external work-item trackers alongside Linear. Requires `contributes.tracker` iff `provides: ["tracker"]` (`invalid-service`; mutually exclusive with `sourceControl`). Id is `ext-<panel.id>` (`panel.id` ≤ `TRACKER_GUEST_ID_MAX`, 28).

```json
"service": { "entry": "service/main.js", "runtime": "host", "provides": ["tracker"] },
"tracker": {
  "wire": 1,
  "label": "YouTrack",
  "instances": { "kind": "user", "label": "Server address", "placeholder": "https://youtrack.example.com" },
  "auth": {
    "token": { "header": "authorization", "scheme": "bearer", "createPath": "/users/me?tab=account-security" },
    "oauth": { "authorizeUrl": "/hub/api/rest/oauth2/auth", "tokenUrl": "/hub/api/rest/oauth2/token", "scopes": ["YouTrack"] }
  },
  "capabilities": { "stateUpdate": true, "labels": true, "priority": true, "filters": { "people": true }, "projectMapping": true, "sessionComments": true },
  "stateFilters": ["open", "all", "todo", "in-progress", "done", "inReview"],
  "identifier": "key-number",
  "urls": { "item": ["/issue/{id}", "/{segments+}/issue/{id}", "/agiles/{segment}/current?issue={id}"] }
}
```

| Field | Rules |
|---|---|
| `wire` | `1` |
| `label` | Untranslated name, 1–64 chars |
| `instances` | `fixed` (`https`) or `user` (`https`, or loopback `http`; no paths/queries/credentials) |
| `auth` | `token`, `oauth` (`authorizeUrl`, `tokenUrl`, `scopes?` — PKCE S256), or both |
| `capabilities` | Optional flags: `multipleAccounts`, `stateUpdate` (`states.list`), `children`, `labels`, `priority`, `filters.people`, `filters.priority`, `projectMapping` (`containers.list`), `sessionComments` (`comments.create`) |
| `stateFilters` | 2–16 unique ids in menu order: `open`, `all`, neutral categories (`triage`, `backlog`, `todo`, `in-progress`, `done`, `canceled`), and custom ids (`^[a-z][a-zA-Z0-9-]{0,31}$`) |
| `identifier` | `key-number` (`PROJ-42`), `number` (`123`), or `short-code` (case-insensitive, sent upper-cased) |
| `urls.item` | 1–8 link templates using `[A-Za-z0-9._~-]` and `TRACKER_URL_TOKENS` (`{id}` once, `{segment}`, `{segments+}`), optional `?name={id}`; compiled by host |

Without `contributes.integration`, frames receive `{ connected, account }` via `host.onConnection` (reads disconnected until status loads). Pausing removes UI surfaces while keeping accounts; uninstalling deletes accounts. Enterprise mode restricts install to allowed repos, passes no conversation content, and posts only fixed labels + session links in `sessionComments`.

### Calls

`POST /tracker` (`TRACKER_PROVIDER_PATH`), service bearer (reads may overlap, each with its own handle). Parse with `readTrackerProviderRequest` (`null` → 400) and validate outputs with `trackerProviderSchemasV1` (failure → `502 MALFORMED_PROVIDER_RESPONSE`). Items omit `provider` and use http(s) `url`, 6 neutral `state.category` values or `null`, and `priority` (`none` | `urgent` | `high` | `medium` | `low`). Proxy-observed 401s invalidate the account.

| Method | Deadline | `input` | `data` |
|---|---|---|---|
| `auth.probe` | 15 s | `{}` | `{ supported, message? }` (no credential) |
| `auth.verify` | 15 s | `{}` | `{ account: { id, login, name?, avatarUrl? } }` |
| `items.list` | 20 s | `{ query?, cursor?, state, people, priority, containerId }` | `{ items, cursor, hasMore }` (≤ `TRACKER_PROVIDER_LIST_MAX`, 100; link/id queries resolve via `items.get` first) |
| `items.get` | 20 s | `{ id }` | `{ item }` (`TrackerProviderItem` by `id` or upper-cased identifier, else `null`) |
| `items.updateState` | 30 s | `{ id, stateId }` | `{ item }` (write handle) |
| `items.liveSummaries` | 20 s | `{ identifiers }` (≤ 50) | `{ items: [{ identifier, title, state: { name, category } }] }` |
| `states.list` | 20 s | `{ containerId }` | `{ states: [{ id, name, category, position }] }` |
| `containers.list` | 20 s | `{}` | `{ containers: [{ id, key, name }] }` |
| `comments.create` | 30 s | `{ identifier, body }` | `{ comment: { id } \| null }` (write handle) |

### Reaching the server

`createTrackerOutbound({ env: process.env })` posts to `${OPENCHAMBER_HOST_CALLBACK_URL}/tracker/outbound` (`Authorization: Bearer <handle>`, throws `TrackerOutboundError`; same path/header/1 MB body rules). Read handles allow `GET` only (`403 METHOD_NOT_ALLOWED`). OAuth tokens refresh before expiry. Session comments fire on `started`, `completed`, and `failed` (only with shareable links). Idle stop: `TRACKER_PROVIDER_IDLE_MS` (10 min). Reference: `examples/tracker-provider` (`scripts/tracker-provider-example.test.ts`).

## Usage provider (`provides: ["quota"]`)

Reports quota windows alongside built-in providers under `ext-<panel.id>` (`panel.id` ≤ `QUOTA_GUEST_ID_MAX`, 28). Requires `contributes.quota` iff `provides: ["quota"]` (`invalid-service`).

```json
"service": { "entry": "service/main.js", "runtime": "host", "provides": ["quota"] },
"quota": { "providers": ["openrouter", "deepinfra"] }
```

`providers` lists up to `QUOTA_PROVIDERS_MAX` (16) unique OMP provider ids (`OPENCODE_PROVIDER_ID`); may be empty when credentials live in extension settings. The approval dialog lists the providers and warns that the service receives the credential OMP holds for each of them and nothing else. Changing `providers` requires re-approval. Usage UI reads configured `ext-*` quota providers from `/api/quota/extensions` directly (not the guest catalog), while isolated-space servers carry no extensions.

### Calls

`POST /quota` (`QUOTA_PROVIDER_PATH`), service bearer (concurrent refreshes deduplicate to one call):

- `usage.read` (20 s deadline): receives `{ credentials }` (`QuotaProviderCredential`: `{ type: "api", key }` or `{ type: "oauth", access, refresh, expires, … }` for present OMP credentials) and returns `QuotaProviderUsageData` (`ok`, `configured`, `error?`, `planLabel?`, `usage: { windows, models }`; ≤ 32 windows, ≤ 64 models).
- Return `configured: false` only when a listed OMP credential is missing; for missing extension-owned keys, return `configured: true` with an `error`.
- Parse with `readQuotaProviderRequest` (`null` → 400); invalid responses return `502 MALFORMED_PROVIDER_RESPONSE` while retaining the last card reading. `QuotaProviderWindowValue.spent` must be a `number` (`null` is rejected). Host derives `toUsageWindow` fields; OpenChamber does not refresh OMP OAuth logins for the service.
- Service talks directly to provider APIs (no outbound proxy). Stops after `QUOTA_PROVIDER_IDLE_MS` (10 min) idle; the Usage page refreshes every 3 minutes while open. Reference: `examples/quota-provider` (`scripts/quota-provider-example.test.ts`).

## Session events (`contributes.sessionEvents`)

Subscribes a `service` to session lifecycle events (`invalid-session-events` without `service`; declare an `engines.openchamber` floor). `events` lists 1–8 distinct types:

| Type | Trigger |
|---|---|
| `turn-finished` | Session's run ended (session idle, or unloaded after it) with no running subagent, open ask, goal, or auto-review (stopped turns excluded); `reply` is the reply of the run that completed |
| `turn-failed` | Turn ended in error |
| `permission-asked` | Unsettled permission ask 500 ms after prompt |
| `question-asked` | Session form or page ask (MCP elicitations excluded) |
| `turn-started` | Once per turn start, including turns nobody watches in a UI |
| `session-created` | Session or subagent (`session.parentId`) created |
| `session-archived` / `session-deleted` | Session archived / deleted, with the project directory in `project.directory` |

`content: true` requires the `transcript` capability (gated with `service` in enterprise mode). Grant scope tracks both `events` and `content`.

### Wire

`POST /session-events` (`SESSION_EVENTS_PATH`), service bearer, `GuestSessionEventRequest` (`v: 1`, `requestId`, `event: { id, type, at, session, project: { directory }, linked, permission?, question? }`, optional `content` when `transcript` is granted):

- `turn-finished` `content`: `sessionTitle`, `reply` (truncated at `SESSION_EVENT_REPLY_MAX` = 64,000 with `replyTruncated`); `turn-failed`: `error { type, message }`; `permission-asked`: `action`, `resources`, `message`; `question-asked`: `ask` (`GuestFormField` entries omit hidden `when`-filtered fields; `sessions.answerForm` applies defaults and drops unmet `when` fields). Every advertised field is answerable through `sessions.answerForm`: fields whose key exceeds its 256-char limit are omitted whole, as are disabled options, options whose value exceeds the 1,000-char multiselect limit, and options beyond the 100 the answer route can accept — identifiers are never truncated, because a truncated identifier could never be answered. Such controls stay answerable in the session's UI.
- Parse with `readSessionEventRequest` (`null` → 400); respond HTTP 200 `{ ok: true }` or `{ ok: false, error }` (`GuestSessionEventResult`, validated via `sessionEventResultSchema`, `error` ≤ `SESSION_EVENT_ERROR_MAX`).

### Delivery

Delivers host sessions across all projects (excluding isolated spaces), whether or not anyone watches the session in a UI: the host holds one lease per observed session — never counted per prompt — from the moment a run is accepted at the dispatch boundary, and releases it when the session's snapshot shows no active run and no deferred turn end (a turn end deferred on detached subagents keeps the stream open until they settle). Starts on first event, stops after `SESSION_EVENTS_IDLE_MS` (10 min) idle, queues up to `SESSION_EVENT_PENDING_MAX` (200) events (preparation also caps at 1 oldest + 200 pending), and sends 1 in-flight request at a time (`SESSION_EVENT_TIMEOUT_MS` = 10 s). Failures trigger a 30 s drop backoff. At-most-once delivery with no persistence; duplicate idle events collapse. Reference: `examples/session-events-log`.

## Waits (`contributes.waits`)

Lets agents suspend a turn via `openchamber`'s `wait.start` (`<panel.id>/<id>`) until the service fires (`wake` capability, keyed by sorted wait ids; requires `service` (`invalid-waits`) and `engines.openchamber: ">=1.0.0"`).

| Field | Rule |
|---|---|
| `id` | Kebab-case, unique, ≤ 32 chars |
| `title` | 1–40 chars |
| `description` | 1–200 chars |
| `params` | ≤ 8 flat `{ type: "string" \| "number" \| "boolean", description?, required? }` |
| `interval` | 10,000–3,600,000 ms (default 30,000) |

### Wire

`POST` with service bearer; parse via `readWaitStartRequest` / `readWaitCheckRequest` (`null` → 400):

- `WAITS_START_PATH` (`/waits/start`): `{ v: 1, requestId, wait: { id, type, args, session: { id, directory } } }` → `{ ok: true, state?, label? }` or `{ ok: false, error }`.
- `WAITS_CHECK_PATH` (`/waits/check`): `{ v: 1, requestId, waits: [{ id, type, args, state }] }` (≤ 50 waits) → `{ results: [{ id, fired: false, state? } | { id, fired: true, summary }] }` (omitted waits stay pending).

`state` ≤ 4,096 JSON chars (persisted by host across idle restarts), `label` ≤ 80 chars, `summary` 1–2,000 chars (`<`/`>` stripped, wrapped as extension report). Invalid check envelopes double the interval up to 10 min and expire with a wake after 6 hours; per-entry limit violations expire that wait only. Timeout: `WAIT_REQUEST_TIMEOUT_MS` (10 s); stops after 10 min idle. Each wait fires once when session/subagents are idle (skipped if archived; ended with wake if paused, uninstalled, unapproved, or wait type removed). Unsupported in isolated spaces. Reference: `examples/wait-kit`.

## Shared surface (`surface: true`)

Draws a host-managed canvas in the rail panel with input forwarding. Control states: `none`, `agent` (`SURFACE_AGENT_HOLD_MS` = 30 s after each host action), or `user` (claimed on first click/wheel/key/paste; hover does not claim; second viewers observe read-only). While the user holds control, the host refuses the browser provider's actions with a message telling the agent to wait or ask; every control change is posted to the service so its own automation can pause. Keeps service alive while any viewer is attached.

### Wire

| Call | Contract |
|---|---|
| `GET /surface/frame?after=<seq>&wait=<ms>` | 200 `image/jpeg` \| `image/png` (≤ `SURFACE_FRAME_MAX_BYTES`, 8 MB) with `x-surface-seq` (≥ 1), `x-surface-width`, `x-surface-height`, optional `x-surface-title`, `x-surface-agent-active: 1`; 204 on timeout. One frame at a time per viewer. |
| `POST /surface/input` | `{ events: SurfaceInputEvent[] }` (`pointer`, `wheel`, `key` with `keyCode`, `text`), parsed via `readSurfaceInputBatch` (`null` → 400). Headers `x-surface-viewer` and `x-surface-frame-seq`; return 409 to reject stale-frame input. |
| `POST /surface/control` | `{ controller: "none" \| "agent" \| "user", viewer? }` (`readSurfaceControlNotice`). Advisory. |
| `POST /surface/resize` | `{ width, height }` in device pixels (`readSurfaceResizeRequest`); return settled `{ width, height }` or 400. |
| `GET /surface/clipboard` | `{ text }` copied after `Ctrl/Cmd+C`. |

Inputs, control notices, resizes, and clipboard reads are serialized per viewer. `Ctrl/Cmd+C` sends a `key` event followed by `/surface/clipboard`; paste sends `text`; host shortcuts yield while focused.

### Your own controls beside the picture

Adding `panel.entry` docks a sandboxed panel (`panel.dock`: `top` default | `bottom` | `left` | `right`; `panel.size`: default 40 px; `host.setHeight(px)` clamped from 24 px to 50% of panel). `serviceRequest` from open windows carries `x-surface-viewer`, `x-surface-viewer-controls` (`1` | `0`), and `x-surface-frame-seq` while a viewer is open. Exports: `SURFACE_*`, `SurfaceInputEvent`, …; reference: `examples/browser-provider-stub`.
