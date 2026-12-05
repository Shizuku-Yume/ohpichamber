# Host release notes and model metadata

## Ownership

`ohpichamber-routes.ts` registers bundled release notes, OpenRouter model-info lookup, and `models.dev` metadata cache routes. Agent execution and credentials are not owned here.

## Routes

- `GET /api/ohpichamber/release-notes?version=&since=` reads the bundled changelog through `../changelog/update-notes.ts`. Versions must match `VERSION_PATTERN`; invalid input is 400, an unavailable bundle is 503, and an unknown version returns `{ releases: [] }`. No remote changelog fetch substitutes for the bundle.
- `POST /api/ohpichamber/openrouter/model-info` is registered via `../host/openrouter-model-info.ts`.
- `GET /api/ohpichamber/models-metadata` reads the Host metadata cache and sets cache headers according to freshness (`max-age=60` fresh, `max-age=300` stale) and an `ETag`; matching `If-None-Match` returns 304. Timeouts return 504; other failures return 502.

## Error contract

Error responses use the shared `application/problem+json` Host problem shape (`../shared/http-problem.ts`): invalid release-note versions answer `400 INVALID_REQUEST` with the validation sentence verbatim in `detail`; an unavailable bundle answers `503 SERVICE_UNAVAILABLE`; model metadata failures answer `504`/`502 OPERATION_FAILED` (`Host operation failed` title) with the fixed sentence `Failed to retrieve model metadata` — the caught error is logged, never serialized into the body.

## Boundary

`registerOhPiChamberRoutes(app, dependencies)` accepts the Express app and `{ modelsDevApiUrl, modelsMetadataCacheTtl }`. Update checks, installs, and agent binary management live with the retained surface owners, not here. Public `models.dev` metadata and OpenRouter auto-fill remain Host-owned services.
