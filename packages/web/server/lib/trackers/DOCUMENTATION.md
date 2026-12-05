# Trackers

## Ownership

This module owns the provider-neutral contract for work item trackers: the tracker registry (`registry.ts`), `/api/tracker/:provider/*` routes (`routes.ts`), host Canonical event fan-out (`session-status.ts`, `session-status-runtime.ts`), and the extension tracker layer (`extension-trackers.ts`, `extension-descriptor.ts`, `extension-tracker.ts`, `extension-accounts.ts`, `extension-oauth.ts`, `session-origin.ts`). Each built-in tracker lives in its own module folder (`../linear/`) and plugs in through `{ descriptor, load }`. The types live in `tracker-contract.d.ts` and are mirrored by `@ohpichamber/ui`.

Repository issues (GitHub, GitLab, Gitea) belong to `../source-control/`, not trackers, because they are read through a project's binding and share lists, caches, live state, and mutations with pull requests. A tracker item belongs to a server-wide account and has no directory.

`../server-frame/feature-routes-runtime.ts` builds the registry (with source-control provider ids as `foreignIds`, failing at startup on overlap) and wires it into:

- tracker routes (`registerTrackerRoutes`), registered after `registerLinearRoutes`;
- `provider-read-cache`, which keys `/api/tracker/<id>/` and `/api/linear` as the same provider and answers `POST /api/tracker/<id>/read-cache/refresh`;
- `tracked-items`, whose `workItems` reader calls `liveSummaries` and returns `disconnected` for unknown ids;
- `guests/host-session.ts`, where a host-auth guest borrows a tracker's `hostAccess` when its descriptor allows it;
- `session-status.ts` (`createTrackerSessionStatus`), subscribed to `globalEventHub` to fan out Canonical `session.status` and `run.failed` events to trackers whose descriptor enables `sessionComments` and whose implementation provides `sessionStatus.createRuntime`, alongside Linear's own Canonical event runtime (`../linear/status-runtime.ts`);
- `../ohpichamber-sessions/session-link.ts`, which resolves item URLs claimed by a tracker's `matchUrl` into `{ id: '<provider>:<IDENTIFIER>', kind, provider, identifier }`.

### Why a Linear link is stored as `kind: 'linear'` and not `kind: 'tracker'`

Older bundled UIs know only `kind: 'linear'` and drop other kinds when rebuilding session metadata. While the `/api/linear` alias serves those clients, Linear entries are written as `kind: 'linear'` with `provider: 'linear'`, and other trackers use `kind: 'tracker'`. Readers (`session-linked-issues.ts`, the UI) accept both.

## Contract

- `createTrackerRegistry(entries, { foreignIds })` returns `has`, `descriptor(id)`, `descriptors()`, `list()` and `implementation(id)`, plus `attachExtension({ descriptor, load })` and `detachExtension(id)` for the extension layer. An unknown id is `null` everywhere, never a throw. `list()` and `descriptors()` answer what is registered now, built-ins first, so every consumer that reads them at call time (routes, the session linker, tracked items, the read cache through `trackerIds: () => trackers.list()`, the session-status fan-out) follows an extension that attaches or detaches.
- A descriptor is plain JSON: id, name, auth methods, capabilities, state filter ids in menu order, URL patterns and the identifier pattern. No icon and no translated text; the UI adds presentation per id with a generic fallback. A URL pattern may name a `query` parameter that carries the identifier instead of the path's first group (`?selectedIssue={id}`), checked against the identifier pattern.
- `auth.status({ origin })` may answer `connect` beside the accounts, what an extension tracker's card needs to connect: the instance, whether an OAuth client is saved, the redirect URI for `origin`. An account may carry `status`, `invalidReason` and `method`. A built-in answers none of these, but it may answer `signIn` when its own sign-in cannot start: Linear without a broker URL or redirect URI returns `signIn: { reason: 'broker-url-missing', setting: 'OHPICHAMBER_LINEAR_BROKER_URL', settingsKey: 'linearBrokerUrl' }` so the card shows the reason and the setting. `auth.start` then answers 400 `LINEAR_BROKER_NOT_CONFIGURED`.
- An implementation is loaded on first use and kept. A failed load is not cached.
- Implementations are JSON in, JSON out, with every Linear (or other provider) shape mapped to the neutral one inside the provider's module.

