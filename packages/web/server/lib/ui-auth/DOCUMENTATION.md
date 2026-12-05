# UI Auth Module Documentation

## Purpose
This module owns OhPiChamber UI authentication for browser access, including password session auth, WebAuthn passkeys, and trusted-device session handling.

Trusted-device access has one durable credential model: a remote client bearer token stored by `packages/web/server/lib/client-auth/remote-clients.js`. Password, passkey, and Pairing v2 are issuance methods for that credential, not separate credential systems. Issued client tokens are returned once, stored server-side only as hashes, and are later authenticated via `Authorization: Bearer oc_client_...`.

Pairing v2 is implemented by `packages/web/server/lib/client-auth/pairing.js`. It stores short-lived one-time pairing sessions with hashed secrets, exposes create/cancel/redeem routes under `/api/client-auth/pairing/*`, and redeems a valid pairing secret into the same remote client token used by password/passkey trusted-device flows.

## Entrypoints and structure
- `packages/web/server/lib/ui-auth/ui-auth.ts`: UI auth controller runtime, cookie/session issuance, rate limiting, and auth route handlers.
- `packages/web/server/lib/ui-auth/ui-passkeys.ts`: passkey store and WebAuthn registration/authentication verification helpers. Source imports retain `.js` specifiers.
- `packages/web/server/lib/ui-auth/session-cookie.ts`: resolves the session cookie name from a request's `Host` port; shared by session issuance and validation in `ui-auth.ts` and notification/session identity extraction in `packages/web/server/lib/security/request-security.js`. Source imports retain the `.js` specifier.
- `packages/web/server/lib/client-auth/remote-clients.js`: trusted-device client token storage, bearer authentication, last-used tracking, and revocation. Revoking also stops the device's push notifications (`../notifications/DOCUMENTATION.md`, *Revoked and expired clients*).
- `packages/web/server/lib/client-auth/pairing.js`: short-lived Pairing v2 sessions and one-time secret redemption into trusted-device client tokens.

## Invariants

- Password and passkey sign-in share one attempt budget per client
  (`../security/client-address.ts`). `X-Forwarded-For` names the client only
  through a chain of trusted proxies: a loopback peer (a reverse proxy or tunnel
  on this machine) or an address listed in `OHPICHAMBER_TRUSTED_PROXIES`. Every
  other peer, link-local and private ones included, is keyed on its own socket
  address, because Express's broader `trust proxy` would let any LAN host choose
  a new bucket for each attempt. A proxy on another host or container that is not
  listed shares one budget among all its clients. Requests the relay host
  dispatches carry the remote client's headers, so they share one relay budget,
  chosen by the relay proof the dispatcher adds (`relay/provenance.ts`, checked with `hasRelayProvenance`); the
  `x-ohpichamber-relay-connection` header alone does not select it. Only rejected
  passkey assertions spend that budget; failures after accepted authentication do
  not.
- Explicit bearer authentication decides session status on its own. Falling
  back to an ambient session cookie would hide a revoked native-client token
  while bearer-only API requests fail.
- A passwordless Host accepts both its signed passwordless session bearer and
  registered client bearers. Desktop-local tokens use the same remote-client
  hash lookup and revocation checks as mobile and paired devices; they are not
  JWTs and must not be rejected by the session JWT verifier alone.
- An empty passkey label restores its registration-time generated name, so
  clearing a custom name does not erase the device's identifiable label.

## Session cookie scoping
Browsers key cookies on the host only, never the port (RFC 6265), so instances on the same hostname and different ports would overwrite a shared `oc_ui_session` cookie.

`sessionCookieNameForRequest(req, base)` folds the request `Host` port into the cookie name: `oc_ui_session_<port>` when `Host` or `x-forwarded-host` carries an explicit port, or `oc_ui_session` otherwise. Password and browser passkey login both call `issueSession` and receive this cookie. Session validation, clearing, and notification identity extraction use the same resolver; identity extraction does not provide a CSRF token. Bearer-token validation is unchanged.

## Guest URL-token scope

`POST /auth/url-token?scope=guest:<id>` issues a short-lived token for assets served from that guest's package path. The token authorizes only `GET /api/guests/<id>/<file>` requests whose path ends in a supported asset extension. It does not authorize the same guest's OAuth, service, or other API routes. The package-file route still validates the guest id and resolves the file inside the installed package.

## URL auth tokens

`POST /auth/url-token` returns `{ token, expiresAt, expiresIn }`. `expiresAt` uses the server clock; `expiresIn` is the remaining lifetime in milliseconds. The shared UI computes expiry on its own clock from `expiresIn` (`packages/ui/src/lib/runtime-auth.ts`) to avoid clock-skew mismatches on mobile clients, while `expiresAt` remains for older clients.

## Decisions

### Why upgrade authentication accepts a missing response

Token lookup accepts Node upgrade requests as well as Express requests. Only
headers and optional URL, method, path, query and secure fields are read.
An existing cookie or accepted bearer token needs no response. With password
auth disabled, a missing cookie still attempts to set a cookie; a null response
retains the JavaScript TypeError instead of silently issuing an unsent token.

### Why authentication dependencies and password hashing wait for use

JOSE loads on the first session check and WebAuthn's large dependency tree loads
on the first passkey operation. Password hashing waits for the first sign-in
attempt because doing it during server creation blocks the embedding host's
main thread on every startup.

### Why WebAuthn uses a local declaration augmentation

