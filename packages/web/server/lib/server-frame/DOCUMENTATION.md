# Server frame

## Ownership

This module owns the frame around feature runtimes: CLI options and entry (`cli-options.ts`, `cli-entry-runtime.ts`), base bootstrap (`bootstrap-runtime.ts`), common middleware and core status/auth/settings routes (`core-routes.ts`, `api-auth-gate.ts`, `health-route.ts`, `free-port-route.ts`), static/SPA routes (`static-routes-runtime.ts`), feature route composition (`feature-routes-runtime.ts`), startup (`startup-pipeline-runtime.ts`, `server-startup-runtime.ts`), and graceful shutdown (`shutdown-runtime.ts`). `../../runtime.ts` composes the server (`../../DOCUMENTATION.md`).
## Invariants

- Private diagnostic exports check the socket peer and reject relayed requests because forwarding headers do not prove that the caller is on this machine. Pairing redemption rate limits also use the socket peer because that endpoint is unauthenticated and forwarding headers can change a bucket.
- `/health` stays open so the CLI, Electron, and paired clients can read liveness without a session. Only a direct loopback caller (`isLocalPeer`) gets the full snapshot (`agentService` phase/pid/port/ompVersion, `desktopNotifyEnabled`, `planModeExperimentalEnabled`, `apiOnly`). Any other caller, including one behind a reverse proxy on this machine (carrying `Forwarded`, `X-Real-IP`, or any `X-Forwarded-*` header) or the private relay, gets a public answer built from an allowlist in `health-route.ts`: liveness (`status`, `timestamp`, `ohpichamberVersion`, `runtime`, `compatibility`) and `serverId`. A new snapshot field stays private until `publicHealthSchema` names it.
- Learned server addresses carry the stable signing-key identity so clients can verify an address before sending it a bearer token. Reachable non-loopback browser origins supplement interface discovery because a reverse-proxy domain may be the only usable direct address.
- UI sessions and the desktop shell's local client can manage all devices; other client tokens are limited to their own record. Push registrations are removed before revoked device rows, while their ownership can still be identified; cleanup failure preserves rows for retry. A revocation already persisted remains successful if its later push cleanup fails.
- The repository credential helper authenticates with its own per-start secret and same-machine restriction. It cannot obtain a UI session, so the common session guard exempts its exact route and leaves authority checking to the helper route. Sandboxed preview and extension reads similarly rely on path grants, and OAuth callbacks rely on issued state.
- Shutdown closes guest admission and stops event subscribers and wait checks in the same tick. Otherwise a healthy service can receive a shutdown refusal through a still-active subscriber and be classified as broken or backed off.
- An HTML document in the dist root, requested by any spelling `express.static` would resolve to it (percent-encoded characters or separators, repeated or `.` segments) or through the SPA fallback, gets a validator derived from its bytes, so the static routes never answer 304 to a copy of a different document. The route decodes and normalizes the path and takes it only when the result is a file directly in the dist root, so the lookup never leaves it. Hashed files under `assets/` stay `immutable`.

## Decisions

### Why shutdown routes bind the same auth as the `/api` gate and fail closed without it

`registerServerStatusRoutes` runs before the `/api` auth gate is mounted, so
`POST /api/system/shutdown` and `POST /api/system/dev-shutdown` cannot rely on
middleware ordering; each invokes `requireShutdownAuth` inside its own handler
and only answers `{ ok: true }` after it passes. A tunnel-scoped request
answers to the tunnel session, everything else to the UI session or client
bearer token. When no auth controller is configured the routes fail closed and
refuse every peer with 403, loopback included: production always wires the
controllers, so a missing controller is a wiring defect, and an unauthenticated
kill of the host process group must never be reachable. The passwordless
loopback case still passes because a controller exists then — `createUiAuth` is
always constructed at bootstrap, and with no password configured its
`requireAuth` admits the request. The dev shutdown keeps its opt-in environment
flag and same-origin check ahead of the auth. No socket-peer carve-out
remains, and forwarding headers never grant access or weaken the credential
requirement: under an active tunnel they only feed the request-scope
classification that selects which credential is required, and they can only
reduce trust — a forwarded non-loopback address demotes the request to the
stricter `unknown-public` handling, never the reverse. Admission is decided by
credentials alone, so a reverse proxy or relay that terminates elsewhere
reaches the routes only when the caller carries a valid tunnel session, UI
session, or client bearer token.

