# Desktop shell

## Ownership

Electron owns native windows, privileged IPC, desktop host credentials, browser-panel sessions, SSH and tunnel lifecycle, the in-process Host Gateway's startup and shutdown, and the staged Bun Agent Service it supervises. Shared UI and runtime selection live in `packages/ui`; the server and relay tunnel client live in `packages/web`. Build and release rules live in [scripts/DOCUMENTATION.md](scripts/DOCUMENTATION.md); commands and platform setup live in [README.md](README.md).

## Desktop IPC registry

Every `desktop_*` command is declared once as a spec in `ipc-commands-shell.mjs` or `ipc-commands-host.mjs`: a zod `schema` for the args object plus a `remoteSafe` flag deciding whether a page served by another host may invoke it. The handler implementations live in `main.mjs` (`desktopCommandHandlers`), with the context-panel commands delegated to `context-window-controller.mjs` and the browser-panel driving, upload-staging, capture, favicon, appearance, and local-diagnostics handlers in `browser-drive-commands.mjs` (upload byte staging in `browser-uploads.mjs`). `createIpcRegistry` (`ipc-registry.mjs`) combines specs and handlers into the dispatch table: construction throws when the two key sets differ, so a command can never ship with a schema but no handler or the reverse. On each invoke the registry parses the args once through the schema and hands the parsed output to the handler; malformed arguments are rejected before the handler runs, and unknown commands throw `Unknown desktop command`. The registry derives the remote-safe set from the `remoteSafe` flags, and `remote-page-policy.mjs` enforces it at the IPC entry point.

Adding a command means three edits: a spec entry in the matching `ipc-commands-*.mjs` file, a handler in `main.mjs`'s `desktopCommandHandlers` (directly or spread from an owning module), and a coverage entry in `ipc-commands.test.mjs` (the table asserts the exact argument shapes shipped callers send; commands without a sender go on its explicit `noSender` list).

## Invariants

- Settings mutations (`mutateSettingsRoot`, SSH instance writes) read `settings.json` fail-closed via `readJsonObjectForUpdate`: locked, half-written, or non-object files go through the Windows retry ladder and otherwise throw before writing. Display-only reads stay lenient.
- Native notification IPC reports handoff only on Electron's `show` event; unsupported notifications, native failure, or a 5s timeout report failure without browser fallback. Electron 45 exposes no permission query and fires `show` even when notifications are disabled, so the macOS test action acknowledges sending to macOS rather than delivery and shows `System Settings → Notifications` guidance on both outcomes without asserting permission denial. Other surfaces keep their existing delivery paths.

### Startup and storage

- `entry.mjs` and `early-startup.mjs` stay small enough to paint the splash before importing main and the server graph; Electron delays `ready` until the entry graph finishes evaluating. Both bundles share one `early-startup.mjs` instance (window handoff and startup clock).
- Splash readiness has a deadline so an unready renderer cannot block backend startup. Closing the early window records quit intent so main does not recreate it during adoption; splash load rejection is harmless once backend resolution navigates to the app.
- Startup resolves once per launch; window requests and buffered launch events wait on it, and port selection precedes server initialization so a failed bind cannot overwrite global listener state. Background serverless launches probe again when a window opens.
- The login-shell environment resolves before importing the backend or reading shell flags, sharing one probe (including failure/fallback) across concurrent callers and parsing only after the final marker to skip shell banners.
- Desktop-injected server env vars are set before server import and recorded via `assignInjectedEnv` so terminal and agent shells exclude them from startup services. The backend skips duplicate shell snapshots except on Windows (where its registry snapshot adds values beyond the desktop PATH loader).
- Settings writes use atomic replacement and serialize read-modify-write across awaits; a rejected mutator leaves the queue usable. Only newly created settings directories tighten permissions, preserving existing admin permissions and ACLs.
- Theme precedence: user intent > last resolved variant; system mode tracks the OS; desktop-scoped preferences > base preferences > legacy settings. Splash colours are re-validated on read (including legacy values) before entering trusted CSS; splash defaults and the opening frame background match the web loading page, keeping legacy flat-key fallback for nested splash colours.
- Backend `cwd` represents a workspace, never Electron `userData`.
- V8 compile-cache failures never block startup; pruning stays within the `userData` cache root when Node's active directory is a direct child, cache env never leaks to user tools, and flushing runs off the startup path.

### Windows and navigation