The passkey store preserves every string transport in stored descriptors, including values outside `@simplewebauthn/server`'s `AuthenticatorTransportFuture` union. `webauthn.d.ts` adds overloads so option generation preserves stored string transports and registration/authentication verification accepts unchecked HTTP response payloads, leaving `response.response.transports` as `unknown` until the array and string filters run.

### Why external boundary fields keep runtime checks

HTTP headers (`Host`, `x-forwarded-host`), query values, request bodies, persisted passkeys, settings, and error objects are checked at read time so missing, null, array-valued, or non-string fields fall back safely without trusting raw inputs.

### Why guest URL token scopes only open guest files

A guest iframe can read its own URL token. Its `guest:<id>` scope therefore accepts only GET requests beneath that guest's package path, and rejects WebSocket upgrades and every other guest or system path. An absent scope remains null; an invalid scope remains undefined.

## Error shape

Authentication failures use the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }` with `application/problem+json`. Statuses and user-facing messages are unchanged. The 401 lock signals the UI lock screen branches on — `locked` and `clientAuthRequired` — travel in `details` (for example `details: { locked: true, clientAuthRequired: true }`); the rate-limit `retryAfter` seconds travel in `details.retryAfter` on the 429. Session-status payloads (`{ authenticated: false, locked: true }` and friends) are not error responses and keep their shape.

## Public exports (`ui-auth.ts`)
- `readSessionTtlMs(raw, unitMs, fallbackMs)`: parses a positive session lifetime from an environment value, else the fallback. Defaults come from `OHPICHAMBER_UI_SESSION_TTL_HOURS` (12) and `OHPICHAMBER_UI_TRUSTED_SESSION_TTL_DAYS` (7, used when the user ticks "trust this device").
- `createUiAuth({ password, cookieName, sessionTtlMs, trustedSessionTtlMs, readSettingsFromDiskMigrated, clientAuthController, requireClientAuth })`: creates UI auth controller with methods:
  - `enabled`
  - `requireAuth(req, res, next)`
  - `requireSessionAuth(req, res, next)`
  - `resolveAuthContext(req, res, { allowClientAuth = true, allowUrlToken = true, allowAnonymousSession = true })`: resolves existing credentials. Canonical protected routes set `allowUrlToken: false` and `allowAnonymousSession: false` to prevent identity synthesis.
  - `handleSessionStatus(req, res)`
  - `handleSessionCreate(req, res)`
  - `handlePasskeyStatus(req, res)`
  - `handlePasskeyRegistrationOptions(req, res)`
  - `handlePasskeyRegistrationVerify(req, res)`
  - `handlePasskeyAuthenticationOptions(req, res)`
  - `handlePasskeyAuthenticationVerify(req, res)`
  - `handlePasskeyList(req, res)`
  - `handlePasskeyRevoke(req, res)`
  - `handlePasskeyRename(req, res)`
  - `handleResetAuth(req, res)`
  - `ensureSessionToken(req, res)`
  - `dispose()`

## Public exports (`ui-passkeys.ts`)
- `createUiPasskeys({ passwordBinding, readSettingsFromDiskMigrated, storeFile, rpName, challengeTtlMs })`: creates passkey runtime with methods:
  - `enabled`
  - `getStatus(req)`
  - `listPasskeys(req)`
  - `revokePasskey(req, passkeyId)`
  - `renamePasskey(req, passkeyId, label)`
  - `clearAllPasskeys()`
  - `beginRegistration(req, { label })`
  - `finishRegistration(payload)`
  - `beginAuthentication(req)`
  - `finishAuthentication(payload)`
  - `dispose()`

## Canonical authenticated identities and passwordless Web

Capacitor cannot send the Host's SameSite=Strict cookie from its packaged cross-site WebView. In passwordless mode, `POST /auth/session` with `{ issueSessionToken: true, trustDevice?: boolean }` explicitly bootstraps the same signed `ui-passwordless` session in a no-store `{ authenticated: true, disabled: true, sessionToken }` response. Native connection setup stores it in the existing per-instance secure credential slot and sends it as a bearer, preserving browser fetch streaming. It is a session identity, not a paired device credential: canonical origin checks still apply, and expiry, enabling a password, or requiring client authentication removes its authority. A rejected bearer is not masked by a valid cookie during status checks. Passwordless native reconnect can explicitly bootstrap a fresh session after expiry; protected and client-only Hosts cannot issue one. Web/PWA, hosted mobile and Electron keep their existing cookie/client-credential flows.

Default passwordless Web/PWA remains an open deployment policy: `GET /auth/session` reports `authenticated: true, disabled: true` and bootstraps a signed `ui-passwordless` cookie. Cookie signing, expiry verification, HttpOnly/SameSite flags, port scope and persistence reuse the existing jose/JWT-secret owner; there is no new session store or required password. Previously issued unsigned random identity cookies are replaced on bootstrap and never accepted as verified canonical credentials. Canonical capabilities/preflight validate existing signed credentials and never mint cookies themselves. When `requireClientAuth` is configured, passwordless cookies do not provide canonical authority.

Password login and passkey login continue to issue `ui-session` JWTs. Verification checks the token's signed type against the current password mode: a passwordless-issued token cannot gain protected authority when a password is enabled, and a password-protected token is not used as the passwordless identity. Paired bearer credentials keep their existing durable validator. Tunnel authority remains with the separate tunnel controller. Internal Agent Service secrets never authenticate an external UI request. Host session-secret diagnostics omit the secret path and raw exceptions.

The retained surface and canonical preflight contract are owned by [`../host/DOCUMENTATION.md`](../host/DOCUMENTATION.md#canonical-gateway-and-credential-handoff).
