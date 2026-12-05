# Linear Module Documentation

## Purpose

Owns the Linear tracker (`../trackers/`): OAuth, workspace accounts, issue lookup/updates, team-to-project mapping, and opt-in session status comments. Credentials live on the OhPiChamber server so web, desktop, and paired mobile clients share them. Multiple Linear workspaces can be stored with one marked current; issue lists, mappings, and new OAuth target the current workspace, while session status comments use the workspace that started the session.

## Entrypoints and structure

Implementation files are `.ts` (relative imports retain `.js` specifiers):

- `index.ts`: lazy-load boundary exporting `linearLibraries`, imported on demand by `routes.ts` and `tracker.ts` to keep Linear out of server startup.
- `routes.ts`: Express routes for `/linear/oauth/callback`, `/api/linear/auth/*`, `/api/linear/issues/*`, `/api/linear/mapping`, `/api/linear/preferences`, and `/api/linear/session-status`. Retained for legacy bundled mobile UIs and SDK host-Linear guests.
- `tracker.ts`: `LINEAR_TRACKER_DESCRIPTOR` and `createLinearTracker` adapter mapping Linear shapes to `../trackers/tracker-contract.d.ts` (categories: `triage`→`triage`, `backlog`→`backlog`, `unstarted`→`todo`, `started`→`in-progress`, `completed`→`done`, `canceled`/`duplicate`→`canceled`; priorities 0–4; team→container; `subIssueProgress`→progress; `subIssues`→children; comment `user`→author; workspaces→accounts). `matchLinearUrl` shares `packages/ui/src/lib/trackers/linearUrlCases.fixture.ts` with the UI. Live summaries keep `state.type` beside `state.category` for older bundled UIs. Unmapped future Linear state types fall back to `todo` in live summaries.
- `auth-status.ts`: shared broker-claim, identity refresh, 401 eviction, and disconnect handler used by `routes.ts` and `tracker.ts`.
- `auth.ts`: auth persistence (`linear-auth.json`), client id/secret, scopes, redirect/broker config, and session-comment preference.
- `oauth.ts`: authorization-code + PKCE S256, broker hand-off, token refresh, and revocation.
- `client.ts`: GraphQL helper, viewer/organization lookup, and token refresh. Prefers `extensions.userPresentableMessage` / validation constraints, sets `LinearApiError.userError`, and sends `public-file-urls-expire-in: 3600` so attachment URLs in previews are readable.
- `issues.ts`: list/search/get issues, workflow states, `issueUpdate`, and `commentCreate`. Resolves identifiers and Linear URLs to UUIDs before `issueUpdate`. Includes `state.id`, `priority` (0–4), `labels`, `parent` (without labels), and `subIssueProgress` (`{ total, done, more }`, fetching up to 20 sub-issue states on list and 100 sub-issues on get/update to stay under Linear's 10,000-point complexity limit).
- `issue-contracts.ts`: validated issue shapes shared by readers and adapters.
- `teams.ts`: lists Linear teams for mapping UI.
- `mapping.ts`: stores default and per-team project paths separately from auth so disconnect keeps mappings.
- `status.ts` & `status-runtime.ts`: deduplicated started/completed/failure comments triggered by Canonical `session.status` idle and `run.failed` events (cancellation posts no comment). Post failures are logged and swallowed; they never fail session operations.
- `packages/web/src/api/linear.ts`: client wrapper shared across Web, Electron, and mobile.

## Public routes

Shared UI uses `/api/tracker/linear/*` (`../trackers/DOCUMENTATION.md`). The legacy routes below share the same backing functions; `POST /api/linear/auth/start`, `PUT /api/linear/mapping`, `POST /api/linear/issues/update`, and `POST /api/linear/session-status` use a `16kb` JSON parser. List/get/states/update/mapping/session-status return `200 { connected: false }` when disconnected. Error responses use the shared Host problem shape (`application/problem+json` from `../shared/http-problem.ts`): `400`/`404` carry `code: 'INVALID_REQUEST'`/`'NOT_FOUND'` with title `Host request failed`, `500` carries `code: 'OPERATION_FAILED'` with title `Host operation failed`; the user-facing message is `detail`, and route machine codes (such as `LINEAR_BROKER_NOT_CONFIGURED`, `LINEAR_CLIENT_ID_MISSING`, `LINEAR_USER_ERROR`) move to `details.reason`.

- `GET /linear/oauth/callback`: direct redirect fallback when `OHPICHAMBER_LINEAR_REDIRECT_URI` / `linearRedirectUri` is configured instead of a broker.
- `GET /api/linear/auth/status`: returns `{ connected, user, organization, scope, workspaces }` (never tokens) plus `signIn: { reason: 'broker-url-missing', setting: 'OHPICHAMBER_LINEAR_BROKER_URL', settingsKey: 'linearBrokerUrl' }` when sign-in is unconfigured. Drops only a 401 workspace; identity refresh preserves `authorizedAt`.
- `POST /api/linear/auth/start`: returns `{ authorizationUrl, expiresIn, scope }`. Accepts `origin: "desktop"` for deep-link return and uses `prompt=consent`. Returns `400` with `details.reason` `LINEAR_BROKER_NOT_CONFIGURED` or `LINEAR_CLIENT_ID_MISSING` when unconfigured.
- `POST /api/linear/auth/activate`: `{ organizationId }` switches the current workspace (`400` if missing, `404` if unknown).
- `DELETE /api/linear/auth`: revokes the current workspace refresh token when present and removes only that workspace; other workspaces and mappings remain.
- `GET /api/linear/issues/list?query=&cursor=&status=&assignee=&teamId=&priority=`: omitted `status` returns incomplete states (`open`). Accepts `all`, `backlog`, `todo`, `started` (excluding `In Review`), `inReview`, `completed`, `canceled` (excluding `Duplicate`), and `duplicate`; `assignee` (`any`|`me`), `teamId`, `priority` (`all`|`none`|`urgent`|`high`|`medium`|`low`). An identifier or Linear URL fetches that issue directly regardless of state or filters.
- `GET /api/linear/issues/get?id=`: one issue with description, comments, team, `state.id`, `priority`, and `labels` (`400` if missing `id`). Used by host-Linear guests for public file URLs.
- `GET /api/linear/issues/states?teamId=`: workflow states ordered by type (`backlog`, `unstarted`, `started`, `completed`, `canceled`) then `position` (`400` if missing `teamId` or Linear validation error).
- `POST /api/linear/issues/update`: `{ id, stateId }` resolves identifier/URL to UUID and updates state (`400` on missing/invalid inputs; 401 drops only that workspace).
- `GET /api/linear/mapping` / `PUT /api/linear/mapping`: reads or replaces `{ defaultProjectPath, teamProjectPaths }`. Missing mapping file is empty; malformed file is `500`.
- `GET /api/linear/preferences` / `PUT /api/linear/preferences`: reads or sets `{ sessionComments: boolean }` (`400` on non-boolean).
- `POST /api/linear/session-status`: `{ kind, sessionId, issueIdentifier?, sessionOrigin? }` (`started` requires `issueIdentifier`; `completed`/`failure` reuse the stored issue/origin; deduplicated up to 500 sessions). Checks disconnected (`{ connected: false }`), disabled (`skipped: 'disabled'`), and public origin (`skipped: 'origin-not-public'`, rejecting loopback, private LAN, CGNAT, link-local, single-label hosts, and deep links). Comment body is `[OhPiChamber session started|completed|failed](url)` without titles so brackets cannot break Markdown links.

## Invariants

- `readLinearAuthStatus` claims any finished broker result before reading stored workspaces so the first status poll after OAuth reports connected.
- `postLinearSessionStatus` checks disconnection before `linearSessionComments` so disconnected users keep the connect prompt.
- `LINEAR_TRACKER_DESCRIPTOR.stateFilters` defines the filter menu order (`inReview` and `duplicate` are Linear name-based filters; `duplicate` maps to category `canceled`).
- Parent and sub-issue summaries omit labels, and linked-issue batch summaries request at most 50 identifiers to stay within Linear's 10,000-point query complexity cap.
- Person display name prefers Linear's `name` over `displayName`, falling back to `displayName` only when `name` is empty (`packages/web/src/api/trackers-legacy-linear.ts` matches).
- `hostAccess` serves host-Linear guests via the guest proxy so tokens remain on `apiOrigin` and are never returned to clients.

## Auth storage and config

All storage files live in `$OHPICHAMBER_DATA_DIR` (default `~/.config/ohpichamber`), written atomically with best-effort `0o600` permissions (so platforms without POSIX mode support still complete writes):

- `linear-auth.json`: `{ workspaces: [{ accessToken, refreshToken, user, organization, workspaceId, current, authorizedAt, ... }] }`. `workspaceId` is organization id, `user:<id>`, or `legacy`. Legacy single-object files rewrite to this shape on read.
- `linear-mapping.json`: `{ workspaces: { [workspaceId]: { defaultProjectPath, teamProjectPaths } } }`.
- `linear-session-status.json`: newest 500 session records.

Configuration precedence (env → `settings.json` → default):
- Client ID: `OHPICHAMBER_LINEAR_CLIENT_ID` → `linearClientId` → built-in default.
- Client secret (optional with PKCE): `OHPICHAMBER_LINEAR_CLIENT_SECRET` → `linearClientSecret`.
- Scopes: `OHPICHAMBER_LINEAR_SCOPES` → `linearScopes` → `read,write,comments:create`.
- Session comments: `linearSessionComments` boolean (default off; written via `PUT /api/linear/preferences`).
- Broker / redirect: `OHPICHAMBER_LINEAR_BROKER_URL` → `linearBrokerUrl` → none; `OHPICHAMBER_LINEAR_REDIRECT_URI` → `linearRedirectUri` → `<broker-url>/callback`. See [`OAUTH-BROKER-HANDOFF.md`](./OAUTH-BROKER-HANDOFF.md) for the self-hosted broker contract and `400`/`status` responses when unconfigured.

## OAuth contract

- Authorization code + PKCE S256 (actor is `user`; no client-credentials or device flow).
- Access tokens expire in 24 hours; refresh tokens rotate and must be persisted on every refresh. Concurrent refreshes share one in-flight promise per workspace.
- `invalid_grant` / 401 on refresh or GraphQL clears only that workspace; network failures preserve the stored workspace.

## Project mapping

Starting a session or worktree from an issue uses the Linear team's mapped project path, else the default project path, else prompts the user to configure Settings → Integrations (no fallback to the active project). New Worktree from Git stays in the currently active project.

## Shared UI and contributor rules

- Shared UI uses `useTrackerAuthStore` and descriptor-driven components through `RuntimeAPIs.trackers`. Legacy `linear-issue` links remain readable with `kind: 'linear'`.
- Magic prompts use `linear.issue.review.visible` / `.instructions` (do not reuse GitHub templates).
- Never log tokens, authorization codes, PKCE verifiers, or client secrets. Do not register Linear under Git or third-party plugin rows.

## Notes on preserved runtime behavior

- `readStoredLinearMapping` and `mergeLinearMappingView` keep direct own/object lookup behavior without normalizing `constructor`-like workspace or team ids.
- `registerLinearRoutes` answers every caught 5xx with a fixed category sentence as the problem `detail` and logs the raw error once server-side through `redactGitText` (`../git/redaction.ts`); upstream messages only reach the client on user-fixable `400`s (`LINEAR_USER_ERROR`, unconfigured sign-in, invalid mapping input). Request bodies are parsed with zod at the route boundary (`parseBody` in `../shared/http-problem.ts`): a non-object body or a missing/wrongly-typed required field is a `400 INVALID_REQUEST` before any library call. `POST /api/linear/auth/start` keeps the legacy lenient `origin` coercion — any value other than `'desktop'` is treated as a web flow rather than rejected.
- `status-runtime.ts` passes session ids directly to `postLinearSessionStatus` for validation and keeps alias order and abort handling intact.
