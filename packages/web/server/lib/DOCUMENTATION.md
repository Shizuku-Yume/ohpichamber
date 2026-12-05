# Process-wide server helpers

## Ownership

The files directly in this folder own process environment cleanup, network
defaults, administrator policy, package installation discovery, tunnel child
processes, desktop realtime forwarding and session lineage. Feature runtimes
live in the nested folders. Server composition and the source-entry contract
belong to `../DOCUMENTATION.md`.

## Invariants

- Relative imports keep `.js` specifiers in both source languages. The source
  hook resolves converted implementations; installed processes use emitted
  JavaScript.
- Environment cleanup mutates and returns the same environment. Injected names
  are recorded only when their value changes. User overrides remove their
  names from that record.
- AppImage cleanup removes launcher-added directories and launcher-created
  empty library/data entries. Empty PATH entries and system XDG defaults stay.
  `ARGV0` changes zsh's external-command argv and can break virtual environments.
  Bun's native environment may retain it after a JavaScript deletion, so Linux
  also attempts libc `unsetenv`. Missing FFI support remains harmless.
- POSIX PTYs launch through `env -u` when available to remove `ARGV0` and
  `NODE_CHANNEL_FD` from the native environment before executing the shell.
  Windows and systems without `env` retain their original launch.
- Address-family attempts allow 5 seconds for distant providers while retaining
  IPv6-to-IPv4 fallback. System certificates augment the default trust store
  unless OpenSSL trust was explicitly selected. Unsupported runtime APIs
  retain the existing catch-and-return behavior.
- Outbound proxy environment resolution accepts uppercase and lowercase names,
  appends loopback bypasses and writes both NO_PROXY spellings. Node's optional
  global proxy API and Bun's environment-based fetch retain their own behavior.
- Cloudflare YAML ingress and ngrok JSON logs/API responses remain untrusted;
  optional fields stay `unknown` until validated, and invalid ngrok log lines
  fall back to text matching.
- Tunnel stdout remains drained without exposing managed Cloudflare stdout;
  stderr, readiness patterns, timeouts, token-file permissions, cleanup order,
  and SIGINT handling remain bounded, and child interruption errors are ignored.
- Session parent/child lineage (`session-lineage.ts`) tracks `session.updated`
  events (`rootSessionId !== sessionId`) and clears entries on `session.deleted`,
  with bounded LRU eviction (default 5,000) returning forgotten IDs to `undefined`.
- Realtime forwarding (`realtime-proxy.ts`) retains raw WebSocket data and its
  binary flag, including frames queued before upstream open, strips
  `authorization` and malformed headers, and enforces independent auth, origin,
  and target allowlist gates. SSE gate and upstream failures answer
  `application/problem+json` in the shared Host problem shape
  (`shared/http-problem.ts`): `401 UNAUTHORIZED`, `403 FORBIDDEN`,
  `404 NOT_FOUND` for an unresolvable target, `502 OPERATION_FAILED` for an
  upstream fetch failure. The 502 `detail` is the fixed sentence
  `The realtime proxy could not reach the runtime stream` — never the upstream
  error message, which can embed the target URL and its credentials; the raw
  upstream error reaches the server log redacted through `redactGitText`,
  skipped for client-initiated disconnects whose abort is the expected end of
  an SSE stream.
  WebSocket upgrade refusals stay HTTP text rejects because the upgrade
  handshake is not a JSON API response. The upstream close code and reason are
  forwarded only when the code is sendable under RFC 6455 (1000–1014 except
  1004/1005/1006, or 3000–4999) and the reason fits a close frame; anything
  else — notably the reserved 1006 of an abnormal upstream drop — is answered
  with `1000` and no reason, because forwarding a reserved code would throw in
  the `ws` sender.

## Decisions

### Why runtime guards remain at external inputs

YAML, HTTP JSON, policy-file JSON, process output, thrown values and optional
runtime APIs are not established by TypeScript. Guards keep their existing
acceptance rules, including inherited dictionary members and malformed values.
The checked optional fields of tunnel data do not imply a complete provider
record.

### Why copied helper fixtures emit TypeScript

`path-realpath-cache.ts` declares its injected realpath callback and retained
cache entries. The bare Node fixture in `fs/routes.test.js` emits the helper
alongside the filesystem modules before importing them without dependencies.
`web-package-paths.test.js` strips types before writing its installed-layout
JavaScript fixture, running without a workspace source resolver to preserve the
installed package's self-discovery contract.

### Why package entry fields retain Node validation

`web-package-paths.ts` locates the ancestor `package.json` named `ohpichamber`
and resolves `main` and `bin.ohpichamber` via `path.resolve` without extra
schema coercion, preserving native property-access and path errors on malformed
manifests.

### Why Tailscale diagnosis checks the target

`tailscale-tunnel.ts` requires a resolved target when checking backend status.
Availability is true only when a target exists, so a missing target returns the
dependency-installation result without running a status command. The macOS app
binary receives `TAILSCALE_BE_CLI=1`, and foreground Serve/Funnel configuration
ends with its CLI process.

### Why WebSocket send accepts raw Buffer arrays

The installed `ws` implementation forwards non-string send data through
`buffer-util.toBuffer`, which calls `Buffer.from` for arrays. `SendData` includes
`Buffer[]` to describe that acceptance without converting or concatenating
received frames in the proxy. The upstream WebSocket receives an explicit HTTP
origin derived from its target because protected upstreams require it.
