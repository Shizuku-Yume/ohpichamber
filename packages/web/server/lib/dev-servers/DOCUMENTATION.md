# Dev Server Discovery

## Ownership

Answers `GET /api/dev-servers`: listening loopback/wildcard ports, optional process working directories, and web-page metadata (`{ title, icon }`) via `page-probe.ts`. The browser panel (`packages/ui/src/components/browser/BrowserEmptyState.tsx`, `packages/ui/src/lib/browser/devServers.ts`) orders and filters the list; `../dev-tunnel` shares the scanner (`scanner.discover`) as its allowlist.

## Invariants

- Only wildcard and loopback binds are returned; short built-in port exclusions avoid hiding real dev servers. OhPiChamber's own listeners (`getOwnPorts`) are excluded.
- Failed scans are never cached and return `503` (never an empty list).
- Linux merges `lsof` and `/proc/net/tcp*` listeners by port (`lsof` PID/command wins so own-process exclusions and directories still apply, while `/proc/net/tcp*` catches root/Docker-published ports that unprivileged `lsof` omits); Windows uses `netstat`.
- `directory` is optional (present only when batched `lsof -d cwd` succeeds; absent on Windows or `/proc/net/tcp*`-only listeners). Failed `lsof -d cwd` calls do not fail the scan. The panel compares resolved `lsof` paths against stored project/worktree paths.
- Probing (`page-probe.ts`) never alters `scanner.discover` or the dev-tunnel allowlist. Probes run on the host where listeners live, requesting only `http://localhost:<port>/` and following redirects/fetching favicons only on that origin.

## Decisions

- **Server reports folders; panel filters:** Returning all discovered ports keeps Docker/external servers and tunnel allowlists intact while letting the UI hide non-project ports behind "show hidden ports".
- **Cached background page probing:** The panel polls every 2s. Per-listener (`port` + `pid`) probes run max 6 concurrently, cache answers for 20s, return expired values while refreshing in the background, wait up to 800 ms for initial answers per request, and allow up to 10s per port for slow first compiles.
- **Page definition:** A page is HTML from `/` with `2xx` or `5xx` (covering dev-server compile errors while excluding `4xx` API responses like `Cannot GET /`); cross-origin redirects count as a page without title.
- **Favicons (raster-only, bounded ICO):** Only raster image types are accepted; SVG is rejected (including `data:` URLs) so untrusted local servers cannot spoof UI icons/padlocks next to `localhost`. Multi-size ICOs up to 1 MB are trimmed to the frame closest to 32 px (PNG or single-frame ICO, max 32 KB, falling back to `/favicon.ico`).
- **Error contract:** Error responses are `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }`. An unavailable scan answers `503 SERVICE_UNAVAILABLE` with `detail: 'Port discovery is unavailable'` and the machine-readable scan failure (`netstat-unavailable` / `no-listener-source`) in `details.reason` rather than a top-level field. A thrown failure answers `500 OPERATION_FAILED` with `title: 'Host operation failed'`; the `detail` preserves any truthy `message` from non-null thrown values (stringified when it is not a string) and falls back to `'Port discovery failed'` otherwise.
