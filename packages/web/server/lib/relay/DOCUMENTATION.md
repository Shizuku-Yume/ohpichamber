# Relay Module Documentation

## Purpose

The private relay lets an OhPiChamber client (mobile app, browser, or another desktop) reach a user's instance through an operator-configured relay endpoint when the instance is not directly reachable (behind NAT, no public URL, no tunnel). The instance dials **outbound** to the relay; nothing needs to be exposed inbound.

Traffic is **end-to-end encrypted between the two endpoints** (client and host instance). The relay infrastructure forwards opaque ciphertext and cannot read application traffic — it is an untrusted transport, not a trusted middlebox.

This module (`packages/web/server/lib/relay/`) is the **host side**: it runs inside the OhPiChamber web server (so it works for Electron desktop, headless server, and CLI installs alike). The **client side** lives in `packages/ui/src/lib/relay/`. The **relay service itself** is a separate worker operated by the deployment and only brokers connections.

## The three layers

Traffic is modeled as three stacked layers. The relay understands only Layer 1; Layers 2–3 exist solely between the client and the host.

1. **Relay routing (Layer 1)** — outbound WebSocket connections to the relay, connection brokering, and host authentication to the relay. The relay routes each client to the correct host and forwards frames verbatim.
2. **End-to-end encryption (Layer 2)** — an authenticated encrypted channel established directly between client and host, keyed so the relay cannot participate. Built on standard WebCrypto primitives (ECDH key agreement + AEAD framing). The host's encryption public key is distributed to the client out-of-band via the pairing payload and is the client's trust anchor.
3. **Tunnel multiplexing (Layer 3)** — because an OpenChamber client speaks many concurrent HTTP requests, an event stream (SSE), and WebSockets to one origin, the encrypted channel carries a small multiplexing protocol. It frames HTTP request/response (including streamed bodies) and WebSocket sub-streams so the whole app works over one encrypted connection.

## Entrypoints and structure

