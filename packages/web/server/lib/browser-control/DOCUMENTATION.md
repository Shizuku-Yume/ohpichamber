# Browser Control Broker

## Purpose

Routes agent browser actions from the server to the client owning the in-app browser view (or a selected extension browser provider) and returns the result. Because the browser lives in a renderer rather than the server process, the server delegates actions and waits for outcomes.

## Boundaries

- `broker.js`: owns pending request lifetime—publishes one action via `emitRequest` and settles on a client result, timeout, or abort signal. Transport-agnostic.
- `context.ts`: owns `BrowserProviderContext` (`{ directory, sessionId }`, either field `null` when unknown), the scoping shape the broker broadcasts with every action. The core copy lives here rather than in `ohpichamber-sdk` because the server reads it for every request regardless of provider; the extension-provider wire keeps its own identical definition in `packages/sdk/src/service-providers.ts`.
- `routes.js`: registers `POST /api/browser-control/active` (4 KB JSON limit), `POST /api/browser-control/claim` (4 KB), and `POST /api/browser-control/result` (2 MB, sized for full page snapshots).
- `uploads.js`: validates `browser.upload` paths (max 10 files, 25 MB total) and serves them under a 2-minute token at `GET /api/browser-control/uploads/:token/:index` (`Cache-Control: no-store`). Reads only the calling session's directory or `os.tmpdir()/opencode` via `realpath` checks; model-supplied directory overrides cannot widen scope.
- `../../index.js`: supplies `emitRequest`, broadcasting to OhPiChamber SSE clients with `{ directory, sessionId }` context (`null` when unknown).
- `provider.js`: reads `browserProvider` on every action (`builtin` → broker; extension ID → `POST /browser-control` on its service via `../guests/service.js` with `ohpichamber-sdk` timeouts, response cap, and idle stop).
  - Reads settings and catalog freshly per action; settings or catalog read failures return `503` without running anywhere.
  - An invalid/unapproved/disabled provider resets `browserProvider` to `builtin`, emits `ohpichamber:browser-provider-reset`, and runs the action in-app; `handleGuestDeactivated` performs the same reset when a guest is paused, removed, or loses approval.
  - `REQUEST_FAILED` / `CANCELLED` reports that the action may or may not have run (read the page first); `RESPONSE_TOO_LARGE` reports that it ran. If the extension holds a shared surface (`../guests/surface.js`), actions return `409` while the user controls it, and running actions report agent activity.
- `preferred-client.js` & `packages/ui/src/lib/browser/preferredClient.ts`: tracks the most recently active `browser=1` stream connection via `POST /api/browser-control/active` and broadcasts `ohpichamber:browser-control-preferred` (`preferredConnectionId`, `null` when disconnected or unclaimed). Reconnecting windows pass `previousConnectionId` and regain preference only if no other window took it meanwhile — a window that took it counts even after its own stream closed, so the hand-back is refused and nobody is preferred. Failed reports retry on next input except `404`/`405` (asked once per connection). Reloaded windows start unpreferred.
- `../ohpichamber-control/service.js`: sole caller; maps `web` (`browser.*`) actions to the router's `request()` and validates parameters.
- `packages/ui/src/lib/browser/controlClient.ts`: client tab routing. Actions with `tabId` target that tab. Without `tabId`, a session uses its own shown tab, else its most recently active tab, else its newest, else the user's unowned shown tab in the same project (claimed after `PREFERRED_CLIENT_HEAD_START_MS` so a client holding the session's own tab wins); un-scoped requests use the shown tab else newest in the active project. Actions never switch the user's active tab. `browser.open` without `tabId` opens a new background tab owned by the calling session; `browser.close` closes only a tab owned by the calling session (unowned or another session's tabs—and un-scoped calls—are refused). Missing `tabId` answers "no such tab" after the claim delay.

## Error contract

