# APNs remote push — signed relay mode

Native iOS/Android background push is delivered via APNs/FCM through an operator-configured relay or direct APNs credentials; users do not configure an Apple key. Each server signs relay requests with an auto-generated keypair, and the relay binds tokens to the registering server so a leaked device token alone cannot send pushes.

No default relay is configured. Remote push stays off until `OHPICHAMBER_PUSH_RELAY_URL` or direct APNs credentials are configured (see *Modes*); local and Web push are unaffected.

## How it works

1. Only the native Capacitor app registers its device token, sending it to every saved instance (`useNativePushRegistration`); PWA and desktop never register. Servers paired for the home network only (`localOnly`) answer `{ ok: true, localOnly: true }` and neither store nor bind the token.
2. Each server binds the token on the relay via `POST /v1/push/register-token` (`{ token, platform, publicKeyJwk, ts, sig }`) signed with its auto-generated ECDSA P-256 key (`getOrCreateRelayKeypair` via shared `relayKeyStore`). The relay keys rows by `(token, serverId)` where `serverId = SHA-256(publicKey)`, so registering never steals a token from another server. `DELETE /api/push/apns-token` calls `POST /v1/push/unregister-token` (signed over `unregister.<ts>.<token>`) when this server held the token and no UI session still holds it.
3. On a trigger (`ready`, `error`, `question`, `permission`), the server composes a generic scenario title plus the session name as clear text (plus an AES-256-GCM sealed payload when the phone registered a `pushKey`; see *Data confidentiality*) and a `badge` count, then calls `POST /v1/push/send` (`apns-runtime.ts` → `sendViaRelay`) without gating on UI visibility.
4. The relay verifies the signature and `ts` freshness, derives `serverId`, and delivers only to tokens bound to that server, returning per-token results. The server removes tokens flagged `drop` (`410` / `BadDeviceToken`).
5. Tapping a push deep-links to its session via `data.sessionId`.

## When the relay cannot be reached

Every relay request (`send`, `register-token`, `unregister-token`, `clear`) times out after 15 s (`RELAY_TIMEOUT_MS`). Sends across different devices/environments run in parallel.

A request retries once after 5 s (`RELAY_RETRY_DELAY_MS`) only on pre-connect errors (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `ENETUNREACH`, `EHOSTUNREACH`, `UND_ERR_CONNECT_TIMEOUT`). Timeouts or resets after the connection opened are not retried because the relay does not deduplicate and retrying could alert twice; failed notifications are logged and dropped. Under Bun, which lacks a separate `UND_ERR_CONNECT_TIMEOUT`, unreachable paths hit the 15 s timeout and are not retried.

## Foreground suppression

APNs is not gated on server-side UI visibility because a backgrounded WKWebView cannot reliably report hidden state before iOS suspends it. The server always sends, and iOS suppresses foreground banners via `PushNotifications.presentationOptions: []` in `capacitor.config`. APNs is the native app's only notification channel.

## App-icon badge

Each push carries an absolute `aps.badge` equal to the number of distinct collapse-ids (`tag`) pushed since the app was last foregrounded (`pendingPushTags` in `runtime.ts`), mirroring the lock-screen banner stack. Keying by `tag` (`apns-collapse-id`) rather than `sessionId` matches iOS banner grouping when one session raises multiple distinct notifications (`ready-<id>`, `question-<id>`, `permission-<requestKey>`).

The badge count is not derived from in-app unread marks because those update asynchronously and race push triggers. `clearPendingPushBadge` resets the set on engagement signals (`POST /api/push/visibility` with `visible: true`, `POST /api/sessions/:id/view`, and `POST /api/sessions/:id/message-sent`), matching `AppDelegate.swift` zeroing the device badge on `sceneDidBecomeActive`.

The badge is server-global (shared across registered devices for that server) and is not included in the relay signature.

## Clearing handled notifications

When a notification's cause is handled (question answered, permission replied, session continued or viewed on another client), the server calls `POST /v1/push/clear` with the affected `tag@nid` entries and updated `badge`. The relay sends an APNs background push or FCM data message; the app clears matching banners and updates the badge. Cleared tags leave `pendingPushTags`, and subsequent visible pushes repeat the 20 most recently cleared entries in `data.clear` for offline/throttled phones. See `DOCUMENTATION.md`, *Clearing handled notifications*.

