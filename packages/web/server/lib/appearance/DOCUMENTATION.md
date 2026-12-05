# Appearance

## Ownership

This module owns server-side appearance state: custom themes, theme folder watching, the theme catalog, project icons, provider logos, and the PWA manifest. Theme changes broadcast on the control stream (`../notifications`).

## Invariants

- Project-icon discovery (`POST /api/projects/:projectId/icon/discover`) updates settings inside `persistResolvedSettings` so concurrent project removals or manual icon selections are preserved.
- Uploaded SVGs (`project-icon-routes.ts` and `provider-logo-routes.ts`) are served with `INERT_IMAGE_CSP` and `X-Content-Type-Options: nosniff` so they remain inert when opened as documents on the app origin.

- Theme import publishes by writing a random temp file in the themes directory and hard-linking it into place (`fs.link`), so readers never see a partial file; a collision with different content is a `409` conflict and identical content reuses the existing file.

## Error contract

Every error response from this module's project-icon, provider-logo, and
theme-catalog routes is `application/problem+json` in the shared Host problem
shape (`../shared/http-problem.ts`, built on the agent-contract
`HostProblemDetails`): `{ type, title, status, detail, code, retryable,
details? }`. The human sentence the user sees travels in `detail`; machine
context travels in `details`. Code mapping: bad input (missing or malformed
`projectId`/`providerId`, data-url parse failures, empty or oversized or
wrong-format uploads) is `400 INVALID_REQUEST`; a missing project, icon, or
logo is `404 NOT_FOUND`; a discovered favicon format the route cannot serve is
`415 UNSUPPORTED_MEDIA_TYPE`; an operation that ran and failed (reading,
uploading, removing, or discovering an icon or logo; reaching or unpacking the
theme catalog) is `500`/`502 OPERATION_FAILED` with title `Host operation
failed`. An invalid theme-catalog request body is `400 INVALID_REQUEST` with a
fixed sentence in `detail`. File-serving success paths (`GET` icon/logo) are
unchanged and answer image bytes, never problem JSON.

## Modules

- `theme-runtime.ts`: custom theme JSON validation and loading. Reads check required color roles for non-empty strings while preserving original colors and extra fields (stricter literal-color validation runs on import, not disk load, so hand-authored themes still load). A file that stops loading (half-written save, syntax error, oversized or unreadable) keeps serving the last version loaded by this process; a file that never loaded is skipped, and a deleted file drops its theme immediately.
- `theme-watch.ts`: watches the custom themes folder via `../fs/folder-change-watch.js` (`fs.watch` coalesced at 1s + 1s settle check, with a 30s safety poll to reopen lost/deleted-folder watchers and 1s fallback while missing/errored) and emits `ohpichamber:themes-changed` (empty payload) so clients re-fetch `GET /api/config/themes`. Route imports and deletes emit the same event. An initial snapshot is taken at creation; re-registering feature routes replaces the watcher and graceful shutdown stops it.
- Theme import and deletion (`POST /api/config/themes`, `DELETE /api/config/themes/:id`): imports validate literal colors and required roles, assign a content-derived filename, and publish via same-directory hard link (reusing identical files, returning `409` on manually edited collisions, ignoring/cleaning temp files). Non-missing-directory read errors propagate rather than returning empty. POST body parsing uses the shared route middleware. Deletion matches a regular `.json` file by metadata ID inside the custom themes directory (never using ID as filename; symlinks and bundled themes are excluded; duplicate matching IDs fail explicitly; missing themes succeed idempotently).
- `theme-catalog.ts`: serves `POST /api/config/themes/catalog/*`. Fetches only Open VSX and its Eclipse CDN over HTTPS, validating redirects, checksums, and packaged identity. Empty queries return top-downloaded color themes excluding the `vscode` namespace, icon themes, and entries not mentioning themes/colors.
- `theme-archive.ts`: reads selected JSON entries in memory with bounded decompression; JSON includes and token references stay inside the package, failing variants report individually without dropping valid siblings, and no extension code runs.
- `project-icon-routes.ts`: `GET/PUT/DELETE /api/projects/:projectId/icon` and `POST /api/projects/:projectId/icon/discover`.
- `provider-logo-routes.ts`: `GET/PUT/DELETE /api/provider/:providerId/logo`. `PUT` accepts `{ dataUrl }` (PNG, JPEG, WebP, or SVG, max 1 MB decoded; else `400`), writes `<data-dir>/provider-logos/provider-<sha1(id)>-<updatedAt>.<ext>`, updates `customProviderLogos` (`{ mime, updatedAt }`) via `persistResolvedSettings` (preserving sibling entries), and then deletes older files for that provider. If the settings write fails or drops the key (unreadable `preferences.json`), the new file is removed, `500` is returned, and the previous file stays intact. `DELETE` removes the setting first, then the files, returning `200` if absent. Per-provider operations serialize so concurrent saves cannot delete an active file. `GET` validates MIME and safe-integer `updatedAt`, serves immutable cached bytes (versioned via `v=<updatedAt>`), and applies `theme=light|dark` CSS color for `currentColor` SVGs. Routes sit under `/api/provider` with no host-only gating; bytes stay local. Logos are kept by provider ID until explicitly removed because OhPiChamber does not watch provider configuration diffs.
- `pwa-manifest-routes.ts`: `GET /manifest.webmanifest`, served without API auth (`crossorigin="use-credentials"`). Dynamic app name/orientation and recent-session shortcuts (from the last active UI directory, never a request-supplied directory) are included only when the caller is authorized.