- Main and Mini Chat windows use the unsandboxed ESM preload (`contextIsolation: true`, `nodeIntegration: false`); browser-panel pages use a separate sandboxed CJS preload exposing nothing.
- Native macOS traffic-light positions stay aligned with shared UI titlebar geometry; plain `hidden` titlebar avoids `hiddenInset` extra inset, and `acceptFirstMouse` lets background controls work on first click.
- Revealing a live window keeps its renderer and navigation; macOS activates the app before restore/show/focus. Native visibility events remain required because background throttling keeps Chromium's Page Visibility `visible`.
- Window runtime state and credentials belong to each window without inheriting unrelated startup state. Relay-capable Mini Chat restores its parent's transport, including direct probing and relay fallback.
- Document-reported runtime identity overrides the creation-time host tag (which applies only before the first report); unresolvable keys claim no host, and committed navigation away from the app clears reported identity.
- Session links and notification clicks target one owning-runtime window (live matches over booting windows); forwarded notifications use the shell's current host identity and strip nested payload copies.
- Deep-link host IDs always carry the `host:` prefix so they cannot impersonate URL runtime keys; URL normalization matches shared UI, and opaque custom-scheme origins never identify saved HTTP hosts.
- Newly loaded documents receive queued session links once their listener registers (with a bounded fallback for remote documents that never ask); fresh windows receive queued links rather than immediate events.
- Host links open via the host-window route (with runtime state and credentials); same-instance session links reuse the current window, and arbitrary app links do not spawn bare windows.
- Quake bounds stay transient and never overwrite saved geometry; Quake keeps the renderer alive, closes to hidden only while a registered hotkey recovers it (default ``Ctrl+` `` coexists with Windows Terminal's ``Win+` ``; explicit unassigned stays unassigned), and hides even if state persistence fails.
- Global shortcuts require one representable accelerator plus a modifier for typing keys (function keys exempt); unavailable shortcuts remain configured but inactive. Reapplying Quake before Mini Chat releases obsolete registrations first; if no renderer is alive, Mini Chat reveals the main window for draft creation.
- Native menu actions use one delivery path (preload fans IPC to listeners and DOM events); customizable renderer-owned bindings show hints without duplicate native accelerators, and session navigation omits extra `Alt+arrow` bindings.
- Native Copy targets the focused web contents (including guests and undocked DevTools); the extra app copy event requires an exact live app document. Link-copy handler replacement preserves `electron-context-menu` item identity and translations and never logs clipboard data or raw native errors.
- Linux terminal launches pass the directory via a path field code or working-directory option (never URI field codes or arbitrary positional args), trying the configured default first for generic launches and the selected app first for explicit picks. Discovery inspects launcher files without executing them, advances on early nonzero exit, drops empty normalized names, and prefers hicolor mid-sized PNGs.
- AppImage launcher integration writes the icon before the `.desktop` entry, manages only app-marked entries (respecting hidden/third-party entries), and defers to installed package entries.
- macOS full-screen hide/show preserves latest visibility intent and queues exit/restoration around transitions; hide/toggle can restore full screen, while close discards it. Minimize stays a normal taskbar/Dock minimize (only close uses tray background mode); macOS activation restores the last live surface, including a minimized Mini Chat, before opening another main window.
- Context panel windows (`context-window-controller.mjs`) open one `BrowserWindow` per owner (`?contextWindow=` and `__ocContextWindowOwnerId`), exempt from tray/Quake hide and macOS close-all accounting. Geometry persists under `desktopContextWindowState` and open owner IDs under `desktopContextWindowOwners` (untouched on quit so relaunch restores open panels). `desktop_take_context_window_restore` takes no args and returns that one-shot owner-ID list only to the main window (layout records stay in page storage by random correlation token); the other three `desktop_*_context_window` commands stay remote-safe because remote renderers only reach their own host desktop's panel.

### Privilege and host boundaries

