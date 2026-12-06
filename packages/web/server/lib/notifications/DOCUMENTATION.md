# Notifications Module Documentation

## Purpose
Notification formatting, trigger runtime, SSE/UI broadcast, Web Push, native APNs/FCM, and extension notification channels.

## Authentication and settings writes

`POST /api/notifications/emit` requires an explicitly supplied API auth gate (`registerApiRoute(apiAuth)`). Bootstrap supplies the same tunnel/UI gate as general `/api` routes; the general gate delegates `/api/notifications/emit` to its route-local gate. Push `publicOrigin` and VAPID writes use the settings runtime's shared write queue (`updateSettingsFromDisk`), preserving concurrent user saves.

## Entrypoints and structure

- `index.ts` — public entrypoint imported by `packages/web/server/runtime.ts`.
- `routes.ts` — HTTP endpoints for Web Push, APNs registration/status, UI visibility, notification SSE stream, and session activity/badge clearing.
- `emit-route.ts` — `POST /api/notifications/emit` and `createPluginNotificationEmitter` (wired in `packages/web/server/runtime.ts`). Validates title (120)/body (500)/tag (128)/sessionId (128)/directory (4096), rate-limits to 10 per 10 s per process, respects `nativeNotificationsEnabled` for window pop-ups, emits desktop + UI notifications (`kind: 'plugin'`, `requireHidden: true`), and forwards every accepted notice to `pushPluginNotification`.
- `plugin-push.ts` — `createPluginPush`: hashes caller tags (`plugin-<sha256-16>` or random 8-byte hex), verifies `sessionId` against `sessionService.open`, and fans out push notifications.
- `push-runtime.ts` — Web Push subscription persistence, VAPID key initialization, and UI visibility tracking.
- `apns-runtime.ts` — native APNs/FCM token persistence and delivery (`APNS.md`). Signs relay requests via shared `relayKeyStore` (`../relay/signing-key.ts`); supports direct HTTP/2 ES256 delivery (`OHPICHAMBER_PUSH_RELAY_DISABLED=true`).
- `push-seal.ts` — AES-256-GCM payload sealing (`v1.` + base64 `12-byte nonce || ciphertext || 16-byte tag` of `{ title, body }`, interoperable with CryptoKit's `AES.GCM.SealedBox.combined` and Android's `AES/GCM/NoPadding`) for devices registering a 32-byte base64 `pushKey`. The sealed text is richer than the clear one — the session name as title plus the redacted detail as body — while devices without a `pushKey` receive only the generic scenario title; each sealed device is its own relay send, and sealed Android pushes go as data messages so `SealedPushMessagingService` runs in the background.
- `session-key.ts` — hashes UI session tokens (`sha256:`) before storing push registrations; migrates unhashed keys on read. Push files are written `0o600`.
- `emitter-runtime.ts` — desktop/stdout + UI SSE/WebSocket notification emission.
- `runtime.ts` — canonical event trigger runtime (run completion/failure, approvals, questions) with 500 ms debounce, subtask/goal suppression, auto-review/share-answer/pull-request notifications, and push fanout.
- `push-tags-store.ts` — atomic persistence (`0o600`) of pending push tags (`{ tag, nativeTag, nid, sessionId, at }`) and the 20 most recently cleared `tag@nid` entries (`MAX_RECENTLY_CLEARED = 20`). Mints monotonically rising `nid` values, expires entries after 7 days (`MAX_AGE_MS`), caps total tags at 500 (`MAX_TAGS`) and plugin tags at 10 per session / 100 total (evicting plugin tags before other kinds on overflow). Invalid entries are skipped with a warning; unreadable files disable persistence rather than overwriting disk state, while delivery continues on write errors.
- `template-runtime.ts` — template interpolation, last-assistant-message extraction from canonical `sessionService.open` / `history`, and `buildTemplateVariables`.
- `template-locales.ts` / `pull-request-locales.ts` — localized default notification texts per interface language (regional tags of a shipped language resolve to it, e.g. every `zh*` tag to `zh-CN`; anything else falls back to English).
- `message.ts` — `truncateNotificationText` and `prepareNotificationLastMessage`.

