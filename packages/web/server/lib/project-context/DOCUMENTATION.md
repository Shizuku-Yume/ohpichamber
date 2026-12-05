# Project Context

Server-owned storage for the Project Notes surface: free-form notes, todos, and
plan markdown files.

The managed Chats root (`~/.config/ohpichamber/chats`) is also a context owner: dated per-session directories beneath it resolve to that root so Notes, Todo, Plans, and pinned knowledge are shared across chats without registering Chats as a user project.

## Ownership

| Path | Owner | Contents |
|---|---|---|
| `<projectsDir>/<projectId>.json` | `packages/web/server/lib/projects` (`project-setup.js` for `/api/projects/:projectId/config`; `project-config.js` for `version` / `scheduledTasks`), shared write lock | worktree setup, draft starters, project actions, scheduled tasks |
| `<projectsDir>/<projectId>/context.json` | **this module, exclusively** | notes, todos, plan manifest |
| `<repo>/.ohpichamber/notes-todos.json` | this module while `notesTodosInRepository` is enabled | notes and todos |
| `<projectsDir>/<projectId>/plans/*.md` | **this module, exclusively** | plan bodies |
| `<repo>/<plansDir>/*.md` | this module (read, edit, delete, move) when team config sets `plansDir` | shared plan bodies |

`<projectId>` uses the bounded stem `projectConfigFileStemOf` (`packages/web/server/lib/projects/project-id.js`: raw id up to 200 chars, `path_sha256_<digest>` beyond that) for both the folder and legacy config lookups to prevent `ENAMETOOLONG`. Nothing outside this module writes `context.json` or `<projectId>/plans/`. Keeping `context.json` separate from `<projectId>.json` prevents unrelated config updates from clobbering notes and todos.

## Storage format

```json
{
  "version": 2,
  "notes": [{
    "id": "", "body": "", "createdAt": 0, "updatedAt": 0,
    "source": "manual | selection | agent",
    "origin": { "sessionId": "", "messageId": "" },
    "planId": ""
  }],
  "todos": [{ "id": "", "text": "", "completed": false, "createdAt": 0, "planId": "", "dependsOn": [""] }],
  "plans": [{ "id": "", "file": "1700000000-title.md", "title": "", "createdAt": 0 }],
  "planSessions": { "<planId>": { "sessionId": "", "linkedAt": 0 } }
}
```

Version-1 string notes convert on read to a single `manual` note (empty strings produce no notes), so readers racing writers see one shape. Legacy `pinned` fields may remain on disk; session attachment ownership lives in session metadata. Notes and todos use separate write routes so todo toggles cannot overwrite half-typed notes.

Plan links store a base filename (`PLAN_FILE_PATTERN`), never a path, keeping references portable and confined to `<projectId>/plans/` (or the shared plans folder). `title` is cached in the manifest for fast listing; `readPlan` returns the title parsed from markdown if they differ.

## Notes and todos in the repository

When personal project option `notesTodosInRepository` is enabled (`packages/web/server/lib/projects`, `resolveNotesTodosFile`), notes and todos live in `<repo>/.ohpichamber/notes-todos.json` (`{ version: 1, notes, todos }`) so Git carries them across machines. Plans, `planSessions`, and legacy migration stay in `context.json`.

- **Personal option**: each machine opts in independently; pulling the file does not change another machine's storage location. Unresolved links to another machine's personal plan stay intact.
- **Switching moves/copies entries under lock**: `switchNotesTodosStorage` runs under the project write lock and commits the option itself. Enabling merges `context.json` entries into `.ohpichamber/notes-todos.json` (by id, moved entry winning), writes the repo file, commits the option, and clears local notes/todos — a failure before the option commit leaves the switch undone and a retry finishes the move. Disabling merges repo entries into `context.json` without deleting the Git-shared repo file. Turning on over a conflicted/malformed repo file fails; turning off ignores malformed repo content so users can switch back. A merge exceeding the 200-note/500-todo caps is refused (`400`).
- **Store tokens (`notesTodosStore`)**: every read returns `<local|repository>:<run-prefix>.<switch-count>`; a whole-list todo write (`PUT .../todos`) carrying a token that no longer matches — including one read before any switch, or before two switches landing on the same store — is refused with `409` so one store's list never replaces the other's. The run prefix keeps tokens from a previous server run from matching.
- **Scoped writes**: each locked write resolves the store once; plan-only writes leave `.ohpichamber/notes-todos.json` untouched, and a notes/todos write touches `context.json` only when plans or `planSessions` changed — an unchanged repository file is not rewritten, so Git shows no diff.
- **Deleting a linked personal plan**: when notes/todos live in the repo, deletion unlinks repo entries in one write, then removes the plan from `context.json` in a second write, then deletes the markdown. A failure mid-sequence still lists the plan, so deleting again completes it.
- **Failure handling**: missing files/keys read as empty; conflicted or malformed JSON (`notes`/`todos` not arrays) fails reads and writes with `500` rather than overwriting disk state.

