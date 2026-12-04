# Server diagnostics

Server side of the diagnostic timeline exported from Ctrl/Cmd+Shift+L (client format in `packages/ui/src/lib/diagnostics/DOCUMENTATION.md`). Free-form text never enters the timeline: writers map observations onto a fixed vocabulary and readers admit only that vocabulary, counting unmatched lines under `Sources`.

## Invariants

- Callers import `.js` specifiers backed by `.ts` modules; shared contracts live in `contracts.ts`. External JSON is validated at read boundaries and failed reads stay unknown.
- Known log patterns match as whole messages so neighboring text cannot leak private data. Timestamps without timezones (including bracketed Electron logs) parse as local wall time rather than UTC.

## Modules

- `vocabulary.js`: `DIAGNOSTIC_API_ROUTES`, `diagnosticApiRoute()` (maps request paths to route templates such as `/api/session/:sessionID/message`, collapsing unknown `/api/*` paths to `/api/other` and others to `/other`), and `diagnosticErrorMessage()` (admits only fixed transport error forms with addresses/hosts redacted). Keep in sync with `packages/ui/src/lib/diagnostics/export.ts`.
- `server-journal.js`: process-local ring (`4,000` events or `24` hours max, cleared on restart). Records fixed lifecycle actions (`attempt` / `failureClass`) and completed `4xx`/`5xx` HTTP responses (registered via `registerHttpResponseDiagnostics()` in `../server-frame/core-routes.js`), grouping identical HTTP bursts up to `10` minutes (`4,000` repeats max). Never stores stderr, paths, URLs, or error text.
- `local-files.js`: reads fixed application log locations—desktop `main(.N)?.log`, `ohpichamber-<webPort>.log`, macOS `~/Library/Logs/OhPiChamber/startup(.err)?.log`, and `<dataDir>/update-install.log` (last `512 KB`, `4,000` lines, max `6` files per source, `O_NOFOLLOW`, `8,000` total events). Never accepts caller paths or reads agent log directories. `classifyLogLine()` admits fixed lifecycle, updater, relay-key, IPC, stream/PushWatcher, HTTP request, and legacy `[proxy] OpenCode proxy error:` / `[OpenCode]` lines, grouping `http request failed` and `upstream event stream failed` bursts in 10-minute windows. `collectSshBufferDiagnostics()` classifies Electron's in-memory SSH buffer via `classifySshLogLine()` inside main so host names, stderr, and commands stay out of the renderer.
- `startup-performance.js`: opt-in (`OHPICHAMBER_STARTUP_PERF=1|true`) startup phase logger emitting fixed phase labels (`web.*` and retained legacy `opencode.*`/`proxy.*` labels), numeric durations/attempts, and allowlisted outcomes/route classes.

## Access

`GET /api/diagnostics/local-files` (`../server-frame/core-routes.js`) serves direct loopback requests without proxy forwarding headers (`Forwarded`, `X-Real-IP`, `X-Forwarded-*`) after UI auth, refusing tunnel and relay connections. Desktop reads use the local-page-gated `desktop_collect_local_diagnostics` IPC, which is not part of the remote-safe set: that set is the commands whose spec carries `remoteSafe: true` in `packages/electron/ipc-commands-*.mjs`.
