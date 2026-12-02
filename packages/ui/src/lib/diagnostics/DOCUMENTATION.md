# Diagnostic timeline

The command palette's "Show runtime status" item, desktop Help menu (`download-logs`, `Cmd/Ctrl+Shift+L` via `show_diagnostics`), and the link under a failed turn (`SessionErrorNotice`) call `showRuntimeStatus()` in `../runtimeStatus.ts`. It probes `/health`, `canonicalClient.checkReady()`, and `/api/agent/v1/diagnostics`, combines them with recent session errors and rejected sends, and opens `RuntimeStatusDialog` (`components/ui/RuntimeStatusDialog.tsx`). The dialog copies that report or downloads the timeline produced by `buildDiagnosticLog()` (`downloadDiagnosticLog()`, saved as `ohpichamber-diagnostics-<timestamp>.txt`).

The exported timeline is meant for bug reports, so no private data may enter it: no session or message IDs, titles, paths, URLs, prompts, raw log lines, console arguments, stacks or response bodies. The full status report with paths stays in the console as `__opencodeDebug.statusReport()`.

The server half, including the fixed vocabulary for routes and error messages, is in `packages/web/server/lib/diagnostics/DOCUMENTATION.md`.

## What the file contains

1. Header: `OhPiChamber` version and runtime (`desktop` or `web`), `navigator.userAgent`, and runtime/agent status. Canonical `/health` payloads report `Agent service: <phase>`; legacy engine-shaped `/health` payloads fall back to the `OpenCode` version from `/api/info`, `opencodeBinarySource`, `opencodeLaunchWrapperType`, and `classifyStartError(lastOpenCodeError)` in `capture.ts` (mapping errors to fixed labels such as `exited before serving (code 1)` or `binary not found` while keeping paths and stderr out of the export).
2. Current health summary from `/health`, or an explicit `unavailable` line when the request fails or the payload is invalid.
3. `Sources`: what was read, missing, filtered or truncated, and what is never read. Missing or filtered sources are listed explicitly rather than appearing as empty successes.
4. Events from every source, sorted by time.

## Where events come from

- `capture.ts`: `startDiagnosticCapture()` runs once from `App` and keeps an in-memory buffer of at most 1,500 events or 24 hours (`timeline.ts`). It records connection, event-stream, session-selection and directory-selection changes, renderer exceptions and unhandled rejections, CSP violations, and console calls with a known `[tag]` or `warn`/`error` level. Console capture runs only in production builds so Vite dev builds keep original DevTools call sites; console arguments are discarded. Errors keep only allowlisted error types and exact safe messages or fixed templates (such as `Cannot read properties of undefined (reading [property])`); uncaught exceptions also keep asset kind, line and column for same-origin `/assets/*.js`. Server health is sampled at startup, on a runtime switch, and on export (no polling).
- `export.ts`: probes `/api/info`, `/api/provider` and `/api/session/active` once (status, content class, elapsed time), adds recent turn errors and rejected sends from `@/sync/session-error-log` and `@/sync/send-failure-log`, and fetches the server's file and journal events. Turn errors keep only validated failure classifications and never message text.
- Sessions, directories and messages appear as `session-1`, `directory-2`, `message-1` via `diagnosticIdentity()`, kept in memory and capped at 5,000 entries.

Because server events cross a process boundary, `parseFileDiagnostics()` validates each record against the shared fixed vocabulary. Invalid records are dropped individually and counted under `Sources` while valid ones around them stay.

## Runtimes

- Local web and desktop: capture and export as above. Web reads server events from `GET /api/diagnostics/local-files`; desktop reads them plus SSH manager history over `desktop_collect_local_diagnostics` IPC.
- Remote runtime (another machine's server or SSH host): capture records nothing, and the export reads only the active server via `readServerHealth(..., { repeatHistory: true })` and probes. Local files, server journal, SSH manager, UI buffer, turn errors and rejected sends are skipped and listed in `Sources`. A failed health request or probe appears as `unavailable` or `probe failed`. A runtime switch during export returns an "Export interrupted" file and clears the buffer and label map.
- Hosted mobile and Capacitor render `MobileApp` without `MainLayout` or `RuntimeStatusDialog` (`DiagnosticDialogAvailableContext` in `dialog-availability.ts` is provided only by `MainLayout` and `ContextWindowLayout`).

All diagnostic buffers are process-local: reloading the UI empties the renderer buffer, and restarting the server empties the journal.