Switching announces `ohpichamber:project-context-changed` so open panels reload.

## Plan progress

`plan-progress.ts` derives `progress: { done, total }` from ticked/total checklist items in the plan's `## Steps` section alone (ignoring later checklists). Plans missing `## Steps` or unreadable files omit `progress` without failing the list; `knowledge.save` returns a warning when `## Steps` is absent. `createPlanSummaryCache` stats each file and re-parses only when mtime or size changes.

`planSessions` maps `<planId>` to the last session sent via Implement/Improve (`PUT .../plans/:planId/session`, `null` clears, omitted is `400`), preserved when unsharing a `shared:` plan and deleted with the plan.

## Plan links and dependencies

Optional `planId` (notes/todos) and `dependsOn` (todos) are omitted when empty. Omission on create/patch/whole-list writes preserves existing values; `planId: null` clears the link and `dependsOn: []` clears dependencies. The whole-list write resolves omission per todo id, so a client unaware of these fields can reorder without erasing them.

Every todo write validates the full candidate list under the project lock:

- Dependencies must connect todos sharing the same non-empty `planId`; cross-plan moves/unlinks return `400`.
- Self-dependencies and cycles return `400`.
- New `planId` and `dependsOn` targets must exist (`400`); vanished external targets remain tolerated until unlinked.
- Deleting a todo (item route or whole-list `PUT`) or deleting a plan unlinks references and removes deleted dependency IDs in the same write.

## Shared plans

Every `.md` file in `.ohpichamber/plans` (or team-configured `plansDir` in `<repo>/.ohpichamber/project.json`) is listed with `source: "shared"` after personal plans (`sharedPlansDir` is reported). Unclaimed files are addressed as `shared:<file>` and edited raw; `setPlanPinned` returns `404` for them. `sharePlan` moves the file into the shared folder while keeping its manifest ID (`shared: true`); `unsharePlan` moves it back (assigning a manifest ID if needed, colliding names get numeric suffixes, and migrating linked notes/todos/`planSessions`).

## Routes

| Method | Route | Notes |
|---|---|---|
| `GET` | `/api/project-context/:projectId` | full context; missing file is `200` empty |
| `PUT` | `/api/project-context/:projectId/todos` | replaces whole list (requires `store` token if supplied; `409` on switch mismatch) |
| `POST` | `/api/project-context/:projectId/todos` | `201`; `{ text, id?, planId?, dependsOn? }`, inserts open todo before completed |
| `PATCH` | `/api/project-context/:projectId/todos/:todoId` | patches `text`/`completed`/`planId`/`dependsOn`; toggling completion re-buckets; `404` if missing |
| `DELETE` | `/api/project-context/:projectId/todos/:todoId` | `404` if missing |
| `POST` | `/api/project-context/:projectId/notes` | `201`; `{ body, source?, origin?, planId? }` |
| `PATCH` | `/api/project-context/:projectId/notes/:noteId` | patches `body`/`pinned`/`planId`; `404` if missing |
| `DELETE` | `/api/project-context/:projectId/notes/:noteId` | `404` if missing |
| `PATCH` | `/api/project-context/:projectId/plans/:planId` | legacy project pin state (`{ pinned }`); `404` if missing |
| `GET` | `/api/project-context/:projectId/plans/:planId` | `404` when link or markdown missing |
| `POST` | `/api/project-context/:projectId/plans` | `201`; `{ title?, body }`, never accepts a path |
| `PUT` | `/api/project-context/:projectId/plans/:planId` | `{ raw }` document verbatim; `404` when missing |
| `DELETE` | `/api/project-context/:projectId/plans/:planId` | `404` if missing |
| `POST` | `/api/project-context/:projectId/plans/:planId/share` | moves plan to shared folder (`400` without one, `404` if missing) |
| `POST` | `/api/project-context/:projectId/plans/:planId/unshare` | moves shared plan to personal (`404` if missing) |
| `PUT` | `/api/project-context/:projectId/plans/:planId/session` | `{ sessionId }` (`null` clears); `404` if missing |

