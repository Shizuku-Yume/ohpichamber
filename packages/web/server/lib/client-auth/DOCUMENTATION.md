# Client Auth Module Documentation

## Purpose

Owns trusted-device persistence: remote client bearer tokens (`remote-clients.json`) and Pairing v2 sessions (`client-pairing-sessions.json`). Issuance/redemption routes and password/passkey auth belong to `../ui-auth/DOCUMENTATION.md`; the relay dispatcher (`x-openchamber-relay-connection` and `x-openchamber-relay-proof`) belongs to `../relay/`.

`remote-clients.js` mints, lists, revokes, and authenticates `oc_client_...` bearer tokens. `pairing.js` manages one-time pairing sessions redeemed for those tokens. Both stores hash secrets, normalize on every read/write, and serialize mutations per runtime via `withStoreMutation`.

## Invariants

- Bearer tokens, pairing secrets, and client tokens are persisted solely as SHA-256 hex digests; plaintext values are returned only on creation or redemption and compared in constant time over equal-length hex buffers.
- Store writes ensure directory mode `0o700` and file mode `0o600` (applied after each write when `chmod` is available on the injected fs).
- All read-modify-write operations run inside `withStoreMutation` to prevent lost updates or resurrected revocations.
- Pairing sessions redeem only when unused, uncancelled, unexpired, matching an allowed `clientKind`, and matching the secret; any failure returns the uniform `Invalid or expired pairing session` error.
- Unset pairing labels stay `null` on disk (capped at 80 chars when set; `publicSession` substitutes `'Pair new device'` only on read) so redemption falls back to the device's self-reported name instead of persisting the placeholder.
- Relay classification requires `x-openchamber-relay-proof` (`hasRelayProvenance` in `../relay/provenance.js`), a per-process secret stamped only by the in-process relay dispatcher and stripped from external headers before handlers run. `x-openchamber-relay-connection`, client IP, and loopback peers are never trusted for transport classification.
- `usesRelay` is sticky once true (healed on any relay-authenticated request, since a later LAN request does not mean relay is unused). `lastTransport` tracks the latest request transport (`direct` or `relay`). `lastUsedAt` writes are throttled to 60s, while transport changes persist immediately so relay demand and UI status stay current.
- Relay demand (`hasActiveRelayClients` / pairing check) counts active clients with `usesRelay === true` or `lastTransport === 'relay'`, plus redeemable pairing sessions with `usesRelay === true`.
- `localOnly` is set to `true` only when every candidate in the pairing link is a plain `http://` LAN/loopback URL (no relay, no `https://` tunnel). Absent fields default to `false`. A relay request clears `localOnly` and sets `usesRelay`. `../notifications/client-push-access.js` skips push for `localOnly` clients, and `/api/client-auth/connection/candidates` omits relay candidates for them. Devices paired before the flag existed keep their push registrations until re-paired; `createClient` returns replaced record IDs so the redeem route can drop their push registrations.


## Decisions

- **Dedupe-keyed mints:** Replacing a record with the same dedupe key preserves the prior label if the caller passes none (operator's pairing label wins over device fallback, which wins on first mint), returns replaced IDs so `pairing.js` can drop stale push registrations, and when `clientKind` is present, purges legacy same-label records lacking `clientKind`/dedupe key.
- **Session purge:** Used/cancelled pairing sessions stay for `ttlMs` as a brief audit window; unredeemed sessions are purged immediately past `expiresAt`.
- **Input normalization:** Unparsed HTTP fields (`serverUrl`, labels, timestamps) are validated by local guards before normalization; non-string `serverUrl` falls back to request origin.
