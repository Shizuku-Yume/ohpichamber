# Dev Server Tunnel

## Purpose

Tunnels raw TCP bytes between a desktop or native mobile client and a dev server on the OhPiChamber host so remote dev servers open in the browser panel without HTML, header, or URL rewriting. Serving from a real origin root preserves absolute URLs, cookies, HMR sockets, and dev tools.

## Boundaries

- `runtime.ts`: host WebSocket server at `/api/dev-tunnel`, authenticates upgrades, opens a TCP socket to `127.0.0.1`/`::1` on the requested port, and pipes both ends.
- `client.ts`: local loopback listener piping each accepted TCP connection over a WebSocket; driven over IPC by Electron for directly reachable HTTP(S) runtimes.
- Relay-only desktop runtimes use `packages/electron/relay-dev-tunnel.mjs` with an Electron `MessagePort` per connection so the renderer carries bytes over the E2EE relay without duplicating relay credentials in main.
- Capacitor mobile uses native loopback listeners (`packages/mobile` Android `ServerSocket` and iOS `NWListener`) wired to `packages/ui/src/lib/browser/mobileDevTunnel.ts` so native plugins handle only opaque bytes.
- `packages/ui/src/lib/browser/devTunnel.ts` decides when to tunnel (including navigations within a tunnelled page). Electron SSH forwarded API ports stay local unless marked ready.

## Invariants

- Connection failures (including synchronous `WebSocketServer` or socket errors) tear down only that connection, never the listener or process.
- Socket reads pause under backpressure (`256 KB` max buffered pre-handshake bytes). Refusal logs omit URLs so tokens never leak to logs.
- Allowed target ports come strictly from dev-server discovery (`discoverDevServers`); arbitrary loopback ports (databases, admin panels, the Agent Service API) are refused.
- Authentication by caller type:
  - Browser callers (`Origin` header present): enforce `isRequestOriginAllowed` / passwordless origin rules as CSRF defense against ambient-cookie WebSocket hijacking.
  - Non-browser callers (no `Origin`): require client-token bearer auth (Electron main) or a short-lived URL token (trusted renderer over the E2EE relay; exact `/api/dev-tunnel` path only).
- Concurrency is capped globally (`MAX_CONCURRENT_SOCKETS = 64`), connect timeout is `5 s`, and WebSocket handshake waits are bounded.
- Tunnel failures report to the panel rather than falling back to plain loopback URLs (which would silently target the user's local machine instead of the remote host).
- Closing either side closes the other cleanly.