## Modes

- **Relay (optional):** set `OHPICHAMBER_PUSH_RELAY_URL` (register/unregister/clear URLs derive by replacing trailing `/send`). With no relay URL and no direct config, remote push sends nothing.
- **Direct (optional):** set `OHPICHAMBER_APNS_KEY_ID`, `OHPICHAMBER_APNS_TEAM_ID`, and `OHPICHAMBER_APNS_P8` (or `OHPICHAMBER_APNS_P8_PATH`) to sign ES256 JWTs and send directly to Apple over HTTP/2. Used when no relay URL is set, or forced via `OHPICHAMBER_PUSH_RELAY_DISABLED=true`.

`GET /api/push/native-status` reports:

- `{ available: true, reason: null, relaySetting }` when either relay or direct mode is configured.
- `{ available: false, reason: 'relay-url-missing', relaySetting: 'OHPICHAMBER_PUSH_RELAY_URL' }` when relay is not disabled and no URL is set.
- `{ available: false, reason: 'direct-config-missing', relaySetting, disabledSetting: 'OHPICHAMBER_PUSH_RELAY_DISABLED' }` when relay is disabled without direct APNs config.

Returns `404` if the server was not wired with `resolveApnsStatus`.

## Config

- `OHPICHAMBER_PUSH_RELAY_URL` — relay send endpoint.
- `OHPICHAMBER_PUSH_RELAY_DISABLED` — `true` disables relay mode and forces direct APNs.
- `OHPICHAMBER_APNS_ENVIRONMENT` — optional override forcing all sends to `sandbox` or `production`; when unset, each token uses the environment reported at registration (`aps-environment` provisioning entitlement).
- Direct APNs (env first, then `settings.apnsConfig`): `OHPICHAMBER_APNS_KEY_ID`, `OHPICHAMBER_APNS_TEAM_ID`, `OHPICHAMBER_APNS_P8` (or `_P8_PATH`), `OHPICHAMBER_APNS_BUNDLE_ID` (default `dev.ohpichamber.app`).

Operators deploying a custom relay configure Apple credentials (`APNS_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`, optional `APNS_BUNDLE_ID` / `APNS_DEFAULT_ENV`) on the relay itself.

## Apple setup (one-time)

1. In Apple Developer **Keys**, create an **APNs Auth Key** (`.p8`) for App ID `dev.ohpichamber.app` (with Push Notifications enabled) and note Key ID + Team ID.
2. Configure those credentials in your relay deployment or direct-mode server env vars.
3. In Xcode, ensure the Push Notifications capability is enabled before building.

## Security posture

- Relay requests are signed by the server's private key, and delivery requires matching `(token, serverId)` binding; a leaked device token alone cannot send pushes.
- `serverId` is `SHA-256(publicKey)`; the relay stores only `token → serverId` hashes. Signed `ts` blocks replay.
- Residual: trust-on-first-bind (possessing a token is required to bind it); relay rate limiting provides defense-in-depth.

## Data confidentiality

Relay signatures authenticate requests without encrypting payloads. Content confidentiality comes from the device's 32-byte `pushKey` (`push-seal.js`): when registered, the server sends the generic scenario title, an empty clear body, and `data.enc` (`AES-256-GCM` over `{ title, body }`, with detail capped at 250 characters before prefixing). The iOS Notification Service Extension and Android's `SealedPushMessagingService` decrypt on-device.

- **Network hops**: encrypted by TLS.
- **Relay / APNs / FCM**: see only the generic title, device token, `sessionId`, and opaque `data.enc` blob.
- **Device**: decrypts `data.enc` to display the session name and event detail.

Legacy registrations without a `pushKey` receive the generic title and session name in the clear with no message content. Enterprise mode sends no `sealed` payload and omits the session name, showing only the generic scenario title.

## Android (FCM)

The relay forwards Android tokens to FCM. Sealed pushes travel as data messages so `SealedPushMessagingService` wakes in the background, decrypts, and posts one notification per tag (replacing earlier notifications with the same tag). Clear-text pushes carry the tag as the Android notification tag so clearing messages can dismiss them.