## Plugin notification route

`registerNotificationEmitRoutes` mounts `POST /api/notifications/emit`, sharing `createPluginNotificationEmitter` with the agent's `notify` tool (`notifyUser` in `packages/web/server/runtime.ts`). Validation (`400`) and rate-limit (`429`, `Retry-After` header plus `details.retryAfter`) failures answer `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`) with the human message in `detail`; accepted notices answer plain `200` JSON (`{ delivered: true }` or `{ delivered: false, reason: 'notifications-disabled' }`). The emitter result carries failure detail under `problem.detail`, and the `notify` tool path turns a non-200 into a control error carrying that detail unchanged.

Accepted notices always go to `pushPluginNotification` regardless of `nativeNotificationsEnabled` (which gates window pop-ups only), suppressed when `notificationMode !== 'always'` and the desktop window is focused. Caller `sessionId` reaches push metadata and deep links only after `sessionService.open` verifies it exists; unverified IDs send as sessionless notices without storing under a session. Responses never wait for slow relay sends. Viewing or sending in a session clears its `plugin-` tags (`clearSession`), while starting a new turn leaves them intact.

## Public exports

### Notifications API (`message.ts`)
- `truncateNotificationText(text, maxLength = 250)` — returns `''` for non-strings, original text when `<= maxLength`, or `${text.slice(0, maxLength)}...`.
- `prepareNotificationLastMessage({ message, settings })` — strips markdown formatting to plain text (preserving `snake_case`, `user_id`, and `2 * 3` via word-edge emphasis matching) and truncates to `settings.maxLastMessageLength` (default `250`).

### Route registration (`routes.ts`)
- `registerNotificationRoutes(app, dependencies)` mounts endpoints whose failures answer `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`): `400` → `INVALID_REQUEST` (push body validation goes through `parseBody`, carrying `details.path`), `401` → `UNAUTHORIZED`, `404` → `NOT_FOUND`, `5xx` → `OPERATION_FAILED` (title `Host operation failed`).
  - `GET /api/push/vapid-public-key`, `POST /api/push/subscribe`, `DELETE /api/push/subscribe`
  - `GET /api/push/native-status` — returns `{ available, reason, relaySetting, disabledSetting? }` (`reason`: `null | 'relay-url-missing' | 'direct-config-missing'`), `404` when `resolveApnsStatus` is unwired, `500` on read failure.
  - `POST /api/push/apns-token`, `DELETE /api/push/apns-token`, `GET /api/push/delivery`
  - `POST /api/push/visibility`, `GET /api/push/visibility`
  - `GET /api/notifications/stream` (20 s SSE heartbeat `NOTIFICATION_SSE_HEARTBEAT_INTERVAL_MS`)
  - `GET /api/session-activity`, `GET /api/sessions/snapshot`, `GET /api/sessions/status`, `GET /api/sessions/:id/status`
  - `POST /api/sessions/:id/view`, `POST /api/sessions/:id/message-sent` — reset native push badge and clear handled push tags for that session.

### Trigger runtime (`runtime.ts`)
`createNotificationTriggerRuntime(dependencies)` returns `processCanonicalEvent`, `notifyShareAnswer`, `pushPluginNotification`, `clearSessionPushNotifications`, `setAutoAcceptSession`, `setGetIsWindowFocused`, `setGetIsSessionAutoAccepting`, `clearPendingPushBadge`, `sendGoalSettlePush`, `notifyAutoReviewEnded`, `notifyPullRequest`, `invalidateSession`, `stop`.

