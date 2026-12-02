# Terminal Subsystem

## Ownership

`runtime.ts` owns terminal identity, PTY processes, launch mode, session purpose, ordered output, bounded scrollback, WebSocket attachments, and lifecycle routes. `shutdown.ts` owns bounded runtime-wide process cleanup. `shells.ts` discovers executable shell families, resolves the persisted shell ID, and builds per-shell argv for interactive versus command launches. Clients own tab arrangement. Interactive terminals use stable IDs; project actions keep a stable UI tab and allocate a fresh terminal ID per command execution. Electron uses this same runtime in-process.

## Protocol

`/api/terminal/ws` is the only terminal data transport. It uses v3 binary JSON control frames opened through `openRuntimeWebSocket`, preserving direct, Electron proxy, URL-token authentication, and private-relay routing.

- `attach` registers a connection for one terminal (one socket may attach to many terminals) after flushing pending output, returning an authoritative `snapshot` with bounded history, current sequence `q`, and PTY `cols`/`rows`. When retained history spans multiple sizes, `sizes` gives PTY dimensions at each UTF-16 offset starting at zero; clients replay transitions before fitting the viewport so wrapping and cursor movement match. Attach buffers concurrent events and replays events with `q > initial.q` before entering live delivery.
- A socket that closes or errors before its initial `open` invalidates its URL-scoped auth token before retrying so retries mint a fresh token. Hidden or offline clients wait 60 s and wake on visibility/online recovery.
- `output`, `resize`, `exit`, and `restarted` carry monotonically increasing per-terminal sequences (`q`). `output` carries raw live bytes (`d`) plus replay-safe bytes (`r`, omitted when equal to `d`) with terminal query exchanges stripped. An accepted resize flushes pending output before publishing the new size; the resize route returns `orderedResize: true`.
- `write` requires the terminal ID (`s`); sockets have no single-terminal binding state. `detach` removes only that attachment.
- Creation carries active UI appearance. The PTY sets `COLORFGBG` and answers OSC 10, OSC 11, Mode 2031, and primary-device-attribute queries immediately (including before any WebSocket attachment exists, preventing Fish startup stalls). Subscribed TUIs receive a Mode 2031 report when appearance changes.
- HTTP is the authenticated command plane for create, resize, appearance updates, restart, close, and force-kill. There is no SSE output or HTTP input path.
- `GET /api/terminal/sessions` (backed by `listTerminals({ directory })`) lists live sessions, optionally filtered by resolved `cwd`, returning launch mode and normalized purpose without command text. `POST /api/terminal/touch` refreshes `lastActivity` for listed IDs so visible background tabs are not idle-reaped.
- In-process callers (`../openchamber-control/project-actions.ts`) use `listTerminals`, `readTerminal(sessionId, { maxBytes })`, `createSession(fields, agentSessionId)`, and `closeTerminal(sessionId)`. `readTerminal` converts the sanitized replay text to plain text (`plain-text.ts`, applying CR, backspace, and erase-in-line while dropping escape/control sequences) before applying the byte cap (default 32 KiB, max 256 KiB; surrogate pairs occupy one cell; `retainedBytes` reports replay bytes controls included). When truncation starts mid-line, it advances to the next full line unless only one unterminated line exists. `truncated` is true when original UTF-16 state was trimmed or the byte cap drops text. Reads never mutate `lastActivity`, emit frames, or wake/start PTYs; exited sessions in the map remain readable. `createSession` backs `POST /api/terminal/create` and returns the settled ID (reusing an already-running action ID for the same `(cwd, actionId)`).

## PTY Lifecycle