### Boundary contracts

`tracker-contract.d.ts` is declaration-only; descriptor lists, auth methods, URL patterns, and state filters are frozen readonly arrays. Route inputs (`routes.ts`) bound string lengths before forwarding (`token` 4096, `username` 256, `instance` 2048, `clientId` 512, `clientSecret` 4096, `projectPath` 4096, `containerId` 256, `session-status` `identifier` 128) and leave path sanitization to each provider (`../linear/mapping.ts` or `extension-tracker.ts`). Primitive-string checks guard instance, search, token, client, session origin, and OAuth state boundaries.

## Routes

- `GET /api/tracker/providers` → `{ providers: TrackerDescriptor[] }`.
- `GET :provider/auth/status`, `POST :provider/auth/start` `{ origin, instance? }`, `POST :provider/auth/activate` `{ accountId }`, `DELETE :provider/auth`.
- Extension trackers only (`404 UNSUPPORTED` elsewhere): `POST :provider/auth/token` `{ token, username?, instance? }`, `PUT :provider/auth/oauth-client` `{ clientId, clientSecret?, instance? }`, and the public `GET :provider/oauth/callback` (`../server-frame/core-routes.ts` bypasses UI auth for it). Extension errors use `TrackerRouteError` (`route-error.ts`): 400 `INSTANCE_REQUIRED` / `UNSUPPORTED_INSTANCE` / `TOKEN_REQUIRED` / `USERNAME_REQUIRED` / `USERNAME_INVALID` / `CLIENT_MISSING` / `STATE_MISMATCH` / `TARGET_CHANGED` / `OAUTH_DENIED`, 401 `TOKEN_REFUSED`, 404 `UNKNOWN_TRACKER`, 409 `CONNECT_SUPERSEDED` / `INSTANCE_MISMATCH`, 502 `MALFORMED_PROVIDER_RESPONSE`, 503 `TRACKER_UNAVAILABLE`.
- `GET :provider/items/list?query=&cursor=&state=&people=&priority=&containerId=`, `GET :provider/items/get?id=`, `POST :provider/items/update` `{ id, stateId }`, `GET :provider/states?containerId=`.
- `GET|PUT :provider/mapping` (`{ defaultProjectPath, containerProjectPaths }`), `GET|PUT :provider/preferences` (`{ sessionComments }`), `POST :provider/session-status` `{ kind, sessionId, identifier?, sessionOrigin? }`.

Error answers carry the Host problem shape (`application/problem+json`: `type`, `title`, `status`, `detail`, `code`, `retryable`); the machine code a caller branches on rides in `details.reason` and `detail` is the provider or route message. Status rules: disconnected returns 200 `{ connected: false }`; invalid input or provider user errors (`code: 'INVALID'` or `userError: true`) return 400 with `details.reason: 'INVALID'`; `TrackerRouteError` returns its status with its code as `details.reason` (including 502/503 and provider-supplied status/code), keeping its own message as `detail` below status 500 — tracker authors control those messages and user-facing ones must survive; at status 500 or above the client receives the fixed `Failed to <action>` sentence instead (extension and provider text can embed upstream endpoints or token material) and the error is logged server-side once, redacted. A provider-reported refusal inside the extension envelope at status 500 or above is likewise rewritten to a fixed host-composed sentence before it becomes a `TrackerRouteError`, with the provider's own text logged server-side once, redacted; below 500 the provider message survives. Any other failure returns 500 `OPERATION_FAILED` with the fixed `Failed to <action>` sentence as `detail` — never the caught message, which can carry upstream URLs or token material; the raw error is logged server-side once, redacted through `redactGitText`; the tracker OAuth callback page intentionally renders the denial outcome text at 4xx so the connecting user can read why the sign-in failed — only responses at status 500 or above use the fixed sentence there; unknown tracker returns 404 with `details.reason: 'UNKNOWN_TRACKER'`; unsupported capability returns 404 with `details.reason: 'UNSUPPORTED'`; unknown account on activate returns 404 with `details.reason: 'ACCOUNT_NOT_FOUND'`; unmatched `/api/tracker/*` paths return 404. JSON bodies parse with a 16 kb limit.