- Main enforces per-command local-sender gates; the remote-safe set is derived from the `remoteSafe` flag of each command spec in `ipc-commands-shell.mjs`/`ipc-commands-host.mjs` through `createIpcRegistry` (`ipc-registry.mjs`), exposing only permitted window/host-switching calls and keeping filesystem, process, dialog, clipboard selection, local runtime identity, and tunnel-listener commands local-only.
- Main and preload agree on exact local and HMR origins; local home paths stay hidden from remote pages. Remote host switchers may read the local origin, while credentials and machine info remain gated.
- Packaged runtime values go only to an app window's top frame via checked IPC; shared scheme responses carry no credentials, and relative runtime API requests on `ohpichamber-ui://` fail closed.
- Empty startup headers stay unexposed until resolved; boot outcomes stay writable via main-world init for later host navigation; safe-start state is read synchronously before layout scripts and is never consumed by the splash.
- Persisted desktop identity deduplicates remote re-auth using the ordinary desktop client kind; only this machine's embedded server (including its LAN interfaces on its listening port) gets desktop-local privileges.
- Host storage keeps both direct and relay transports; relay public keys are checked at storage time and one-time pairing grants are never persisted. Relay-capable windows bootstrap local UI and let the renderer pick transport.
- Connect links require explicit user consent; confirmed pairing/relay activation runs in the main renderer, consuming one-time secrets once without logging them.
- Opening an SSH project in an editor reads the live window's host and live tunnel (not saved settings) and re-verifies the clicked runtime key before launch, refusing mismatches; its spec keeps `remoteSafe` off so remote pages cannot reach it.
- Remote pages receive saved-host metadata stripped of tokens/headers; host updates look up credentials/destination by host ID from storage and preserve URL path prefixes.
- Returning a remote-served page to Local reloads the Local UI in the main window (unawaited by the replaced page).
- `desktop_open_external_url` is local-page-only (supporting `http:`, `https:`, allowed app schemes, and RFC 6068 `mailto:` via `isMailtoUrl`). Automatic `setWindowOpenHandler`/`will-navigate` guards (`window-navigation-guards.mjs`) open only normalized `http:`/`https:` URLs externally and block all other schemes; main routes configured hosts to host windows and same-instance session links in place, while Mini Chat keeps local origin and opens off-origin `http(s)` externally. Arbitrary FS reads additionally confine to home/temp dirs and reject known credential paths.
- Opaque preview frames are untrusted in main and Mini Chat windows: self-navigation is blocked pre-request (logging host only), preview navigation stays within its grant on an empty direct child, and saved-host origins include both `url` and `apiUrl`.

### Browser panel

- Browser-panel pages use a separate validated partition from the app; main verifies session membership before capture or debugger access.
- Open-web panels deny device, location, and device-picker permissions at check and request stages.
- HTTP Basic/Digest prompts use a dedicated local top-frame bridge, not the agent command registry or DOM event bus. A non-proxy challenge must match an in-flight main navigation in the approved panel session, including its host and port. Only the original window, frame, guest and request can answer. The prompt expires after 90 seconds or on navigation, hiding, crash or teardown; foreground user activation is required to submit. Credentials go only to Electron's one-shot callback, not app storage or logs. Chromium's own auth cache is unchanged.
- Session cookies receive an expiry before quit while keeping host-only flags and isolating per-cookie rewrite errors.
- Sign-in popups keep `window.opener` in their panel window (exempt from remaining-app-window counts, no recursive popups); POST navigations stay in place.
- Driver scripts and annotation bindings run in isolated worlds (including cross-origin frames), with the mic binding limited to the top overlay's world; previous annotation cleanup completes around new creations.
- Dialog handling stays active while `Page.enable` is pending; actions return when a dialog opens, agent tabs answer immediately with the chosen response, and dialog history is bounded.
- Pointer input targets the frame's owning debugger session with session-relative coordinates; HTML-draggable elements use scripted drag events.
- Press mapping maps `Shift` with US digit/punctuation keys to shifted characters while `Control`/`Meta`/`Alt` chords emit no text.
- Focus emulation avoids stealing OS focus and reapplies before focus actions; colour-scheme emulation is per page on a white base canvas.
- Uploads use shell-staged single-segment files in per-file folders (1-day retention, preserving files used by active instances).
- Favicons load through the page's own session as bounded data URLs.
- Clear Cache removes HTTP cache only on the validated partition, preserving site storage and app storage.

### Shutdown, updates, and SSH

