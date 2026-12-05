# OhPiChamber Desktop

Electron desktop runtime for OhPiChamber on macOS, Windows, and Linux.

This package owns the native shell: windows, menus, deep links, native notifications, auto-updates, host switching, SSH connections, tunnel helpers, and packaged desktop builds. The web UI and OhPiChamber server logic live in `packages/web`, and the shared React UI lives in `packages/ui`. Electron embeds the Node.js Host Gateway in process and supervises the Bun Agent Service behind `/api/agent/v1`.

Runtime and boundary invariants live in [DOCUMENTATION.md](./DOCUMENTATION.md); build and release script invariants live in [scripts/DOCUMENTATION.md](./scripts/DOCUMENTATION.md).
## How It Runs

The app always runs its bundled Bun and bundled, patched OMP SDK: the staged
service and worker load with the pinned Bun from `resources/agent-runtime`, on
every surface, and no locally installed OMP or Bun is probed or preferred.
`OHPICHAMBER_BUN` (with an optional `OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT`) is
an operator/development override; `BUN_BE_BUN=1` passes through only when the
operator set it for their own interpreter.

## The `omp` terminal command

When the machine has no other `omp` installed, the desktop app puts an `omp`
command on the user's PATH so the terminal and the GUI run the same bundled
OMP against the same `~/.omp/agent`. On Linux and macOS the PATH entry is
`~/.local/bin/omp`, a symlink to the real launcher script at
`<data dir>/omp-runtime/bin/omp`; on Windows it is `omp.cmd` in
`%LOCALAPPDATA%\OhPiChamber\bin`, written in place because user symlinks need
privilege. The launcher `exec`s the bundled Bun with the bundled OMP CLI
entry, passing arguments, stdio, the TTY, signals and the exit code through
with no wrapper process left.

The launcher never points into an AppImage mount, which disappears and remounts
at a new path on every launch. Electron materializes a versioned copy of the
staged runtime — the pinned Bun, the OMP CLI payload and its dependency
packages — under `<data dir>/omp-runtime/versions/<runtime-id>/`
(`materializeOmpRuntimeCopy` in `agent-runtime.mjs`), and the rendered launcher
references that copy. The copy runs asynchronously off the event loop's
critical path, lands atomically through a staging rename, and writes a
`.copy-complete` marker as its last step; a version directory without the
marker is treated as not materialized and rebuilt, never used. Pruning keeps
the current version and the most recent previous one — a launcher rendered
before an upgrade still points into that previous directory — and removes
anything older.

The staged runtime deduplicates shared packages through symlinks into a
numbered store, and one package can be linked from several parents (the staged
`devtools-protocol` sits under both `puppeteer-core` and `chromium-bidi`). The
copy materializes each real package once, at the first link position, and
writes a relative symlink to that first copy at every later position, so every
package resolvable in the staged closure resolves in the copy. Copied files
never inherit group/other-writable mode bits: directories are 0755, files are
0644 unless the source carried an executable bit, and the Bun binary is 0755.
Inside the Electron process the install flow awaits the materialization before
rendering a launcher. Across processes the contract is the `.copy-complete`
marker plus the Bun binary and CLI entry, checked by `inspectRuntimeCopyDir` in
the web omp-command module; while the copy is missing or incomplete the Host
install route answers 503 rather than installing against a half-written one.

The launcher defers to any other `omp` on PATH: it walks PATH first and `exec`s
what it finds, skipping itself by canonical path, so an OMP the user installs
later takes over without removing anything — and that other install owns every
verb, including `update`. Only when no other `omp` exists does the launcher
intercept `omp update`/`upgrade` itself, printing that OhPiChamber keeps the
command up to date and changing nothing; copies of the launcher chained on
PATH are capped by a recursion depth guard instead of exec'ing each other
forever. Belt-and-braces underneath the interception, the install also follows
OMP's own managed-install contract, with `manager.json`
(`{"manager": "ohpichamber", "name": "OhPiChamber"}`) in
`<data dir>/omp-runtime/` two folders above the real launcher script: if
upstream `omp update` is reached through the bundled runtime by another path,
OMP resolves the PATH `omp` through realpath, finds the manifest and refuses
the self-update. On Windows the real `.cmd` sits at the PATH entry rather than
behind a symlink, so upstream's realpath never reaches the manager root —
exactly the case the launcher's own interception covers.

Install never overwrites a file the app did not write. The generated script
carries a marker line naming the runtime id and version in its first lines; a
file without that marker is left alone, and a launcher marked for an older
runtime is refreshed on the next start. Settings shows the command's state
(installed, another `omp` found, the PATH directory missing with the line to
add) and can remove or reinstall it. Removal deletes only files carrying the
marker, and startup does not re-add the command after the user removed it.

Desktop starts the OhPiChamber web server in the same Electron main process. There is no separate sidecar subprocess for the OhPiChamber server.

`main.mjs` imports `ohpichamber/server/index.js` and calls `startWebUiServer()`. The Electron window then loads the UI from the local server in development, or from packaged `resources/web-dist` assets in packaged builds.

Electron loads `entry.mjs`, not `main.mjs`. To keep pre-`ready` work minimal, `entry.mjs` handles pre-`ready` setup, the single-instance lock, and `early-startup.mjs` (which opens the first window on the splash at `ohpichamber-ui://app/__splash`, sharing the same origin as the packaged app and buffering early deep links and second launches), then imports `main.mjs`, which adopts the window via `takeEarlyWindow()`.

Linux startup enables Chromium's speech-dispatcher backend before `ready` (`libspeechd` / `espeak-ng`) for browser read-aloud; Windows and macOS use native speech backends.

As `main.mjs` loads, it runs one shared login-shell environment probe (interactive login, then login-only on failure, 5s timeout per attempt, discarding stdout banners) before importing the backend. Packaged builds (except AppImage, whose mount path changes each launch) enable Node's V8 compile cache under `<userData>/v8-compile-cache`, keep `NODE_COMPILE_CACHE` out of child environments, and flush/prune old Node-version directories 5 seconds after startup.

