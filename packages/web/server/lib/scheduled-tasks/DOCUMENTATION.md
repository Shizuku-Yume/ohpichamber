# Scheduled Tasks module

Server-owned scheduled task runtime and routes for OhPiChamber-only automation.

## Scope

- Per-project scheduled task persistence is owned by `packages/web/server/lib/projects/project-config.js`.
- Markdown loop discovery/parsing is owned by `packages/web/server/lib/scheduled-tasks/loops.ts`.
- `runtime.ts` composes one task store, scheduler, runner and worktree cleanup journal client per Host runtime.
- The chats scope is owned by `packages/web/server/lib/scheduled-tasks/chats-scope.ts`.
- `service.ts` owns Host composition dependencies shared with routes: settings/projects, project config, scheduler, and authorized workspace-to-project resolution. Session dispatch stays in the Canonical session service.
## Invariants

- `upsertScheduledTask` refuses a task with a name over 80 characters or a
  prompt over 20,000 characters, both counted after trimming. The error names
  the limit and the submitted fields are not stored. A refused update can still
  write task state or reconcile loop files through the scheduler's separate
  sync. A stored task over either limit still lists with its text cut to fit.
- Failed chat creation removes only an empty directory. Non-recursive removal
  preserves any files that appear before cleanup.
- A default variant belongs to the model selected from the same settings scope.
  A project model never inherits the global model's variant.
- Process identity reads return null when the process disappears, including
  between the existence check and native inspection. An unreadable live identity
  throws so cleanup cannot mistake an inspection failure for a dead owner.
- New sessions carry the `scheduled` kind so unattended runs stay out of In work.
- Session creation state is recorded before the running event so a client
  refreshing from that event can already find the session.
- Startup snapshots cleanup recovery records before project sync can dispatch
  newly due tasks, keeping recovery separate from new runs.
- Named-model validation accepts either the catalog's display `id` or upstream
  `modelID` within the selected provider, matching session-route selection.

## Decisions

### Why a refresh keeps a run that is about to start

A run starts up to two seconds after it is due, `computeNextRunAt` skips times
less than five seconds away, and every read of the task list syncs the project
and replaces its timers. A sync in that gap keeps the run that was armed and not
claimed yet (`unstartedRunAt`); computing only the next future run moved a
recurring task to its next time and dropped a one-time task for good.

### Why a one-time task waits for an unreachable folder

A one-time task has one occurrence, so a project whose disk does not answer
(`../directory-reachability`) keeps it armed: `folder-wait.ts` stores the due
time in `state.waitingForFolder`, shows the task as queued with the reason, and
checks again every 15 seconds and after a restart. The occurrence is claimed only
once the folder answers, through the same conditional state write as every run,
so it runs once across restarts, two servers and a folder that comes and goes. A
manual run takes the waiting occurrence. Moving, pausing, deleting or making the
task recurring drops it, and the field is never taken from a client's save, so an
old copy cannot bring it back. A folder that drops after the claim but before a
session exists also returns to waiting. Any other failure uses the task up, and
recurring tasks run at their next time.

### Why target discovery caches directory membership and not each session

Many candidate sessions share directories. Resolving ownership once per directory
avoids hundreds of Git processes while keeping discovery and save validation on
the same server-owned membership rule.

### Why loop names are rejected and not clamped

Storage clamps task names to 80 characters. Rejecting longer loop names keeps
discovery identity keys equal to the stored task names.

Loop sync still cuts a markdown body over 20,000 characters to the limit.
Rejecting the file would make its loop unpausable and give no feedback to the
person saving the file.

### Why loop approval excludes the enabled flag

The approval fingerprint covers the name, schedule and execution that the user
approves. The enabled flag is the value approval gates, so toggling it does not
change the approved definition.

### Why repository scope wins when the project is also the user folder

A loop under the project's own `.agents/loops` remains repository content even
when the same path is discovered in user scope. Keeping that classification
preserves the local approval requirement.