Host side (`packages/web/server/lib/relay/`):
- `service.ts` — relay config (enabled flag + URL), management routes (`GET /api/openchamber/relay/status`, `POST /api/openchamber/relay/{enable,disable,reset-identity}`), `isConfigured()`, `getPairingCandidate()`, and lifecycle wiring. Started only when enabled. A relay URL comes from `pinnedRelayUrl` (`relayUrl` in policy file or `OPENCHAMBER_RELAY_URL`; must be `ws://`/`wss://`) or `settings.privateRelay.relayUrl`. When `pinnedRelayUrl()` is set, it overrides the stored setting everywhere. Without a valid URL, `getStatus()` reports `relayUrl: null` and `state: 'disabled'`, `startIfEnabled()` / `reconcile()` dial nothing, `getPairingCandidate()` returns `null`, and `enable` rejects with 400. In enterprise mode (`../enterprise-mode.js`), the relay runs only with a pinned endpoint: `start()` refuses otherwise, `enable` returns 403, `getPairingCandidate()` returns `null`, and status sets `blockedByEnterprise: true`.
- `identity.ts` — host signing keypair (shared with push relay; defines `serverId`) plus long-lived E2EE encryption keypair. Reused across restarts; rotated only by explicit `reset-identity`, which Settings offers when `identityConflict` is true (two `4001` evictions within 10 minutes). Resetting drops both keypairs via `key-store.ts`, bumps store `generation()` so both relay and push caches observe it, and restarts the host if running.
- `signing-key.ts` — signing keypair and routing ID derivation, shared with notifications.
- `key-store.ts` — stores both keypairs in `<data-dir>/relay-identity.json` (`0600`), never `settings.json` (migrating legacy keys out of `settings.json` once on first load). A key is minted only when neither file holds it; corrupt or unreadable files fail rather than minting a new identity.
- `host-client.ts` — outbound control socket, per-client data sockets, reconnect/backoff, and E2EE responder handshake. `4001: Control replaced` waits 60 s before reconnecting (the relay also rate-limits >10 control reconnects/minute with HTTP 429). Control dials without an open within 15 s are terminated and redialed (Bun's `ws` ignores `handshakeTimeout`). Both dials honor `HTTPS_PROXY`/`HTTP_PROXY` and `NO_PROXY` (`*`, host/host:port, `.domain`, `*.domain`, IPv4 ranges; loopback is always direct). Data dials that fail to open within 5 s (doubling to 15 s) retry after 1 s (doubling to 8 s) while the client remains announced and the control socket is open; opened-then-closed data sockets are not retried. Control and data socket closes log at info level with code and lifetime (`[Relay] control socket closed`, `[Relay] data socket closed`). Control sockets also forward `{ type: 'share-state', shareId }` nudges to `onShareState` (`../share-pages/`).
- `host-lock.ts` — cooperative host claim (`<data-dir>/relay-host.lock`, `{ pid, instance, host, refreshedAt }`) preventing concurrent hosts sharing a data dir from trading `4001` evictions. `service.ts` starts the host only when no live process holds the claim, otherwise entering `standby`, and a 30 s watcher refreshes held claims and takes over after a 2-minute grace window (`CLAIM_TAKEOVER_GRACE_MS`) when a claim lapses. Liveness requires `refreshedAt` under 90 s old and, on the same host, a live PID (`EPERM` counts as live). Explicit enable/pairing force-claims; `allowPassiveHost: false` (dev servers via `OPENCHAMBER_RELAY_HOST=off` or `OPENCHAMBER_ELECTRON_DEV`; overridden by `OPENCHAMBER_RELAY_HOST=on`) prevents passive startup/takeover.
- `tunnel-host.ts` — decrypts tunnel frames, forwards allowlisted HTTP/SSE/WS over loopback, and streams responses back without following redirects or injecting credentials. Stamps `x-openchamber-relay-connection` and `provenance.ts` proof headers on forwarded requests/upgrades.
- `provenance.ts` — per-process random `x-openchamber-relay-proof` secret. `consumeRelayProof` runs as the first `request` and `upgrade` listener (prepended after other prepended listeners), strips the header, and records verified requests in a `WeakSet` so `hasRelayProvenance(req)` distinguishes relay traffic without exposing the secret to downstream routes or proxies.
- `downstream-scheduler.ts` — end-client delivery credit and round-robin frame selection across response streams before encryption.
- `e2ee.ts`, `tunnel-codec.ts` — host-side mirrors of shared crypto and framing.

Client side (`packages/ui/src/lib/relay/`):
- `protocol.ts` — the shared contract: constants, frame types, message shapes. The normative source both implementations follow.
- `crypto.ts`, `handshake.ts` — the E2EE primitives and handshake state machines (initiator + responder).
- `tunnel-codec.ts` — Layer 3 frame codec, fragmentation, and outbound frame batching.
- `tunnel-client.ts` — the client tunnel: exposes a `fetch()`-compatible and a WebSocket-compatible surface backed by the encrypted tunnel.
- `tunnel-payloads.ts`, `runtime-tunnel.ts`, `runtime-socket.ts` — payload helpers, the active-tunnel singleton, and the shared "open a runtime WebSocket the right way" helper.

Relay is not a separate link format: it is one transport candidate inside the unified **pairing v2** payload (`packages/ui/src/lib/connectionPayload.ts`). A relay candidate is `{ type: 'relay', relayUrl, serverId, hostEncPubJwk }` — no embedded token; the client redeems the one-time pairing secret over the tunnel like any other candidate.

## What travels the tunnel

Everything a client normally sends to the single OpenChamber origin:
- **HTTP** — REST endpoints and canonical agent calls under `/api/*`, plus `/auth/*` and `/health`.
- **SSE** — long-lived streamed responses (the event stream and notifications). These are just HTTP responses whose body streams; the tunnel needs no special SSE handling.
- **WebSocket** — the endpoints that use a real socket (the global event stream on platforms that support WS, terminal I/O, dictation, and desktop dev-server previews).

The host dispatcher restricts tunneled traffic to explicit path allowlists (one for HTTP, one for WS).

## Response compression

Encrypted frames do not compress, so the tunnel compresses response bodies
before encryption. The host's loopback `fetch` always asks for `identity`
(it would decode a gzipped body anyway), and the tunnel client marks each
request it can gunzip with `x-openchamber-tunnel-accept-encoding: gzip`
(`TUNNEL_ACCEPT_ENCODING_HEADER` in `protocol.ts`; sent only where
`DecompressionStream` exists). For such a request the host gzips whole-body
text responses (JSON, text, XML, SVG) of 1 KB or more and marks them with
`x-openchamber-tunnel-content-encoding: gzip`; the client strips the marker and
decodes, so callers see an ordinary response. The host compresses through a
Node `zlib` stream pipeline: `CompressionStream` in Node threw an uncaught
"Controller is already closed" whenever a client aborted a compressed request. Event streams, binary types and
WebSocket messages cross as they are: gzip holds bytes back until its window
fills, which would delay live events. The marker is stripped before the
request reaches the server. Negotiation is per request, so a client or host
without it keeps exchanging plain bodies. On a real session page this cuts
the bytes a phone downloads through the relay by about 60%.

Compressing before encrypting lets an observer of ciphertext sizes (the relay)
learn how compressible a response was, the property BREACH exploits. It is the
same exposure as gzip over HTTPS, which direct clients already get from the
server's compression middleware.

Request bodies crossing the tunnel are buffered on the host and forwarded to loopback only once the client's `StreamEnd` frame arrives (bodies above ~512 KB stream live instead). A buffered body that lost all its frames, or whose `StreamEnd` never arrives, therefore never reaches the loopback server as an empty/unfinished chunked body — the host aborts the stream and the client sees an ambiguous transport failure it can retry, instead of the loopback server's bare `400` ("Failed to send message (400)" from the mobile app). Buffering cannot see a body that lost only some of its frames; the encryption layer catches that. Each direction's encrypted messages carry consecutive counters, and the relay WebSocket loses nothing while it is open, so the decryptor (`e2ee.js`, `crypto.ts`) rejects a counter that skips ahead as well as one that repeats or goes back: a message the relay dropped fails the channel when the next message arrives. The receiving side runs this check, so request bodies have it only on a host that includes it and response bodies only on a client that includes it; an older host or client still accepts a gap, and mixed versions remain supported. For a buffered body the channel fails before the loopback request is made, so the loopback server never sees a shortened body. A body above ~512 KB streams live, so the bytes before the gap may already have reached the loopback server when the channel fails: the request is aborted and the client sees the same ambiguous transport failure, unless the loopback server already sent its complete response before the gap showed (then the client keeps that response). Either way the server may have acted on part of the body, so a retry is safe only for a request that can be repeated. If the dropped message was the last one sent, no later counter reveals the gap; a buffered body then never gets its `StreamEnd` and the host's body delivery timeout aborts it.

## Downstream flow control

`hello` and `ready` negotiate `flowControl: true` independently of `batch`.
When either peer omits the flag, the host keeps the legacy transmission path.
This capability controls host-to-client traffic only. Uploads retain their
existing request-body behavior. The Cloudflare broker needs no changes.

The client sends encrypted `DeliveryAck` frames on stream zero. Their payload is
an eight-byte unsigned big-endian cumulative count of received raw tunnel-frame
bytes on nonzero streams, including the five-byte frame header. Batch envelopes,
encryption overhead and stream-zero keepalives are excluded. The count resets
with each handshake. ACKs cover complete frames and include late frames for
cancelled streams, since those frames still consumed credit. The host rejects
duplicate, regressing, partial-frame or beyond-sent acknowledgements.

The client acknowledges after decoding and dispatching transport data, without
waiting for React rendering. It coalesces acknowledgements by byte count with a
short timer for the tail. Keepalives and ACK processing never await downstream
credit, which would deadlock the channel.

The scheduler starts with a small byte window. A backlogged sender can grow its
window when ACK latency stays near the best observed round trip, and reduces it
when delivery delay rises. Sparse traffic cannot inflate the window for a later
bulk burst. The window has a hard upper bound; a sudden bandwidth drop can still
delay bytes already sent, but cannot create an unlimited network backlog.

HTTP bodies and WS messages are sliced into small frames. The scheduler rotates
streams, preserves each stream's order, and batches selected frames before the
serialized encryption step. Producers offer a bounded group of slices and await
transmission before reading more. The legacy timed batcher remains in use only
without negotiated flow control.

HTTP/SSE backpressure reaches the loopback response reader. Node's `ws` pauses
loopback socket reads while output is waiting. Bun's `ws` shim cannot pause, so
the dispatcher instead enforces a connection-wide pending WS byte/message cap
and explicitly aborts the offending substream on overflow. It never silently
discards deltas. WS output messages are serialized through their last fragment,
and the close frame follows pending output. Cancellation releases queued work;
channel teardown releases all producers and acknowledgement state.

Regression coverage lives in `downstream-scheduler.test.js`, `flow-control.test.js`
and `cross-compat.test.js`. The end-to-end fixture uses the real client, host,
crypto and loopback requests with a byte-paced relay leg. It compares delivery
ordering, queue growth and a concurrent small response, including both legacy
fallback directions, unbatched operation, cancellation and fragmented WS output.
It does not replace a physical iOS/LTE check.

## Authentication model

### Self-reported app diagnostics

Host-control, host-data and client upgrades include optional `appId`,
`appVersion` and `platform` query parameters. OpenChamber sends `openchamber`,
the local package version, and the local runtime. Client platforms use `desktop`, `ios`, `android`, and `web`; hosts use `OPENCHAMBER_RUNTIME`, defaulting to `web` (`ssh-remote` for SSH hosts).
These labels describe the connecting process, not its remote target.

These fields are diagnostics only, outside the signed auth payload. Older
relays ignore them and older apps remain connectable. A relay worker that reads
these labels groups missing or invalid fields as `unknown`, counts host-control
and client connections separately, and treats labels as self-reported rather
than verified app identity. Host-data sockets are excluded.
App diagnostics are written on connection, without per-app traffic counters.
No credentials, device names or application contents are added to diagnostics.

### Access checks

- The tunnel is **transport only**. The OpenChamber server still authenticates every tunneled request exactly as it authenticates a direct remote client. The relay path grants reachability, not authorization.
- Clients carry their normal credential. HTTP and SSE requests authenticate with the client's bearer token (a header). **WebSocket upgrades cannot send headers**, so they authenticate with a short-lived URL-scoped token minted beforehand and passed as a query parameter (see the `relay-transport` skill when adding WebSocket features).
- The host authenticates itself to the relay with a signed handshake using its long-lived signing key.
- Enabling the relay is explicit opt-in and disabled by default; disabling it severs all relay reachability immediately.

## End-to-end flow (overview)

1. **Pairing.** The host issues a pairing-v2 link (QR / deep link) carrying a one-time secret and a list of transport candidates. When the relay is enabled, one candidate is the relay transport (its endpoint, routing id, and encryption public key — the E2EE trust anchor). The client redeems the secret over the first reachable candidate; over the relay candidate it opens the E2EE tunnel first, then redeems through it, and stores the connection.
2. **Presence.** When the relay is enabled, the host opens one outbound control connection and waits.
3. **Connect.** The client connects for a given routing id; the relay notifies the host over the control connection; the host opens a matching per-client data connection.
4. **Handshake.** Over that connection pair, client and host run the E2EE handshake and derive a shared encrypted channel the relay cannot read.
5. **Traffic.** All normal app traffic is multiplexed and encrypted through that channel. On the host, decrypted requests are dispatched to the local server over loopback with the actual loopback origin, so normal origin checks still apply without trusting client-supplied origin metadata; responses stream back encrypted. Reconnects re-establish a fresh channel and the app's existing retry machinery recovers.

## Candidate refresh (staying off the relay when direct works)

Pairing-payload transport candidates are a snapshot: when DHCP hands the host
machine a new LAN address, a device's saved direct candidate goes stale and the
device silently degrades to relay-only. To recover, an already-paired client can
call `GET /api/client-auth/connection/candidates` (UI session or client bearer;
registered with the auth/access routes) over any live transport — including
through the tunnel — to learn the server's **current** LAN URLs plus the relay
candidate, and update its saved candidate set (mobile: `mobileConnections.ts`;
desktop: `desktopRelayRestore.ts`).

Identity gating: the response carries the stable `serverId` (base64url SHA-256 of
the public signing JWK — the same identity the relay routes by, exposed by the
relay service's `getServerId()` and echoed unauthenticated on `/health` and
`/api/version`). Clients ignore a refresh whose `serverId` does not match their
pinned relay identity, and verify `/health`'s `serverId` on a learned address
**before** sending their bearer token to it — a re-assigned LAN address may now
belong to a different machine.

## Two implementations, kept in sync

The E2EE and framing logic exists twice, in `packages/ui/src/lib/relay/` and in this module. Both implementations are TypeScript; the client implementation is the normative reference. They must stay byte-compatible. A client encrypted by one must decrypt on the other. `cross-compat.test.js` imports both implementations directly and exercises a full client-to-host exchange. A wire-format, frame-codec, handshake or batching change must update both sides and keep that test green.

## Runtime integration (client)

Client keepalive liveness comes from received frames only. Outbound HTTP retries
cannot suppress a probe of a silent peer. Any valid inbound traffic, including a
Pong, clears the probe deadline. Terminal relay close codes (auth failed,
duplicate client, limit exceeded) never schedule a timed reconnect: subsequent
HTTP requests and WS opens fail immediately instead of waiting. Those codes do
occur transiently in the field (a same-identity dial taking the leg, relay state
left by a host restart), so the client keeps its wake listeners armed and the
next `online` event or return to the foreground clears the error and makes one
fresh attempt. There is still no background loop. Transient failures use the
existing reconnect/backoff path. The client status marks such a parked error
with `terminal: true` and the relay's `closeCode`, so callers can tell it apart
from a pending reconnect, and `retry()` makes the same one fresh attempt on
request.

The relay may ask a peer to close via a plaintext `{ "type": "relay-retire", "code", "reason" }` frame (`parseRelayRetire` in `protocol.ts`, mirrored in `host-client.ts`) instead of holding a closing handshake open against a sleeping or disconnected peer. Both client and host handle `relay-retire` identically to a relay close with that code (e.g., `4001: Control replaced` triggers the 60 s hold-off and counts toward `identityConflict`). Older peers fail closed or time out and reconnect.

The limit refusal (4029: more than 16 clients at once, or more than 60 client
connects a minute, per server) gets its own user-facing state, read from
`closeCode` through `isRelayLimitReached`, never from the message text. A probe
that hits it reports `relay-limit` instead of unreachable: the phone's connect
screen and error text, and the desktop instance switcher and Remote Instances
rows, say the relay refused the connection. When the runtime tunnel itself
parks on it, the phone runs its resume re-probe, which hot-switches to a
reachable LAN address or drops to the connect screen with that notice; the
connect screen sends no immediate background retry, since a dial right away
only counts against the same limits. A desktop window shows a toast with a
retry action, because a visible desktop window gets no foreground event to
wake the tunnel. `subscribeActiveRelayTunnelStatus` in `runtime-tunnel.ts`
follows whichever tunnel is the runtime's at the time.

Mobile connect flows (`packages/ui/src/apps/mobileConnections.ts`, helpers in
`mobileRelayFetch.ts`) log the relay failure reason (close message or
`timeout`) in the connect trail. Idempotent probes (`/health`,
`/auth/session`) wait for the tunnel's own reconnect after a dropped socket and
ask again within their budget; pairing redeem and password login are sent once.
Pairing, logging in again, and the session probes of auto-connect and connect
ride the connected runtime tunnel when the phone is already on that server
through the relay, and do not open a second tunnel to the same server: the
relay keeps one client leg per device and server, so a second dial drops the
live session. A probe dials its own tunnel only when the live one gives no
answer.

Relay mode plugs into the existing client transport layer rather than a parallel path: `runtime-switch` activates the tunnel singleton, `runtime-fetch` routes runtime requests through it, `runtime-url`/`runtime-socket` yield tunnel-backed URLs and sockets, and `runtime-auth` mints the URL-scoped token through the tunnel. Direct-URL connections and the Electron realtime-proxy path are unaffected.

A URL the browser loads itself (`<img src>`, `<video src>`, an iframe) never enters the tunnel: in relay mode the runtime base is the page's own origin, so such a URL gets the desktop protocol's 503 or the phone's app shell. `runtimeAssetsNeedFetch` is true in relay mode, so chat images and Files previews read their bytes through `runtimeFetch`. Other browser-owned URLs stay unreachable over the relay, among them chat and document video and HTML previews.

## Design invariants (do not regress)

- The relay never sees plaintext application traffic; it sees only routing metadata (routing id, connection identifiers, timestamps, coarse counts).
- Pairing secrets travel in URL fragments only, never in query strings, never logged.
- Host dial URLs carry signed relay auth in their query string, and Bun's WebSocket copies URLs into error messages; relay errors reach logs and status only through `describeRelayError` in `host-client.ts`, which strips query strings and userinfo.
- The host dispatcher never injects credentials; the server authenticates each tunneled request.
- The tunnel is transparent to the app: adding relay support to a feature should not require the feature to know the relay exists — it goes through the shared runtime transport helpers.
- The two implementations stay byte-compatible and the wire format is versioned/negotiated so mixed client/host app versions degrade gracefully rather than break.
- Signing and encryption use separate keypairs because WebCrypto keys have a single purpose. Generating either key emits a warning because changing the signing identity or encryption trust anchor orphans existing pairings; the signing identity also binds push tokens.
- Public signing JWKs use the fixed field order `crv`, `kty`, `x`, `y` before hashing or encoding. The website's relay auth uses the same canonical bytes, and relay signatures use ECDSA-SHA256 with IEEE P1363 raw `r||s` encoding so WebCrypto can verify them.
- Key-store rewrites preserve unknown fields so additions from newer builds survive. Store operations serialize within the process, and creation re-reads the identity file after reading legacy settings so an intervening write can supply the existing key.
- Legacy settings cleanup is best effort after the identity file holds the keys; generation-aware caches observe an explicit reset in both relay and push runtimes.
- Host claims coordinate retry ownership cooperatively; the relay worker enforces the single host slot. Releasing a claim removes only the current instance's claim.
- Inbound decryption and outbound encryption plus sending serialize independently per direction. Each encrypted WebSocket message consumes 1 consecutive counter, whether it carries 1 frame or a batch; scheduling and reordering happen before encryption.
- A repeated `hello` with the accepted public key re-sends the cached `ready` to tolerate client retries. A different key fails with 1008; unexpected plaintext after establishment, encrypted traffic before establishment, and decryption failures close the channel with 1011. Missing capability flags retain legacy behavior.
- Status and share-state listeners cannot break the transport. Data-channel failure logs contain connection identifiers and reasons only, without application payloads.
- A late socket callback only tears down the entry it still owns. A replacement dial can already hold the same connection id, so callbacks from the old socket must leave it intact.
- Relay management routes sit behind the global UI auth gate; hosting runs in the web server, including Electron's embedded server.
- Device and pending-pairing demand drives lifecycle reconciliation, and creating a relay pairing link supplies that demand without a separate toggle. Relay candidates have last-resort priority after direct LAN and tunnel candidates. Enterprise pinning keeps routing metadata and the access path inside the deployment even though traffic is encrypted on either endpoint.
- A request body sink exists before body frames arrive and stops accepting bytes after completion or abort. `StreamEnd` half-closes the request body while the response continues. Synthetic HTTP responses include an explicit reason and `source: 'relay-tunnel-host'` so callers can distinguish a host-generated error from an upstream response.
- Tunneled HTTP requests keep the remote client's headers, `X-Forwarded-For` included, and reach the server from loopback. The host stamps each request with the relay proof (`provenance.ts`), and the sign-in limit (`../security/client-address.ts`) keys every request with relay provenance to one shared relay budget, so forwarding headers from a relay client never pick a bucket. `x-openchamber-relay-connection` is not proof of relay provenance: a same-host reverse proxy can pass it through.

## Decisions

### Why the host validates wire shapes strictly at boundaries

- `key-store.ts` requires only each JWK's nonempty `kty` (crypto import validates full key material) and preserves unknown JSON fields across rewrites so additions from newer builds survive.
- `tunnel-host.ts` keeps `protocols` unchecked and lets `ws` validate subprotocols, allocates request-body sinks before body frames arrive, and rejects malformed or out-of-order handshake/counter frames (`1008` for mismatched `hello` key, `1011` for unexpected plaintext or decryption failure).
### Why separate control and data liveness checks and not socket state alone

A silently dead control path can leave the host apparently registered while new clients wait forever, so pings and received traffic establish liveness independently of the open timeout. Idle data sockets expire after 3 client ping intervals because the relay can retain a dead client leg long enough to leak resources and inflate the connected-device count.

### Why retain data sockets and not close them on every control reconnect

Data sockets have independent relay connections, and the relay gives clients a 30 s control-reconnect grace window. Keeping those sockets open preserves active tunnels while control registration recovers.

### Why schedule plaintext fairly and not skip whichever frame lacks credit

Selection waits for a larger queue head when necessary so smaller frames cannot starve it. A microtask lets concurrent producers join the round, while stream-zero keepalives bypass delivery credit to keep the channel live.

### Why adjust credit once per window and not once per acknowledgement

ACK bursts must not multiply window adjustments, and sparse token traffic must not enlarge the window for a later bulk burst. Growth requires a credit-limited sender, while rising delivery delay reduces the window.

### Why release cancelled producers and not await encryption completion

Already-selected frames can still reach the client and remain part of cumulative acknowledgement accounting. Cancelling a stream releases its producers immediately even while encryption is in progress.

### Why reserve envelope space and batch only high-volume frames

The payload budget reserves batch-envelope overhead so a single frame always fits the 64 KiB encrypted plaintext limit. The legacy batcher flushes setup, teardown and keepalive frames immediately to avoid delaying first output, terminal echo and liveness; its 150 ms data window fits within the chat renderer's 100 ms input throttle and roughly 64 ms paced reveal.

### Why rebuild loopback headers and not forward transport framing

Hop-by-hop headers and content lengths describe the original transport, so loopback fetch computes its own framing and the tunnel strips obsolete response framing and encoding headers. The host supplies the actual loopback origin because browser-generated origins are unavailable to the tunnel client, custom-scheme WKWebViews can report empty or `null` origins, and an originless WebSocket upgrade fails the server's origin check; the tunneled client credential still supplies authentication.

### Why settle buffered-body waits and resume paused WebSockets during teardown

A buffered-body timeout settles the waiting task so its chunks and call frame are released; crossing the live-stream threshold transfers ownership to forwarding and clears that deadline. Completed buffered bodies use a single buffer so Bun supplies a content length, and a paused WebSocket resumes before close so it can read the peer's closing handshake.

For the operational rules that keep future changes (new WebSocket endpoints, transport refactors, terminal/voice porting) from breaking this, load the `relay-transport` skill.
