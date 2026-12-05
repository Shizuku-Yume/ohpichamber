# Environment

## Purpose

Manages user-configured environment variables for Host-spawned tools and processes in two layers:

- **user**: configured in Settings → General; applies to all consumers below.
- **project**: configured in Settings → Projects, plus an optional personal command (`direnv export json`, `devenv print-dev-env --json`, or `export`/env lines) whose variables merge under explicit project variables. Applies to Git, terminals, project actions, worktree setup commands, and `/api/fs/exec` in that project and its worktrees.

## Modules

- `variables.ts`: variable name validation (`isVariableName`), command output parsing (`parseEnvironmentOutput`: `devenv`/Nix JSON keeps `exported` entries and strips Nix build-sandbox `HOME`/temp dirs; `direnv` flat JSON; `NAME=value` lines; `env -0`), and `overlayEnvironment` (prepends PATH-like variables ahead of inherited entries and replaces all others).
- `store.ts`: `<dataDir>/environment.json` (`0o600`, atomic writes, single-writer serialized). Unreadable or unparseable existing files throw `EnvironmentStoreError` rather than reading empty so subsequent writes cannot wipe stored values. Patches: string sets, `null` removes, omitted keys stay unchanged. `applyToDirectory(dir, env)` applies the overlay.
- `routes.ts`: `/api/environment` and `/api/environment/projects/:id` (+ `/reload`), on the JSON-body allowlist in `host/core-routes.ts`.

## Error contract

`/api/environment` and `/api/environment/projects/:id` failures answer as `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }`. `EnvironmentPatchError` (invalid patch or variable names) maps to `400 INVALID_REQUEST` with the patch error message as `detail`. `'Invalid project id'` answers `400 INVALID_REQUEST`; `'Project not found'` answers `404 NOT_FOUND`. All other failures map to `500 OPERATION_FAILED` with title `'Host operation failed'` and the fixed per-route fallback sentence as `detail` — never the caught error's message, since fs errors carry absolute private paths; the raw cause is logged server-side once, redacted through `redactGitText` (secrets and credentialed URLs stripped). The fallbacks are (`'Failed to read environment variables'`, `'Failed to save environment variables'`, `'Failed to read project environment'`, `'Failed to save project environment'`, `'Failed to run the environment command'`). Values never enter problem details.

## Consumers

| Process | Variables | Wired in |
|---|---|---|
| Git commands & hooks (excluding `git/network-operations.js`, which uses its own scrubbed environment) | user, command output, project (minus `simple-git` exclusions and repo-location vars) | `git/git-exec.js` `configureGitEnvironment` / `buildGitEnv` |
| Terminal & project actions | user, command output, project | `terminal/runtime.ts` `environmentRuntime` |
| Worktree setup commands | same as Git | `git/worktree-start-command.js` `runWorktreeStartCommand` |
| `/api/fs/exec` | user, command output, project | `fs/routes.ts` `environmentRuntime` |

## Invariants

- **Values never leave the server:** Routes return variable names and the command string, never values. Logs omit values, stdout, and stderr (command failures log only project ID and reason).
- **`forDirectory` never throws:** Broken stores, failing commands, or failed lookups apply whatever resolved and warn once per distinct message.
- **A failed write poisons the store:** when a mutation write fails, the mutation rejects to its caller and the store logs the failure once. From then on every read and mutation throws `EnvironmentStoreError` instead of serving the in-memory cache, because the cache no longer matches what is durable on disk — reporting it as readable would let callers treat volatile state as persisted (it vanishes on restart, and the next process start reads the older on-disk document). Recovery is a process restart after the underlying filesystem problem is fixed.

- **Command failures surface in status:** Non-zero exits, timeouts (`15 s`), oversized output (`4 MB`), or unparseable output apply zero command variables and record `projectStatus` for Settings.
- **User-action gating (`refresh-scope.ts`):** `AsyncLocalStorage` (`runAsUserAction` / `isUserAction`) ensures environment commands run only on user-initiated actions (Git mutations, terminals, project actions, non-cacheable exec, Settings Reload), never on background polling (e.g. Git status). Results cache for `5` minutes (stale cache returns immediately while refreshing in the background); editing project settings invalidates cached/in-flight runs.
- **Personal command only:** Commands are read solely from `environment.json`, never `.ohpichamber/project.json`, so cloned repos cannot inject commands.
- **Git protections:** `EDITOR`, `PAGER`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`, `GIT_CONFIG_*`, and repository-location variables (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, ...) are stripped from Git overlays; `GIT_TERMINAL_PROMPT` stays `0`.

## Runtimes

Web, hosted mobile, Capacitor, and Electron (in-process server) share the same server runtime and routes.
