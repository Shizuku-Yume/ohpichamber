# Host terminal `omp` command

## Ownership

This module owns the install state of the terminal `omp` command that runs the bundled OMP runtime: where the launcher lives, which file the app may write or remove, when upgrades rewrite it, and how update deferral is rendered. It is strict TypeScript compiled to ESM with no host or transport coupling: Electron startup, the npm CLI, and the Host route pass host facts through the context object.

It does not own the desktop Settings row, the authenticated Host route, the npm CLI first-run flow, Docker image PATH, or Electron runtime staging (`packages/electron/scripts/prepare-agent-runtime.mjs` + `packages/electron/agent-runtime.mjs`).

## Contract

Context passed to every function:

```js
{
  platform: process.platform,
  env,                              // relevant environment (usually process.env)
  homeDir,                          // user home directory
  runtime: {
    bunPath,                        // absolute path of bundled Bun
    cliEntry,                       // absolute path of bundled OMP CLI entry (cli.js)
    version,                        // OMP version, e.g. "19.2.1"
    id,                             // runtime identity, e.g. "omp-19.2.1-bun1.4.5"
    stable,                         // true for fixed install trees (npm, Docker); false/unset for packaged desktop resources
  },
  appUpdateMessage,                 // optional override for the update interception line
  runWindowsCommand,                // optional injectable Windows process runner (tests)
}
```

`getOmpCommandState(ctx)` resolves to:

| state | meaning |
|---|---|
| `installed` | launcher is present, current, on PATH, and no other `omp` shadows it |
| `outdated` | launcher exists but must be rewritten (older marker version/template generation, changed runtime id, or missing referenced runtime files) |
| `absent` | no launcher and no other `omp` on PATH |
| `other-omp` | another `omp` exists on PATH (with or without our launcher); that install owns the terminal |
| `foreign-file` | a file without our marker exists at our launcher path; never touched |
| `path-missing` | launcher is current, but its bin directory is not on PATH; `pathHint` carries the line to add |

`outdated` takes precedence over `path-missing` because rewriting does not depend on PATH. State validation verifies both the marker and that the referenced Bun binary and CLI entry exist on disk. Results always include `launcherPath`, `binDir`, and `runtimeVersion`, plus `installedVersion` when present, `otherOmpPath` for `other-omp`, or `pathHint` for `path-missing`.

`installOmpCommand(ctx)` writes the launcher and clears the user-removed flag, throwing `OmpCommandError` (`foreign-file`) rather than overwriting a foreign file. `removeOmpCommand(ctx)` removes only a launcher carrying our marker and records `<data dir>/omp-runtime/omp-command.removed` so startup does not re-add it. `ensureOmpCommand(ctx)` is the startup path: it installs only on `absent` (unless removed) and rewrites on `outdated`, never touching `other-omp` or `foreign-file`.

## Launcher behavior

The launcher is a POSIX sh script at `~/.local/bin/omp` (symlinked from `<manager root>/bin/omp`) or `%LOCALAPPDATA%\OhPiChamber\bin\omp.cmd` on Windows. At runtime it:

1. Guards against recursion via `OHPICHAMBER_OMP_DEFER_DEPTH`: at depth 8 it prints an error to stderr and exits 1. The bundled exec path clears the variable so nested `omp` processes start with a fresh budget.
2. Scans PATH (with globbing disabled via `set -f` on POSIX) for another `omp` executable, skipping itself by canonical path, and `exec`s the first match with all arguments intact (including `update`/`upgrade`).
3. If no other `omp` exists, intercepts `update`/`upgrade` as the first argument, prints the app-update message to stderr, and exits 1.
4. Otherwise `exec`s the bundled Bun with the bundled OMP CLI entry.

For POSIX managed installs, `manager.json` (`{"manager": "ohpichamber", "name": "OhPiChamber"}`) sits in the manager root two folders above the real launcher script so OMP's managed-install check identifies OhPiChamber; on Windows the `.cmd` sits directly at the PATH entry without a symlink, so the script's own interception handles `update`/`upgrade`.

Substituted values are shell-escaped at render time (single-quote escaping on POSIX; `%^&|<>()` escaping and quote-doubling on Windows). The second line carries `ohpichamber-omp-launcher runtime=<id> version=<version> template=<generation>` (`#` on POSIX, `rem` on Windows) within the first eight lines; current template generation is `3`.