- Every exit path flushes renderer caches, cookies, and Chromium storage before `app.exit()`; signals run the same teardown as confirmed quit.
- The in-process Host Gateway gets its bounded stop (supervising the Bun Agent Service, terminals, and other services); update installation bounds all cleanup including SSH within its outer deadline while keeping the backend's grace period.
- One pending update install owns exit until handoff or failure (duplicate clicks join it). Quit/install flags flip only after backend shutdown succeeds; IPC stays pending until quit or error, and post-shutdown failures relaunch the current version.
- Installer error grace starts after cleanup; Linux package installs detach the updater error listener during the admin prompt. Normal relaunch flushes its IPC reply first; the dev launcher handles dev relaunches and keeps HMR up.
- Update checks retain downloaded state for the same version and pending state on feed errors; only authoritative no-update clears pending state, which is assigned before awaiting release notes. Cached download completion is authoritative, and older downloads never satisfy newer records.
- Queued update-on-idle keeps one in-memory watcher for the current run and downloaded version (dropped on quit, cancel, Escape, or countdown close). Idle opens one 30s countdown; new work or wake from sleep cancels and waits for the next idle window before running the install handoff. Failed installs stay retryable.
- Idle detection fails safe to `unknown` (never installs) if the Agent Service is below ready, catalogs are loading, terminals are unreadable, a session status is unrecognized, or any window shows a remote/relayed host. Embedded server shutdown only occurs at quit, and Agent Service owns all runs in its tree (crashes/restarts interrupt sessions and orphan processes are reaped before restart), so ready-state live status, busy/cooldown phases, approvals, terminals, due schedules, queued prompts, and review runs cover all active work.
- `desktopAutoUpdateEnabled` (default `true` in `settings.json`, toggled in app menu and Settings → About) silently downloads updates and installs on user quit after `prepareForQuit()`. `electron-updater`'s `autoInstallOnAppQuit` stays `false` so `performConfirmedQuit()` owns ordering; Linux `.deb`/`.rpm` and signal exits skip install-on-quit.
- SSH setup searches home tools and `nvm` explicitly, installs under a user-owned prefix, selects installs by version over stale PATH entries, and keeps nvm's Node on PATH.
- SSH commands that need no stdin close it (for Windows `ssh.exe`), delegate prompts to askpass helpers, classify raw SSH history in main before IPC, and never log password-bearing probes.
- The remote CLI registry is authoritative (errors are not empty results). Reuse checks password policy, version, and bind address via `/auth/session` (never public info); non-matching or non-CLI servers stay untouched. Network-published SSH servers require a password; bind changes check both directions, pinned ports must be free before replacement, and CLI daemons stop via CLI lifecycle ownership.
- Default SSH startup opens its tunnel before probing, disconnecting on timeout so Local fallback does not show it connected. A reachable local tunnel proves liveness when no tracked forward exists; ControlMaster probing runs only when unreachable.
- Diagnostics persist server console logs via `electron-log`, demote repeated browser-panel load failures within the warning window, and log startup origins only.
- Renderer crash recovery tracks consecutive crashes within 2 minutes, triggers `__OHPICHAMBER_SAFE_START__` on the 3rd crash (clearing saved layout while keeping settings and active chat), and stops reloading on the 4th; 2 quiet minutes resets the count.
- Packaged HTML bypasses HTTP cache; HMR clears HTTP cache on startup while V8 bytecode caching stays independent.
- Unpackaged Dock branch badges outrank unread counts; the dev window tape ignores pointer input and reapplies on document readiness.

## Decisions

### When macOS updates use Squirrel's direct-Contents mode