`server-frame/core-routes.ts` only enables `express.json` for an allowlist of `/api` prefixes, so `routes.ts` attaches its own `express.json({ limit: '1mb' })` middleware (`routes.http.test.js` mounts routes on a bare Express app to guard this). `projectId` must match `/^[a-zA-Z0-9._:-]+$/` (`400` on validation failure, `500` on malformed JSON or I/O errors).

Every error response is `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }` — never a bare `{ error }` body. Route input rejections (`Body must be an object`, `todos must be an array of todo items`, `text must be a string`, and friends) answer `400 INVALID_REQUEST` with the validation sentence verbatim in `detail`. Missing notes and plans answer `404 NOT_FOUND`. Runtime mutation refusals keep their `status` (400/404/409) with the refusal sentence verbatim in `detail` and a matching code (`INVALID_REQUEST`/`NOT_FOUND`/`CONFLICT`); messages reading `is required`/`unsupported characters` without a status answer `400` verbatim. Everything else is an unexpected failure: the real error goes to the server log with `console.error` and the response is `500 OPERATION_FAILED` with a fixed category sentence (for example `Failed to read project context`) and title `Host operation failed` — raw exception text (for example a malformed-file path) never enters the body.

## Invariants

- Plan file identity includes its folder (`personal` vs `shared`).
- `notesTodosStore` tokens include a per-process run prefix and switch counter so tokens from prior runs or earlier switches never match.
- Summary cache leaves file-read errors to callers (missing files clear the summary).
- `sharePlan` moves markdown before updating the manifest (leaving the file visible as `shared:<file>` if manifest write fails). Moved plans with no resolved shared folder are omitted from listings.
- Todo creation honors the panel's displayed `id` when unused so concurrent checks resolve against the created row.
- Missing files are empty data; unparseable JSON fails with `500`.
- Writes serialize per project via an in-process lock and land atomically (`temp` + `rename`). `readContext` never acquires the lock (mutators call it while holding the lock, so locking there would deadlock); the legacy migration it may trigger is safe unlocked because both writes are atomic renames of identical content.
- Plan creation writes markdown before the manifest entry; deletion removes the manifest entry before the file.
- Plan updates persist raw markdown verbatim (preserving formatting and keeping the stable filename, which is the identity behind the link) and refuse (`404`) to recreate a file deleted underneath an open editor.
- Note patches touch only supplied fields; bodies are clamped and never blanked.
- Panel todo toggles/adds/deletes mutate individual items against on-disk state; only reorders and "clear completed" send whole lists.
- Agent tool writes pass `expectedBody` / `expectedRaw` (`409` on mismatch); panel saves overwrite unconditionally.
- Notes are capped at 200 per project (`400` above limit). Malformed individual entries are dropped without failing the context read.

## Legacy migration

On the first read without `context.json`, legacy `projectNotes`, `projectTodos`, and `projectPlanFiles` keys are moved out of `<projectId>.json` (preserving all other keys), converting plan paths to base names (copying external files into `plans/` or dropping missing ones) and deleting legacy keys only after `context.json` is durably written.

## TypeScript and cross-module contracts

- `contracts.ts` owns stored/public shapes and injected FS dependencies; Zod transforms sanitize malformed entries on read.
- `saveTodos` validates `store` strictly against `current.notesTodosStore` in the runtime rather than coercing route inputs.
- In `packages/web/server/lib/settings/settings-runtime.ts`, project-id migration runs `mergeProjectContextFiles` before `moveDirectoryContents` so existing `context.json` files merge by identity (notes and todos by id, plans by id or file) rather than being discarded. `mergeProjectContextFiles` does not convert version-1 string notes — that conversion belongs to this module alone — and `mergeProjectConfigData` merges unmigrated legacy keys in `<projectId>.json` so the migration above picks them up afterwards.

## Tests

- `runtime.test.js` — storage, sanitization, migration, locking, plan lifecycle, repository notes and todos.
- `routes.http.test.js` — status codes, payload validation, error surfacing.