- **Events and debounce**: debounces `approval.requested` and `question.requested` for 500 ms (cancelled by `.resolved`, `run.cancelled`, or `session.deleted`). Auto-accepted approvals (session or ancestor) are suppressed.
- **Terminal runs**: on `run.completed`, reads canonical `SessionSnapshot.session.mode`; active goals suppress ordinary ready notices, while `complete` / `budget-limited` goals emit one final goal notice (deduped via `goalNotified`, reset when a goal turns active again). `run.failed` emits error notices; `run.cancelled` clears pending timers without notifying. Ready/error notices dedupe per `(kind, sessionId)` within 5 s.
- **Subtasks & sibling runs**: ready notices check `notifyOnSubtasks` via `parentSessionId` and suppress completion while sibling sessions in the same `rootSessionId` remain `running`, `awaiting_approval`, or `awaiting_input` (a workspace list with `errors` also suppresses).
- **Templates & redaction**: empty fields in `settings.notificationTemplates` fall back to `template-locales.ts` defaults; values are redacted against scope `cwd`, `agentDirectory`, and `env` via `redactGitText`.
- **Push visibility**: suppresses native/mobile-PWA pushes when `isAnyInteractiveClientVisible()` is true (`requireNoSse: true` for Web Push); window notifications suppress when `notificationMode !== 'always'` and `getIsWindowFocused?.()` is true. Share answers batch before notifying: `notifyShareAnswer` re-arms a timer of at most 2 s, never later than 10 s after the first answer in the batch, so rapid answers arrive as one notification.

### Clearing handled notifications

Every push tag identifies its cause and doubles as the APNs collapse id, Android notification tag, web notification tag, and `data.tag`:

| Tag | Cleared when |
|---|---|
| `ready-<sessionId>`, `error-<sessionId>`, `goal-<sessionId>`, `review-<sessionId>` | the session is viewed or sent a message from any client (`POST /api/sessions/:id/view`, `/message-sent`); a later push under the same tag replaces the earlier banner |
| `share-<sessionId>` | as above, or a later turn starts (`run.started`) once the turn the answer woke has passed (`skipTurnStart`) |
| `question-<sessionId>`, `permission-<sessionId>:<epoch>:<requestId>` | the session is viewed or sent a message; a request resolved inside the 500 ms debounce — or while the notification text is still being prepared — is never pushed |
| `plugin-<digest>` | the session is viewed or sent a message (when the notice names a verified session); a turn start leaves it, and a sessionless notice stays until dismissed |

`share-` tags keep a `skipTurnStart` flag so the turn woken by the share answer does not clear its own notice. Pull-request notifications stay until dismissed.

- **Stale prevention**: `pushTags` tracks open tags and cleared entries across restarts (`push-tags-store.ts`). `pending` entries cleared before dispatch finish are dropped. The badge counts open push tags, not unread sessions — one session can have several banners — and a clearing push carries the new count.
- **Monotonic `nid` ordering**: every push mints a rising `nid`; clearing entries name `nativeTag@nid` so out-of-order clearing pushes never dismiss a newer notification under the same tag.
- **iOS / Android clearing**: `clearApnsNotifications` sends up to 20 tags per batch to `POST /v1/push/clear` (signed over `ts.sortedTokens.clear.tags`) or sends direct APNs background pushes (`content-available: 1`, `apns-push-type: background`, `apns-priority: 5`, no alert). Because iOS may throttle background pushes, every later visible push repeats the 20 most recently cleared `tag@nid` entries in `clear` (excluding its own tag).
- **Web Push**: browsers receive no silent background clearing pushes (which trigger Safari revocation and Chrome background banners); they learn of cleared tags from `clear` in subsequent visible pushes and on opening the session.

### Extension notification channels (`extension-channels.ts`, `channel-accounts.ts`, `channel-routes.ts`)

Installed extensions whose service provides `notifications` (`isNotificationChannelGuest`: enabled, approved `service` grant, parsed contribution) register as delivery channels:

- **Accounts (`{dataDir}/notification-channels.json`, `0o600`)**: atomic serialized writes; corrupt files fail rather than reading as disconnected. `connect` probes `auth.probe` (`https:` or loopback `http:` for `user` instances; contribution origin for `fixed`), verifies via `auth.verify`, validates `basic` usernames (`isProviderUsername` → `400 USERNAME_INVALID`), and uses per-channel operation IDs + random revisions so `disconnect` or concurrent `connect` cannot commit stale state (`409 CONNECT_SUPERSEDED`). If an extension update changes a `fixed` origin, `reconcile` marks the account `invalidReason: 'instance-changed'`.
- **Outbound handles**: service calls receive a short-lived handle from `../source-control/outbound-handles.ts` served on `/notifications/outbound`; the guest never holds raw tokens. Only a `401` observed from the upstream server through that handle marks the account invalid.
- **Delivery & queuing**: `deliver` runs per channel with a 200-call serialized queue (`CHANNEL_PENDING_MAX`; overflow drops with a rate-limited warning, connect returns `503 CHANNEL_BUSY`). Deactivation aborts in-flight calls, drops queued items, and revokes handles. Applies `isAnyUiVisible` unless `notificationMode === 'always'`. At-most-once delivery (failed `notify` warns once per minute per channel without retry).
- **Routes**: `GET /api/notifications/channels`, `PUT /api/notifications/channels/:providerId/account` (`{ token, username?, instance? }`), `DELETE /api/notifications/channels/:providerId/account`. Failures answer `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`); the machine failure code rides in `details.reason` and the canonical `code` follows the status: `404 CHANNEL_UNKNOWN` → `NOT_FOUND`, `400 TOKEN_REQUIRED | USERNAME_REQUIRED | USERNAME_INVALID | INSTANCE_REQUIRED | UNSUPPORTED_INSTANCE` → `INVALID_REQUEST`, `401 TOKEN_REFUSED` → `UNAUTHORIZED`, `409 CONNECT_SUPERSEDED` → `CONFLICT`, `503 CHANNEL_UNAVAILABLE | CHANNEL_BUSY` and `502 MALFORMED_PROVIDER_RESPONSE` → `OPERATION_FAILED` (title `Host operation failed`, `retryable: true`). Failures without a channel error object answer `500 OPERATION_FAILED` with no `details.reason`.

### Revoked and expired clients

Paired-client registrations group under `clientSessionKeyFor(id)`:

- Revoking or purging a client calls `removeDevicesOfClients` to delete its devices from both push stores (`removePushDevicesOfSessions`, `removeApnsDevicesOfSessions`, leaving active clients' keys in `keep`). Purge removes devices before deleting client rows so failures remain retryable; revocation logs device-removal failures without rolling back revocation.
- Every send filters out keys from `invalidSessionKeys` (revoked, expired, or `localOnly` clients). If reading the client list fails, the send fails closed and delivers nothing.
- `localOnly` clients (LAN-only pairing) are rejected for remote push because every push leaves the home network: the device token goes to the relay and to Apple or Google, and even a sealed push reveals when the agent finished. `POST /api/push/apns-token` returns `{ ok: true, localOnly: true }` without storing/binding, `GET /api/push/delivery` reports `{ localOnly: true }`, and sends skip their keys. Bearer tokens take precedence over UI cookies when judging `localOnly` so an earlier cookie cannot leak notifications.
- `removeDevicesOfClients` removes local records without calling `/v1/push/unregister-token` (explicit `DELETE /api/push/apns-token` handles unbinding); sends originate strictly from the local store, and keeping the relay binding allows re-pairing the same device.

### Runtime APIs

- **`push-runtime.ts` (`createPushRuntime`)**: `getOrCreateVapidKeys`, `ensurePushInitialized`, `setPushInitialized`, `addOrUpdatePushSubscription`, `removePushSubscription`, `removePushDevicesOfSessions`, `sendPushToAllUiSessions`, `updateUiVisibility`, `isAnyUiVisible`, `isUiVisible` (30 s visibility heartbeat expiry). Mobile-platform subscriptions suppress when any interactive (non-mobile) client reports visible (`isAnyInteractiveClientVisible`), because a suspended WKWebView cannot reliably report itself hidden; non-mobile subscriptions use the any-visible gate. A subscription or heartbeat update without a platform preserves the previous platform classification.
- **`apns-runtime.ts` (`createApnsRuntime`)**: `addOrUpdateApnsToken`, `removeApnsToken`, `removeApnsTokenFromAllSessions`, `removeApnsDevicesOfSessions`, `clearApnsNotifications`, `sendApnsToAllUiSessions`, `resolveApnsConfig`, `resolveApnsStatus`, `signApnsJwt`. Env config (`OHPICHAMBER_APNS_*`) takes precedence over `settings.apnsConfig`; bundle ID defaults to `dev.ohpichamber.app`. Direct JWTs cache for 50 minutes (`JWT_TTL_MS`, since Apple rejects JWTs older than 1 hour), collapse IDs slice to 64 chars, and visible direct pushes set `mutable-content: 1` so the notification service extension can refresh widgets.
  - Every registration rebinds its token and platform on the relay (`register-token`, signed over `ts.token.platform`), because existing tokens need their binding restored after relay or server changes; explicit token removal unbinds through `unregister-token` only when no other session still registers that token.
  - Delivery splits batches by sandbox/production: sending a token to the wrong endpoint answers `BadDeviceToken` and would delete a live registration. Tokens are dropped on `410` or a dead-token reason (`BadDeviceToken`, `Unregistered`, `DeviceTokenNotForTopic`); registrations without an environment default to `production`.
  - Relay sends run in parallel per environment, each limited to 15 s (`RELAY_TIMEOUT_MS`), retried once after 5 s only when the failure code proves the request never left this machine (`RELAY_NOT_SENT_CODES`), since the relay does not deduplicate. Native delivery is not gated on UI visibility; iOS suppresses foreground banners itself.
  - Relay requests sign through the shared host signing-key store, never a separate push keypair, so resetting the relay identity also changes push signing; the signature covers the platform so it cannot be rewritten in transit.
- **`emitter-runtime.ts` (`createNotificationEmitterRuntime`)**: `writeSseEvent(res, payload, serializedPayload?)`, `emitDesktopNotification` (in-process Electron callback with stdout fallback; sets `desktopNotificationDelivered`), `broadcastUiNotification`.
- **`template-runtime.ts` (`createNotificationTemplateRuntime`)**: `resolveNotificationTemplate`, `shouldApplyResolvedTemplateMessage`, `extractLastMessageText`, `fetchLastAssistantMessageText`, `buildTemplateVariables` (reads canonical `sessionService.open` / `history`, project label from `settings.projects`, branch via `git rev-parse --abbrev-ref HEAD` with `simple-git` `windowsHide: true`).

## Constants

- `DEFAULT_NOTIFICATION_MESSAGE_MAX_LENGTH = 250` (`message.ts`)
- `NOTIFICATION_SSE_HEARTBEAT_INTERVAL_MS = 20_000` (`routes.ts`)

## Invariants and boundaries

- Failed push-store writes reject their caller without wedging future writes; failed channel-catalog reads preserve registered channels.
- Push tags load from disk before mutating live state and serialize writes immediately.
- Cross-project session status snapshots derive from the server's upstream event stream.
- Open windows suppress redundant broadcasts while any UI heartbeat reports visible (30 s TTL), matching push presence.
- Push sealing (`push-seal.ts`) returns parsed JSON without enforcing title/body types; channel results follow `ohpichamber-sdk` schemas while keeping `share-answer` in server delivery types.
- Relay failure logging (`describeRelayError`) checks callable `includes` on error messages before appending error codes without mutating or assuming Error instances.
- Custom git binaries with spaces are permitted by branch lookup via `launchesFrom`.
- Pull-request and plugin tags hash the text they name (`sha256`, 16 hex chars) because tags reach every delivery channel verbatim — an unhashed tag would expose the repository, pull-request reference, or whatever a plugin passed as `tag`.

## Browser event delivery

Web notifications arrive over the shared `/api/ohpichamber/events` control stream alongside the global WebSocket broadcaster (legacy `/api/notifications/stream` stays available for older clients). Callers must not invoke both global and control broadcasters for the same notification because they share the WebSocket client set. The UI hook preserves `tag`, `sessionId`, and `kind` for 5-second duplicate suppression across transports, with no historical replay. Unread marks live in `packages/ui/src/sync/notification-store.ts`. Electron uses native OS notifications; mobile shells use APNs/FCM push.