- Capacity is `MAX_SESSIONS = 20` active+pending sessions (HTTP `429` at capacity). Dimensions are bounded to 1–1000 columns and 1–500 rows; input and commands are capped at 64 KiB (`65_536` chars). Session IDs are client-supplied (up to 128 chars) or `randomUUID()`.
- Create defaults to interactive mode; command mode requires a non-empty trimmed command and exits when the command exits. Purpose defaults to `{ type: 'terminal' }`; project actions use `{ type: 'project-action', actionId, executionId }`. `agentSessionId` is accepted only from in-process `createSession` and stripped from HTTP creates.
- Concurrent creates for one ID are single-flight only when `cwd`, shell preference, login mode, launch mode, purpose, and (for command mode) command text match—except an already-running or pending `project-action` for the same resolved `(cwd, actionId)` returns that execution even under a different requested session ID.
- Create passes `cwd` to `path.resolve` (non-strings throw `ERR_INVALID_ARG_TYPE`) then validates with `fs.promises.stat`. Missing paths (`ENOENT`/`ENOTDIR`) return HTTP 400 with `code: "TERMINAL_CWD_MISSING"` (mirrored by `TERMINAL_CWD_MISSING_CODE` in `packages/ui/src/lib/terminalApi.ts`) so the client prompts or recovers without silently falling back to a parent directory.
- Spawned PTYs strip `NODE_CHANNEL_FD` (inherited daemon IPC descriptors cause Node CLIs to print `Failed to parse IPC channel number` on exit), `ELECTRON_RUN_AS_NODE`, `BASH_ENV`, `ENV`, `BASH_XTRACEFD`, and AppImage `ARGV0`/launcher env vars. On POSIX, `resolvePosixPtyLaunch` wraps spawn with `env -u ARGV0 -u NODE_CHANNEL_FD` because `bun-pty` merges the native OS environ.
- `GET /api/terminal/shells` lists available shell IDs using the augmented `PATH` and whether each supports login mode (`/etc/shells` read errors fall back to `PATH` and platform defaults). `auto` uses fallback order; an explicit unavailable shell fails creation. Login mode uses built-in flags for known shells. Command mode uses `-i -c` (POSIX/Fish), `-c` (Nushell), `-Command` (PowerShell), or `/d /s /c` (cmd).
- PTY data and exit callbacks enter one FIFO queue (`drainEvents`) wired in the same synchronous turn as PTY creation.
- Scrollback uses 8 KiB segments capped at 512 KiB with UTF-8-safe trimming. Oversized callbacks retain only copied suffix segments. Snapshot text is assembled on attach, not per callback. Before the first trim, `original` preserves UTF-16 text including split surrogate pairs. Up to 256 resize segments are retained (consecutive resizes without output share a segment; replay text older than the oldest known size is omitted). Device-status, device-attribute, cursor-position reply, and color-query sequences are stripped from replay (`history.ts`) while live output remains byte-for-byte unchanged.
- `history.ts` scans new chunks incrementally without rescanning carried control text, retaining up to 8,192 UTF-16 code units across incomplete sequences (including trailing `ESC`). Sequences exceeding 8,192 units are discarded through their terminator (`BEL`, C1 `ST`, `ESC \`, or CSI/ESC final byte). Process exit, create, and restart clear pending parser and theme-query state.
- Exited sessions remain attachable until closed, idle-reaped, or superseded by a new run of the same `(cwd, actionId)` project action after the replacement PTY spawns (failed replacement keeps the old record; superseded records do not count against `MAX_SESSIONS`).
- Restarts are serialized per terminal, spawn and wire the replacement before terminating the old PTY while keeping the session ID, and recheck session ownership and shutdown state before and after spawn. Command-mode sessions reject restart with HTTP 400.
- Deletes arriving during pending create set a cancellation tombstone so the spawned PTY is killed immediately on arrival and never inserted into `sessions`. Cancellation closes only the terminal ID the cancelling client allocated — a deduplicated create response may describe another client's adopted execution, which is never closed by it.
- Close sends SIGTERM with bounded SIGKILL escalation (`terminalTerminationGraceMs`, default 1 s); force-kill and idle cleanup (30 min inactivity, skipping attached sessions and running `agentSessionId` action runs) send SIGKILL immediately to process groups where supported and emit scoped fatal WebSocket errors (`CLOSED`, `KILLED`, `IDLE_TIMEOUT`).
- Shutdown (`shutdown.ts`) is single-flight: rejects new creates, cancels pending creates, waits for pending creates/restarts, and terminates live sessions (a PTY arriving mid-shutdown gets the same cancellation cleanup). On POSIX, shutdown disconnects input and gives workloads a shared 20 s SIGTERM grace using `/proc` (Linux, no `ps` required) or `/bin/ps` snapshots with PID start-time checks against PID reuse. Shells stay open until workloads exit, then receive SIGHUP (an exec'ed server occupying the shell PID receives SIGTERM and full grace); remaining processes receive SIGKILL at the deadline. Process-table errors log a warning and force known PTYs closed. Windows uses ConPTY teardown.

## Decisions

- **PowerShell alias probe (`shells.ts`):** Windows Store execution aliases reject `stat` with `EACCES` while remaining launchable. Shell discovery probes `pwsh` candidates under `WindowsApps` with `-NoProfile -Command exit 0` (3 s timeout) in PATH order; `auto` stops at the first usable shell.
- **Change events over polling:** Runtime emits `openchamber:terminal-sessions-changed` (no terminal data or command text) on create, exit, restart, removal, and shutdown. Clients coalesce invalidations into authoritative list reads and refresh on reconnect/visibility recovery.
- **Idle cleanup and agent actions:** `agentSessionId` runs are exempt from the 30 min idle sweep so background dev servers stay alive until `actions.stop`, agent session archive/deletion, or server shutdown.
- **Per-frame snapshot gzip (`terminal-ws-protocol.ts`):** Snapshots >= 4 KiB compress inside the frame (`z === 1`, tag `0x02`) rather than via `permessage-deflate`, because the relay forwards encrypted messages over loopback where socket-level compression cannot apply.
- **Failed WebSocket upgrades:** `socket-upgrade.ts` logs and destroys the socket when `handleUpgrade` throws, since `101` may already have been written on the socket.
- **Bun runtime gating (`bun-pty-support.ts`):** `bun-pty` 0.6.0 fails when spawning on Bun < 1.4.0 or `1.4.0-*` prereleases, and `node-pty` under Bun drops output. `loadTerminalPtyProvider` uses `node-pty` unless `bunVersionRunsBunPty(Bun.version)` passes, and `ohpichamber serve` (`packages/web/bin/cli-runtime.ts`) starts on Node when installed Bun fails that check. `bun-patches/bun-pty@0.6.0.patch` buffers up to 512 KiB of UTF-8-safe output until the first data listener attaches.
- **Bounded replay parser (`history.ts`):** Carrying up to 8,192 code units and discarding overflowing sequences through their terminator avoids O(n²) rescanning and prevents truncated control payloads from leaking as printable replay text.
- **Single sanitized history:** `readTerminal` reads the same 512 KiB sanitized history used for attach snapshots instead of duplicating raw output buffers.

## Security And Relay

`socket-upgrade.ts` admits terminal sockets. Hosted tunnel UI sockets require a live tunnel session whose request `Origin` matches the active tunnel origin (even when other origins are allowed for other UI clients); expiry, revocation, or replacement terminates those sockets without stopping PTYs.

`/api/terminal/ws` must remain in both `isUrlAuthWebSocketPath` (`../ui-auth/ui-auth.ts`) and `ALLOWED_WS_PATHS` (`../relay/tunnel-host.ts`). Clients connect via `openRuntimeWebSocket` (`sameOriginCookieWebSocket()` for hosted tunnel sessions, `websocket()` otherwise).

## Verification

```sh
bun run --cwd packages/web test server/lib/terminal
bun test packages/web/server/lib/ui-auth/ui-auth.test.js
bun test packages/web/server/lib/relay/cross-compat.test.js
```
