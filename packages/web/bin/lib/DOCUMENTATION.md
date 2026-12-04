# CLI Module Map

This directory contains the non-entrypoint implementation for the OhPiChamber CLI. `packages/web/bin/cli.js` owns source-loader bootstrap and public exports; `cli-runtime.ts` owns command wiring, top-level dispatch, and signal/cancel handling. Domain logic belongs in these modules.
## Entrypoint Boundary

Checkout commands run `bin/cli.js` with Bun, including `start:web`.
Published commands run `build/bin/cli.js`.
Each CLI loads its own sibling server tree, so both paths work without a stale
build entering the development loop.
The package also ships `bin/cli.js` as a compatibility entry for startup
services created before the build directory existed. It forwards execution to
the built CLI so those services survive an upgrade.

- `../cli.js`
  - Loads standalone package aliases and the existing Node source resolver before dynamically importing the TypeScript controller. Emitted builds load the corresponding JavaScript controller.
  - Re-exports public entrypoint helpers without a second command table or signal state.
- `../cli-runtime.ts`
  - Owns package/version lookup, command wiring, top-level errors and signal/cancel state.
  - Injects dependencies into command factories and configures the bundled Bun Agent Service.
  - New domain branches belong in a command or helper module, not in the controller.

## Command Modules

Command modules implement user-facing commands and preserve output contracts across interactive, non-TTY, `--quiet`, and `--json` modes. They should use `../cli-output.js` for presentation helpers and keep safety validation in command logic, not prompts.

- `commands-serve.ts`
  - Implements `ohpichamber serve`.
  - Owns port resolution, log rotation, PID/instance registry writes, foreground/background Host launch, startup summaries, and foreground shutdown behavior. The Host supervises the Bun Agent Service and reports canonical readiness through `/api/agent/v1`.

- `commands-lifecycle.ts`
  - Implements `ohpichamber stop` and `ohpichamber restart`.
  - Owns lifecycle stop/restart semantics, desktop-managed port rejection, unmanaged instance shutdown attempts, PID/instance cleanup, and restart reuse of stored instance options.

- `commands-status.ts`
  - Implements `ohpichamber status`.
  - Formats discovered instances and tunnel readiness/status for human, quiet, and JSON output.

- `commands-session.ts`
  - Implements `ohpichamber session create`, `send`, `fork`, `list`, `status`, and `messages`.
  - Maps CLI options to shared control-service inputs and owns only human, quiet, and JSON presentation.
  - A `--wait` that ends because the session waits for the user exits non-zero, with a line on stderr outside `--json`.
  - Message projection matches Export Markdown semantics: only ordered `text` parts are exposed; tool, reasoning, file, and other parts are omitted.
  - The Host control service (`cli-control.ts` -> `POST /api/ohpichamber/control`) owns create/worktree/prompt orchestration, Host session and control API reads, Goal Mode, wait semantics, and partial failures.

- `commands-schedule.ts`
  - Implements scheduled task status/list/create/run/delete/enable/disable.
  - Maps options to control-service inputs and renders results; project resolution, validation, persistence, and execution remain server-owned.

- `commands-models.ts`
  - Prints default, favorite, and recent model settings.

- `commands-projects.ts`
  - Prints configured project labels, ids, and directories for later control-plane calls.

- `commands-logs.ts`
  - Implements `ohpichamber logs`.
  - Resolves log files, tails recent lines, and follows log output.

