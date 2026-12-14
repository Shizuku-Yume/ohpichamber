# Projects

## Purpose

Project directory activation and server-owned project config storage. `POST /api/ohpichamber/directory` validates a path, registers it in OhPiChamber's project list if absent, and persists `activeProjectId` and `lastDirectory`. With `{ create: true }`, it creates the directory before validation (including outside the active workspace); if validation or settings persistence fails afterward, the created directory remains on disk.

Each project's personal config lives at `~/.config/ohpichamber/projects/<projectId>.json` (this module is its sole writer):

| Keys | Owner | Reached through |
|---|---|---|
| `version`, `scheduledTasks`, `loopApprovals`, `scheduledWorktreeCleanups` | `project-scheduled-tasks.js` and `project-worktree-cleanups.js` | `/api/projects/:projectId/scheduled-tasks/*` and cleanup recovery |
| `setup-worktree`, `setup-worktree-wait`, `teardownWorktree`, `createWorktreeCommand`, `projectActions`, `projectActionsPrimaryId`, `draftStarters`, `notesTodosInRepository`, `projectPath` | `project-setup-runtime.js` (`readProjectSetup` / `updateProjectSetup`) | `GET/PUT /api/projects/:projectId/config` (`routes.js`) |

Notes, todos, and plans live in `packages/web/server/lib/project-context` (`notesTodosInRepository` switches notes/todos to `<repo>/.ohpichamber/notes-todos.json`, resolved by `resolveNotesTodosFile`, notifying `onNotesTodosStorageChanged` on toggle). Project environment variables/commands live in `environment.json` (`0600`, `packages/web/server/lib/environment`).

Optional team config lives at `<repo>/.ohpichamber/project.json` (`version: 1`; `setupWorktree`, `setupWorktreeWait`, `teardownWorktree`, `projectActions`, `draftStarters`, `plansDir`, and `magicPrompts`, owned by `../magic-prompts`). `GET /api/projects/:projectId/config` returns the merged top-level view alongside separate `shared` and `personal` blocks:

| Field | Merge rule |
|---|---|
| `setupWorktree` | shared first, then personal; personal `setupWorktreeMode: "replace"` uses personal only |
| `setupWorktreeWait` | personal when set, else shared, else `false` |
| `teardownWorktree` | shared first, then personal (`setupWorktreeMode` does not apply so team teardown still runs) |
| `projectActions` | union by `id` (personal replaces same `id`, `hiddenSharedActionIds` dropped); entries carry `source` |
| `projectActionsPrimaryId` | personal only |
| `createWorktreeCommand` | personal only (`''` when unset); replaces `git worktree add` (`../git/DOCUMENTATION.md`) so shared pulls cannot inject machine-specific worktree commands |
| `draftStarters` | union by `type:name`, shared first; entries carry `source` |
| `plansDir` | shared only |

A malformed shared file or a `plansDir` outside the repo sets `shared.status: "invalid"` with `reason` while still serving personal setup.

### Writing the shared file

`updateSharedProjectSetup` (`PUT /api/projects/:projectId/config/shared`) and `updateSharedProjectEntry` (for `magicPrompts`) both take the project write lock (`<projectsDir>/<id>.json.lock`) and write atomically via a temporary sibling.

The Host resolves the checkout to its canonical root and rejects symlinked `.ohpichamber` directories or `project.json` files on read, write, and reset (rechecking after directory creation and using exclusive temp files). Unsafe paths fail as invalid rather than silently acting as empty config.

`updateSharedProjectSetup` replaces supplied setup keys (treating broken JSON as empty for repair, preserving unknown keys), formats with `version` first, updates the writer's `sharedTrustHash` so the writer is not re-prompted (teammates still are), and removes the file (and empty `.ohpichamber` dir) if empty. It refuses a checkout that does not exist. Moving entries between shared and personal writes destination before removing source (`packages/ui/src/components/sections/projects/projectSetupModel.ts`), so a failed second write leaves the entry in both files, never in neither. `updateSharedProjectEntry` never repairs invalid files (`shared_config_invalid`), leaves unknown fields intact, and removes the file if only `version` remains.

### Trust

`trust: { hash, trusted }` guards shared setup/teardown/action commands. `sharedTrustHashOf(shared)` hashes `setupWorktree`, non-empty `teardownWorktree`, and sorted action `{ id, command, runIn }` entries (`null` when empty). `trusted` is true when empty or matching personal `sharedTrust.hash`. Clients record trust with `sharedTrustHash` (`packages/ui/src/lib/sharedTrustConfirmation.ts`); server-initiated agent worktrees skip untrusted shared commands (`worktree-setup.js`) and return them to the caller.

## Modules