### Why isolation refuses runs before Git route registration

The scheduler starts before Git routes register the worktree bridge. The initial bridge rejects isolation until registration supplies creation and removal, so an early isolated run cannot silently write into the checkout. Removal delegates directly to `removeTaskWorktree`.

### Why knowledge and permission enrollment failures allow dispatch

Missing project background is a smaller loss than skipping the task, so knowledge sync is non-throwing. Permission auto-accept enrollment precedes dispatch to cover the first request; an enrollment failure leaves requests waiting for the user and allows the task to execute.

### Why run selection resolves to concrete prompt options

`resolveRunSelection` reads the project's stored session defaults — already a concrete provider/model — or falls back to the task's own `execution.providerID`/`modelID`, and passes the result into `sessionService.create` and `sessionService.send`. The retired Auto model sentinel never reaches this path: with routing deleted, no default or pinned selection carries the sentinel, so the Host forwards the resolved model to the Agent Service unchanged.
### Why model checks reuse target validation and tolerate paused stale targets

An enabled targeted save reuses its validated directory so the guard and catalog
check read the session once. A paused task with an unresolved target stays
editable; without a target directory, its catalog check stands down. Loop enabling
checks the model before rewriting the file so rejection leaves the loop off.

### Why an unchanged enable request leaves the loop file alone

A loop file can be tracked in Git. A request matching the task's enabled state
preserves both that file and its local approval without rewriting either.

### Why browser capability and follow identity belong to the SSE connection

A desktop shell and a browser tab can share one server while having different
browser capabilities. Each connection records its own capability and identity so
follow requests live exactly as long as the connection receiving their changes.

## Chats scope

Chats (sessions outside any project) can have scheduled tasks too. They are
scheduled like one more project, with four differences:

- **Identity.** The UI and the routes address the scope as `ohpichamber:chats`
  (the UI's `CHAT_DRAFT_PROJECT_ID`). A colon is not a valid Windows file name,
  so tasks are stored under the chats root's path id
  (`createProjectIdFromPath(<chats root>)`, the same id agent memory uses for
  chats). The service maps the public id to the storage id on the way in, and
  `ohpichamber:scheduled-task-ran` events map it back on the way out.
- **One new chat per run.** A project run works in the project path. A chats run
  creates `<chats root>/<yyyy-mm-dd>/session-<uuid>`, the layout the UI uses for
  a new chat, and starts the session there, so each run lands in the sidebar's
  chats section as its own chat. If the session cannot be created, the empty
  directory is removed. The run result carries the directory, so "Run now" can
  open the new chat.
- **No loop files.** The chats root is not a repository. User-scope loops
  already run once per project, so the chats scope never discovers loops.
- **Scope resolution.** `resolveProjectID({ projectId, workspaceId })` maps
  `ohpichamber:chats` to the chats storage id via `chatsScope.toStorageID` and
  resolves `workspaceId` through `resolveWorkspaceScope` (`hostProjectId`);
  unmatched projects or unauthorized workspaces fail with 404.

The chats root is `OHPICHAMBER_CHATS_DIR` (default `<config root>/chats`).
## Cross-instance occurrence claiming

Multiple OhPiChamber server processes can share the same on-disk project config
(for example CLI `serve` on port 3000 and the Electron desktop server on port
57123). Each process keeps its own timers, so without coordination a daily (or
weekly / cron / once) slot would dispatch twice.

Before a **scheduled** run creates a session, the runtime claims the occurrence
in shared project config under the project write lock:

- Writes `state.lastScheduledFor` to the armed `nextRunAt` timestamp and advances
  `state.nextRunAt` to the following occurrence.
- A second instance that loses the claim skips session creation and reschedules
  from the winner's persisted `nextRunAt`.
- Project config writes also take a cross-process `.json.lock` file so the
  read-modify-write is serialized across processes, not only within one process.
- `syncAllProjects` (startup and every full resync) syncs each registered
  project on its own: a project whose config cannot be read or written (a
  broken file, a lock timeout) is logged with its id and skipped, and every
  other project's tasks are still scheduled. Only `listProjects` failing
  aborts the sync as a whole. `syncProject` for one project still throws, so
  a route for that project reports the failure.
- The sharing processes may run different OhPiChamber versions. Normalization
  keeps only the fields a build knows, so every writer persists tasks it did
  not change verbatim from disk and swaps only `state` onto a task whose state
  it updated; a task goes out normalized only when it was deliberately
  replaced (upsert, loop adoption). An older server touching the file after a
  run therefore cannot strip fields a newer build added, such as a task's goal
  or auto-accept settings.
- Lock timeout / filesystem errors on claim, manual-start, or completion state
  writes always release the in-process running slot (via `finally`) and best-effort
  re-arm the **next future** occurrence; they must not leave the task permanently
  "running" or reject unhandled from the queue pump.
- Project write locks release the in-process promise chain even when
  `acquireProjectFileLock` times out, so a later write for the same project can
  proceed after the on-disk lock is cleared (a hung chain would permanently wedge
  every mutating API and strand `runTask` before its `finally`).
- Re-arm helpers only schedule a persisted `nextRunAt` when it is still in the
  future. A past slot (common for `once` after claim, which cannot advance
  `nextRunAt`) falls back to `computeNextRunAt` — which returns null for a
  consumed/past once occurrence — so a losing instance stops instead of
  spinning delay-0 timers against the project lock.
- On claim lock/fs failure, best-effort persist `lastStatus: error` + `lastError`
  when nobody else claimed the occurrence, so a past `once` task is not left
  enabled-but-inert with only a warn log. Recurring schedules still re-arm the
  next slot.
- On completion-write failure after a session already ran, in-memory status is
  set to a terminal value and a single persist retry is attempted so
  `lastStatus` does not stay `running`. Manual `runNow` still returns the
  `sessionID` as a successful dispatch (`ok` follows run status, with
  `persistError` set) rather than a hard 500; the run API and Scheduled Tasks
  UI surface `persistError` as a warning toast.
- The claim predicate rejects a duplicate solely via `lastScheduledFor` within
  slack of this occurrence. It does not consult advanced on-disk `nextRunAt`
  (that field is routinely overwritten by a second instance syncing inside
  `TASK_DUE_SLACK_MS`, including on later days when `lastScheduledFor` is already
  set from a prior claim).
- Claiming always writes `nextRunAt` (including `undefined`) so a past once-slot
  is cleared when there is no following occurrence.

Manual `runNow` does not claim a schedule occurrence. It also runs paused
(`enabled: false`) tasks — that is the point of the button — while scheduled
dispatches still skip disabled tasks, and completion never re-arms a paused task.

## Existing-session tasks

`targetSessionId` sends to an existing session instead of creating one.
`existing-session.ts` validates changed or enabled targets on save, and all
targets on admission and send. A paused task can keep a stale target. The
target must be active and belong to the task project or its linked worktree.
Another registered project owns its exact checkout. Chats targets must remain
inside the chats scope. Missing targets return 404; archived or foreign targets
return 409, including through Run now.

`resolveExecutionDirectory` on the task service returns the project checkout
or Chats root after scope ID normalization. For a target task it reuses
`existing-session.ts` target validation and returns the session's own directory.
The task service uses this directory for named-model catalog checks, so a
target in a linked worktree uses that worktree's configuration.

Target discovery asks the same rule rather than reproducing it:
`POST /api/projects/:projectId/scheduled-tasks/targets/eligible` takes the
candidate sessions the editor already holds (at most 500 per request; the
editor sends larger lists in batches), each with its directory, and returns the
ones whose directory belongs to the task project by `validateTarget`'s rule,
resolving worktree ownership through Git once per directory. Discovery does not
check that a session still exists; that stays with `validateTarget`. The picker filters on that answer, so the renderer's current
worktree topology never decides eligibility, and `validateTarget` stays the
final authority on save, admission and send.

The prompt enters the ordinary server message queue with `scheduledTask`
provenance. One project and task can have at most one waiting prompt. Run now
on an already queued prompt records `skipped` and returns 409 with
`busy: queued`. Admission sets `lastSessionId` to the target. Disable, delete
and retarget cancel waiting prompts, but cannot recall a send already in flight.
Saving an already-paused task with the same target keeps a prompt admitted by
Run now. Cancellation on disable applies only to an enabled-to-disabled change.
Scheduled once tasks are disabled after an admission attempt, including a
failed attempt. An admitted prompt stays queued. Run now can still admit a
paused task.

An overlapping admission attempt records `skipped` before the active admission
records `queued`. A later duplicate enqueue records `skipped` while the earlier
prompt remains waiting. The card shows the last attempt's status in that case.

Reuse status ends at queue send: `queued` becomes `sent`, `failed` or
`cancelled`. The existing task state fields hold the result. There is no
per-run history or assistant-completion tracking. `execution.useDefaults`
leaves the target model and agent unchanged. A pinned selection switches the
requested model and agent before sending. Tasks without a target keep the
new-session execution path below.

Reuse preserves the target's goal and permission auto-accept policy. Task
creation options for these policies are hidden in Existing mode and ignored
by the reuse runtime. Transient queue send failures use the ordinary retry
policy. Only definitive before-send target or task 404 or 409 refusals are
terminal, including removed or retargeted tasks and moved targets. Model or
prompt send errors use the ordinary retry path.

## Slash-command prompts

Slash-command prompts share one parser with the session routes. After trimming
the whole prompt, the first token after `/` names the command. Arguments retain
interior spaces, tabs, blank lines, indentation and CRLF. Only spaces or tabs
after the command token and at most one following line break are removed.

### Why arguments are sliced from the prompt

Slicing preserves instructions and formatting in later paragraphs. Splitting
and rejoining tokens would discard line breaks and collapse argument spacing.

## New-session selection

A task either pins model/variant (`execution.providerID`, `modelID`, `variant`) or sets `execution.useDefaults: true`, which calls `readSessionDefaults(projectID)` at run time (`session-defaults.ts` resolves `project?.defaultModel` and `project?.defaultVariant`, with `agentId: null` and `reasoningEffort: null`). If nothing is set, the Agent Service applies its own defaults.

## Dispatch outcome

A new-session run persists `lastStatus: 'success'` (or `'error'`) after dispatch and emits `ohpichamber:scheduled-task-ran` with that status; task status does not track the session's later completion. Worktree cleanup tracks execution settlement separately.

## Worktree isolation

Project tasks with `runInWorktree: true` create a fresh worktree per run through the worktree bridge (`baseBranch` selects the source ref, defaulting to `HEAD`). Chats and existing-session dispatches do not use isolation; setup commands are excluded. `schedule.create` and `schedule.update` accept `runInWorktree`, `baseBranch`, and `cleanupWorktree`, refusing them alongside `targetSessionId`.

- Project config stores `runInWorktree: true`, nonempty `baseBranch` (max 200 chars, no whitespace; rejected on write, never truncated), and `cleanupWorktree: false`. Omitted fields preserve stored choices.
- A confirmed non-repository runs in the project directory; Git probe failures, an unregistered bridge, or worktree creation failures fail the run before session creation.
- Cleanup defaults on. After dispatch, `waitForRunSettled` polls `sessionService.open(sessionID)` every `1,000 ms` within `maxRunDurationMs` (default 30 min) until `runtimeStatus === 'idle'` (or 404). Cleanup removes the worktree without deleting its current branch, then deletes only the branch captured at creation. Failed session creation rolls back both even with cleanup off. Removal failures log without changing the dispatch result.
- With cleanup off, the worktree and branch stay on disk and `state.lastRunIsolated` / `state.lastRunBranch` record them.

### Why cleanup follows execution separately

`sessionService.send` and `sessionService.control` return before the agent finishes, so cleanup polls `sessionService.open` separately within `maxRunDurationMs` (`1,000 ms` interval). Exceeding the budget logs `cleanup-wait-budget-exceeded` and keeps the journal record for recovery on the next start; `stop()` aborts local waits while keeping the journal.
### Why cleanup has a per-run journal

Before sending the prompt, project config stores a `scheduledWorktreeCleanups`
record with the session id, project and worktree directories, directory identity,
created branch, start time and owning process. Runs of the same task keep
separate records. Deleting a task or removing a project from the registry does
not discard its cleanup records.

Startup scans the project config files and resumes these waits without sending
the prompt again. Another live server's records are left to that server. Stop
aborts local waits while preserving the journal. Failed or timed-out cleanup is
retried on the next start.

Successful removal clears the record. If the user already removed or replaced
the worktree directory, a waiting record is discarded without touching the
replacement or deleting a branch. A short project-locked claim marks physical
removal as `removing`; slow Git operations run outside the config lock.
The finalizer checks the cleanup signal after acquiring the lock and after the
last directory identity read, before physical removal. Cancellation retains the
record and releases any claimed owner for recovery; releasing that claim is not
itself cancelled. Journal clearing also checks cancellation under the lock.

A crash between directory and branch deletion resumes that phase and deletes only the
captured branch, tolerating a branch already gone. It never removes a replacement
directory at the old path.

### Why owners include a process instance

`ownerPID` is paired with `ownerInstance`, a native creation fingerprint from
`process-instance.ts`. Linux uses the boot UUID and `/proc/<pid>/stat` start
ticks; macOS uses the boot-session UUID and the process creation time from `ps`
in UTC; Windows uses the process's UTC creation ticks through hidden PowerShell.
Native commands have a 2-second deadline. No heartbeat or periodic owner writes
are needed.

A matching live instance is skipped with an info log. A dead process or a
different creation fingerprint resumes recovery even when the PID exists.
Unreadable identities retain the record and log a warning. Records without
`ownerInstance` remain recoverable; their PID alone cannot establish ownership.
Startup reads each distinct owner PID once. Only this process's immutable
identity and boot identity are retained beyond that scan; other PIDs are read
fresh before a removal claim.

Linux start ticks are field 22 of `/proc/<pid>/stat`. The process name in
parentheses can contain spaces and parentheses, so parsing starts after the
last closing parenthesis before selecting the start-time field.

### Route error status forwarding

`routes.ts` reads thrown fields through `controlErrorFields`, forwarding `statusCode` only when `Number.isInteger(statusCode)` and falling back to 500 otherwise. Every error response is `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }` — never a bare `{ error }` body. Input validation refusals (`projectId is required`, `task payload is required`, `taskId is required`, `candidates must be an array of at most 500 entries`) answer `400 INVALID_REQUEST` with the validation sentence verbatim in `detail`. Control-layer refusals keep their numeric `statusCode` and carry the refusal sentence verbatim in `detail`, with the problem `code` chosen by status class (`400 INVALID_REQUEST`, `404 NOT_FOUND`, `409 CONFLICT`, `422 UNPROCESSABLE_CONTENT`). The manual-run endpoint's machine fields travel in problem `details`: `details.busy` (`running`/`queued`) and `details.task` — the UI turns a `409` with `details.busy` into `ScheduledTaskBusyError`. Unexpected failures log the real error with `console.error` and answer `500 OPERATION_FAILED` with a fixed category sentence (`Failed to load scheduled tasks` and friends) and title `Host operation failed`; raw exception text never enters the body. The upsert route keeps its message heuristic: a service error whose message reads `required`/`invalid` answers `400` with the message verbatim, anything else is the fixed 500. `POST .../targets/eligible` caps `candidates` at 500 entries and returns 503 if `listEligibleTargets` is unavailable.
## Files

- `runtime.ts`: public contracts, composition and lifecycle. Startup migrates projects, enables scheduling, recovers cleanup records and then syncs projects.
- `task-store.ts`: project paths, in-memory tasks, startup migration, loop reconciliation and schedule sync. Project config remains the durable authority.
- `scheduler.ts`: timers, folder rechecks, queue and running slots (`maxGlobalConcurrency = 4`, `maxProjectConcurrency = 2`). Stop clears timers and queued work without interrupting an in-flight dispatch.
- `task-runner.ts`: admission, occurrence claims, watchdog, one-time consumption, completion writes and their single retry. A completion retry never repeats dispatch.
- `session-dispatch.ts`: authorized workspace selection, isolated or chat directory setup, new session creation, and canonical prompt or goal dispatch. Existing targets still go through `existing-session.ts`.
- `worktree-cleanup.ts`: durable cleanup registration, recovery, settlement polling and cancellation. Stop aborts local waits without clearing the journal.
- `packages/web/server/lib/scheduled-tasks/loops.ts`: discovers `.agents/loops/*.md` (project scope up to worktree root via `../host/shared.js`) and `~/.agents/loops/*.md` (user scope); `syncProject` reconciles loops on startup, list load, save, and delete.
- `packages/web/server/lib/scheduled-tasks/routes.ts`: CRUD, target eligibility, loop-file toggles/deletes, manual runs, status, and `/api/ohpichamber/events` SSE stream.

## Loop file format

Portable, git-commit-able scheduled-task definitions:

```markdown
---
name: daily-digest
schedule: "0 9 * * *"
enabled: true
model: anthropic/claude-sonnet-4-5
agent: plan
timezone: Europe/Kyiv
---
Summarize repository changes since yesterday.
```

Field mapping (`parseLoopDefinition` in `loops.ts` and `packages/ui/src/lib/scheduledTasksApi.ts`):

| Frontmatter | Task field |
|---|---|
| `name` | `name` (required, max 80 characters — longer names are rejected as malformed) |
| `schedule` | `schedule.kind: "cron"` + `schedule.cron` (required, cron-only in the portable format) |
| `enabled` | `enabled` (default `false` — project-scope loops also require local approval, see *Local approval*) |
| `model` | parsed via `parseModelSelector` into `execution.providerID` / `execution.modelID` (required) |
| `agent` | `execution.agent` (optional) |
| `timezone` | `schedule.timezone` (optional, IANA; defaults to the server zone) |
| body | `execution.prompt` (required) |

`thinking_level` and `goalEnabled`/`goalTokenBudget` are not part of the portable
format (UI/JSON-only today); `daily`/`weekly`/`once` schedules remain UI/JSON-only.
Runtime state (`lastRunAt`, `nextRunAt`, `lastStatus`, `lastError`, `lastSessionId`,
`lastDurationMs`, `lastRunIsolated`, `lastRunBranch`) is never written to the markdown file —
it continues to live in the project config state store.

## Loop reconciliation rules

`projectConfigRuntime.reconcileLoopTasks(projectID, loops)` runs inside the
project write lock on every `syncProject` when the project path is known:

- **Identity.** For loop-owned tasks (carrying the `loopFile` marker) identity
  is the loop file path: a loop takes its task over regardless of the task's
  current name, so renaming the loop (the `name` field, or a UI rename) renames
  the task in place instead of leaving a stale duplicate behind. A loop whose
  name matches a JSON task (no `loopFile`) takes that task over instead: its
  schedule/execution/enabled are overwritten from the file while the task's
  `id` and runtime `state` are preserved (markdown wins on conflict).
- **UI-only fields survive adoption.** Execution fields the file format does
  not define (`goalEnabled`, `goalTokenBudget`, `permissionAutoAccept`,
  `variant`) are preserved from the task when a loop adopts it; only fields the
  file defines are re-applied.
- **Deletion.** A task carrying the `loopFile` marker whose loop file is no
  longer discovered (removed or renamed) is unscheduled (removed from the
  config). The marker is persisted in the config file, so removal is detected
  across restarts. JSON-configured tasks without the marker are never removed.
  A task whose loop file still exists but is currently unparseable is KEPT with
  its last good definition — a transiently malformed file (mid-edit, bad merge)
  never deletes a task or its runtime state.
- **Creation.** Loops without a matching task are created under a deterministic
  `loop:<scope>:<name>` id so runtime state survives restarts. At most one task
  is driven per loop file; orphan duplicates of the same file are unscheduled.
- **Scope precedence.** Project-scope loops shadow user-scope loops with the
  same name; among project files the nearest ancestor wins.
- **Malformed files** (missing `name`/`schedule`/`model`/body, invalid cron,
  unreadable) are reported to the scheduler as `definition: null` entries and
  warned about; they never block valid loops in the same or other scopes.
- **Local approval.** A project-scope loop arrives with the repository, so
  `enabled: true` in its file is the author's suggestion. `reconcileLoopTasks`
  keeps it disabled unless the per-machine project config holds an approval
  (`loopApprovals`: file path -> `loopFingerprint`) matching the file's current
  name, schedule and execution. Enabling a loop in the UI (the loop-file
  endpoint) records that approval; disabling withdraws it. A pull that changes
  what a loop runs or when changes its fingerprint, and the loop waits for a
  new approval. User-scope loops (`~/.agents/loops`) need none. A task the
  gate holds back is returned with `loopApproval`: `required` (never enabled
  here) or `outdated` (enabled, then the file changed); the UI explains the
  pause from it. The field is never stored.
- **Agent tool and CLI.** `setEnabled` (behind `schedule.toggle` and
  `ohpichamber schedule enable|disable`) changes a loop task the way the
  Scheduled tasks checkbox does, through the loop file. It refuses (409) to
  enable a paused project-scope loop: the approval is the user's decision in
  Scheduled tasks, never an agent's or a script's. Disabling works for every
  loop.
- **Loop-file mutations.** The loop file remains authoritative. The scheduled-
  tasks UI opens it in the built-in file editor, updates its `enabled`
  frontmatter through the loop-file endpoint, and deletes the file through the
  loop-file endpoint after confirmation. Each mutation reconciles the project.
  The general task deletion API still rejects loop-sourced tasks while their
  file exists; once the file is gone, deleting an orphan task is allowed.

## Public exports (runtime.js)

- `computeNextRunAt(task, nowMs)`
- `formatScheduledSessionTitle(task, nowMs)`
- `createScheduledTasksRuntime(dependencies)` returns:
  - `start()`
  - `stop()`
  - `syncAllProjects()`
  - `syncProject(projectId)`
  - `runNow(projectId, taskId)`
  - `getStatus()`
  - `validateTarget(projectId, sessionId)`
  - `listEligibleTargets(projectId, candidates)`
  - `beforeScheduledTaskSend(scope, capture)`
  - `onScheduledTaskResult(provenance, status, error)`
  - `cancelWaitingPrompt(projectId, taskId)`

## Public exports (routes.js)

- `registerScheduledTaskRoutes(app, dependencies)`
- Registers:
  - `GET /api/projects/:projectId/scheduled-tasks`
  - `PUT /api/projects/:projectId/scheduled-tasks`
  - `POST /api/projects/:projectId/scheduled-tasks/targets/eligible`
  - `DELETE /api/projects/:projectId/scheduled-tasks/:taskId`
  - `PATCH /api/projects/:projectId/scheduled-tasks/:taskId/loop-file`
  - `DELETE /api/projects/:projectId/scheduled-tasks/:taskId/loop-file`
  - `POST /api/projects/:projectId/scheduled-tasks/:taskId/run`
  - `GET /api/ohpichamber/scheduled-tasks/status`
  - `GET /api/ohpichamber/events`

The shared `/api/ohpichamber/events` stream also carries web notifications.
Its connection ownership and browser capability flag stay unchanged. Delivery
and duplicate handling are documented in `../notifications/DOCUMENTATION.md`.