## Runtime location

Electron materializes a versioned copy at `<data dir>/omp-runtime/versions/<runtime-id>/` (`materializeOmpRuntimeCopy` in `packages/electron/agent-runtime.mjs`) and prunes older versions so the launcher never points into a volatile AppImage mount:

- If the copy is complete (`.copy-complete` marker, Bun binary, and `dist/cli.js` present), the launcher targets the copy.
- Otherwise, if `ctx.runtime.stable` is true (npm package, Docker image), the launcher targets `ctx.runtime.bunPath`/`cliEntry` directly.
- Otherwise, `installOmpCommand` and `ensureOmpCommand` throw `OmpCommandError` (`runtime-copy-not-ready`, mapped to HTTP 503 by the Host route) rather than writing a launcher pointing into packaged desktop resources.

## Windows user PATH management

On Windows, install/remove maintain `%LOCALAPPDATA%\OhPiChamber\bin` in the `HKCU\Environment` `Path` registry value via `ctx.runWindowsCommand` (default: `powershell.exe` with `shell: false`):

- The bin directory is passed via `OHPICHAMBER_OMP_BIN_DIR` rather than script text or `-Command` args to prevent shell injection.
- Reads unexpanded values (`DoNotExpandEnvironmentNames`) and writes back via `$key.SetValue('Path', $joined, $kind)` preserving `REG_EXPAND_SZ` (`GetValueKind`, defaulting to `ExpandString`).
- Broadcasts `WM_SETTINGCHANGE` using `SendMessageTimeout(HWND_BROADCAST, 0x1A, 0, 'Environment', SMTO_ABORTIFHUNG, 5000)` so hung windows cannot stall beyond 5 s.
- Comparison is case-insensitive ignoring trailing slashes; other entries and duplicates remain verbatim. Rejects entries containing `;`, control chars/newlines, or totals exceeding the 2048-character registry value limit.
- Re-reads to verify (`OmpCommandError` `windows-path-write-failed` on failure). PATH errors never block the launcher file write; failed registry updates leave post-install state at `path-missing` and fold the error into `pathHint`.
- PATH checks consult `env.PATH` first, then the registry (so an in-process install reports `installed` immediately for future terminals without waiting for process restart; an unreadable registry falls back to `env.PATH` only).

## Update interception messages and Docker image

`OMP_COMMAND_UPDATE_MESSAGE` is the default; surfaces override via `ctx.appUpdateMessage` using `OMP_COMMAND_UPDATE_MESSAGE_NPM`, `OMP_COMMAND_UPDATE_MESSAGE_DESKTOP`, or `OMP_COMMAND_UPDATE_MESSAGE_DOCKER`.

The Docker image's `/usr/local/bin/omp` is rendered at build time from `templates/omp.sh` via `scripts/render-docker-omp-launcher.mjs` so defer scan, recursion guard, and update interception match other surfaces.

## Invariants

- Ownership requires a parseable marker in the first eight lines. Symlinked launchers are ours only if the target resolves inside the manager root; external symlink targets report `foreign-file`.
- Deferral compares canonical paths to skip self-references; the depth guard bounds multi-copy chains.
- File writes are atomic (`write-temp-then-rename` in the target directory).
- State is computed fresh on every call without caching filesystem state.

## Host route

`routes.ts` exposes authenticated control endpoints for Settings:

- `GET /api/ohpichamber/omp-command/state` — returns `getOmpCommandState`.
- `POST /api/ohpichamber/omp-command/install` — runs `installOmpCommand` (`409` on `foreign-file`, `503` on `runtime-copy-not-ready`).
- `POST /api/ohpichamber/omp-command/remove` — runs `removeOmpCommand`.

Route errors use the shared Host problem shape (`application/problem+json` via `problem()` in `../shared/http-problem.ts`): `409` answers `CONFLICT`, `503` answers `OPERATION_FAILED`, and the `OmpCommandError` message sits in `detail`.

`host-context.ts` builds per-request context from `resolveWebAgentRuntime` (returning `null` → `503` if no runtime is staged or validation fails), stripping launcher-injected env vars. When `OHPICHAMBER_RUNTIME=desktop` (read before stripping), `runtime.stable` is false so Settings installs require the materialized runtime copy; Electron startup bypasses `host-context.ts` and passes its own non-stable context.
