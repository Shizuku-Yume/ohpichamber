# Message Queue

## Purpose

Owns durable queued prompts per session in the web server so closed tabs, locked clients, or dropped connections do not lose queued work, and dispatches each item when the session becomes idle. The server is authoritative; the shared UI renders a projection.

## Files

- `sqlite-store.ts` — durable queue state in `host-metadata.sqlite`, serialized write transactions, unsigned-64 revision CAS, delivery leases, 24-hour append idempotency receipts, and `convertLegacy` (`message-queue.json`).
- `canonical-runtime.ts` — delivery dispatch loop: checks runtime session state, claims the head item, resolves Host attachments, submits the captured prompt to the Agent Service, reconciles acknowledgements, and publishes mutations.
- `prompt-admission.ts` — root-session prompt admission invariants.
- `runtime.ts` — store/runtime exports and route registration for product and canonical routes.

Wiring: created in `server/runtime.ts`; product routes registered in `server-frame/feature-routes-runtime.ts` (JSON bodies enabled in `server-frame/core-routes.ts`); canonical routes mounted on the authenticated canonical gateway in `host/canonical-routes.ts` via `registerCanonicalQueueRoutes`.

## Canonical delivery owner

`sqlite-store.ts` persists captured `PromptRequest` records in `host-metadata.sqlite`. Revisions are unsigned-64 decimal strings. Append commands retain idempotent responses for 24 hours; reorder, delete, and take compare `expectedRevision`. Only the head item can be claimed, and an active lease blocks conflicting mutations or parallel delivery. Public projections omit context payloads and retain Host attachment references without SDK objects or provider credentials.

`canonical-runtime.ts` submits the captured request and Host-resolved files to the Agent Service with the claim's `runId`. Acceptance removes the item; the next item waits for authoritative session idleness. Expired unsent claims recover to retry; submitted claims reconcile against live state or native history before acknowledgement. A lost generation without acceptance proof fails explicitly rather than resending an action with unknown side effects. Shutdown aborts HTTP requests, drains admitted operations, and closes the SQLite connection.

`convertLegacy` imports `message-queue.json` by owner using Host callbacks for workspace scope, attachments, and scheduled-task selection. Completed owner receipts prevent replay after a queue empties. Failed owners report failure rather than empty queues, and source bytes remain unmodified.

## Stored record and preserved draft

Each item stores `{ content, contextPreview?, request, draft? }`:

- `content` — raw typed text for display and editing seed.
- `request` — captured `PromptRequest` after auto-routing resolution and server-side context additions (delivery truth).
- `draft` — optional `QueueOriginalDraft` attached by the UI at append time (user text, composer context entries, pre-routing model selection, attachment provenance, agent mention, goal, display preview). Stored verbatim for `take` restoration and never delivered.

Records without `draft` (including converted legacy items) report `originalAvailable: false` in `QueueItem` projections and return `draft: null` on `take` alongside surviving `content`/`text`.

## The take operation

`take` atomically transfers ownership of a queued item back to the caller in the serialized write transaction:

1. Stale `expectedRevision` returns `409 QUEUE_CONFLICT` with the current queue in problem details.
2. Missing item returns `404 SESSION_NOT_FOUND` with the current queue.
3. Leased item (in delivery) returns `409 QUEUE_CONFLICT` while delivery continues.
4. Otherwise the row is deleted and the revision increments in the same transaction; any error rolls back.

The response `{ queue, draft, text, content, createdAt }` returns the post-take queue and preserved draft (`null` for pre-draft rows). Attachment bytes remain readable by reference through `readAttachment`. Because `take` and `claimHead` serialize in SQLite, whichever commits first wins with no duplicate delivery. After a successful take, the runtime broadcasts `openchamber:message-queue.updated` and re-arms dispatch if removing a blocked head unblocks the next item.

## Delivery loop

1. Every mutation ends in `changed(scope, queue)` → `publishQueue` so connected clients share one projection.
2. `dispatch` re-reads the runtime session; busy, retrying, continuation-pending, or unavailable sessions re-arm instead of sending.
3. Only the head item can be leased. `claimHead` inserts the delivery row (`claimed → submitting → accepted`) and leases the item in one transaction. A leased item keeps its position under reorder and cannot be deleted or taken.
4. Submission carries the claim's `runId`. Acceptance deletes the item; failure retains it with backoff. Expired unsent claims retry; a lost generation without acceptance proof fails explicitly.
5. Subsequent items wait for the next busy → idle cycle.

`hasLiveWork` counts queued items alongside in-flight dispatches and armed timers using the last published/listed queue projection, preventing desktop updates from restarting over queued work waiting on idleness.

## Routes

Authenticated runtime routes (never on browser URL-token allowlists). Both families invoke the same runtime methods:

| Route | Purpose |
|---|---|
| `GET /api/message-queue` | Full snapshot `{ revision, items[], errors[] }` |
| `POST /api/message-queue/sessions/:id/items` | Append `{ commandId?, expectedRevision, content, contextPreview?, request, draft? }` → `QueueState`; arms dispatch |
| `DELETE /api/message-queue/sessions/:id/items/:itemId` | Remove `{ expectedRevision }`; `409` while leased, idempotent when absent |
| `POST /api/message-queue/sessions/:id/items/:itemId/take` | Atomic take `{ expectedRevision }` → `QueueTakeResult`; `404` when gone, `409` when leased or stale |
| `PUT /api/message-queue/sessions/:id/order` | `{ expectedRevision, queueItemIds }` complete permutation; leased items keep position |
| `PUT /api/message-queue/sessions/:id/hold` | Hold or release delivery |
| `GET /api/agent/v1/sessions/:id/queue` | Canonical read of `QueueState` |
| `POST /api/agent/v1/sessions/:id/queue` | Canonical append (optional `Idempotency-Key`) |
| `PUT /api/agent/v1/sessions/:id/queue/order` | Canonical reorder |
| `DELETE /api/agent/v1/sessions/:id/queue/:queueItemId` | Canonical remove |
| `POST /api/agent/v1/sessions/:id/queue/:queueItemId/take` | Canonical take (`QueueTakeResult`) |

Product routes use standard UI auth and directory-owner forwarding for spaces; canonical routes sit behind the authenticated canonical gateway. A `queueItemId` in the body that contradicts the route returns `400 INVALID_REQUEST`.

Limits: 20 items per session, 50 sessions, 200,000 characters of content/text per item. Product routes parse JSON bodies up to 50 MB (within the UI's 40 MiB path-note budget); canonical routes parse mutation bodies up to 1 MB.

## UI ownership

`packages/ui/src/stores/messageQueueStore.ts` owns the UI projection (edit restore via `take` → composer, send-now via `take` → submit, and partial restore for pre-draft items).

## Tests

`runtime.test.js` and `sqlite-store.test.js` cover delivery, idleness gates, retries, leases, `take` atomicity, claim/take races, revisions, and legacy conversion.