Squirrel.Mac prompts for admin unless the bundle or its parent folder is writable; `SquirrelMacEnableDirectContentsWrite` lets ShipIt rename `<App>.app/Contents` instead ([Electron 45 Squirrel.Mac check](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/Squirrel/SQRLUpdater.m#L413-L419), [installer](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/Squirrel/SQRLInstaller.m#L590-L615)).

- Packaged startup sets it to `true` only when the key is unset, the bundle and `Contents` are writable with plain permissions (no ACLs, file flags, or sticky bits), and the parent folder is not writable.
- Stored booleans are never overwritten (`false` is opt-out: `defaults write <bundle id> SquirrelMacEnableDirectContentsWrite -bool false`); empty strings count as unset. An enabled `true` persists across later permission changes so ShipIt can resume or roll back an interrupted install.

### Why annotation messages use CDP arguments

CDP passes annotation payloads directly as values in the overlay's isolated context so the receiver stays fixed and holds no remote object handles.

### Why the Windows project folder button and not `shell.openPath`

`desktop_open_in_app` for Windows file browsers calls `openWindowsFolder` (`packages/web/server/lib/fs/windows-shell-open.ts`), matching the project menu and Files tree. `shell.openPath` triggers File Explorer's `explore` verb instead of the user's default file manager.

### Why asynchronous discovery and not synchronous subprocess scans

Installed-app discovery shares in-flight scans and awaits bounded subprocess lookups so scans neither freeze the main loop nor block subsequent lookups indefinitely; cache versions bump on result-shape or matching changes.

### Why a small renderer young generation

A 4 MB semi-space cap limits retained compressed macOS renderer footprint during streaming; explicit command-line V8 flags override it for measurement.

### Why a reduced tray animation cadence

Six eased frames at 5 changes/sec preserve the ~2s cycle with lower main-process and WindowServer CPU; Linux keeps panel-sized monochrome glyphs for StatusNotifier hosts and menu-bar tinting.

### Why native menu refresh follows content signatures

Tray state lives in the renderer while the native controller owns presentation. Hashing menu-affecting fields avoids rebuilding native menus on unchanged snapshots; native `menu-will-show` triggers quota refresh on keyboard open too.

### Why editor URLs and not editor CLIs for projects over SSH

SSH projects open via editor URL handlers (`vscode://vscode-remote/ssh-remote+…` for VS Code/Insiders, `zed://ssh/…` for Zed) via `shell.openExternal`, avoiding PATH-dependent CLIs (`code --remote`). The `ssh-remote+` authority is hex-encoded JSON `{hostName, user, port}` because VS Code lowercases plain authorities.

`ssh-editor-url.mjs` compares `ssh -G` output of the instance's saved command against a plain `ssh` invocation with the default `~/.ssh/config` (first trying the saved destination alias, then falling back to the stripped literal host), requiring exact agreement on host name, user, port, identity/cert files, agent, `ProxyJump`, `ProxyCommand`, host key alias, known-hosts files, `PubkeyAuthentication`, and `PreferredAuthentications`:

- `-i`, `-J`, or `-F` flags in the saved command are refused unless `~/.ssh/config` resolves identically; Remote-SSH uses the `~/.ssh/config` port for aliases mapped to another `HostName` (so saved `-p` overrides are refused for VS Code, while Zed accepts the link port).
- Conflicting editor-side SSH config (Remote-SSH custom config path or Zed `ssh_connections` args) is outside app visibility.
- Returns `instance-changed`, `unsupported`, `unresolved`, or `settings-mismatch` on refusal, reserving `launch-failed` for missing OS URL handlers.

### Why the package type-checks outside the root `tsc -b` project graph

The root `tsconfig.json` references the ui and web projects but not this package. Electron's `tsconfig.json` resolves `ohpichamber/*` imports into the web server's sources (`customConditions: ["ohpichamber-source"]` plus `paths` fallbacks) so `checkJs` can verify real call signatures; with the project inside the umbrella build graph, TypeScript 7.0 shares those server source files across project programs and their inference state leaks into `packages/web`'s own stricter project, producing hundreds of false `never`-inference errors in files electron never touches (`server/lib/git/network-operations.ts`, `branch-restack.ts`, `binding-service.ts`). Root `type-check` covers this package through its own `bun run --cwd packages/electron type-check` step instead, where `scripts/check-types.mjs` runs `tsc` standalone over the package and fails only on diagnostics inside it (the mandated `noImplicitAny: false` disables evolving-array inference in the server sources the compiler pulls in, so their diagnostics are false positives here — the web package's own `type-check:server` owns them).

### Why sign-in popups reissue their first navigation with the panel user agent

A browser-panel popup already runs in the panel's session, but Electron applies the session user agent to a `window.open` window only on navigations the app starts (electron/electron#45897): the opener's own first navigation sends Electron's default agent and every later navigation in the popup inherits it. `browser-panel-popups.mjs` therefore cancels the first `will-navigate` before it sends anything and starts it again with the session user agent. A form posted into a new window keeps Electron's agent, because replaying that navigation would drop the form body; such POST navigations open in place instead.

### Why the context menu resolves its target WebContents defensively

When `electron-context-menu` opens on a `<webview>` or a `BrowserView`, its third callback argument is the guest `WebContents` rather than a `BrowserWindow`, and guests carry no `.webContents`. `context-menu-registration.mjs` unwraps the target with `resolveMenuWebContents` so history actions (undo/redo) land on the contents the user actually clicked.

### Why the updater end-to-end fixture is a compile-time define

`scripts/bundle-main.mjs` injects `__OHPICHAMBER_UPDATER_E2E_BUILD__` through esbuild's `define`; it is `true` only in the updater end-to-end fixture build (`OHPICHAMBER_UPDATER_E2E_BUILD=1`), where the embedded auto-updater reads the fixture feed instead of the production release feed. Declaring it in `electron-types.d.ts` keeps `checkJs` aware of the global without a runtime probe.
