# Host terminal `omp` command

## Ownership

This module owns the install state of the terminal `omp` command that runs the
app's bundled OMP runtime: where the launcher lives, which file the app may
write or remove, when an upgrade rewrite happens, and how the launcher's own
deferral contract is rendered. It is strict TypeScript compiled to ESM with no
host or transport coupling: callers in Electron startup, the npm CLI and the Host
route supply every host fact through the context object.

It does not own the desktop Settings row, the authenticated Host route, the
npm CLI first-run flow, Docker image PATH, or the Electron runtime staging
that copies the runtime into the user data directory. Those callers import
this module; the staging copy itself is prepared by
`packages/electron/scripts/prepare-agent-runtime.mjs` and materialized by
Electron or CLI startup code.

## Contract

Context passed to every function:

```js
{
  platform: process.platform,
  env,                              // the relevant environment (usually process.env)
  homeDir,                          // the user's home directory
  runtime: {
    bunPath,                        // absolute path of the bundled Bun
    cliEntry,                       // absolute path of the bundled OMP CLI entry (cli.js)
    version,                        // OMP version, e.g. "19.2.1"
    id,                             // runtime identity, e.g. "omp-19.2.1-bun1.4.5"
    stable,                         // true when bunPath/cliEntry are stable install-tree
                                    // locations (npm package, Docker image); false/unset
                                    // for packaged desktop resources
  },
  appUpdateMessage,                 // optional override for the update interception line
  runWindowsCommand,                // optional injectable Windows process runner (tests)
}
```

`getOmpCommandState(ctx)` resolves to one of:

| state | meaning |
|---|---|
| `installed` | our launcher is present, current, on PATH, and no other `omp` shadows it |
| `outdated` | our launcher exists but must be rewritten: the marker version or template generation is older, the runtime id changed, or the runtime paths it would reference no longer exist |
| `absent` | no launcher and no other `omp` anywhere on PATH |
| `other-omp` | another `omp` exists on PATH (with or without our launcher); the terminal belongs to it |
| `foreign-file` | a file exists at our launcher path without our marker; the app never touches it |
| `path-missing` | our launcher is current but its bin directory is not on PATH; `pathHint` carries the line to add |

`outdated` is reported even when the bin directory is not on PATH, because
the rewrite does not depend on PATH and startup must not leave a stale
launcher in place; `path-missing` only describes a current launcher. A
launcher whose marker matches but whose runtime files are gone is `outdated`
too — the marker compares versions, but state validation compares the
referenced Bun binary and CLI entry (inside the completed runtime copy or the
stable install tree) against the filesystem, so a vanished runtime never
passes as a live install.

The result always carries `launcherPath`, `binDir` and `runtimeVersion`;
`installedVersion` when a launcher is present, `otherOmpPath` for `other-omp`,
`pathHint` for `path-missing`.

`installOmpCommand(ctx)` is the explicit user action: it writes the launcher
and clears the user-removed flag, throwing `OmpCommandError` with code
`foreign-file` rather than overwriting a foreign file. `removeOmpCommand(ctx)`
removes only a launcher carrying our marker (a foreign file stays untouched)
and records the removal so startup does not re-add it.

`ensureOmpCommand(ctx)` is the startup path: it installs only when the state
is `absent` and rewrites when `outdated`. It never installs over another
`omp` (`other-omp`), never touches a `foreign-file`, and respects the
user-removed flag (`<data dir>/omp-runtime/omp-command.removed`, written by
`removeOmpCommand`, cleared by `installOmpCommand`).

## Launcher behavior

The launcher is a POSIX sh script at `~/.local/bin/omp` on Linux/macOS and
`omp.cmd` in `%LOCALAPPDATA%\OhPiChamber\bin` on Windows. On POSIX the PATH
entry is a symlink to the real script at `<manager root>/bin/omp`; on Windows
the `.cmd` is written at the PATH entry directly because user symlinks need
privilege. At runtime it:

1. Guards against recursion: copies of the launcher can sit at several PATH
   entries, and each copy defers to the next. The chain carries
   `OHPICHAMBER_OMP_DEFER_DEPTH`; at depth 8 the launcher prints a recursion
   error on stderr and exits 1 instead of exec'ing copies of itself forever.
   The variable is bookkeeping between launcher copies only: the bundled
   exec path clears it (`unset` on POSIX, `set "OHPICHAMBER_OMP_DEFER_DEPTH="`
   in the `.cmd`) so the agent runtime and any nested `omp` it spawns start
   with a fresh budget instead of inheriting a spent one.
2. Walks PATH for another `omp` executable, skipping itself by canonical path,
   and `exec`s the first one found, passing every argument through — including
   `update`/`upgrade`: when another `omp` exists, that install owns every
   verb, and intercepting the verb first would block the user's own OMP from
   self-updating. The scan disables glob expansion (`set -f` on POSIX) so a
   PATH entry containing `*` or `?` is scanned literally.
3. Only when no other `omp` exists, intercepts `update`/`upgrade` as the
   first argument: prints the app-update message on stderr and exits 1,
   changing nothing. Interception after the defer scan is what makes the verb
   consistent: our launcher answers it, somebody else's launcher answers
   theirs.
4. Otherwise `exec`s the bundled Bun with the bundled OMP CLI entry, so args,
   stdio, TTY, signals and the exit code pass through with no wrapper process
   left on POSIX.

The launcher interception is the primary mechanism and does not depend on
upstream internals. Belt-and-braces underneath it, the install also follows
OMP's managed-install contract (`src/cli/managed-install.ts` upstream):
`manager.json` (`{"manager": "ohpichamber", "name": "OhPiChamber"}`) in the
manager root two folders above the real launcher script, so even if upstream
`omp update` is reached through the bundled runtime by another path, OMP
itself answers "installed and kept up to date by OhPiChamber; update it from
OhPiChamber." — verified live against OMP 19.2.1. On Windows the real `.cmd`
sits at the PATH entry rather than behind a symlink, so upstream's realpath
never reaches the manager root; the interception in the script itself covers
the verb there, which is exactly why the launcher carries it.

All substituted values are shell-escaped at render time: POSIX values are
single-quote wrapped with `'` escaped as `'\''`, and the Windows template
escapes the batch metacharacters `%^&|<>()` in the update message and
quote-doubles paths, so no message or path containing backticks, `$`, quotes
or spaces can execute as shell syntax.

The second line of every launcher carries the ownership marker
`ohpichamber-omp-launcher runtime=<id> version=<version> template=<generation>`,
prefixed by `#` on POSIX and `rem` in the `.cmd`. Only files with a parseable
marker in their first eight lines count as ours. The template generation is
the content version of the launcher itself: when the templates change in a
way existing installs must pick up, the generation is bumped and every
previous-generation launcher counts as `outdated` even at the same runtime
version. Generation 1 is the generation before the token existed, generation
2 introduced the token, generation 3 dropped the defer-depth variable from
the bundled exec environment.

## Runtime location

The launcher never points into an AppImage mount: the copy-under-user-data
scheme was chosen by measurement (recorded in the effort evidence). Electron
materializes a versioned copy at `<data dir>/omp-runtime/versions/<runtime-id>/`
with `materializeOmpRuntimeCopy` in `packages/electron/agent-runtime.mjs`: the
staged `cli` payload, the pinned Bun, and the payload's dependency packages,
copied so shared content exists once and no reference back into the packaged
resources survives. Older version directories are pruned when a new copy
lands.

Which paths the launcher references is decided at render time:

- When the versioned copy is **complete** — its `.copy-complete` marker (the
  materializer's last write), the Bun binary and `dist/cli.js` all present —
  the launcher references the copy. A copy without the marker is still being
  written or was interrupted and is never referenced.
- Otherwise, when `ctx.runtime.stable` is true — the npm package's staged
  runtime, the Docker image: install-tree locations that survive restarts —
  the launcher references `ctx.runtime.bunPath`/`cliEntry` directly.
- Otherwise the runtime is a packaged desktop resource tree whose paths can
  be an AppImage mount, and rendering must not happen: `installOmpCommand`
  and `ensureOmpCommand` throw `OmpCommandError` with code
  `runtime-copy-not-ready` (the Host route answers 503) instead of writing a
  launcher that breaks on the next launch. The Host route install therefore
  effectively waits for the startup materialization: before it finishes, the
  install refuses; after it, the install writes against the copy.

## Windows user PATH management

On Windows the per-user bin directory only reaches new terminals through the
user `Path` registry value, so install adds it and remove undoes the
addition. The implementation:

- Runs through the injectable `ctx.runWindowsCommand` (the default spawns
  `powershell.exe` with `shell: false`, an argv array, and the caller's env
  merged over the process environment). Tests inject a recording fake. The
  bin directory travels out-of-band in the `OHPICHAMBER_OMP_BIN_DIR` process
  environment variable, never inside the script text or the argv tail:
  arguments after `-Command` are concatenated into the command text, so a
  directory with spaces or `$`/`&` characters passed that way would execute
  as PowerShell syntax. The script bodies are fixed constants; the only
  variation is which mutation branch the constant script carries.
- Reads the raw, unexpanded value from `HKCU\Environment` with
  `DoNotExpandEnvironmentNames` and writes back through the registry API:
  the key is opened writable once, the value kind is read with
  `GetValueKind` (defaulting to `ExpandString` when the value does not
  exist yet), and the joined entries are written with
  `$key.SetValue('Path', $joined, $kind)`, so a `REG_EXPAND_SZ` user Path
  stays `REG_EXPAND_SZ`. `[Environment]::SetEnvironmentVariable` is never
  used: it writes `REG_SZ` unconditionally and would freeze
  `%USERPROFILE%`-style entries into literals.
- Broadcasts `WM_SETTINGCHANGE` after the write through a P/Invoke
  `SendMessageTimeout(HWND_BROADCAST, 0x1A, 0, 'Environment', SMTO_ABORTIFHUNG,
  5000)` rather than the throwaway-`SetEnvironmentVariable` trick (which
  cannot be used because it writes `REG_SZ` values into the user hive) or a
  fire-and-forget `PostMessage` (whose delivery a hung window in another
  session cannot be bounded against). Hung windows cannot stall the install
  beyond the five-second timeout.
- Is additive and idempotent: the mutation happens inside the script on the
  raw entries, our bin directory compares case-insensitively ignoring
  trailing slashes, every other entry is preserved verbatim and in order
  (including duplicates of foreign entries, which are not ours to dedupe),
  a second identical run answers `unchanged` without writing, and removal
  drops only our own entry.
- Refuses only what a PATH entry genuinely cannot carry: a bin directory
  containing `;` (it would split the list) or control characters/newlines
  (they cannot round-trip a registry PATH value), plus a value beyond the
  2048-character per-variable registry limit rather than truncating any
  entry.
- Verifies by re-reading afterwards; a failed verification raises
  `OmpCommandError` (`windows-path-write-failed`). Inside `installOmpCommand`
  and `removeOmpCommand` a PATH failure never blocks the file operation. The
  failure is not silent either: a write that failed cannot reach the
  registry, the post-install state read therefore comes back `path-missing`,
  and the install folds the maintenance error message into the `pathHint`
  text the Settings row already displays, so the user sees both the manual
  remedy and why the automatic update did not apply.

On Windows the PATH answer has two authorities: the process environment
(first) and the user `Path` registry value (probed through the same read-only
script whenever the environment does not carry the bin directory). The
process performing the install predates the registry write and never picks
the broadcast up, so its own `env.PATH` cannot reflect an install that just
landed — but every terminal opened afterwards can, and the registry is the
value they will inherit. A successful install therefore reports `installed`
in the same process rather than staying `path-missing` until restart. A
broken probe never masquerades as authoritative: when the registry cannot be
read, only the environment counts, and a write that genuinely failed still
surfaces as `path-missing` with the annotated hint.

## Update interception messages

`OMP_COMMAND_UPDATE_MESSAGE` is the single default message every surface
shares; surfaces whose update channel differs override it through
`ctx.appUpdateMessage` with the exported constants
`OMP_COMMAND_UPDATE_MESSAGE_NPM` (npm CLI), `OMP_COMMAND_UPDATE_MESSAGE_DESKTOP`
(Electron startup) and `OMP_COMMAND_UPDATE_MESSAGE_DOCKER` (the image, baked
in by `scripts/render-docker-omp-launcher.mjs`). The Host route passes no
override, so a Settings-driven install renders the default message while the
Electron startup ensure renders the desktop one; the two launchers differ
only in that line.

## Docker image launcher

The image's `/usr/local/bin/omp` is not a hand-maintained copy of the
template: the Dockerfile renders it at image build time from
`templates/omp.sh` through `scripts/render-docker-omp-launcher.mjs`, which
substitutes the pinned OMP version into the marker and the image's stable Bun
and CLI paths into the exec lines. The defer scan, recursion depth guard and
update interception therefore cannot drift between surfaces.

## Invariants

- The app never overwrites or deletes a file it did not write. Ownership is
  the marker line, nothing else: renaming, copying or editing our launcher
  keeps it ours only while the marker survives in the first eight lines.
- A symlinked launcher is ours only when the link resolves inside the manager
  root. A marker read through a symlink pointing anywhere else belongs to
  whoever placed that target; treating it as ours would let a planted link
  make the app rewrite or delete an unrelated file, so the state is
  `foreign-file` and every operation refuses it.
- Deferral compares canonical paths, so a PATH entry that is the same file
  through a symlink does not cause the launcher to exec itself; the recursion
  depth guard covers the multi-copy case canonical comparison cannot see.
- Writes are atomic within the target directory (write-temp-then-rename); a
  crashed install never leaves a half-written launcher.
- States are derived fresh on every call; nothing caches the filesystem.

## Host route

`routes.ts` registers the authenticated control surface the Settings row uses,
inside the `/api` auth umbrella every feature route sits under:

- `GET /api/openchamber/omp-command/state` answers the serialized
  `getOmpCommandState` result.
- `POST /api/openchamber/omp-command/install` runs `installOmpCommand` and
  answers the state after the write; a foreign file at the launcher path is a
  409, an incomplete runtime copy a 503 carrying the
  `runtime-copy-not-ready` message, rather than an overwrite or a launcher
  pointing into volatile resources.
- `POST /api/openchamber/omp-command/remove` runs `removeOmpCommand` and
  answers the state after the removal.

All three build their context per request through the injected `buildContext`,
which `host-context.ts` implements from the staged runtime
(`resolveWebAgentRuntime`): the bundled Bun, the OMP CLI entry at
`cli/dist/cli.js` inside the
runtime root, the OMP version from the runtime manifest, the process
environment stripped of launcher-injected variables, and the real user home.
When no runtime is staged (a bare source checkout) or the staged runtime
fails validation — `resolveWebAgentRuntime` throws on a platform/architecture
mismatch or missing payload files — the builder answers null and every
operation answers 503, because a launcher pointing at nothing would be worse
than none. The host-built context carries `runtime.stable = true` only outside
the desktop: the npm package and the image stage the runtime into the install
tree, a permanent location. In the desktop in-process server — signalled by
the injected `OPENCHAMBER_RUNTIME=desktop`, read before the injected variables
are stripped — the resolved Bun lives in the packaged resources, an AppImage
mount on Linux, so the context is not stable and every install requires the
complete runtime copy; a Settings install before the startup materialization
finishes answers 503 `runtime-copy-not-ready` instead of writing a launcher
pinned to the mount. The desktop never uses this builder for its startup
ensure; it passes its own runtime description (without `stable`), so the
desktop launcher only ever references the materialized copy.