### Why static assets and service workers use different cache lifetimes

Vite asset filenames identify their content, so immutable caching avoids revalidation round trips for lazy chunks over remote connections. Service workers need short-lived responses so clients, including iOS, can discover updates.

### Why HTML documents are validated by their bytes and not by file stats

An HTML document in the dist root (`index.html`, `mobile.html`, `mini-chat.html`, and `index.html` again as the SPA fallback) names its build's hashed assets, which clients hold as immutable, so one stale document keeps a whole old build running. `express.static` validates by size and mtime. Nix stamps every build output with the same mtime, so two builds whose documents had the same size sent the same ETag, and a new server answered 304 to a browser holding the old document. The static routes decode and normalize the requested path the way `express.static` does, so a spelling such as `/inde%78.html` or `//mobile.html` cannot reach the stat-based validator, then read each document and send it with `res.send`, whose ETag is a hash of the bytes, with `Cache-Control: no-cache` and no `Last-Modified`. `express.static` runs with `index: false` so `/` reaches the SPA fallback and gets the same treatment. Clients revalidate on every load and still get 304 while the build is unchanged. The document is read on every request because a hash taken at startup goes stale when the dist directory is rebuilt in place.

### Why isolated exceptions keep serving and not always stop the host

A server embedded in Desktop or launched manually may have no supervisor to restart it after a stray socket exception. It logs isolated exceptions and keeps serving; a sustained exception storm triggers shutdown because continued operation is no longer reliable.

### Why `/health` answers remote callers from an allowlist

The endpoint serves both unauthenticated liveness/identity probes and local Agent Service diagnostics. Remote, tunnel, relay, and reverse-proxied callers need only liveness and `serverId`, not the Agent Service's PID, internal port, OMP version, or host mode flags. `isLocalPeer` rejects non-loopback sockets, `x-ohpichamber-relay-connection`, any `Forwarded`/`X-Real-IP`/`X-Forwarded-*` header, and non-local tunnel scopes for both `/health` and `/api/diagnostics/local-files`.

### Why one terminal error middleware owns unexpected route failures

Express 5 forwards sync throws and async rejections from route handlers to the
error middleware chain. Before this middleware existed, an unhandled failure
fell to Express's default handler, which answers an HTML error page that JSON
clients cannot parse — so a route author forgetting a local `try/catch`
produced an off-contract failure. `createTerminalErrorHandler` is registered
once, after static routes in the startup pipeline (the last middleware before
the listener starts), so every feature route sits upstream of it regardless of
registration order elsewhere. It logs the failure server-side with the request
method and URL, piping the message through `../git/redaction.ts` first because
an uncaught error escaping a Git route can carry credential-bearing URLs, then
answers the shared problem shape (`500` `INTERNAL_ERROR`, fixed detail
sentence) so exception messages, stacks, paths, and secrets never reach the
client. When the response has already started streaming it destroys
the socket instead, because a half-sent success cannot become a problem
document. Routes keep their own `try/catch` only where they map a failure to a
specific status or code; the terminal middleware is the backstop, not the
mapping layer.

## Modules

