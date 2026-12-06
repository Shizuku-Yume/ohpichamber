# Provider read cache

## Ownership

This module owns short-lived shared memory caching for `GET` reads on source-control (`/api/source-control/<id>`) routes: lists, previews, comments, and single-item reads. It answers repeated `GET` requests from memory, joins identical in-flight reads, and serves `POST <prefix>/read-cache/refresh`. `server-frame/feature-routes-runtime.ts` mounts `middleware` before the provider routes and supplies `onChange` and `onItemRefresh` invalidation callbacks.

`createProviderReadCache({ sourceControlProviderIds, now, onChange, onItemRefresh })` returns `{ middleware, clear }`. Source-control prefixes are fixed at startup.

## Invariants

- `middleware` runs before provider routes; uncached or unmatched requests pass through to the route handler, whose response may populate the cache.
- Cache keys have the form `provider|prefix|path?sorted-query`.
- Only status `200` JSON responses where `body?.connected !== false` are cached or shared with in-flight joiners. Responses larger than 2 MiB (`MAX_CACHED_BYTES`) are served without caching. Capacity is capped at 300 entries (`MAX_ENTRIES`, oldest evicted first).
- TTLs: 30 seconds for list/status reads (`/references`, `/references/status`, `/issues/list`, `/pulls/list`); 15 seconds for detail/single-item reads (`/references/detail`, `/issues/get`, `/issues/comments`, `/pulls/context`).
- `POST <prefix>/references/across` is treated as a read and neither clears entries nor triggers `onChange`. Any other non-`GET` request finishing with status `< 400` clears every cached entry for that provider and calls `onChange(provider)`.
- `POST <prefix>/read-cache/refresh` supports three scopes:
  - `?scope=item&owner=&repo=&number=` clears matching entries and calls `onItemRefresh`.
  - `?scope=lists` clears list/status entries for that provider.
  - No scope clears all entries for that provider and calls `onChange`.
- Scoped refresh (`answerIsAbout`) intentionally over-forgets when matching heuristics are uncertain (such as status reads, link/number searches, or in-flight reads with no response body yet).
- `clear` marks matching in-flight reads `stale` so they still answer their own callers without writing into the cache.
- Identical in-flight `GET` reads share the first request's settled JSON result when shareable (`200` and connected); otherwise joiners fall back to calling `next()` independently. Non-JSON responses (streams, closed connections) settle the flight with `null` on `close`.

## Decisions

### Why in-flight reads are joined via nullable settled results

Joining in-flight reads avoids duplicate upstream provider calls while still handling uncacheable responses (errors, streams, `connected: false`, or bodies > 2 MiB) without buffering raw response streams. A `null` settlement lets each joiner run `next()` normally, keeping `undefined` reserved for still-running flights.

### Why response bodies retain their JSON shape

Provider routes own their schemas. The cache inspects only `connected`, `item`, `issue`, and `identifier` via object guards and otherwise preserves JSON values verbatim.

### Why the HTTP contract is structural

The web workspace has no Express type declarations, so `ProviderReadRequest` and `ProviderReadResponse` declare only the properties the middleware uses.

## Error contract

The validation refusal on `POST <prefix>/read-cache/refresh` — a missing `number` for a scoped item refresh — answers `400` in the shared `application/problem+json` Host problem shape (`../shared/http-problem.ts`) with code `INVALID_REQUEST` and the validation sentence verbatim in `detail`. Because the narrow structural `ProviderReadResponse` hides most of the Express surface, the `problem` call sites carry a `SAFETY:` assertion noting the middleware is only ever mounted through Express.