- `commands-startup.ts`
  - Implements `ohpichamber startup`.
  - Handles startup subcommand dispatch and presentation around the lower-level startup service helpers.
  - The standalone tarball carries a copy of the SDK and `resources/agent-runtime-index.json` under `resources/`, not the Agent runtime: npm rejects a package that size. Before a server starts, `cli-agent-runtime.ts` installs this version's runtime for the current platform into `<data dir>/agent-runtime/<version>-<platform>-<arch>/` (see `scripts/agent-runtime-install.mjs`: the GitHub release archive or `OHPICHAMBER_AGENT_RUNTIME_ARCHIVE`, size and SHA-256 checked against the index, extracted to a staging directory and renamed into place). A failed install stops the command; no other runtime stands in. At startup `scripts/standalone-loader.mjs` finds that directory and links it and the SDK into the package's `node_modules` (`ohpichamber-sdk`, `@ohpichamber/agent-contract`, `@ohpichamber/agent-service`). The daemon runs under the installed Bun, which ignores `node:module` resolve hooks, so those links are the only resolution a packed install has.
  - Installs a user-level OS service named for the product: systemd `ohpichamber.service`, launchd label `dev.ohpichamber.web`, and the Windows task/wrapper `OhPiChamber`. Older unit names are not migrated.
- `commands-connect-url.ts`
  - Implements `ohpichamber connect-url`.
  - Finds or starts a local instance and prints the browser/connect URL according to the selected output mode.
  - Emits a **pairing v2** link (`ohpichamber://connect?v=2&p=<base64url>`): it creates a one-time pairing session in the shared store (`client-pairing-sessions.json`) and encodes the pairing id + secret + transport candidates. The client redeems the secret over whichever candidate connects first (`/api/client-auth/pairing/redeem`). No standalone token is embedded; the QR itself is the single-use credential.
  - The default form advertises the resolved server URL as a direct (lan/tunnel) candidate and folds in a relay candidate when the host relay is enabled, so one link works on-LAN and off-network.
  - `--relay` adds the relay transport candidate when sharing with a device that is not on the host's network. There is no built-in default relay URL: the endpoint follows `settings.privateRelay.relayUrl`, matching the running host. With no relay URL configured, `--relay` fails fast with a usage error before starting a server, and plain links omit the relay candidate even when `privateRelay.enabled` is true.

- `commands-tunnel.ts`
  - Implements `ohpichamber tunnel` and its subcommands: `profile`, `providers`, `ready`, `doctor`, `status`, `start`, `stop`, and `completion`.
  - Owns tunnel-specific command flow, interactive prompt decisions, managed-local/managed-remote startup, QR display rules, tunnel start/stop API calls, and tunnel profile command handling.
  - Receives `serveCommand` and `stopCommand` by dependency injection from `cli-runtime.ts`.

## Shared Helper Modules

CLI settings saves and read/modify/write updates use the same in-process write
queue. Relay key migration receives that queued updater and rereads strictly;
it never replaces unreadable settings with an empty document.

These modules hold reusable, non-presentational logic for commands.