## Invariants

- `session-status.ts` fans out Canonical `session.status` and `run.failed` events from the Host hub. Provider loading queues at most 200 events; failed loads retry on the next event after 30 seconds. Extension removal forgets its runtime, and Host disposal detaches the subscription and stops loaded providers.
- Tracker ids are open strings `^[a-z][a-z0-9-]{0,31}$` in the namespace shared with source-control provider ids. The registry refuses malformed ids, reserved ids (`guest`, `link`, `external`, `repository`), source-control ids, and duplicates at construction. Built-ins never use `ext-` ids; only `attachExtension` uses `ext-<guestId>`, and the SDK refuses manifests providing both `source-control` and `tracker`.
- Extension trackers follow the catalog: enabled, approved with an effective `service` grant, providing `tracker` with a parsed `contributes.tracker`. Pause, removal, withdrawn approval, or a grant scope change detaches it; detachment mid-call disposes it and rejects account writes. Removal forgets accounts, client, mapping, and session records; pause keeps them.
- Extension tracker credentials stay in `extension-accounts.ts` and are only used to mint per-call handles served on `/tracker/outbound`. Reads allow `GET` only; `items.updateState` and `comments.create` may write. `hostAccess` is off for extension trackers. A 401 marks an account invalid only when observed by the proxy through that call's handle and only at the account revision the call read.
- Remote-followed writes are compare-and-set: connects commit under `beginConnect`'s identity (so a Disconnect meanwhile wins); token refreshes and invalidations commit against the account revision.
- Only host sessions reach the session-status fan-out and the session linker; `/api/linear` is host-only.
- Persisted identity strings are fixed: tracked-items key `${provider}|${IDENTIFIER}`, tab key `${provider}:${IDENTIFIER}`, linked id `${provider}:${IDENTIFIER}` (pinned for Linear in `packages/ui/src/lib/trackers/linearIdentity.characterization.test.ts`).
- A list `state` must be in the descriptor's `stateFilters`; unsupported `people` or `priority` filters return 400, never ignored.
- Tokens never leave the server. `hostAccess.accessToken()` is for the guest proxy, which keeps it on `hostAccess.apiOrigin`.
- Account-store mutations run through one process-local read-modify-write chain and replace the file through a temporary file and rename with mode `0o600`. Concurrent writes must preserve unrelated account changes and keep credentials private.
- Extension reconciliation runs serially. A catalog read failure preserves the registered set, and a malformed contribution affects only its own tracker, so an incomplete read cannot withdraw unrelated trackers.
- Registry descriptors are deeply frozen copies. Changing a provider module's original descriptor cannot change the JSON clients read.
- Extension URL patterns compile from literal path templates with bounded placeholders. Extensions supply no raw regular expressions, and pasted links cannot introduce unbounded repetition into matching.
- Browser sign-in appears first when a tracker also accepts tokens, because it needs no manually created token.
- User-supplied tracker instances require HTTPS except for loopback HTTP, which permits a local development server. Paths, queries, fragments and credentials do not belong in an instance origin.
- Basic-auth accounts keep the username the user supplied and the server accepted. A service-reported login cannot replace that authentication identity.
- Item `id` is the provider's stable get/update identity; `identifier` is the case-insensitive human key used elsewhere. Absent `labels` means the provider is not asked for them. Progress counts may cover only the first children, with `more` indicating others.
- Session-status routes leave identifier requirements to the tracker after checking kind, session id and input bounds. Disconnected trackers and disabled comments answer before a missing identifier can fail.
- Session links use public origins because other readers of the tracker item must be able to open them. Loopback, private LAN, overlay-network and single-label machine addresses do not qualify, and comments never include conversation content.
- Session-comment labels describe the event without repeating the item title. Brackets in item titles can break the Markdown link label.
- The public OAuth callback accepts only a matching, unexpired, single-use state for its provider. This prevents a link visited during sign-in from attaching someone else's account. The package must still name the endpoints recorded when sign-in starts.

