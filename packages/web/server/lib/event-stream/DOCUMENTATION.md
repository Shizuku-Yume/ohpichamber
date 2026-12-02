# Event Stream Module Documentation

## Purpose
Owns the Host's session event WebSocket and replay hub. Canonical Agent Service events flow through the shared contract; space journey progress events are injected directly by the Host (`host.js`) for space-scoped subscribers and are not session events.

## Structure

- `index.ts`: public entrypoint (`createGlobalUiEventBroadcaster`, `createMessageStreamWsRuntime`, `createGlobalMessageStreamHub`).
- `global-hub.ts`: shared Host event hub reading canonical Agent Service events, managing bounded cursor replay, per-session recovery, reference-counted session leases (`retainSession` / `releaseSession`), and space-scoped injected events.
- `global-ws-bridge.ts`: browser-facing global WS bridge (`/api/global/event/ws`).
- `session-ws-bridge.ts`: browser-facing per-session WS bridge (`/api/event/ws`).
- `runtime.ts`: WebSocket upgrade auth/origin validation and path dispatch (`createMessageStreamWsRuntime`), plus `createGlobalUiEventBroadcaster` for SSE + WS UI event fan-out.
- `protocol.ts`: path constants, `MESSAGE_STREAM_WS_HEARTBEAT_INTERVAL_MS` (`15 s`), `parseSseEventEnvelope`, frame serialization, and `16 MB` max buffered / `12 MB` backpressure warning delivery checks.
- `validated-event.ts`: `parseCanonicalEvent` / `safeParseCanonicalEvent`, memoized by object identity so the hub validates once at the upstream SSE boundary and downstream Host subscribers reuse that proof.
- `translate-v2.ts` & `delta-coalescer.ts`: legacy wire translation (`translated()` compatibility view on `global-hub.ts`) and historical delta coalescer retained with their unit tests; canonical Agent Service events bypass both.

## Runtime invariants

- Fanout frames embed upstream SSE `data` bytes verbatim instead of re-serializing parsed events.
- Global streams use Host-issued cursors with bounded replay, snapshot repair, and reconnect handling; never turn replay into an unbounded log.
- Per-session streams use ref-counted named leases (`retainSession(sessionId, leaseKey)` / `releaseSession(sessionId, leaseKey)`). Dropping to `leases.size === 0` immediately aborts the stream and cancels the reader.
- Canonical session subscribers and space-event subscribers stay separately scoped.
- Keep `runtime.ts` focused on upgrade auth/dispatch and protocol helpers pure.

## Testing

- `bunx vitest run server/lib/event-stream` (from `packages/web`)
- `bun test packages/web/server/lib/event-stream/protocol.test.js`
- `bun test packages/web/server/lib/event-stream/translate-v2.test.js`
- `bun test packages/web/server/lib/event-stream/runtime.test.js`