- `cli-agent-runtime.ts`: first-start download and install of the platform Agent runtime for the npm package, with progress rendering and cancel cleanup. Two starts racing the same install both converge: the early manifest check covers an already-present runtime, and an install result other than `installed` means the concurrent start finished first, so the loser only stops its progress display. Ctrl+C during the download never surfaces an error from this module: the SIGINT handler awaits the registered cancel cleanup and exits 130 itself, so the aborted install stays pending rather than throwing past the handler. After any install, the caller re-resolves and adopts the runtime even when this process did not install it — a concurrent start's runtime still has to be linked into this process — and re-runs the `omp` launcher install, because the first launcher pass before command dispatch found no runtime to point at. For the same reason `cli-runtime.ts` reads the runtime's Bun path at each use instead of caching it at module load: a first start installs the runtime after the module was evaluated.
- `cli-args.ts`: argument parsing, defaults, help text, completion script generation, and typo suggestions.
- `cli-errors.ts`: CLI exit codes and typed tunnel CLI errors.
- `cli-paths.ts`: data, run, log, settings, tunnel profile, and managed-local config paths.
- `cli-settings-accessors.ts`: minimal `settings.json` read/write for CLI contexts that must not load the full web settings runtime (`connect-url` relay identity resolution). Mirrors the settings runtime's atomic tmp+rename writes, strict reads that throw on corrupt payloads, and `0600` file mode. Strict reads gate relay identity regeneration so a read failure cannot mint replacement keys that change `serverId` and orphan paired devices or push bindings.
- `cli-process.ts`: PID files, instance registry files, process identity checks, runtime metadata checks, and process termination helpers.
- `cli-lifecycle.ts`: instance discovery, live health probing, attachability checks, provider discovery, and status aggregation.
- `cli-http.ts`: HTTP helpers for health checks, shutdown requests, JSON API calls, tunnel provider fetches, and system info fetches. Owns local desktop bearer auth and managed CLI-instance UI password retry. `requestJson` forwards only `method`, `headers`, and `body` to `fetch` because Bun (used in Docker) treats `session` as its own fetch option and rejects `--session`.
- `cli-control.ts`: sends one typed action request to `/api/ohpichamber/control` and maps HTTP failures to CLI exit behavior without reproducing session, scheduled-task, project-resolution, or wait orchestration. Every session create reserves the provisioning HTTP window (including retries in an existing checkout); an explicit HTTP timeout remains authoritative.
- `cli-shell.ts`: quotes replay arguments for PowerShell on Windows and POSIX shells elsewhere.
- `cli-api-target.ts`: resolves the target runtime for control-plane commands, preferring desktop unless a port is explicit.
- `cli-goal.ts`: shared Goal Mode token-budget validation for session and schedule commands.
- `cli-network.ts`: host resolution, URL building, LAN detection, unsafe browser port validation, and UI password/network exposure checks.
- `cli-ports.ts`: port availability checks and available-port resolution.
- `cli-log-files.ts`: log rotation, tail reads, and file-follow streaming.
- `cli-startup.ts`: native startup service detection, install/uninstall/status helpers, and platform-specific startup command execution.
  - Resolves a pnpm global store entrypoint back to the stable `node_modules/ohpichamber` link when present. When started through pnpm 11+'s `global/v11/<hash>` link, keeps the unresolved link path so upgrades do not leave the unit pointing at a deleted version directory.
  - On Linux, `startup enable` restarts the unit after rewriting it (`enable --now` alone leaves a running unit active); macOS reloads with `kickstart -k` and leaves `ProcessType` unset so launchd does not force background-tier scheduling. Re-running `startup enable` replaces an existing plist.
  - Environment snapshots drop variables recorded in `OHPICHAMBER_INJECTED_ENV` (`server/lib/injected-env.ts`), keeping user exports while stripping instance flags and UI passwords; `cli-args.ts` applies the same record to the `OHPICHAMBER_UI_PASSWORD` default.
- `cli-tunnel-profiles.ts`: tunnel profile normalization, token resolution/redaction, profile storage, migration, file-permission warnings, and managed-remote pair persistence.
- `cli-tunnel-utils.ts`: tunnel command string builders, TTL parsing/formatting, and replay command helpers.
- `cli-omp-command.ts`: first-run install of the terminal `omp` command for the npm package. Runs before command dispatch (after `--version`/`--help` exit); writes only a user-owned PATH launcher through the Host `omp-command` module, never overwrites a foreign file, and never aborts the requested command. Notice output follows `--quiet` (suppressed), `--json` (stderr), and human (status line).
- `cli-tunnel-capabilities.ts`: built-in tunnel provider capability fallbacks used when a live server cannot provide tunnel metadata.

## Placement Rules

- Add new CLI commands as `commands-*.ts` modules and wire them from `cli-runtime.ts` (`cli.js` only bootstraps source resolution and re-exports).
- Add reusable logic to the narrow helper module that owns the domain. Create a new helper module before mixing unrelated domains into an existing one.
- Keep command modules responsible for user-visible behavior and output across interactive, non-TTY, `--quiet`, and `--json` modes. Keep helper modules output-free unless dedicated to CLI rendering.
- Prefer dependency injection from `cli-runtime.ts` for cross-command behavior.
- Do not import `cli.js` or `cli-runtime.ts` from modules in this directory; dependency direction is `cli.js` -> `cli-runtime.ts` -> command modules -> helper modules.

## Verification

For CLI behavior changes, run the focused CLI suite from `packages/web`:

```sh
bun run test -- bin/cli.test.js
```
