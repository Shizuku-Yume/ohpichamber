# Tunnels Module Documentation

## Purpose
This module contains tunnel provider orchestration for OhPiChamber, including provider registry/service wiring, managed remote token config lifecycle, and tunnel HTTP route registration.

Public tunnels require a UI password on the running server. The shared tunnel start operation enforces this for startup tunnels and HTTP requests; the HTTP route rejects passwordless starts before touching an existing tunnel.
While a tunnel is active, a local Host header and socket do not grant local
scope when the forwarded chain names a non-loopback client. Such requests stay
unknown-public instead of bypassing tunnel authentication as local traffic.


## Entrypoints and structure
- `packages/web/server/lib/tunnels/index.ts`: tunnel service orchestration.
- `packages/web/server/lib/tunnels/executable-search.ts`: cross-platform executable discovery, including Windows Store app aliases.
- `packages/web/server/lib/tunnels/registry.ts`: provider registry.
- `packages/web/server/lib/tunnels/managed-config.ts`: managed remote tunnel token/preset persistence runtime.
- `packages/web/server/lib/tunnels/install-help.ts`: provider/platform install command metadata for missing tunnel dependencies.
- `packages/web/server/lib/tunnels/routes.ts`: tunnel API route registration and request orchestration runtime.
- `packages/web/server/lib/tunnels/types.ts`: tunnel constants, normalization, and shared type helpers.
- `packages/web/server/lib/tunnels/contracts.ts`: controller and provider contracts shared by the registry and service.
- `packages/web/server/lib/tunnels/providers/cloudflare.ts`: Cloudflare tunnel provider implementation.
- `packages/web/server/lib/tunnels/providers/ngrok.ts`: Ngrok quick tunnel provider implementation.
- `packages/web/server/lib/tunnels/providers/tailscale.ts`: Tailscale Serve (tailnet only) and Funnel (public) provider; the process wrapper lives in `../tailscale-tunnel.ts`.
- `packages/web/server/lib/tunnels/tunnel-wiring-runtime.ts`: tunnel service/routes composition runtime and active-port wiring for main server startup.
## Invariants

- Tunnel starts run under one mutex so concurrent starts cannot orphan child
  processes. A failed preset write releases the queue without replaying its
  failure into every later settings save.
- An absent HTTPS port remains undefined for provider defaults. A noninteger
  becomes invalid and reaches the same capability validation as an explicitly
  unsupported port; saved defaults apply only to modes listing that port.
- Request fields remain unchecked until normalization. An explicit own
  `configPath` overrides defaults even when its value is undefined.
- Tunnel-locality checks account for forwarded client addresses even when the Host header says localhost. Tailscale passes Host through, so a remote caller can choose it; forwarded non-loopback addresses can only reduce trust. The bootstrap-exchange budget keys on the client the same way as login (`../ui-auth/DOCUMENTATION.md`): `X-Forwarded-For` counts only through loopback or `OHPICHAMBER_TRUSTED_PROXIES` peers. `/connect` is outside the relay's HTTP allowlist, so the exchange never arrives through the relay.
- Raw WebSocket upgrades have no Express hostname. While a tunnel is active, a forwarded public host can require tunnel authentication; a forwarded local name cannot lift it. An open host terminal is bound to its tunnel session until disconnect, revocation, replacement or expiry. Expiry timers recheck the deadline because the supported 30-day lifetime exceeds a single Node timer.

## Boundary contracts

- `routes.ts` and `tunnel-auth.ts` accept unchecked HTTP headers, query/body fields, and settings values until their text, numeric, or normalization checks run. Generic doctor checks require string-typed or truthy values only for provider-declared required fields.
- `managed-config.ts` validates persisted JSON entries with object, array, string, and finite-timestamp checks; invalid files yield an empty list, and only `ENOENT` triggers legacy migration.
- Exported normalizers, path checks, and environment lookups guard against non-string inputs and missing values.
- `../settings/settings-runtime.ts` forwards raw presets and token fields to `managed-config.ts`, which passes preset inputs through the injected normalizer unchanged.

### Why Windows aliases have a launch fallback

Windows app execution aliases can launch even when filesystem stat/access
returns EACCES. The version probe decides availability after the launch fallback.
See https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/desktop-to-uwp-extensions.

## HTTPS port
A mode that takes an HTTPS port lists the allowed ones in its capability descriptor (`httpsPorts`). Validation reads that list; the Settings HTTPS port select and the CLI's `--https-port` both offer the same values. The saved `tunnelHttpsPort` setting (persisted through the settings registry, 1–65535) applies only to such modes; an explicit `httpsPort` for any other mode is refused. A start whose port differs from the running tunnel's replaces it.

## Tailscale
Facts below come from Tailscale's documentation and CLI source, not from observation alone.
- OhPiChamber runs `tailscale serve|funnel --https=<port> http://127.0.0.1:<port>` in the foreground. Tailscale ties a foreground config to the CLI's session and deletes it when the process ends (`DeleteForegroundSession` in `ipn/ipnlocal`), so killing the child is the whole cleanup on every platform; OhPiChamber never resets or edits the user's other Serve config.
- Tailscale routes by TLS SNI and forwards the client's `Host` unchanged from loopback, so a remote client could send `Host: localhost` and pass as a local visitor (password login instead of the connect-link lock). It always overwrites `X-Forwarded-For` with the real client address, so while a tunnel runs, `classifyRequestScope` in `tunnel-auth.ts` never treats a loopback request with a non-loopback `X-Forwarded-For` as local. Funnel's lock depends on that rule; it also applies to a reverse proxy on the same machine while a tunnel runs, and to nothing when no tunnel runs.
- Before HTTPS (Serve) or Funnel is turned on for the tailnet, the CLI prints an approval link and waits. The start fails fast with code `approval_required` and the link as `approvalUrl`; Settings shows it as an “Open approval page” action, and the CLI prints the link in its error.
- The Mac App Store and Standalone apps keep the CLI inside `/Applications/Tailscale.app`, and that binary opens the app window unless `TAILSCALE_BE_CLI=1` is set. Their "CLI integration" adds `/usr/local/bin/tailscale`, a `/bin/sh` wrapper that runs the binary as a child: a signal sent to the wrapper never reaches Tailscale, so Stop would leave the tunnel up. `resolveTailscaleTarget` runs the bundle binary directly whenever the app exists (seen live on 1.104.2).

### Why Serve offers only Funnel's three ports
Serve accepts any port, but keeping one saved port valid in both modes ensures switching modes preserves the user's choice.

## Public exports (`routes.ts`)
- `createTunnelRoutesRuntime(dependencies)`: returns `{ registerRoutes(app), startTunnelWithNormalizedRequest(request) }`.

HTTP error responses use the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }` with `application/problem+json`. Statuses and user-facing messages are unchanged; machine codes the tunnel API previously returned as a top-level `code` (`ui_password_required`, `provider_unsupported`, `mode_unsupported`, `startup_failed`, service error codes) move to `details.reason`, and a Tailscale `approvalUrl` travels in `details.approvalUrl`. The tunnel-lock middleware 401 carries `details.locked: true` and `details.tunnelLocked: true`, which the UI lock screen reads.

## Public exports (`tunnel-wiring-runtime.ts`)
- `createTunnelWiringRuntime(dependencies)`: returns `{ initialize(app, initialPort, hasUiPassword) }`.
