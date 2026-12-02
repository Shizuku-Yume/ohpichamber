# Request security

## Ownership

This module owns bind-address helpers (`bind-host.ts`), rate-limit client-address resolution (`client-address.ts`), and browser-origin/CORS/CSP helpers (`request-security.ts`). `../ui-auth` owns credentials and session cookies; `../enterprise-mode.js` owns administrator policy.

## Invariants

- `Origin: null` is refused even without a UI password (sandboxed untrusted previews and extension frames produce it).
- Passwordless sockets still validate a supplied browser `Origin`; non-browser clients may omit it, whereas an untrusted browser `Origin` is rejected.
- Only development servers (`OPENCHAMBER_ELECTRON_DEV=1` or `OPENCHAMBER_ALLOW_DEV_ORIGINS=1`) trust arbitrary loopback UI ports.
- Packaged origins include `openchamber-ui://app`, `capacitor://localhost`, `http://localhost` (CORS), and `https://localhost`.
- Client CORS preflights allow `Idempotency-Key` so packaged shells can send canonical prompt commands with their delivery identity.
- Session cookie extraction uses the host-port cookie resolver (`sessionCookieNameForRequest`); extracted tokens are not CSRF tokens.
- `buildFrameAncestorsPolicy` includes `'self'` and packaged origins (`openchamber-ui://app`, `capacitor://localhost`, `https://localhost`), adding loopback dev origins only when `allowLocalDevOrigins` is true, and validates configured `extra` additions as plain origins or `*`.
- `OPENCHAMBER_LAN_URL` overrides the advertised LAN origin (HTTP/HTTPS origin without path, query, or hash); invalid values warn and are ignored.
- `OPENCHAMBER_ALLOW_UNAUTHENTICATED_LAN=true` is required to bind a non-loopback address without UI authentication.
- `rateLimitKey` keys loopback requests with verified relay provenance (`hasRelayProvenance`) to a single `'relay'` bucket and walks `X-Forwarded-For` right-to-left only across loopback and `OPENCHAMBER_TRUSTED_PROXIES` CIDRs.
- Origin decisions always return a promise (`RequestOriginChecker`). Consumers must await it (enforced by `openchamber/origin-check-awaited`); malformed headers reject the promise.
- Invalid or unreadable `publicOrigin` settings are ignored so request-derived origin candidates remain intact.
- `rejectWebSocketUpgrade` ignores write and socket-destruction errors.

## Decisions

### Why origin checks compare the external host and not the upstream protocol

TLS can end at a cloud edge before a plain HTTP reverse-proxy hop. The browser's HTTPS origin remains valid when its external host matches, even if that hop does not preserve the original protocol.
