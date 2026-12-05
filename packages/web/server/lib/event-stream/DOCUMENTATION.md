# Event Stream Module Documentation

## Purpose
Owns the Host's session event WebSocket and replay hub. Canonical Agent Service events flow through the shared contract.

## Structure

- `index.ts`: public entrypoint (`createGlobalUiEventBroadcaster`, `createMessageStreamWsRuntime`, `createGlobalMessageStreamHub`).
- `global-hub.ts`: shared Host event hub reading canonical Agent Service events, managing bounded cursor replay, per-session recovery, and reference-counted session leases (`retainSession` / `releaseSession`).
- `global-ws-bridge.ts`: browser-facing global WS bridge (`/api/global/event/ws`).
- `session-ws-bridge.ts`: browser-facing per-session WS bridge (`/api/event/ws`).
- `runtime.ts`: WebSocket upgrade auth/origin validation and path dispatch (`createMessageStreamWsRuntime`), plus `createGlobalUiEventBroadcaster` for SSE + WS UI event fan-out.
- `protocol.ts`: path constants, `MESSAGE_STREAM_WS_HEARTBEAT_INTERVAL_MS` (`15 s`), `parseSseEventEnvelope`, frame serialization, and `16 MB` max buffered / `12 MB` backpressure warning delivery checks.
- `validated-event.ts`: `parseCanonicalEvent` / `safeParseCanonicalEvent`, memoized by object identity so the hub validates once at the upstream SSE boundary and downstream Host subscribers reuse that proof.
- `translate-v2.ts` & `delta-coalescer.ts`: legacy wire translation (`translated()` compatibility view on `global-hub.ts`) and historical delta coalescer retained with their unit tests; canonical Agent Service events bypass both.
- `session-observation.ts`: `createSessionObservation`, the Host composition owner of session-observation lifecycle side effects. Accepted runs retain the session stream under the `run` lease (falling back to a plain subscription when the hub predates leases); `session-created` UI events pin then immediately release a `session-created` lease and forward directory/parent context to extension session events; archive deletion removes the Host scope family before unsubscribing the archive stream; retire/archive/delete callbacks fan out to project-action shutdown and extension notifications. Observation failures warn with their problem code (`SERVICE_UNAVAILABLE` when absent) and never reject prompt acceptance.

## Runtime invariants

- Fanout frames embed upstream SSE `data` bytes verbatim instead of re-serializing parsed events.
- Global streams use Host-issued cursors with bounded replay, snapshot repair, and reconnect handling; never turn replay into an unbounded log.
- Per-session streams use ref-counted named leases (`retainSession(sessionId, leaseKey)` / `releaseSession(sessionId, leaseKey)`). Dropping to `leases.size === 0` immediately aborts the stream and cancels the reader.
- Keep `runtime.ts` focused on upgrade auth/dispatch and protocol helpers pure.

## Testing

- `bunx vitest run server/lib/event-stream` (from `packages/web`)
- `bun test packages/web/server/lib/event-stream/protocol.test.js`
- `bun test packages/web/server/lib/event-stream/translate-v2.test.js`
- `bun test packages/web/server/lib/event-stream/runtime.test.js`