- `cli-options.ts`: CLI and environment option parsing for server startup.
- `env-flags.ts`: process environment feature detection owned by the frame — `isEnvFlagEnabled`/`isEnvFlagDisabled` coercion, desktop-notification detection (`OHPICHAMBER_DESKTOP_NOTIFY`, desktop runtime, or the `ohpichamber-server` binary argv), plan-mode experiment flags, and the API compression skip precedence (explicit skip flag beats enable override, enable override beats the desktop-runtime default).
- `cli-entry-runtime.ts`: direct-execution detection, option parsing, and server bootstrap.
- `bootstrap-runtime.ts`: `createBootstrapRuntime` wiring base routes, `uiAuthController`, canonical host routes, `/api` directory gate, notifications, TTS, and ohpichamber routes.
- `api-auth-gate.ts`: `isRouteGatedApiRequest` and `createApiAuthGate` middleware.
- `core-routes.ts`: `isRequestAuthorized`, `registerServerStatusRoutes`, `registerAuthAndAccessRoutes`, and `registerCommonRequestMiddleware`.
- `settings-utility-routes.ts`: `registerSettingsUtilityRoutes` (theme import/list/delete plus the theme catalog), registered by `feature-routes-runtime.ts`.
- `free-port-route.ts`: `registerFreePortRoute` (`GET /api/system/free-port`).
- `health-route.ts`: `registerHealthRoute` (`/health` allowlist vs local diagnostics snapshot).
- `server-utils-runtime.ts`: `createServerUtilsRuntime` exporting `buildAugmentedPath`, `searchPathFor`, and `isExecutable`.
- `static-routes-runtime.ts`: `createStaticRoutesRuntime` serving dist assets, SPA fallback, PWA manifest, and API-only headless page.
- `feature-routes-runtime.ts`: `createFeatureRoutesRuntime` composing feature routes and lazy `hydrateBoundCheckout`.
- `error-middleware.ts`: `createTerminalErrorHandler`, the terminal Express error middleware registered after static routes in the startup pipeline.
- `startup-pipeline-runtime.ts`: `createStartupPipelineRuntime` wiring terminal, dictation, message-stream WS, static routes, HTTP listener, and `startAgentService()`.
- `server-startup-runtime.ts`: `createServerStartupRuntime` (`resolveBindHost`, `startListeningAndMaybeTunnel`, `attachProcessHandlers`).
- `shutdown-runtime.ts`: `createGracefulShutdownRuntime` (`gracefulShutdown`, `trackServerConnections`).

## Routes (`core-routes.ts` and sibling modules)

- **Status & system (`registerServerStatusRoutes`):**
  - `GET /health` (full local snapshot only for `isLocalPeer`; allowlisted liveness elsewhere)
  - `GET /api/diagnostics/local-files` (loopback-only + UI auth)
  - `GET /api/version`
  - `POST /api/system/shutdown` (requires `requireShutdownAuth`)
  - `POST /api/system/dev-shutdown` (requires `OHPICHAMBER_DEV_SHUTDOWN=true`, same-origin, and `requireShutdownAuth`; kills preview loopback ports and process groups)
  - `GET /api/system/info` (open before login for CLI PID matching; `port` and `tunnelUrl` included only when `isRequestAuthorized`)
- **Auth & access (`registerAuthAndAccessRoutes`):**
  - `GET/POST /auth/session`, `POST /auth/url-token`, `GET /auth/passkey/status`, `POST /auth/passkey/{authenticate,register}/{options,verify}`, `GET/PATCH/DELETE /api/passkeys/:id`, `POST /api/auth/reset`, `GET /connect`
  - `GET/POST/DELETE /api/client-auth/clients`, `POST/GET/DELETE /api/client-auth/pairing/sessions`, `POST /api/client-auth/pairing/redeem`, `GET /api/client-auth/connection/candidates`, `GET /api/client-auth/pairing/transports`
  - `POST /api/system/probe-url` (loopback HTTP(S) only), `GET /api/host/legacy-data`
  - `app.use('/api', ...)` auth/tunnel guard (`api-auth-gate.ts` exempts `/api/git/repository-credential`, guest/tracker/MCP OAuth callbacks, `/fs/preview/...`, `/guest-files/...`, and self-authenticated `POST /api/notifications/emit` and `GET|HEAD /api/system/free-port`).
- **Settings utility (`registerSettingsUtilityRoutes`):**
  - `GET /api/config/themes`, `POST /api/config/themes`, `DELETE /api/config/themes/:id`, and `registerThemeCatalogRoutes(app)`.
- **Free port (`free-port-route.ts`):**
  - `GET /api/system/free-port` binds port `0` on `127.0.0.1`, closes it, and returns `{ port }` (authenticated via `requireApiAuth`, skipped by the `/api` mount for GET/HEAD).