## Adding a tracker

A tracker is one module folder under `server/lib/<id>/` plus one registry line. `../linear/` is the reference.

- `tracker.ts` exports `{ descriptor, load }`. `descriptor` is plain JSON `TrackerDescriptor`; `load()` imports the module lazily and returns `TrackerImplementation`.
- Implementations map provider shapes inside their own module (`matchUrl` follows `urlPatterns`, pinned by a shared URL table fixture with the UI).
- Optional parts follow capabilities: `mapping` for `projectMapping`, `preferences` and `sessionStatus` for `sessionComments`, `hostAccess` for `hostAccess`. Missing parts answer 404 `UNSUPPORTED`.
- Register the entry in `BUILT_IN_TRACKERS` (`registry.ts`).

The UI renders served trackers from their descriptors. Because translated text cannot come from the server, `packages/ui/src/lib/trackers/presentation.ts` holds per-id icons, names, branch prefixes, and Settings search terms (falling back to a generic mark and `{provider}`/Linear sentences when absent). Settings renders browser sign-in for built-ins and token/OAuth-client/server-address forms for extension trackers (`TrackerSettings`). Host access for SDK guests requires the SDK's `IntegrationHostProvider` (currently `linear` only).

`session-status.ts` and `../linear/status-runtime.ts` process host events only; `feature-routes-runtime.ts` and `server/runtime.ts` subscribe to the host `globalEventHub`.

## Extension trackers

The SDK role (`packages/sdk/GUEST_SERVICES.md`, *Tracker*) and these modules together:

- `extension-trackers.ts` runs at start and on every `onGuestActivated` / `onGuestDeactivated`, and again when a tracker's instance is set or cleared (the adapter asks). It builds the descriptor (`extension-descriptor.ts`), creates the adapter and attaches both; a guest that stopped being eligible is detached, its session-status runtime forgotten, its handles revoked. A replacement (new version, grant change, the first server connected) disposes nothing: pending sign-ins and connects the old adapter started commit through the store's own identities, whichever adapter finishes them; only the session-status runtime, which closed over the old adapter, is forgotten and rebuilt from the new one. Changes are announced to clients as `ohpichamber:tracker-providers-changed`, which the UI answers by reading the tracker list and every status again.
- `extension-descriptor.ts` compiles the manifest's link templates (`/browse/{id}`, `/{segments+}?selectedIssue={id}`) into bounded patterns against the one instance the accounts live on; the templates, the patterns they compile to and the links each names are pinned in one table with the UI (`packages/ui/src/lib/trackers/extensionLinkCases.fixture.ts`), so the compiler and the two matchers cannot drift; a `user` instance is known only once connected, so until then the descriptor carries no link patterns. The identifier pattern comes from the declared shape (`key-number`, `number`, `short-code`); identifiers are compared upper-cased everywhere, as the contract says.
- `extension-tracker.ts` forwards the reads and the two writes to the service with a handle per call, re-reads the guest's catalog row before every call, sets `provider` on every item, answers a `list` whose query is a link its patterns claim or an identifier of the declared shape by `items.get` as a page of one (what `listLinearIssues` does with `parseLinearIssueRef`, so the picker's paste works the same for both; a bare word `items.get` answers null for is searched after all, since a `short-code` shape claims most words), reports every stored account written off as `connected: false` with the accounts listed (the card shows the attention state and can remove them), lets a client saved before any account pin no server (the typed address wins until an account lives there; with accounts, another typed address is `INSTANCE_MISMATCH`), takes the OAuth callback's state before reading its `error` (the callback is public: an answer with no matching state cancels nothing), checks a session-status identifier against the declared shape, refuses a full tracker (32 accounts) before the service or the browser is asked anything (`ACCOUNTS_FULL`), treats a service that does not answer in time as unavailable (the proxy's `REQUEST_FAILED`, `SERVICE_FAILED`, `NO_SERVICE`: nothing is written off, each method's deadline is the SDK's `trackerProviderTimeoutMs`), skips the session record after removal, keeps the project mapping and the session comment preference, and posts session comments with the rules Linear applies (`session-origin.ts`: a label and a link to a public origin only, once per kind per session, `started` first).
- `extension-accounts.ts` holds one instance per tracker with up to 32 accounts (a pasted token, or OAuth tokens bound to the endpoints they were minted for), the OAuth client bound to those endpoints, the mapping, the preference and up to 500 session records; the last account leaving forgets the server, the client and the mapping. A session record merges its kind flags with the stored ones (two posts in flight each read before the other wrote), and records, mapping and preferences are never written for a tracker without a section, so a post that finishes after removal leaves nothing behind. `cancelConnect(id, expected)` drops a pending connect only while it is still that one.
- `extension-oauth.ts` is PKCE S256 with a state only this process knows; the exchange and the refresh use the guest integration's helpers, so the two cannot drift.