- `project-context-id.ts` — maps a session directory to its primary worktree's project-context id via Git `{ root }` (falling back to session directory on Git failure).
- `project-id.js` — `createProjectIdFromPath` / `projectPathFromId` (`path_<base64url>`, matching `packages/ui/src/lib/projectId.ts`) and `projectConfigFileStemOf`.
- `project-config.js` — `createProjectConfigRuntime` composes the public API. All writers in a runtime share a single store and project lock queue.
- `project-config-paths.js` — project ID validation, bounded and legacy config paths, checkout resolution, and shared file containment checks.
- `project-config-store.js` — project file discovery, personal and shared file I/O, atomic replacement, in-process queue and cross-process lock.
- `project-setup-runtime.js` — reads merged setup, updates personal and shared entries, and resolves plans and notes/todos locations.
- `project-task-normalization.js` — validates schedules, execution, task fields, and run state.
- `project-scheduled-tasks.js` — scheduled task CRUD, state claims, loop reconciliation and approvals.
- `project-worktree-cleanups.js` — discovers, journals, claims and finalizes scheduled worktree cleanups.
- `task-text-limits.ts` — enforces 80-char task name and 20,000-char prompt limits on `upsertScheduledTask` (clamping older stored tasks on read).
- `project-setup.js` — sanitizers, `parseSharedProjectConfig`, `normalizePlansDir`, `mergeProjectSetup`, and personal views.
- `routes.js` — `/api/ohpichamber/directory` and `/api/projects/:projectId/config*` (both on `server-frame/core-routes.ts` JSON-body allowlist).

## Invariants

- `project-id`, `project-config`, `project-setup`, `worktree-setup`, `session-directory`, `routes`, and `project-directory-runtime` are TypeScript modules retaining `.js` import specifiers (`contracts.ts` owns setup contracts).
- Project registration uses the settings write queue so concurrent updates preserve other projects and metadata; malformed registries fail without repair.
- Scheduled worktree cleanup records are keyed by session ID, survive task deletion, and recover across config scans even if the project is unregistered (ignoring unreadable files/records without erasing others). Claims/journal updates hold the project lock; Git removal runs outside it. `removing` records hold `ownerPID` and native `ownerInstance` fingerprint (reclaimed only on failure or verified dead instance; unreadable identity fails closed). Finalization checks `AbortSignal` around lock/claim steps and releases ownership on abort without discarding the record (`../scheduled-tasks/DOCUMENTATION.md`).
- Writes are locked whole-document read-modify-writes preserving unknown keys, so a setup update and a scheduled-task update never clobber each other and keys from newer builds survive.
- Lock acquisition waits up to 10 s (`PROJECT_FILE_LOCK_WAIT_MS`, 20 ms retry interval); recovery reclaims dead PIDs (`EPERM` means alive) or locks older than 60 s (falling back to mtime for half-written locks) and unlinks only when the lock file still names the releasing process.
- Shared keys are assigned via `defineOwnEntry` so `__proto__` survives `JSON.stringify` as data.
- Toggling `notesTodosInRepository` delegates to `project-context`'s `switchNotesTodosStorage` under its lock.
- Malformed keys return `400` (`projectSetupPatchToStored`) without modifying disk; well-shaped keys sanitize values.
- Config filenames and sibling folders use `projectConfigFileStemOf`: raw id up to 200 chars, `path_sha256_<hex>` beyond that (preventing `ENAMETOOLONG` with `.tmp-*` and `.json.lock` suffixes while preserving the `path_` prefix for orphan recovery). Legacy long-named files are read when bounded files are absent (treating `ENAMETOOLONG` as missing on the legacy path only) and migrated on next write; legacy 201–255-char folders are merged into bounded folders at startup by `settings/settings-runtime.js`.
- Clients never compose config paths (`packages/ui/src/lib/ohpichamberConfig.ts` uses HTTP across web, desktop, and mobile).
- `OHPICHAMBER_DATA_DIR` relocates project configs; custom roots receive a one-time copy of `projects/`, `themes/`, and `speech-models/` from `~/.config/ohpichamber` (`lib/data-dir-migration.js`).

## Error contract

Route errors use the shared `application/problem+json` Host problem shape (`../shared/http-problem.ts`). Input validation refusals answer `400 INVALID_REQUEST` with the validation sentence verbatim in `detail` (`Path is required`, the `validateDirectoryPath` refusal sentence, `Body must be an object`, and project-setup validation messages, which are fixed safe strings). Unexpected failures are logged and answer `500 OPERATION_FAILED` (`Host operation failed` title) with a fixed category sentence (`Failed to update working directory`, `Failed to read project config`, `Failed to save (the shared) project config`); exception messages never enter the body. A thrown cause that is not object-shaped still escapes through the `TypeError` rethrow to the terminal error middleware.