- **Common middleware (`registerCommonRequestMiddleware`):**
  - Per-prefix JSON body limits (`1mb` themes/behavior, `256kb` source-control, `16kb` TTS speak/voices, `50mb` other feature prefixes, skipped for `/api/agent/v1` and `skipBodyParsing(req)`, URL-encoded parser (skipped for `/api/agent/v1` and `skipBodyParsing`), and optional verbose request logging.

## Startup and shutdown

- `startup-pipeline-runtime.ts` binds the listener and publishes `activePort` (`tunnelRuntimeContext.setActivePort`) before calling `onListenerReady` and `startAgentService()`.
- `shutdown-runtime.ts` shares one `shutdownPromise` across signals, `POST /api/system/shutdown`, and embedded `stop()`. Guest admission closes synchronously first, followed by best-effort cleanup: `stopExecCommands` (active `/api/fs/exec` process groups), relay reconciliation timer, guest surface runtime, realtime proxy, relay service, dictation runtime, [chat-directory cleanup](../chat-directories/DOCUMENTATION.md), session services/runtimes, global event hub, all guest services, terminal runtime, and message-stream WS runtime. It then closes the HTTP server and tracked sockets (`trackServerConnections`), closes `hostAgentRuntime` and `hostSessionState`, disposes `uiAuthController`, and stops any active tunnel.

## Non-problem endpoint exclusions

`GET /connect` is a browser-facing redirect endpoint: the paired browser follows the link and lands on `/`, so its answers are plain text plus the redirect, never `application/problem+json` — `302` on success, `401`/`429`/`500` as one-line `text/plain` sentences a human reads in the browser tab. No JSON client consumes them.

## Error contract

Error responses from `core-routes.ts` and `free-port-route.ts` use the shared `application/problem+json` Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }` with fixed sentences in `detail` and machine markers in `details`. Notable mappings:

- Auth/scope refusals answer `403 FORBIDDEN` with the refusal sentence verbatim (`Local diagnostics require a loopback connection`, `Shutdown requires authentication`, `Client tokens cannot create remote clients`, dev-shutdown disabled/origin refusals). The tunnel-scope auth refusals (`POST /auth/session`, passkey login/setup/management, `POST /api/auth/reset`) carry `details.reason: 'tunnel_locked'` — the machine flag formerly sent as top-level `tunnelLocked: true`; no UI or mobile client reads it from these POST bodies (the tunnel-lock state clients render comes from the `GET /auth/session` 401 data payload, which is not an error response and keeps its shape).
- Pairing redemption failures keep the shared sentence `Invalid or expired pairing session` in `detail`: `400 INVALID_REQUEST` for a bad/expired/used session, `429 OPERATION_FAILED` (there is no 429-specific problem code; `retryable` stays `false` because the status is under 500) with `details.retryAfter` mirroring the `Retry-After` header. `packages/ui/src/lib/pairingResponse.ts` detects rejection as `status === 400` plus that exact problem `detail`; every other failure stays a generic `http-error`. The 404s on pairing cancel and client revocation answer `404 NOT_FOUND`.
- Unexpected failures answer `500 OPERATION_FAILED` with the `Host operation failed` title and a fixed category sentence (`Diagnostics unavailable`, `The session status could not be loaded`, `Failed to allocate port`, `Failed to load custom themes`, `The theme could not be saved/deleted`); the caught error is logged, never serialized.
- Theme import/export storage errors (`ThemeImportStorageError`) map by status: `400 INVALID_REQUEST` (`The imported theme is invalid`), `409 CONFLICT`, `413 PAYLOAD_TOO_LARGE`, each carrying the storage machine code (`invalid`/`size`/`conflict`) in `details.reason`; the UI import branches on `response.status` alone, so behavior is unchanged.
- The `/api/behavior` content-length pre-check answers `413 PAYLOAD_TOO_LARGE` with the size sentence verbatim, and the probe-url input refusal answers `400 INVALID_REQUEST`. The probe's `200` `{ ok: false, error }` payload is a successful probe reporting an unreachable target — a data contract, not an error response — and keeps its shape.
