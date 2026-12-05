# Agent workflows

## Purpose

A workflow is a JavaScript script an agent writes to fan a task out across child sessions (reviews, audits, migrations, cross-checked research). OhPiChamber runs the script on the Host server so the proposing session stays free. Each run is stored in `awaiting-approval` until the user approves it, and its report is delivered back into the proposing session when the run ends.

Workflow agents nest under the proposing session through `parentSessionId`. The sidebar leaves them out of its subagent rows (one run can start a hundred), keyed on the run records' agent session IDs; the run's chat card and the Workflows panel open them.

The `ohpichamber_workflow` tool is controlled by `agentWorkflowToolEnabled` (`Settings → General → OhPiChamber Tools`, enabled unless `false`; `isWorkflowFeatureAvailable()` returns `true`). When disabled, the Host withholds the tool and UI hides the Workflows surfaces (`packages/ui/src/lib/workflows/availability.ts`).

## Ownership

- `script.ts`: parses `export const meta = { name, description, phases }` and compiles the body (`WorkflowScriptError` on invalid scripts).
- `sandbox.ts`: executes the script in a `node:vm` context inside a `worker_threads` Worker (256 MB heap limit) exposing only `agent()`, `parallel()`, `pipeline()`, `phase()`, `log()`, and `args`.
- `agent-session.ts`: creates each workflow agent as a canonical child session (`sessionService.create` with `parentSessionId: run.parentSessionId` and `agentId: null` at Host admission, ignoring any script `agent` persona while retaining `model`, `label`, and `schema`), prompts once with `sessionService.send`, polls `sessionService.history` for the terminal turn by `runId` (`followUp` for schema retries), interrupts active runs on stop, reads last assistant usage (`readUsage`), and posts completed/failed reports via `postSynthetic`.
- `json-schema.ts`: JSON Schema subset checked for `agent({ schema })` (`type`, `properties`, `required`, `additionalProperties: false`, `items`, `enum`) and contradiction detection.
- `store.ts`: persists runs under `<data-dir>/workflow-runs/`, mode `0o600`, max 100 runs.
- `runtime.ts`: run lifecycle, limits, prompt-keyed replay, report delivery, recovery (`start`/`deliverPending`), and `ohpichamber` / `workflow.*` actions (`executeAction`).
- `routes.ts`: `createWorkflowsModule` and `registerWorkflowRoutes`:
  - `GET /api/ohpichamber/workflows?sessionId=` or `?directory=` (repeatable for project + worktrees)
  - `GET /api/ohpichamber/workflows/saved?directory=`
  - `POST /api/ohpichamber/workflows/start` `{ directory, scriptDirectory?, sessionId?, name, args? }` (starts a saved workflow immediately)
  - `GET /api/ohpichamber/workflows/:runId` (logs, script, args, result)
  - `GET /api/ohpichamber/workflows/:runId/agents/:key` (prompt, schema, result, error)
  - `POST /api/ohpichamber/workflows/:runId/{approve,decline,stop,resume}`
  - Failures answer the Host problem shape (`application/problem+json`): 400 `INVALID_REQUEST`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `CONFLICT` keep the control error's own message, while a resolved status of 500 or above answers `OPERATION_FAILED` with the fixed route fallback sentence as `detail` — never the caught message — and the raw cause reaches the server log once, redacted (see `../shared/http-problem.ts`).
  - `DELETE /api/ohpichamber/workflows/:runId` (finished runs only — a running or waiting run is stopped or declined first; the agents' sessions stay). Cancels the throttled broadcast and emits `ohpichamber:workflow-run-removed`. The agent tool has no delete action: removing a run is the user's call.
- `contracts.ts`: shared runtime and store boundary types.

Tool declarations live in `packages/agent-service/src/worker/host-tool.ts`, action definitions in `../ohpichamber-control/actions.ts`, and `WORKFLOW_GUIDANCE` in `../session-knowledge/runtime.ts`.

## Lifecycle

1. `workflow.run` parses the script (or loads `.ohpichamber/workflows/<name>.js`), saves a run in `awaiting-approval`, and returns `runId` immediately.
2. Approve starts the run (`running`); decline settles it as `declined`.
3. Each `agent()` acquires a concurrency slot (`MAX_CONCURRENT_AGENTS = 8`), creates its child session, persists `sessionId` immediately, and awaits turn completion. State changes broadcast `ohpichamber:workflow-run` (throttled per run at 250 ms).
4. Script return settles as `completed` (`resume: true`); throwing settles as `failed` (`resume: true`); stopping interrupts active sessions and settles as `stopped` (`resume: false`).
5. `deliverReport` posts `<ohpichamber-workflow runId name state>` into `parentSessionId` via `sessionService.send` with `[{ kind: 'synthetic', text }]` only when `report.resume` is `true` (completed or failed runs; declined/stopped reports stay in the run record, because the canonical send always starts a turn and the user is the one who acted). The message carries metadata `{ source: 'ohpichamber-workflow', runId, name, state }`. Completed-run reports cut the result text at `RESULT_CHAR_LIMIT = 50_000` with a pointer to `workflow.result`.

`workflow.status` and `workflow.result` inspect runs owned by the calling session. `workflow.save` writes `.ohpichamber/workflows/<name>.js`.

## Invariants

- No agent-proposed run starts without user approval via `/approve` (unless `startsWithoutApproval` is injected as true). `workflow.resume` restarts only `failed` or `stopped` runs using the already-approved script and args, preserving `agentsStarted` across attempts.
- A workflow agent session cannot propose another workflow (one level of fan-out).
- Limits: max 8 concurrent agents (`MAX_CONCURRENT_AGENTS`), max 200 `agentsStarted` per run across all attempts (`MAX_AGENTS_PER_RUN`; replayed answers do not count — calls still queued when a run stopped do not use up the limit for its resume, since agents count only after acquiring a slot), max 4096 tasks in `parallel()`, max 100,000-char script, max 50,000-char JSON `args` (a run without `args` reads `{}`; `args` may also arrive as a JSON string because a tool-call argument can be stringified, so object/array-looking strings are parsed), max 100 stored runs (finished runs pruned oldest-first; never open runs, the just-saved run, or runs with undelivered reports). Run logs cap at 200 entries (`MAX_LOGS`), each message truncated to 2,000 chars; lightened run summaries expose the last 20.
- `agent()` resolves to response text, parsed JSON (when `schema` is given), or `null` on failure, stop, schema contradiction, or exhausting 3 schema attempts; only a non-string/empty prompt rejects with `TypeError`.
- `parallel(tasks)` runs all tasks through the limiter and maps throwing tasks to `null`. `pipeline(items, ...stages)` chains `(previous, item, index)` per item and short-circuits on `null`/`undefined`.
- An agent's phase is the `phase` option of its `agent()` call, else the last `phase()` the script ran; it moves the run's `currentPhase` when the agent starts, and a phase not in `meta.phases` joins `phases`, so a pipeline that files agents under phases shows progress like a script that calls `phase()`. The phase is presentation only and excluded from the replay key.
- Schema answers come from the `ohpichamber` tool's `workflow.answer` action (`runtime.ts` `answer()`) or bare JSON in the final assistant text (up to 2 `followUp` retries). An accepted `workflow.answer` stands even if the turn later errors, unless the run is stopped.
- Reports mint `messageId` and commit before delivery; `409` and `404` mark the report delivered. Delivery re-checks report identity on every attempt so a concurrent `resume` supersedes older attempts.
- Lightened (settled, persisted) runs keep one character past the preview limit so `truncate` adds its ellipsis exactly when the full text would have; the preview is copied through JSON so a slice of a long answer cannot keep the whole string alive. Settled runs read via `get()` stay whole until the next save lightens them.
- `deliverPending()` waits for recovery to finish (so reports of runs it just settled go too) and can be called again while it runs; one stale run's recovery failure withholds that report without blocking other runs. Restart never reruns agents automatically.
- Interrupting an agent whose session is already gone is logged and ignored; a stop of the run ends every agent at once, so only an agent's own end leaves a log line. A worker that cannot start fails the run — it never stays `running`.
- An agent waits for its turn by `runId` in `sessionService.history` (polled at 1 s); an unknown status is never taken as the turn being over. A prompt is never sent once the run stopped, and one in flight when it stopped interrupts the turn it started.
- `save()` snapshots at call time and chains writes sequentially; failed first saves never publish a run, and failed replacements retain the prior working state. `get()`/`list()` return mutable working objects. Store write and delete failures are never logged inside the store: the rejection propagates to the route, whose `controlErrorProblem` emits the one redacted server log line — the store only warns (redacted) for best-effort prune failures, which have no caller.
- Checkpoints precede worker start, child session creation, and the first prompt; failures before child creation refund `agentsStarted`, and terminal-save failures keep the ended working state visible while withholding the report.
- Deleting a run marks it removed so in-flight saves/deliveries cannot resurrect it, cancels its throttled broadcast, and re-removes after file deletion if a queued save wrote concurrently.
- On startup, `running` runs are recovered as `stopped` unless `ownerPid` is alive in another process whose `ownerStartedAt` matches (Linux `/proc/<pid>/stat` boot ID + start ticks after the final `)`, macOS `ps` UTC start, Windows PowerShell start ticks; `EPERM` counts as alive). Missing `ownerStartedAt` preserves a live PID conservatively.
- Replay keys on `sha256([prompt, options])` plus occurrence index. `Math.random()`, `Date.now()`, and `new Date()` without arguments throw in the sandbox so prompts stay deterministic across resumes.
- Model inheritance uses the proposing session's last assistant `providerId`/`modelId` when `options.model` is omitted. `readUsage` records the agent's last assistant `modelUsed` and `usage` after completion.
- `routes.ts` registers `/api/ohpichamber/workflows/saved` before `/:runId` so Express does not treat `saved` as a run id.

## Decisions

### Why `agentId: null` and `parentSessionId` are used for workflow agents

OMP agent profiles are subagent definitions for the `task` tool rather than root session personas, so workflow sessions enforce `agentId: null` at Host admission (`assertRootPromptAdmission`) while passing `parentSessionId: run.parentSessionId` so sessions nest in the hierarchy.

### Why the sandbox runs in a string-evaluated Worker with `node:vm`

Running scripts in a `worker_threads` Worker with `eval: true` and a `node:vm` context lets the Host terminate infinite loops, cap heap at 256 MB, isolate `process`/timers/network, and load identically from Bun source, `node_modules`, or an Electron `asar` archive.

### Why `deliverPending()` runs after Agent Service startup

`server/runtime.ts` constructs `workflowsModule` once, passes `workflowRuntime` to the control service and feature-route registry, and calls `deliverPending()` after `startAgentService()` succeeds so recovered reports can reach `sessionService`.
