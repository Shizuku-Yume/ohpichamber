# Markdown Image Grants

## Purpose

Authorizes and serves local images referenced by settled assistant messages so Web, Electron, and mobile clients can display workspace and approved temporary images without exposing arbitrary host paths.

## Contract

- `POST /api/ohpichamber/sessions/:sessionId/markdown-image-grants` (`32kb` JSON body: `{ messageId, sources }`, 1–12 trimmed sources) validates session scope via `resolveSessionScope`, fetches the assistant message via Canonical `sessionService.open` and `history`, and checks that it belongs to a settled turn (`completed`, `failed`, or `cancelled`).
- Extracted references include Markdown inline and reference-style image destinations outside fenced and inline code (supporting balanced parentheses and unescaped destinations) plus `tool_result` image paths (`output.details.imagePaths`, `output.images[].path`).
- Each requested source must match a reference in that message. Relative and in-workspace paths resolve against `scope.cwd` and must remain inside `realpath(scope.cwd)`. Outside-workspace paths are allowed only directly inside `realpath(approvedTempRoot)` (`os.tmpdir()`) when the basename matches `/^omp-(?:image|sshots|screenshot-diff|computer)-[A-Za-z0-9_-]+\.(?:png|jpe?g|gif|webp)$/i`.
- Prepare opens each candidate with `O_RDONLY | O_NOFOLLOW`, verifies regular file status and size `<= 10 MiB` (`MAX_IMAGE_BYTES`), and checks PNG, JPEG, GIF, or WebP header signatures without buffering the file. Missing files return `status: 'missing'`; rejected or unreadable sources return `status: 'error'`.
- Ready sources receive an in-memory grant UUID (10-minute TTL, FIFO-pruned at 256 entries) and `assetPath: /api/ohpichamber/sessions/:sessionId/markdown-image-grants/:grantId/raw`.
- `GET /api/ohpichamber/sessions/:sessionId/markdown-image-grants/:grantId/raw` re-verifies session scope (`workspaceId`, `rootSessionId`, `cwd`) and re-inspects the file before streaming the image with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
- `inspectLocalImage` (`inspect-image.ts`) is the shared inspection helper used by `../ohpichamber-control/render-page.ts` (`fitRenderPageImages`, 25 MiB cumulative page budget in page order). It enforces workspace containment on in-workspace paths, allows arbitrary existing files outside the workspace when invoked by server-side `render.page`, and validates PNG/JPEG/GIF/WebP (`<= 10 MiB`) and MP4/M4V/MOV/WebM (`ftyp` or EBML magic, `<= 1 GiB`).

## Error shape

Failures answer the shared Host problem shape (`application/problem+json` via `problem()` in `../shared/http-problem.ts`): `INVALID_REQUEST` (400), `FORBIDDEN` (403), `NOT_FOUND` (404), and `SERVICE_UNAVAILABLE` (503), with the human sentence in `detail`.

## Decisions

- `parseFileSource` leaves literal paths intact when `decodeURIComponent` fails, because filenames can contain stray `%` characters.
- `fitRenderPageImages` (`../ohpichamber-control/render-page.ts`) takes images in page order up to the first file that would exceed the 25 MiB page budget so the agent can split pages deterministically from the cutoff point.