On plain local packaged launches, main navigates the splash to the app once the login-shell probe resolves, while the server starts in parallel; a parser-blocking `<script src="/__runtime-config.js">` gates module execution until `activateMainWindow` resolves runtime config (`packaged-runtime-config.mjs`) and the `desktop-local` client credential (`desktop-local-auth.mjs`). `packages/web/vite-preload-app-graph.ts` preloads dynamic app chunks on the custom scheme. Remote, SSH, environment-target, HMR, and background launches resolve before navigating. See [DOCUMENTATION.md](./DOCUMENTATION.md#startup-and-storage) for the full startup and storage invariants.

`bun run profile:startup` measures a packaged build's launch in an isolated
profile; see `scripts/perf/DOCUMENTATION.md`.

Quit, relaunch, and update installation await the in-process server's `stop()`
before exiting Electron. This lets the backend release its terminals, supervised
Bun Agent Service, and guest services. `server-shutdown.mjs` bounds the server
wait to 35 seconds, allowing the terminal runtime's 20-second grace plus the
remaining backend cleanup. Closing to the tray does not stop the backend.

Update installation bounds the full background-service shutdown, including SSH,
to 40 seconds. This outer deadline leaves the backend's 35-second wait intact;
its timer is cleared when shutdown finishes.

See [process ownership](./process-lifecycle.md) for child launch paths and shutdown ownership.

Additional windows keep independent per-window runtime bootstrap; child pages (extension iframes, HTML/PDF previews, browser panel) never receive runtime credentials. The `ohpichamber-ui://` protocol rejects relative `/api`, `/auth`, and `/health` requests with JSON `503`. The shared `will-frame-navigate` guard (`window-navigation-guards.mjs`) restricts opaque guest/preview/PDF iframes to allowed app origins and grants (for Web/PWA initial-load caveats, see [Guest SDK notes](../sdk/DOCUMENTATION.md#host-hole)).

The preload bridge exposes `window.__OHPICHAMBER_DESKTOP__`; remote pages may invoke only the commands whose spec carries `remoteSafe: true` in `ipc-commands-shell.mjs`/`ipc-commands-host.mjs` (the registry in `ipc-registry.mjs` derives the set; `remote-page-policy.mjs` enforces it), while `desktop_open_external_url` (`external-url-policy.mjs`) and native pickers stay local-page-only. See [DOCUMENTATION.md](./DOCUMENTATION.md#privilege-and-host-boundaries) for privilege and URL guard invariants.

Agent availability comes from the authenticated `/api/agent/v1` boundary. Web/PWA, Electron, hosted mobile, and Capacitor mount the canonical client through the existing authentication, bootstrap, and connection-recovery flow; Capacitor can mount connection selection without a Host.

The shared production startup pipeline registers retained Host capabilities,
publishes the listener and Git credential-helper endpoint, attaches shutdown
handlers, then starts the supervised Bun Agent Service. Its canonical readiness
is served at `/api/agent/v1/ready`.

Native menu actions reach the renderer as one DOM event per click (main does not also send them over IPC, whereas update-check notifications use IPC only). Edit → Copy targets `webContents.getFocusedWebContents()` and emits the extra app copy event only to a matching live app window's document.

Native Copy link uses `context-menu-clipboard.mjs` to write URL text and bookmark
metadata together through Electron's `ClipboardItem` API. `electron-context-menu`
4.1.2 still uses the old object-shaped clipboard write. Inside its `prepend` hook,
`defaultActions.copyLink()` returns the existing item, so replacing that item's
handler preserves menu order, visibility and live translations. Copy failures are
logged without clipboard data.

Linux exposes a second clipboard, PRIMARY, that the web Clipboard API cannot
reach. The local-page preload bridge publishes `clipboard.selection` only on
Linux, with `readText` and `writeText` for terminal selection and middle-click
paste. Both commands keep `remoteSafe` off in their IPC command specs; remote pages never
receive the bridge.

`scripts/smoke-context-menu.mjs`, run with Electron on an isolated display and
clipboard, checks the real dependency's menu identity, translations and native
clipboard writes. On Linux, run it inside a disposable container with its own Xvfb
display; it writes synthetic data to that display's clipboard and selection.
The fixture clicks the built menu item programmatically. A live right-click,
menu selection and paste in the app still need a separate interaction check.

From the repository root inside that disposable container:

```bash
xvfb-run -a packages/electron/node_modules/.bin/electron --no-sandbox packages/electron/scripts/smoke-context-menu.mjs
```

The local diagnostics IPC (`desktop_collect_local_diagnostics`) combines the desktop log, the embedded server's web log and the SSH manager's in-memory history. `main.mjs` classifies SSH messages in the native process before returning them; host names, stderr and other raw SSH output never cross to the renderer. Remote SSH files are not read.

A window whose renderer crashes is reloaded (`renderer-recovery.mjs`). A crash
counts as one in a row when it comes within two minutes of the previous one.
The first two in a row reload as they are. The third reloads once in a safe
start: preload asks main over sync IPC before any page script runs and exposes
`window.__OHPICHAMBER_SAFE_START__`. The shared UI then forgets expanded
folders, open files and open panels before the first render, saves that, and
says so in a toast. A fourth crash in a row leaves the window alone; View >
Reload is still there. A quiet spell of two minutes starts the count again.

### Why a safe start and not a fixed reload budget

A restored expanded directory with tens of thousands of entries can crash the renderer roughly 25 seconds after every load, so a time-windowed reload budget resets between crashes and loops. Counting consecutive crashes within two minutes and dropping the saved layout on the third crash stops the loop while keeping settings and the active chat.

## Main Files

Edit > Undo/Redo explicitly query the focused app document's CodeMirror history
through a cancelable `ohpichamber:history-action` DOM event. Cancellation means
the focused CodeMirror owns the command, even with empty history. Otherwise the
focused webContents uses native history; DevTools and browser guests bypass the
app query. Failed renderer queries never fall back to an unrelated native undo
stack. Menu labels and platform accelerators match the Electron roles.

| File | Purpose |
|------|---------|
| `entry.mjs` | What Electron loads: pre-`ready` configuration, single-instance lock, the first window, then a dynamic import of `main.mjs` |
| `compile-cache.mjs` | Node's V8 code cache for the packaged main process: enabling it under userData, keeping it out of child environments, flushing and pruning after startup |
| `packaged-runtime-config.mjs` | Runtime values for packaged application documents: inline injection, and the blocking script and gate used while the first navigation runs ahead of the local server |
| `desktop-local-auth.mjs` | Whether a window may receive the embedded Host's local credential, and the stored-or-minted `desktop-local` client token before the runtime config script is released |
| `early-startup.mjs` | Settings and window-state reading, splash markup, main-window options, the early window handoff and buffered app events; shared by both bundles. Its window icon in an unpackaged Windows run is `dev-icon.ico` (source `resources/icons/dev-icon-win.svg`), so the taskbar tells a dev copy apart; Linux keeps the usual icon, because GNOME takes the dock icon from the installed app's `.desktop` entry |
| `main.mjs` | Electron main process, app lifecycle, windows, menus, deep links, native IPC handlers, updates, local server startup |
| `electron-host-probe.mjs` | Chromium direct-host probes, identity checks, attempt deadlines, and response cleanup |
| `host-probe-policy.mjs` | Selector fast attempt and unreachable-only retry policy |
| `startup-url-selection.mjs` | Pure bundled/HMR startup probe and loopback connection-limit policy |
| `app-cache.mjs` | Help > Clear Cache: drops the HTTP cache only, keeps site storage (device settings, pinned sessions, login cookies), reloads windows |
| `session-link-gate.mjs` | Whether the main window's current document listens for session links: it does once it asks for its pending links, or after a fallback delay for a remote page that never asks. Until then links wait in the queue |
| `pairing-deep-link.mjs` | Validates an `ohpichamber://connect` pairing link for the confirmation prompt. After the user confirms, the main window's renderer redeems it (`desktop_take_pending_host_actions`) with the same code as Import Link, so relay-only links pair over the E2EE tunnel. `ohpichamber://host/<id>` for a host with a relay leg goes through the same queue |
| `remote-page-policy.mjs` | What remote-safe IPC accepts from and returns to another server's page: the commands remote pages may invoke, splash colour parsing, tray locale codes, host list without credentials |
| `shell-environment.mjs` | Asynchronous login-shell environment discovery and shared one-shot probe |
| `windows-app-discovery.mjs` | Windows "Open in": which apps are installed, their icons, and launch candidates. Every `where.exe` and PowerShell lookup is awaited, because a synchronous spawn per candidate froze the window for the whole scan |
| `linux-app-discovery.mjs` | Linux "Open in": installed FreeDesktop entries, icon lookup, and terminal launch candidates (`xdg-terminal-exec` with `--dir=<path>`, `%f`/`%F` or working-directory options, falling back to the next candidate on immediate non-zero exit) |
| `preload.mjs` | Safe bridge from the rendered UI to Electron IPC |
| `window-navigation-guards.mjs` | Shared popup, navigation, and guest-frame guards for main and Mini Chat windows |
| `ssh-manager.mjs` | SSH host import, connection lifecycle, tunnel/port forwarding helpers |
| `startup-ssh.mjs` | Opening the default SSH instance's tunnel during startup, bounded, with teardown so a failed attempt boots Local (`sshStartupFallbackHostId` in the boot outcome) |
| `dev-dock-identity.mjs` | Unpackaged macOS runs only: the dev icon, the app icon behind construction tape, in the Dock and the issue or PR number from the checked-out branch on its badge, so copies from several worktrees can be told apart. On a numbered branch the number keeps the badge over the unread-chats count; without a number the count works as in the packaged app |
| `dev-window-tape.mjs` | Unpackaged runs only, every platform: a 5px strip of the same construction tape along the top edge of the main and mini chat windows, so a dev window can be told apart on screen. It ignores the pointer, so clicks and window dragging pass through |
| `scripts/electron-dev.mjs` | Desktop dev launcher with Vite HMR support |
| `scripts/ensure-electron.mjs` | Verifies the installed Electron binary is complete and repairs it via the postinstall under Bun |
| `scripts/build-web-assets.mjs` | Builds `packages/web` and stages UI assets into `resources/web-dist` |
| `scripts/prepare-agent-runtime.mjs` | Stages the pinned Bun runtime, the agent-service bundle and its resolved SDK package closure into `resources/agent-runtime`, with a `manifest.json` naming the platform, architecture and every file digest |
| `scripts/verify-agent-runtime.mjs` | Re-reads that manifest, checks each digest and the platform/architecture match, and runs the staged Bun version check |
| `agent-runtime.mjs` | Resolves the staged Bun binary and agent-service entrypoint for the Host; rejects ASAR paths because Bun must read physical files |
| `omp-command-install.mjs` | Background install of the terminal `omp` command at startup: materializes the versioned runtime copy under the user data directory (the launcher must not point into an AppImage mount), then `ensureOmpCommand` writes or refreshes the user-owned PATH launcher. Async, never blocks startup, failures only logged |
| `scripts/bundle-main.mjs` | Bundles Electron main code into `dist-bundle/{entry,main,early-startup}.mjs` for packaging |
| `scripts/rebuild-native.mjs` | Rebuilds native modules against the Electron runtime |
| `scripts/package.mjs` | Runs `electron-builder`, with unsigned Windows builds when signing env is missing |
| `scripts/windows-signpath.mjs` | Two-pass Windows build for SignPath signing, and the electron-builder sign hook it uses (see *Windows signing through SignPath*) |
| `resources/` | Packaged web assets, icons, macOS entitlements, and the NSIS include for the Windows installer. Every file in `resources/icons` is written by `bun run brand:generate` (`scripts/brand`); do not edit them by hand. On Linux the macOS-only outputs (`Assets.car`, `icon.icns`, `dev-icon.png`) are left untouched; one run of `bun run brand:generate` on macOS with Xcode 26 regenerates them |

## Development

### Direct-host probe invariants

After app readiness, direct-host probes use Chromium `net.fetch`, not Node fetch.
Each attempt shares one deadline across optional `/health` identity verification,
`/api/version`, and `/auth/session`, including JSON body reads. The fast attempt
has a 2-second budget. The selector retries once with a 10-second budget only
after Unreachable. Reported latency is the final attempt's application-probe
duration, excluding an earlier failed attempt. It is not raw network ping.

Probes never follow redirects. A redirected identity check returns Wrong Service
before any bearer-bearing request. An explicit server ID mismatch also stops the
probe. Electron 45 reports a manual redirect as a rejected fetch rather than a
3xx response; the identity gate handles both forms. Identity requests carry
neither the client token nor custom headers;
version and session requests use sanitized custom headers and the client bearer
token. Older servers without identity metadata remain supported. HTTP 401 and
403 mean authentication is required, not that the instance is offline. Only
local trusted UI may invoke the probe; remote page IPC rejects it before the
main process makes a request.
`/api/version` must advertise `api.runtime-url.v1`. Compatibility follows the
Host API version and minimum client API version, not the application's release
major: OhPiChamber 1.x has its own version sequence. A compatible handshake
still requires an authenticated `/auth/session` response before the Host is
reported as available.

Remote host updates are managed on the host itself; the desktop app probes it again.

Every exit aborts the attempt's requests and cancels unused response bodies before
clearing the deadline timer. This includes early HTTP classifications and a
successful session response whose body is not needed. TLS verification remains
enabled. These rules do not change relay probing or the preload/IPC contract.

From the repo root:

```bash
bun install
bun run electron:dev
```

`bun run electron:dev` starts the web dev server with HMR, then launches Electron against `packages/electron/entry.mjs`. An in-app restart under this script skips `app.relaunch()`: Electron exits with the code the script passes in `OHPICHAMBER_ELECTRON_DEV_RELAUNCH_EXIT_CODE`, and the script starts Electron again while the HMR server keeps running. On Windows, the HMR launcher resolves npm's `bun.cmd` shim to the underlying `bun.exe` before spawning Bun child processes.

Unpackaged desktop and its HMR server default to `~/.config/ohpichamber-dev` for OhPiChamber data. An explicit `OHPICHAMBER_DATA_DIR` takes precedence. The existing custom-data-directory migration copies projects, themes and speech models when they are absent from the new directory; it does not copy `settings.json`.

The HMR launcher starts the Electron splash while it resolves the login-shell environment and starts the dev server. It passes the resolved data directory through a temporary start file after the API is healthy. Electron waits for that file before loading main, so its settings and the HMR server use the same directory without racing an in-process fallback server.

The Electron workspace package trusts Electron's install script so `bun install` downloads the platform runtime in fresh checkouts and worktrees.

If `bun install` leaves an incomplete or wrong-architecture Electron install (missing binary, stale `dist/version` or `path.txt`, or wrong binary architecture):

- Root `postinstall` runs `ensure-electron.mjs --best-effort` to re-run Electron's postinstall under Bun, falling back to Node.
- `electron-dev.mjs` runs the same check fail-fast before launching. On Windows, it resolves npm's `bun.cmd` shim to `bun.exe`.
- Run on demand with `bun run --cwd packages/electron ensure:electron`; set `ELECTRON_SKIP_BINARY_DOWNLOAD=1` to skip repair (e.g., offline CI).
- `bun run --cwd packages/electron test:architecture` runs `scripts/ensure-electron.test.mjs` and packaging architecture checks.

Useful variants:

```bash
bun run electron:dev:bundled
bun run --cwd packages/electron ensure:electron
bun run type-check:electron
bun run lint:electron
```

`electron:dev:bundled` builds and uses packaged web assets instead of the HMR server. Use it when testing behavior closer to a packaged app.

Both dev variants start the same in-process Node Host as a packaged build, and that Host supervises the Bun Agent Service. A packaged build runs the service from `resources/agent-runtime` through `agent-runtime.mjs`; a dev launch uses the workspace build.

## Packaging

Built-in SDK extensions are built by the web build into `ohpichamber/build/server/built-in-extensions`. Electron Builder unpacks that directory from ASAR, and `main.mjs` supplies its physical path to the backend so both iframe assets and Node service entries resolve as ordinary files. Sources and the registry live in `packages/extensions`; user data remains in the instance data directory.

From the repo root:

```bash
bun run electron:build
```

That runs, in order:

1. `build:web-assets` to build the web UI and copy it into `packages/electron/resources/web-dist`.
2. `prepare:agent-runtime` to stage the pinned Bun runtime, the agent-service bundle and its resolved SDK package closure into `packages/electron/resources/agent-runtime`.
3. `bundle:main` to create `packages/electron/dist-bundle/{entry,main,early-startup}.mjs`.
4. `rebuild:native` to rebuild native modules for Electron.
5. `package.mjs` to run `electron-builder`; its `afterPack` hook stages the compiled macOS icon asset catalog.

Build output goes to `packages/electron/dist`.

Electron Builder copies the `ohpichamber` workspace package whole, ignoring its `files` field, so `build.files` in `package.json` excludes what the packaged runtime never loads: the web package's `dist` (packaged builds serve `Resources/web-dist` through `OHPICHAMBER_DIST_DIR`), its `src`, configs, tests and stray tarballs; TypeScript sources, source maps and Markdown other than licenses from every dependency; `bun-pty`, which only the Bun runtime imports; luxon builds other than `build/node` (CommonJS, for cron-parser) and `build/es6` (ESM, for the server); and `node-pty` prebuilds other than `${platform}-${arch}` (the Electron-rebuilt `build/Release` binary loads first; `${platform}` is the build host, which matches the target because `rebuild:native` already builds for the host OS). Keep these exclusions in the top-level `files`: Electron Builder treats a platform-level `files` list as its own file set, and one holding only exclusions copies the whole package directory into the archive. The `afterPack` hook then reads the `app.asar` header (`scripts/packaged-app-contents.mjs`) and fails the build when anything outside `node_modules` other than the bundled main files, `preload.mjs` and `package.json` is packed, when the web `dist` is packed, or when the bundled main files, the web server entry and manifest, or the unpacked git helpers are missing.

Windows voice-model installation uses the native decoder from `7zip-bin`, a runtime dependency of the web backend. Its executable stays in `app.asar.unpacked` so the server can spawn it directly with a hidden window. Windows packaging keeps only the target decoder architecture; macOS and Linux packaging exclude all decoder binaries. The `afterPack` check requires the target Windows decoder in both the ASAR header and the unpacked directory, including ARM64 builds on x64 hosts. Extraction and staging remain owned by the [dictation module](../web/server/lib/dictation/DOCUMENTATION.md).

Packaged desktop builds target six native architectures:

- **macOS (`darwin-arm64`, `darwin-x64`)**: `.dmg` and `.zip` artifacts.
- **Windows (`win32-x64`, `win32-arm64`)**: NSIS installer `.exe` packages. Keep the Agent Service's direct ONNX Runtime pin on a release with an Intel macOS binary. For Windows ARM64, `.github/workflows/release.yml` builds the missing tokenizer 0.6.0 N-API binding from checksum-verified upstream source using the checked-in Cargo lockfile; for local packaging or Fastembed development, build the same DLL and set `OHPICHAMBER_WIN_ARM64_TOKENIZER` before staging.
- **Linux (`linux-x64`, `linux-arm64`)**: AppImage by default (`build.linux.target`), with `.deb` and `.rpm` configs available when explicitly targeted on a native build host (`.rpm` requires `rpmbuild`).

### Why the macOS executable gets its own UUID

macOS Local Network privacy identifies an app by its main executable's Mach-O `LC_UUID` (Apple TN3179). Electron ships one prebuilt executable per version and architecture, so every app on the same Electron release shares that UUID, and macOS applies the Local Network answer of whichever of those apps it met first. OhPiChamber then never gets its own prompt: its terminals and the supervised Agent Service get `No route to host` for LAN addresses when the other app was denied or never asked, and the prompt, when one shows, names the other app. The `afterPack` hook (`scripts/macos-executable-uuid.mjs`) writes a UUID derived from the `appId` before electron-builder signs, so it stays the same across releases and the user's answer survives updates. The hook then signs the executable ad hoc so a build that skips signing still launches on arm64. Only the small launcher changes; `Electron Framework.framework` and the helper apps keep Electron's binaries. A thin executable is required, so a `--universal` build fails here.

Making terminals and the Agent Service their own responsible process (a private `responsibility_spawnattrs_setdisclaim` launcher) also gets them LAN access, but it moves every other privacy prompt they raise, such as Documents or Desktop, away from OhPiChamber. With the UUID fix they stay attributed to OhPiChamber.

### Windows signing through SignPath

Release builds in `.github/workflows/release.yml` sign Windows installers with `CSC_LINK` / `WINDOWS_CSC_LINK` when configured, or build unsigned when omitted. `scripts/windows-signpath.mjs` provides a standalone two-pass SignPath build helper (`build-app`, `build-installer`, `finalize`) that signs only `OhPiChamber.exe`, the NSIS uninstaller, and the final installer while leaving upstream binaries (`Electron` DLLs, `elevate.exe`, the bundled Agent Runtime, `ripgrep`, and `node-pty`) unsigned:

1. `build-app` stages `OhPiChamber.exe` and extracts the NSIS uninstaller during the `win.signtoolOptions.sign` hook (`collect`).
2. `build-installer` copies the signed `OhPiChamber.exe` into the same unpacked app directory (`--prepackaged`, because `OhPiChamber.exe` embeds the hash of `app.asar` and rebuilding `app.asar` would invalidate the signature) and swaps the signed uninstaller back in during the sign hook (`assemble`) before NSIS embeds it.
3. `finalize` regenerates the blockmap and `latest.yml` from the signed installer.
## Platform Notes

macOS packaging supports both signed/notarized releases and unsigned ad-hoc builds (`CSC_IDENTITY_AUTO_DISCOVERY=false`). When commercial Apple Developer ID or notarization credentials are not configured, builds succeed and emit unsigned DMG/ZIP artifacts. Unsigned macOS applications are quarantined by macOS Gatekeeper on download and will display a warning that the app is damaged or from an unidentified developer. To run an unsigned build:

1. Clear the Gatekeeper quarantine extended attribute:
   ```bash
   xattr -cr /Applications/OhPiChamber.app
   ```
2. Alternatively, Control-click (or right-click) the application in Finder, select **Open**, and click **Open** in the confirmation dialog.

Windows packaging produces NSIS installers for `win32-x64` and `win32-arm64`. If no Windows Authenticode signing credentials (`CSC_LINK` / `CSC_KEY_PASSWORD`) are supplied, `package.mjs` disables code signing (`CSC_IDENTITY_AUTO_DISCOVERY=false`, `--config.win.verifyUpdateCodeSignature=false`) and builds an unsigned installer cleanly. `build.nsis.include` adds `resources/installer.nsh`, which declares the installer and uninstaller DPI-aware so they render sharply above 100% display scaling. Windows updates use `latest.yml` for x64 and the `latest-arm64.yml` channel for ARM64 so each installation resolves an architecture-matching installer.

Linux packages and AppImages must be built natively on the matching architecture host. Set `OHPICHAMBER_TARGET_ARCH=x64` or `OHPICHAMBER_TARGET_ARCH=arm64` when packaging; the build rejects a target that does not match the Linux host. The target selects native Electron rebuild, staged OMP Agent Runtime, and Electron Builder architecture. Linux identity is stable across architectures: executable `ohpichamber`, desktop file `ohpichamber.desktop`, icon `ohpichamber`, and `StartupWMClass=ohpichamber`.

The Linux icon is the 512x512 `resources/icons/app-icon.png`, which the AppImage carries at `usr/share/icons/hicolor/512x512/apps/ohpichamber.png`. Keep it a PNG of at most 512x512: electron-builder's default AppImage path puts an SVG at `hicolor/scalable/` without the `apps/` directory, and the hicolor theme declares no size above 512, so launchers cannot resolve `Icon=ohpichamber`. The verifier checks both the icon and `.DirIcon`.

After packaging, run `bun run --cwd packages/electron verify:linux-appimage`. The verifier extracts the final AppImage and checks its ELF architecture, desktop identity, Electron executable, staged Bun runtime and Agent payload, and all packaged native `.node` modules.

Running a packaged Linux AppImage requires FUSE (`libfuse.so.2`, typically `libfuse2` / `libfuse2t64` on Debian/Ubuntu). Without FUSE, start with `APPIMAGE_EXTRACT_AND_RUN=1`. Keep the AppImage on a writable path so in-app updates can replace it.

Desktop clears AppImage `ARGV0` from `process.env` before probing the login shell and starting the in-process server. Leaving it set makes zsh rewrite argv[0] for integrated-terminal and agent child commands to the AppImage path.

The variables Desktop sets for the in-process server (`OHPICHAMBER_RUNTIME`, `OHPICHAMBER_HOST`, the UI password, and the rest in `main.mjs`) go through `assignInjectedEnv` (`packages/web/server/lib/injected-env.js`), which records their names in `OHPICHAMBER_INJECTED_ENV`. The integrated terminal and agent shells inherit the record, so `ohpichamber startup enable` run from them keeps Desktop's configuration out of the startup service. Add a new variable the same way; a bare `process.env.X = ...` would leak into the service again.

The AppImage launcher also prepends its own directories to `PATH`, `LD_LIBRARY_PATH`, `GSETTINGS_SCHEMA_DIR` and `XDG_DATA_DIRS`, leaving a trailing `:` when a variable was unset. Desktop keeps them in its own process and removes them only from the integrated terminal and the git environment the server builds (`stripAppImageLauncherEnv` in `packages/web/server/lib/inherited-env.js`), so user tools, agent commands and git hooks started from those paths see the user's values. `XDG_DATA_DIRS` keeps the standard system directories the launcher adds around the user's value.

Linux updates are supported when the packaged app runs from a writable AppImage or from an installed `.deb` or `.rpm`. electron-updater picks its installer from `resources/package-type`, which electron-builder writes into the packages: the AppImage is replaced in place by electron-updater. A package is downloaded by electron-updater but installed by `linux-package-install.mjs`: one `pkexec` call running `apt install` for a `.deb`, or the first of `zypper`/`dnf`/`yum`/`rpm` for an `.rpm`, so the system asks for the administrator password once. It runs asynchronously because electron-updater's installers use `spawnSync`, which freezes every window through the prompt and the install, and because its dpkg path retries a cancelled `dpkg -i` with `apt-get install -f`, a second prompt. Package installs relaunch through `linux-relaunch.mjs` instead of `app.relaunch()`: Chromium starts the relaunched process with `no_new_privs`, which every later `pkexec` refuses ("must be setuid root"), so the next update would fail without a prompt. A failed install after the backend stopped, a cancelled prompt included, relaunches the current version on every platform. Update checks, downloads, and installation report an actionable error when neither an AppImage nor a package type is found, or the AppImage is invalid or read-only; a missing release feed (`latest-linux.yml` 404 before the first Linux publish) is treated as “no update available” when no update is pending. Authenticated Web clients connected to the embedded Desktop Host use this same `electron-updater` check, download, and restart flow rather than a package-manager command, except on a `.deb` or `.rpm` host: its password prompt would appear only on the host's screen while its server is down, so the check reports `installBlocked: 'desktop-host'` and the install route refuses with 409, and clients tell the user to update on that computer. Release builds keep `latest-linux.yml` (x64) and `latest-linux-arm64.yml` separate; each lists that architecture's AppImage, `.deb` and `.rpm`, each updater takes the file of its own format, and `verify-update-manifest.mjs` checks every listed file against its bytes before upload. Linux updates download full files (no `.blockmap` differential channel yet).

`desktop_restart` does not answer the renderer before the install is decided. On the apply-update path it calls `quitAndInstall()` and keeps the IPC call open until the app quits or `autoUpdater` emits `error`, which the platform installers do asynchronously (a rejected code signature, or a Squirrel session disabled by an earlier failure). A failed install rejects the IPC call and rolls back the quit/install flags. A failure before backend shutdown leaves the app running; one after it relaunches the current version, because the in-process server does not restart in place. A Linux package install runs its own async install in place of `quitAndInstall()` and detaches the `error` listener first, so an unrelated update-check error during the password prompt cannot relaunch the app under a running install. A still-running app after the grace period resolves the call. The installer grace period starts after backend cleanup, so a slow terminal shutdown cannot remove the error listener before installation begins.

### Updater End-to-End Fixture

A loopback-only updater fixture is available for QA of N-to-N+1 AppImage replacement and restart behavior (`scripts/updater-e2e-fixture.md`). It is test infrastructure, not a user-configurable update source. Unit tests cover feed selection, check failures, no-update results, and fixture generation; AppImage replacement and restart require executing two packaged versions on each supported Linux architecture.

Linux AppImage builds include in-app window controls, auto-update, system tray (right-click Show / Hide / Close), and launch-at-login (XDG autostart). Opening files in installed apps, installed-app discovery, and FreeDesktop icon lookup (including the default file manager) work on macOS, Windows, and Linux.

On Windows and Linux, `desktopMinimizeToTrayEnabled` keeps the app in the tray when the main window is closed; Minimize always performs a normal taskbar minimize. All hide paths go through `hideWindow` (`window-hide.mjs`; see [DOCUMENTATION.md](./DOCUMENTATION.md#windows-and-navigation) for macOS full-screen transition rules).

The macOS menu bar item is enabled by default and can be disabled in General settings. The setting applies after restart. While disabled, Desktop skips the native tray controller, tray-specific subscriptions, polling, and quota refresh. Dock badges remain independent: unread activity, session membership, and badge preferences still update the Dock through the shared IPC command. Turning off the Dock badge clears its count without enabling the menu bar item.

The Dock's context menu lists up to 10 unread sessions, newest completed turn
first, from the same sidebar-visible set as its badge. A session opens through
the tray's session action route. Mark all as read reaches the renderer even
with the menu bar disabled. Turning off the Dock badge also clears this menu;
an empty unread list offers no actions. Native labels follow the preferred UI locale.

Packaged Windows exposes the same unread set in a custom taskbar jump-list
category and a Mark all as read task. Session items launch the executable with
the existing session deep link, strictly validating its ID and checking global
session membership before selection. Mark-all launches with `--mark-all-read`;
main queues it until the renderer has registered its action listener, and the
renderer waits for the global list. Unchanged lists are not rewritten. Empty
lists clear the custom jump list. Windows-removed items are excluded by their
launch arguments before deduplication, so re-adding one cannot drop the category.
Development skips jump lists because Electron's
executable needs a separate app-path argument to relaunch this checkout.


An enabled tray loads the dropdown providers' quota once after renderer runtime
initialization when no sample has loaded. The native Menu `menu-will-show` event
requests a quota refresh through `ohpichamber:tray-action` before or as the menu
opens on macOS, Windows and Linux. It shares the readouts' 15-second freshness
window and works while the main window is hidden or minimized without revealing
it. The menu can open with cached usage; the renderer pushes a new tray snapshot
when the fetch lands. No quota timer runs for the tray.

The tray menu and tooltip use `tray-locales.mjs`, sharing locale normalization
and common actions with `menu-locales.mjs`. The controller seeds the initial
empty menu in the preferred locale before the renderer sends live state.
The controller retains its last snapshot so `desktop_set_tray_locale` can rebuild
labels immediately, even while session activity is idle. That command is
remote-safe and accepts only a locale the tray has labels for, so a window
loading its UI from a remote instance moves the tray to its language while
`desktop_set_locale` (native menus) stays local-only. Only the window that
published the snapshot the tray shows relabels it; a Mini Chat or another
window's locale is kept and applied when that window publishes next. The renderer resolves
instance and quota fallback text again when its dictionary loads; user-provided
host and session names remain literal.

## Bundled Agent Runtime

Packaged desktop builds carry Bun, the Agent Service and its matching OMP SDK. The installer places them in `resources/agent-runtime` outside ASAR, so the app works offline without a second download. `verify:agent-runtime` checks that payload in isolation, including its manifest, native imports and readiness.

The desktop Host always runs this bundled runtime; it never probes, prefers, or installs over a locally installed OMP or Bun. The only override is the explicit operator/development pair `OHPICHAMBER_BUN` with an optional `OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT`; `BUN_BE_BUN=1` passes through only when the operator set it for their own interpreter.

The Desktop Host starts the staged Bun Agent Service from `resources/agent-runtime` and reaches it through the authenticated `/api/agent/v1` namespace.

The npm package does not bundle a runtime. Each release attaches the verified payload of every desktop build as `ohpichamber-agent-runtime-<version>-<platform>-<arch>.tar.gz` (`scripts/archive-agent-runtime.mjs`; Windows archives the after-pack payload, whose links are already junction entries), and the npm CLI downloads the one for its platform on first start. The Windows junction helper therefore lives in `packages/web/scripts/windows-agent-links.mjs`, shared by both surfaces.

## Bundled ripgrep

Find in files (the contents mode of the sidebar's file search) runs ripgrep. `prepare:ripgrep` copies an executable to `resources/ripgrep` for packaged Desktop builds (which exclude `@vscode/ripgrep-*` via `build.files`), using `OHPICHAMBER_RIPGREP` when set and failing if that executable does not run, or otherwise looking for `rg` on `PATH`. A cross-built app for another architecture must set `OHPICHAMBER_RIPGREP` to a binary for that target. The server (`packages/web/server/lib/fs/ripgrep.ts`) looks for ripgrep in this order: staged `resources/ripgrep` in a packaged build, the `@vscode/ripgrep` fallback declared in `packages/web/package.json` when present, then `rg` on `PATH`. Without any of them the search route answers 501 and the file tree says the server cannot search contents.

## Common Env Vars

| Variable | Use |
|----------|-----|
| `OHPICHAMBER_ELECTRON_DEV=1` | Marks the runtime as desktop development mode |
| `OHPICHAMBER_ELECTRON_USE_BUNDLED_UI=1` | Uses staged web assets instead of the HMR dev server |
| `OHPICHAMBER_SKIP_LOCAL_SERVER=1` | Skips the in-process local OhPiChamber server and uses the configured default remote instance; Desktop imports this from the user's login-shell environment, and packaged/bundled UI remains available for connection recovery. The host switcher then lists no Local entry and names the window's address as the current instance. Every start that skips the server, or opens `OHPICHAMBER_SERVER_URL`, says so in `main.log`, because a launcher that inherits these variables leaves no other trace |
| `OHPICHAMBER_HMR_UI_PORT` | Preferred Vite UI port for desktop dev, default `5173` |
| `OHPICHAMBER_HMR_API_PORT` | Preferred API port for desktop dev, default `3901` |
| `OHPICHAMBER_ELECTRON_REMOTE_DEBUGGING_PORT` | Development only: opens Chromium's DevTools protocol on this loopback port so a debugger can attach to the dev window; ignored in packaged builds |
| `OHPICHAMBER_RUNTIME=desktop` | Set by Electron before starting the web server |
| `OHPICHAMBER_TARGET_ARCH` | Explicit desktop package architecture (`x64` or `arm64`); Linux requires it to match the native host |
| `OHPICHAMBER_DESKTOP_NOTIFY=true` | Enables desktop notification flow in the web server |
| `OHPICHAMBER_SKIP_API_COMPRESSION=true` | Defaulted by Desktop to reduce local CPU overhead |
| `OHPICHAMBER_STARTUP_PERF=1` | Enables privacy-safe startup phase timings in Desktop/server logs; disabled by default |
| `OHPICHAMBER_DESKTOP_USER_DATA_DIR` | Test hook used by `profile:startup`: moves the Electron profile (single-instance lock, Chromium caches) so a measured launch does not share it with the installed app |

## Native Features Owned Here

- Floating Mini Chat windows. Each new one opens pinned on top of other
  windows; its pin button unpins that window only, and nothing is persisted.
  The window is shown the moment it is created, in the theme colour
  (`resolveSplashBackgroundColor`, as the main window), and its document
  paints into it; it does not wait for `ready-to-show`.
- Quake Mode (`quake-mode.mjs`, `desktop_*_quake_mode*` IPC): global hotkey (``Ctrl+` `` by default) toggles the main window between hidden and a top-attached dropdown (default fullscreen, adjustable down to 30%). Startup opens a normal window; closing hides only while Quake Mode is enabled and a hotkey is registered (`__unassigned__` disables fallback). See [DOCUMENTATION.md](./DOCUMENTATION.md#windows-and-navigation).
- Mini Chat loads from the local UI origin in HMR dev and `ohpichamber-ui://` in packaged builds. Native zoom targets the focused window (interface scale in composer; font size in terminal and file editor).
- New Mini Chat windows default to the managed Chats target. Explicit project/worktree drafts retain their target, existing managed chat sessions reopen in their own directory, and the compact header omits project/branch metadata for Chats. Opening a managed draft back in the main window preserves that target.
- Multiple native windows.
- Native notifications. On macOS, viewing a session (the UI's
  `markSessionViewed`: opening it, or returning to the window while it is
  open) removes that session's delivered notifications from Notification
  Center through `desktop_clear_session_notifications`. Main removes only
  notifications it delivered in the current run. A click opens the session
  in the window that shows its instance and raises that window; the
  receiving window is brought forward first only when it already shows the
  same instance, so the local window does not jump in front of a remote one.
- User-confirmed local folder selection. The shared UI supplies the requested directory as the picker `defaultPath`; confirmation is required before filesystem access is retried.
- Theme-file selection uses the local `~/.vscode/extensions` directory when present.
  The local-page-gated `desktop_pick_theme_file` command returns only the selected
  filename, bounded text, and byte size. Its host stays local when the renderer
  connects to a remote API server; remote pages receive no native picker privileges.
- One-click open/reveal/open-in-app actions.
- Desktop host switcher and deep-link imports.
- Local and remote instance handling. The switcher lists Local only with the origin main reports for the local server, never with the page's own origin. A window can show another instance's own page, for example after a connect link redirects to that server. Such a page cannot switch to Local in place, because the local server answers only the app's own origins and the local token stays with local pages. The switcher asks main through the remote-safe `desktop_switch_to_local`, and main loads the Local UI into the main window the way `ohpichamber://host/local` does. The command acts only for the main window, because other windows keep the runtime they were opened with. Everywhere else it returns false and the switcher switches in place.
- Which instance a new window opens on. The main window and the menu New Window open the default instance: on launch the renderer reconnects a relay-capable default host (`restoreDesktopRelayRuntime` with no target). A window opened for a specific instance (the switcher's "Open in new window", a host deep link, Mini Chat) is marked with `--ohpichamber-explicit-runtime` and keeps that instance. A direct instance arrives as an injected endpoint and skips the restore; a relay-capable one arrives as `--ohpichamber-relay-host-id`, and the renderer connects it with `reconnectActive`, because boot already set that host's runtime key and a plain restore would treat the window as connected. Mini Chat passes the parent's runtime key, so main resolves a relay-capable parent to its host id. Windows opened for a configured host carry the host's id as a tag (`__ocHostWindowId`), and the renderer reports its live runtime key to main at boot and on every switch (`desktop_set_window_runtime_key`), so `openHostWindow` finds the window to reuse by the live key first and the tag second: a link or notification click for a host that is already open lands in that window instead of opening another.
- SSH host import, connections, logs, and port forwarding.
- Managed SSH Hosts require OhPiChamber and its Node/Bun runtime. Remote discovery and installation resolve OhPiChamber, Bun, and npm from the user's home, XDG cache, and nvm locations; startup preserves those runtime paths and uses the same SSH authentication, password-protected network binding, and credential cleanup rules. This native SSH path does not apply to Web/PWA, hosted mobile, or Capacitor clients.
- SSH uses OpenSSH ControlMaster on macOS/Linux. Windows uses independent hidden OpenSSH processes for setup commands and each long-lived forward because Win32 OpenSSH does not support ControlMaster reliably.
- With ControlMaster, every forward, the main one included, is added with `ssh -O forward`: the master holds the listener, and that command's exit status is the answer. A `-N -L` client through the master would open a remote login shell and exit with that shell's status, which says nothing about the forward. The connection monitor then watches the local port and the master.
- A managed SSH instance runs one server per remote host. The server outlives the SSH session by default (`keepRunning`), so every connect first asks the remote CLI (`ohpichamber status --json`) what is already running and reuses a server that fits the instance's password. `/api/system/info` is public, so an answer proves nothing about the password: the server has to accept it on `/auth/session`, or have none when the instance has none. An instance without a password starts servers with the `OHPICHAMBER_UI_PASSWORD` the remote login shell sets, so a protected server is checked against that one; the probe pipes it to curl on the remote, so the desktop never asks for it and it stays out of command lines. Among the servers that fit, a CLI-started daemon of another app version, or one whose bind address no longer matches the instance's network setting, is stopped and replaced. A registered server that is passed over gets a line in the connect log saying why. Foreground servers and servers with another password are neither reused nor stopped. With `keepRunning` off, disconnecting stops an adopted daemon the same way it stops one this session started. The server is shared by every client that fits it, so that stop also ends it for any other client still connected. Starting a server without this lookup leaks one server process per reconnect.
- Tunnel lifecycle integration through the web server runtime.
- Remote dev-server previews use a direct WebSocket tunnel when the instance has an HTTP address. Relay-only instances keep the encrypted relay transport in the renderer and bridge its raw bytes to the browser panel through a local Electron listener.
- Auto-update checks, downloads, and restart/apply flow.
- Browser keys and mouse buttons for a page in the browser panel (`browser-panel-navigation.mjs`): Cmd+R (Ctrl+R off macOS) reloads the page, with Shift past the cache, and a mouse's side buttons go back and forward in that page's history. A focused page takes the keyboard before the app's shortcuts and menu, so main reads these on the page's own `before-input-event` and `before-mouse-event`. The toolbar's Cmd+R is handled in the renderer (`BrowserPane.tsx`). Off macOS the View menu's Reload still reloads the whole window when the focus is outside the page.
- The browser panel runs in a separate `persist:ohpichamber-browser` session (`browser-panel-security.mjs`, `browser-panel-cookies.mjs`, `browser-panel-navigation.mjs`). Storage clears only via the scoped clear-data command; device, location, and device-picker permissions are denied; clipboard reads require a focused literal `localhost` page; self-signed loopback HTTPS is allowed while external cert errors stay blocked; session cookies receive an expiry before quit; pages see a plain Chrome user agent except Google sign-in hosts (`accounts.google.com`, `accounts.youtube.com`) which retain `Electron/`; and `window.open` popups keep `window.opener` in a sandboxed child window (while `target=_blank` links open panel tabs). See [DOCUMENTATION.md](./DOCUMENTATION.md#browser-panel) for the full invariants.

- The browser panel's page driver (`browser-panel-driver.mjs`) is wired end to end: the agent's browser actions and the Annotate overlay reach it through the `desktop_browser_drive` IPC command, registered with a schema in `ipc-commands-shell.mjs` like every other command. The driver holds each panel page's DevTools session, runs page scripts in isolated worlds of every frame, sends real input events, answers the page's JavaScript dialogs under the agent's policy, and carries the annotation channel. `desktop_browser_stage_upload` writes the bytes of an agent file upload into one random folder per upload under the system temp directory (pruned after a day, capped at 25 MB); the driver's `setFiles` accepts only paths inside that root. Both commands are local-page-only. The desktop diagnostics export (`desktop_collect_local_diagnostics`) completes the trio; see the note above. These three commands existed at the v2.8.1 fork point, were dropped accidentally in the post-fork merge resolutions, and were re-wired rather than deleted because the browser panel, annotation, and diagnostics export are all live, user-reachable features.

## IPC Pattern

`desktop_get_current_window_state` includes the native `visible` boolean, true
only for a shown, non-minimized window. The read-only
`ohpichamber:window-visibility` event carries that same boolean on show, hide,
minimize and restore. Shared quota readouts use it to stop provider refresh in
hidden windows. Focus changes do not change visibility. Chromium's document
visibility is insufficient here because desktop disables background throttling.

On macOS, `ohpichamber:window-resized` asks the renderer to refresh titlebar
geometry after a resize and when the window enters or leaves fullscreen. Native
fullscreen transitions can change the titlebar insets without changing window
bounds.

Renderer code should call the desktop bridge exposed by `preload.mjs`. Do not import Electron from shared UI code.

Add new native capabilities in this order:

1. Add or update the `preload.mjs` bridge only if a new renderer-facing shape is needed.
2. Add the real command handling in `main.mjs` under `ohpichamber:invoke`.
3. Gate privileged commands in main process logic so remote pages cannot access local filesystem or shell capabilities. Every `desktop_*` command declares a zod schema and a `remoteSafe` flag in `ipc-commands-shell.mjs`/`ipc-commands-host.mjs`; the registry (`ipc-registry.mjs`) parses arguments once before dispatch and exposes the remote-safe set that `remote-page-policy.mjs` enforces. A command marked `remoteSafe` takes input from, and answers, another server's page: parse what it stores and strip credentials from what it returns (`remote-page-policy.mjs`). Splash colours, for example, end up in the trusted splash page, and `desktop_hosts_get` hands remote pages the host list without tokens or auth headers.
4. Keep shared UI runtime contracts in `packages/ui` and server/runtime APIs in `packages/web` when the behavior is not inherently native.

## Updates

The desktop app has one update channel: the latest full release of this fork on GitHub Releases, published from `Shizuku-Yume/ohpichamber` (the `github` provider of electron-updater, set in `build.publish` of `package.json`). There is no channel switch and no mirror: a check reads `latest.yml` from the repository's newest release, and Linux reads `latest-linux.yml` or `latest-linux-arm64.yml`.

`applyUpdaterFeed` (`main.mjs`) sets the feed URL before every check. Windows ARM64 builds set electron-updater's `channel` to `latest-arm64`, because the release publishes that architecture's manifest beside `latest.yml`; every other platform reads the default `latest`. `updater-check.mjs` takes electron-updater's verdict instead of comparing versions itself, keeps a downloaded payload across failed checks, and reports missing releases, unavailable manifests and network failures as check errors. Electron is the only updater: the web and CLI update checks are gone.

The shipped OMP SDK upgrades with the app, not via a separate OMP feed. On Windows, writable Linux AppImages and macOS apps in Applications, the app checks for and downloads updates in the background by default. A staged update installs when the user quits or restarts, without interrupting a running session. Uncheck **Automatic Updates** in the app menu to opt out; **Check for Updates** still works. Settings → About shows the installed version and bundled release notes.

Linux `.deb` and `.rpm` installs keep manual updates through the system package manager (`linux-package-install.mjs`), since installing requires elevation. `updater-capability.mjs` refuses an update when the running copy is neither an AppImage nor an installed package.

### Testing the update path without publishing

A build that carries the `OHPICHAMBER_UPDATER_E2E_BUILD=1` marker in its main bundle, run with `OHPICHAMBER_E2E=1` and `OHPICHAMBER_UPDATER_E2E_URL` pointing at a loopback feed, reads that feed instead of GitHub. `scripts/updater-e2e-fixture.mjs` stages and serves it. All three gates are required; the startup log line `updater feed configured { provider: 'generic', target: 'http://127.0.0.1:<port>/' }` is the only proof a run is reading the local feed rather than GitHub. See [`scripts/updater-e2e-fixture.md`](./scripts/updater-e2e-fixture.md) for the fixture steps.

## Logs And Data

Electron uses `electron-log`. In development, console logs are also visible in the terminal. In packaged apps, logs are written through the platform log path for the `OhPiChamber` app name.

Development builds use a separate user data directory named `OhPiChamber Dev`, so dev state does not overwrite normal packaged app state.

## Things To Be Careful With

- Keep desktop-specific code in this package. Do not move OMP/agent backend logic into Electron.
- Use hidden Windows process launches for background helpers. Avoid visible console flashes.
- Keep `ohpichamber`, `bun-pty`, `node-pty`, and native modules external in `bundle-main.mjs`; bundling them can break Electron startup. Keep `early-startup.mjs` external too: the entry and main bundles must share its one instance.
- Keep `entry.mjs` small. Anything imported there delays Electron's `ready`; everything else belongs behind the `main.mjs` import.
- Rebuild native modules after dependency or Electron version changes.
- Test both HMR dev mode and bundled UI mode when changing startup, preload, routing, or packaged asset behavior.

## Quick Checks

`type-check` runs `node --check` over the startup entries
(`entry.mjs`, `early-startup.mjs`, `main.mjs`, `preload.mjs`,
`browser-panel-preload.cjs`) plus `tsc` (`scripts/check-types.mjs`) with
`checkJs: true`, `strict` and `noImplicitAny: false` over every production
`*.mjs`/`*.cjs` in this package plus the `test-support` helper modules
(only the `*.test.mjs` files themselves are excluded). Because the compiler resolves
`ohpichamber/*` imports into the web server's TypeScript sources, `tsc` also
type-checks those transitively imported files as part of the program. They
belong to the web package and are covered by its own strict `type-check:server`,
so diagnostics located outside `packages/electron` are out of scope for this
check: the wrapper fails on any diagnostic inside `packages/electron` and on
any config-level error, and filters the rest.
`lint` runs oxlint with the repository config over the whole package.

```bash
bun run type-check:electron
bun run lint:electron
bun run electron:dev:bundled
```

For full repo validation before shipping:

```bash
bun run type-check
bun run lint
```