## Decisions

### Why private-address checks exclude `100.64.0.0/10` and ULA/link-local IPv6

Session links require public origins so readers on other machines can open them. Loopback, private LAN, single-label hosts, carrier-grade NAT (`100.64.0.0/10`, [RFC 6598 section 7](https://www.rfc-editor.org/rfc/rfc6598#section-7) used by overlay networks), and IPv6 ULA/link-local ([RFC 4193 section 3](https://www.rfc-editor.org/rfc/rfc4193#section-3), [RFC 4291 section 2.5.6](https://www.rfc-editor.org/rfc/rfc4291#section-2.5.6)) are rejected.

### Why account permissions have a platform-specific assertion

The account-store test checks the `0o600` write mode and `chmod` on every platform, and verifies the resulting POSIX mode outside Windows (Windows reports writable files as `0666` and cannot enforce owner-only POSIX bits via Node `chmod`).

### Why the registry lives on the server and descriptors are served

Capacitor mobile apps bundle their UI and talk to servers of varying versions, so the server publishes which trackers exist. The UI keeps a snapshot for first paint and a per-id presentation table for icons and localized labels.

### Why `/api/linear/*` stays next to `/api/tracker/linear/*`

Older bundled mobile UIs call `/api/linear/*`, the SDK documents `GET /api/linear/issues/get` for host-Linear guests, and `/linear/oauth/callback` is the registered Linear redirect URI. Both route sets share the same Linear functions (`../linear/auth-status.ts`), and the adapter adds `state.type` alongside `state.category` for older clients during the alias window.

### Why capability-gated routes answer 404 `UNSUPPORTED`

Returning `404` with `code: 'UNSUPPORTED'` lets clients distinguish an unsupported tracker capability from an older server missing `/api/tracker/*`.
### Why extension trackers attach to the one registry instead of a second one

Every consumer (routes, the read cache, tracked items, the session linker, the session-status fan-out, host access) asks one registry, and the UI draws whatever `GET /api/tracker/providers` lists. A second registry would need every consumer to ask twice and merge. The built-ins stay fixed at construction, so a broken extension can never take a built-in's place or id.

### Why the descriptor's link patterns follow the connected server

A link pattern needs a host, and a `user` instance has none until the user connects one. Publishing a pattern with a placeholder host would match nothing or everything; rebuilding the descriptor on connect and disconnect keeps `matchUrl`, the UI's matcher and the session linker on the same server the accounts live on.

### Why the OAuth client and the tokens are bound to their endpoints

A refresh token and a client secret travel to the token endpoint. A package update that moves the endpoints would otherwise carry them to a new server; binding both to the endpoints they were entered or minted for means a moved package gets no old secret and no refresh, and the grant scope asks the user again.

### Why reads may overlap and the service is told so

The picker, the preview and the board read at once. The notification role promised one call at a time because a channel delivers in order; a tracker's reads have no order to keep, so they go out as they come, and the contract says so. Writes are per call, each with its own handle.