Every error response from `routes.js` and `uploads.js` is `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }` with `title: 'Host request failed'`. Validation failures answer `400 INVALID_REQUEST` with the same human sentence as before in `detail` (`connectionId is required`, `requestId is required`, `A JSON body is required`); a preferred-client claim against a connection that cannot drive a page answers `409 CONFLICT` (`No open connection with that id can drive a page`); missing or expired upload tickets answer `404 NOT_FOUND` (`No such upload, or it expired`).

## Annotation overlay

User annotation (`annotationOverlay.ts`, `annotationSession.ts`, `BrowserPane`) runs via `annotate` in `browser-panel-driver.mjs` in a fresh per-session isolated world (`Runtime.addBinding` scoped to that world name) so page scripts cannot invoke the dictation mic binding or forge `postMessage`/console messages; `Runtime` is enabled only during annotation so console streaming stops afterward. Frame-hosted pages (`useFrameAnnotation`) and unattachable pages run in the page world without microphone access.

- PDF viewers receive a transparent input layer over Chromium's viewer frame (which swallows pointer/key events while still receiving wheel scroll) and offer Region and Draw modes only.
- Freehand strokes split into `<path>` groups of at most 64 points each so pointer-move updates rewrite only the tail path.

## Running the panel's code

Panel changes (`BrowserPane`, `controlClient`, `pageActions`, `pageDriver`, desktop driver) require rebuilding the Electron app or running `electron:dev` and posting to its API port:

```sh
curl -s -X POST http://127.0.0.1:<api-port>/api/ohpichamber/control \
  -H 'content-type: application/json' \
  -d '{"action":"browser.open","input":{"url":"http://localhost:<ui-port>/mobile.html","viewport":"mobile"},"contextDirectory":"<repo>"}'
```

Subsequent actions (`browser.capture`, `browser.snapshot`, etc.) take `{"tabId":"<tabId>"}`. Multi-window claiming can be tested against `bun run dev` using a web tab alongside a small script subscribed to `GET /api/ohpichamber/events?browser=1`.
The claiming test script reads `GET /api/ohpichamber/events?browser=1`, posts its `connectionId` to `/api/browser-control/active`, claims each `ohpichamber:browser-control-request` after a delay, and posts a result; the `browser.open` answer then says who served it (the script's own data or `drivable: false` from the web tab).

## Invariants

- Capability belongs to the SSE connection (`browser=1`), never persisted configuration; only `browser.open` accepts a non-drivable client (to create a view).
- Broadcasts reach all eligible clients, which race via `POST /api/browser-control/claim`; the first claim wins and settled requests reject further claims so two windows never click twice.
- Shared targets (`browser.open` without `tabId` or user-owned tabs) are claimed immediately by `preferredConnectionId`; non-preferred windows wait `PREFERRED_CLIENT_HEAD_START_MS`. Missing-session-tab refusals also wait out the head start so another window holding that tab can claim first.
- Only `browser=1` connections can become `preferredConnectionId`.
- Zero eligible listeners returns `503` immediately with a message describing the environment (never blocking for the full timeout, which would be indistinguishable from a hung page); accepted-then-disconnected clients still time out (never assumed successful). Late results for unknown request IDs answer `{ matched: false }` without error because a client answering after the timeout has behaved correctly.
- `routes.js` attaches its own `express.json` parser because the server has no global body parser, and a missing one would silently turn every answer into an agent-visible timeout.
- Provider selection is re-verified against the extension catalog on every call with effective catalog grants, so unapproved capability widenings are blocked. `isBrowserProviderGuest` requires enabled, fully approved, and `service` browser role.
- Scope-less callers (tests, CLI) pass `null` for `directory` and `sessionId`. Failure text targets the model: states what happened, whether the page may have changed, and avoids suggesting user-only UI steps.
- Extension providers return `base64`/`mime` for `browser.capture` (`packages/sdk/src/service-providers.ts`); the control service writes the image file uniformly.
