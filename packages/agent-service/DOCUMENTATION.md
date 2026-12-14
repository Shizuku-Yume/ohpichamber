# Agent Service

Internal design, runtime invariants, and boundary rules for `@ohpichamber/agent-service`.

## Provider account selection

Account selection persists in `ohpichamber.defaultCredentials`: an explicit `null` selects automatic native resolution; only an absent key falls back to the stored provider credential ref. Account creation and OAuth commit preserve existing selection. Automatic and pinned mutations share the catalog commit and rollback path: removing an active explicit pin writes `null` before deleting the credential, a metadata write failure leaves the credential untouched, and a credential delete failure restores prior metadata (including an absent default-map key). References are stable opaque tokens, so the file's entries never change when a credential moves namespaces.

Roster responses keep the strict `{ revision, providerId, accounts }` shape with `active` set to the explicit pin or stored-credential fallback. The `account-selection` read reports explicit pin state and any non-stored winning auth source through `selectionOverriddenBy`. Automatic resolution delegates to native `ModelRegistry` and its limits/backoff; `sessions.release` clears a session's prior explicit OAuth pin from memory and persistent affinity before unbound resolution, while changing the explicit account updates the pin via `sessions.pin`. Provider auth credential refs remain readable by private quota, TTS, and routing callers independently of account selection.

## Host tools and internal URLs

The worker registers the tools the Host tool table (`@ohpichamber/agent-contract` `host-tools.ts`) declares — `ohpichamber`, `web`, `ohpichamber_knowledge`, `notify`, `ohpichamber_usage`, `ohpichamber_actions`, `ohpichamber_render`, `ohpichamber_secret`, `ohpichamber_workflow` — in `worker/host-tool.ts`. The table is the single owner of each tool's agent-exposed actions, settings key, default polarity, and description: `host-action-protocol.ts` validates its literal action enums against the table at module load, so a table edit that forgets the schema fails fast, and the worker schema can never again drift ahead of or behind what the Host exposes. Enablement arrives as tool-named booleans in worker bootstrap and settings updates; there is no legacy settings-name remap.

- **`ohpichamber_usage`**: Exposes only `usage.read`. Disabled by default, gated by `agentUsageToolEnabled` on worker setup and settings updates, and re-checked at the Host dispatch boundary. Returns the versioned usage card envelope without account labels or credentials. `ohpichamber` also admits `session.track` and `session.markDone`, enforced by canonical session eligibility, Host metadata, and worktree pin owners.
- **`ohpichamber_actions`**: Exposes `actions.list`, `actions.run`, `actions.logs`, and `actions.stop`. Disabled by default, gated by `agentActionsToolEnabled`, and re-checked both in `featurePolicy` (`ohpichamber-control/service.ts`, returning 403 before session-scope resolution) and in `project-actions.ts`. Uses `approval: 'exec'`, so default `write` mode prompts unless an allow policy or session allowance covers it. Runs start as session-owned project-action terminals in the actions menu; runs started by another owner are never stopped or replaced, and archiving or deleting the session ends its runs. The tool description itself steers the model to `actions.run` because workers have no per-context host-tool instruction injection.
- **`ohpichamber` and `ohpichamber_render`**: `agentScriptWaitsEnabled` controls whether script-wait syntax is included in the `ohpichamber` tool description. `ohpichamber_render` sends `toolCallId` so a waiting page can be answered and returns the answer under `details.ohpichamber` (hoisted to the result's top level for the render card).
- **`ohpichamber_secret`**: Registers with `policy: 'allow'` so OMP's generic wrapper does not prompt twice; `secret.run` checks the quoted command against the session's native bash policy (403 on deny) and raises a user approval card for that exact command before calling the private Host action channel. The Host collects and injects values directly into the child environment; submitted secrets never enter the worker, SDK transcript, or canonical tool result. `secret.request` refuses file mode, and `secret.forget` clears Host memory leases. `hostActionTimeoutMs` exempts only `secret.run` from the 2-minute IPC deadline (Host command execution is capped at `SECRET_RUN_MAX_TIMEOUT_MS` 10 minutes); abort, disconnect, or shutdown cancels pending actions.
- **Internal URLs**: Native `read` targets may use OMP internal URLs (`agent`, `history`, `local`, `proc`, `skill`, `help`, `mcp`, `omp`, `issue`, `pr`, etc.) resolved inside OMP's router with no Host allowlist; `artifact://` is not allowed, and spilled output uses `local://N.log`. Native `write` may target `local://` (where Plan mode drafts `local://<slug>.md`), gated by the session's approval mode. Native `wait` observes only the current session's async jobs.

## Projection validation and external MCP

The journal includes the worker's latest loop state in recovery snapshots so client reloads keep an active loop's stop control. Loop state can travel with a new branch seed from the same worker, is not persisted in transcript history, and clears when the worker is unavailable.

Loop iteration prompts (the `/loop` admission prompt and the continuation `WorkerLoopController.handleTurnEnd` schedules behind its timer) admit with `throwOnDrop`, so every admission failure — a busy session, a deselected model, a dropped admission — rejects rather than resolving silently. A rejection ends the loop truthfully: the worker emits `session.updated` with `loop.active: false` and persists a `loop_failed` timeline notice through the projection's `ohpichamber.notice.v1` machinery (the sanitized error travels as the notice `message`, with the failing iteration and error in `details`). A monotonically increasing loop generation invalidates stale continuations when the user stops or restarts the loop: the turn-end handler captures the generation before awaiting the continue-condition evaluation and re-checks it afterwards, so a stop or restart mid-evaluation prevents the superseded iteration from being scheduled, and a late rejection from a superseded prompt cannot kill the loop the user just restarted. Every exit path — the iteration or duration budget at turn end, a halt/error continue-condition verdict, `loop.stop`, the bare `/loop` toggle, and a failed iteration prompt — disarms the controller with the loop: `condition`, `durationMs`, and `startedAtMs` clear with `active`, so nothing armed outlives the loop it belonged to. Without these the loop died silently while `loop.active` stayed true — failure masquerading as authoritative live state.

Unstamped session update/status projections reuse Canonical payload schemas, including revision and live-run refinements; journal stamping adds the envelope and validates the complete event. Projection seeds reuse snapshot state fields without snapshot-only cursor/window checks. Refined schemas are never merged then omitted/picked (rejected by Zod v4).

The Agent Service owns workspace MCP configuration and routes sessionless workspace MCP operations through stateless workers; the catalog coordinator persists workspace configuration.

`WorkerSession.open` starts external MCP configuration off the admission path in the background so slow or unreachable servers do not delay the first prompt. Failures emit `mcp.runtime.failure` diagnostics without failing the worker; successful setup publishes tools via `catalog.updated`. `close()` disconnects the MCP owner before awaiting background setup.

### MCP configuration and credentials

MCP sign-in is a state of the saved configuration, not an install error: the coordinator always sets `MCPApplyResult.outcome`, a `saved-needs-auth` result is returned to the caller, and only a genuinely non-auth failure throws `MCP_APPLY_FAILED`.

User-scope servers live in `~/.omp/agent/mcp.json` using a locked read-modify-write that rewrites only changed projections and preserves native `env`, `headers`, `auth`, `oauth`, `enabledServers`, and shadowed global servers. Label-only edits update `ohpichamber.servers` without changing the native entry; credential-reference edits leave the native entry intact; enable toggles update only the enabled flag and disabled list. Project-only saves never evaluate or touch the user file (a corrupt user file fails only user-scope saves with `MCP_CONFIG_READ_FAILED`). Credential references (`credentialRef`, `headerCredentialRefs`, `envCredentialRefs`) live under a top-level `ohpichamber` key and never store secrets.

- User-file credential references use the workspace-independent namespace `ohpichamber-mcp-user-<reference>`; project-file references use `ohpichamber-mcp-<hash(workspaceId)>-<reference>` and stay scoped to the writing workspace.
- `NativeMcpCredentials.migrateUserCredentials` runs lazily inside the configuration write lock (memoized per worker), migrating workspace-hashed user-file credentials into the user namespace and recording migrated refs in `ohpichamber.migratedCredentials`. Unmigrated refs are never scanned across workspace namespaces.
- Stateless persists resolve every new or modified credential reference from the requesting workspace (403 `UNAUTHORIZED` on failure). Byte-identical unchanged entries whose credential no longer resolves commit alongside other servers and list those entries in `MCPApplyResult.needsCredentialReentry`.

### Stateless probing and MCP OAuth

When no session worker is live, configure/apply runs the stateless `test` probe per enabled server. One classifier, `mcpAuthRequired` (`src/mcp-auth.ts`), decides for both apply paths — so whether a session happens to be open cannot turn an unauthenticated install into a reported failure. It accepts `MCP_AUTH_REQUIRED`, `AUTH_REQUIRED`, `MCP_CREDENTIAL_UNAVAILABLE`, 401/403/`insufficient_scope`/unauthorized/sign-in/auth in code or detail, and a declared `auth: { type: "oauth" }`/`oauth` block, classifying into `MCPApplyResult.outcome` (`applied`, `saved-needs-auth`, `saved-not-connected`). Non-auth failures throw `MCP_APPLY_FAILED` with the probe's error detail; `WorkerMcp.#stage` scrubs credential values given to the transport before details reach catalogs, errors, or toasts.

`CatalogCoordinator.workspaceMcpTools` serves `GET /api/agent/v1/workspaces/:workspaceId/tools` via stateless `discover` handshakes without requiring a live session worker; the newest ready session snapshot may add tools not reported by discovery without replacing discovered entries.

`WorkerMcp` discovers OAuth endpoints via `resolveMcpOAuthEndpointsFromServer` (an explicit `issuerUrl` or `resourceMetadataUrl` takes precedence). `#toOAuthError` preserves non-native `Error` messages and maps rejected dynamic client registration to `MCP_OAUTH_CLIENT_REGISTRATION_REJECTED`. Starting a second flow throws `MCP_OAUTH_IN_PROGRESS` (409); cancelling returns `MCP_OAUTH_CANCELLED`. Post-redirect failures (denied consent, state mismatch, token exchange, expiry) surface once as `error: { code, detail, retryable }` on the next `unauthenticated` `oauthRead`.

## Per-turn diffs

`GET /api/agent/v1/sessions/:sessionId/turns/:turnId/diff` reads OMP's append-only change journal (`changes.jsonl` and gzipped `blobs/` under the root session's artifacts directory) rather than workspace state or tool-history reconstruction. OMP appends one record per successful write by `edit`, `write`, `ast_edit`, `bash`, `eval`, or `task`; subagents adopt the root artifact manager, so one journal covers the whole agent tree of a root session.

- **Turn and agent scoping**: One canonical turn spans one outer run (`agent_end` or fail/cancel settlement, matching cold transcript grouping). Root diffs select records without `parent` inside `[startedAt, finishedAt]` (inclusive; running turns end at now). Child diffs select records where `agent` equals the child's canonical subagent ID; child writes never appear in root diffs.
- **Replay and states**: `src/sessions/turn-diff-core.ts` replays base blobs, delta chains, and `sum` hash checks. Broken chains (oversized, binary, or torn records) publish `incomplete` rows without guessed diffs. Live workers flush the journal append queue before reading; cold roots and child sessions compute supervisor-side without starting a worker.
- **Outcomes**: Always HTTP 200 for in-branch turns (`ready`, `empty`, `unsupported` when mutation `tool_result` evidence exists without matching journal records, or `failed` with path-sanitized errors). The evidence scan is negative-only: successful mutation `tool_result` parts decide `unsupported` over `empty`; positive evidence never reconstructs anything. Turns outside the branch return 410 `RESYNC_REQUIRED`. Writes outside the session workspace are excluded (if all in-window writes are excluded, mutation evidence governs `unsupported` vs `empty`); renames merge only on proved content equality when creation does not precede deletion; files created and deleted within the same turn emit no row (`empty`). Archives include the artifacts directory.

## Agent profile catalog

Agent profile updates preserve unmanaged native frontmatter and the existing Markdown body when the prompt is unchanged. Editing other fields does not overwrite the native model selector list or clear its OMP settings override; only changing the profile model explicitly replaces selectors and clears the override.

## Provider and model catalogs

`GET /api/agent/v1/workspaces/:workspaceId/providers` returns the complete native provider directory (bundled providers, `models.yml` entries, stored credentials, and OAuth providers), reporting credential configuration rather than API reachability. For custom OpenAI-compatible providers, saving a bare origin defaults the base path to `/v1` (also used for unsaved discovery; saved endpoints keep their existing path until re-saved). Open chats pick up edited endpoints on the next idle send. Discovered gateway models parse token limits in order: `limit.context`/`limit.output`, then `context_window`/`contextWindow`/`context_length`/`max_input_tokens`/`inputTokenLimit` and `max_output_tokens`/`max_completion_tokens`/`maxOutputTokens`/`outputTokenLimit`.

`GET /api/agent/v1/workspaces/:workspaceId/models` publishes executable models from `ModelRegistry.getAvailable('all')` (configured providers including keyless `auth: none`, stored/OAuth credentials, and credentials in the Host-authorized directory overlay; ambient Host env credentials are not inherited). Unreadable or malformed config returns `503 SERVICE_UNAVAILABLE`. Catalog listings skip chat-pool models with missing or non-positive `contextWindow` or `maxTokens`, while single-model projections and selections (`publicModel`, `selection`, `configureModel`, `deleteModel`) reject them with `422 MODEL_UNAVAILABLE`.

## OMP behaviour settings

`GET`/`PUT`/`PATCH /api/agent/v1/workspaces/:workspaceId/settings` (and alias `/workspaces/:workspaceId/omp/settings`) share one workspace revision (`PATCH` equals `PUT`). Placement and exposed IDs are defined by `OMP_SETTING_PLACEMENTS` and `OMP_SETTING_EXPOSED_IDS` in `settings-ui.ts` over `orderedSettings()` (`engine`, `owned-by`, and GUI-written `page` placements). Conditional rows evaluate `ui.condition` (`advisorEnabled`, `composerPredictionsEnabled`, `usageAwareFallbackEnabled`, `planModeEnabled`, `planAutosaveEnabled`, `autoThinkingActive`). Writes validate against `Setting.assertWritable` before modifying layers.

Reads call `Settings.reloadFromDisk()`; writes call `Setting.set`/`Setting.unset`, await `Settings.flush()`, and reload with uint64 revision CAS (409 `CATALOG_CONFLICT` on stale `expectedRevision`). After a write, the catalog coordinator replays the persisted changes (stripped of project-shadowed entries and with fallback chains split per entry) to READY session workers via `catalog.settings.apply` (failures emit a worker diagnostic naming setting IDs, never values).

### Persisted-layers freeze and special settings

At session start, a session loads `<agentDir>/config.yml`, `.omp/config.yml`, `.omp/settings.json`, `.claude/settings.json`, and any `--config` overlay natively. Seating the watcher via `Settings.watchWith` arms the session-start persisted-layers pin (`consumePrewarmedNativeRuntime` reloads once before seating):

- Every reload (watch-driven or `reloadFromDisk`) restores the live layer objects so mid-session file edits on disk never reach a running session.
- `#adoptSavedGlobal` returns early without adopting when pinned, because `#stageGlobal` already updated the live layer in memory before `#saveNow` flushed to disk. The file keeps the merger's output — the user's staged values plus whatever else the file held — so an agent-planted config key persists for the next session but never executes in a running one.
- Only `catalog.settings.apply` and `web-search`/`apply` mutate running session workers in memory; all other `config.yml` edits apply only to new sessions.
- Stateless catalog workers never seat a watcher, so `tools.approvalMode` in Settings reflects what a fresh session in that workspace will use even if an open session holds earlier layers.

Additional rules:
- `power.sleepPrevention` configures sleep assertions on the Host running the turn; writes fail when masked by a native config layer or when Linux lacks a system bus.
- `tools.approvalMode` (`sessions:permissions`) soft-pins default `'write'` (`softPinDefault` on `cfgToolsApprovalMode`). Persisted user values win on session start; `Setting.unset` returns to the soft pin; `configured` is true only for a non-default user value.
- `usage:resets` exposes Codex/Claude `autoRedeem*` toggles and reset thresholds; `modelTags` and `modelRoles` preserve project-layer overrides.
- `modelPreset` and `modelPresets` (`owned-by model-roles.section.presets`) expose the named default for **new** sessions and its registry. Selecting or clearing a default never rewrites shared `modelRoles` or `defaultThinkingLevel`, nor does it rebind a running or recorded session. The SDK still resolves an existing session's saved name against the current definition. The workspace catalog previews that new-session default without changing the provider/credential policy.
- A preset takes the whole highest-layer entry (`getOwnedModelPreset`); a workspace override cannot be promoted into shared configuration. Names follow `isValidModelPresetName`. A role omitted from `modelRoles` inherits config, `null` masks the configured selector, and a non-empty string sets it. Optional `defaultThinkingLevel` is `auto` or a concrete `THINKING_EFFORTS` value, not `off` or `inherit`. The editor submits the original record for compare-and-swap; renaming a selected preset moves the default in the same batch, and deleting it clears the default to prevent accidental reactivation.
- Unexposed settings are omitted and refused with `400 INVALID_REQUEST` (or `422` for `isCredential`): `tui-only`, `hidden`, unrenderable `Record`/`Array` engine settings, and `boundary` keys (raw MCP `command`/`env`/`headers`, `auth.broker.*`, `task.agentAccountPools`, `compaction.remoteEndpoint`, `skills.registryUrl`, `dev.autoqa`, `spotlight.experiment.enabled`, and host path keys). `totalCount` counts all OMP settings.

## Run lifecycle, streaming, and notices

`agent_end` settles a canonical run; `agent_pause` ends only an intermediate model loop while the run stays active across retries, queued prompts, and `wakeSources` wakes. Admission checks `AgentSession.isRunActive` and completion awaits `waitForRunEnd()`.

- Historical todo snapshots and tool details normalize `blocked` to `pending`; canonical writes accept only `pending`, `in_progress`, `completed`, and `abandoned`. Todo projection reconciles native state on start, pause, and end as well as tool and turn events.
- `/commit` is excluded from generic headless slash dispatch so Git mutations stay with the Host Git capability.
- Named services project OMP daemon `proc` units using key, PIDs, and hold policy while keeping session-owner checks.
- `/btw` promotion permits only `model_usage` descendants of the captured leaf and passes the current leaf into `branchFromBtw` for CAS; conversational/custom changes, missing ancestors, or active runs refuse promotion.
- Top-level worker sessions initialize with `tuiTranscript: true` (enabling Mermaid, SVG figures, and table auto-charts).
- `WorkerProjection` projects `toolcall_start`, `toolcall_delta`, and `tool_stream_update` into live `part.started`/`part.updated` events (`status: 'running'`, paths redacted via `publicJsonObject`).

### Tool results, step timing, and notices

- Unrecovered assistant `stopReason: error` retains `errorMessage` through `run.failed.error`, turn-diff failed turns, and terminal entries after redacting remembered credentials, custom headers, authorization headers, and private paths; successful retries clear earlier errors, and abort intent takes precedence.
- Each `tool_result` attaches as `<call-part>:result` on the message that authored its `tool_call`. `tool_execution_update` emits live `part.updated` frames; `tool_execution_end` and `toolResult` close it without creating a `system` or separate result message. Failed results set `error` and `errorKind` (`synthetic`, `interrupted`, edit's own `errorKind`, `timeout`, `background-job`, or `tool_error`).
- `metadata()` derives assistant step `timing` (`timestamp`, `ttft`, `duration`/`completedAt`) directly from `AssistantMessage`. Self-prompted continuations (plan/goal) open turns with no authored user message.
- `WorkerProjection` persists timeline notices as `ohpichamber.notice.v1` custom entries and publishes canonical `NoticePart` items: `todo_reminder`, `ttsr_triggered`, `auto_retry_start`, `retry_fallback_applied`, `served_model_mismatch`, and `cache_invalidation`.
- `session.compacted` publishes `method` (`soft-compacted`, `remote-compacted`, `shaken`, `snap-compacted`, `handed-off`), `tokensBefore`, `tokensAfter`, and markdown summaries. `ManualCompactionNoOpError` maps to `422 SESSION_TOO_SMALL`; plan-approval compaction is best-effort.

## Live tool catalog

`GET /api/agent/v1/sessions/:sessionId/tools` queries a live session worker's tools with OMP tiers (`read`, `write`, `exec`) and descriptions. With no live session, `GET /api/agent/v1/workspaces/:workspaceId/tools` queries the workspace worker using `resolveBuiltinToolPlan` to mark unavailable capabilities `availability: false`. The agent profile tool-permissions editor consumes this endpoint to avoid selecting unavailable tools.

## Session relocation and worktree archive concurrency fence

`SessionRegistry.prepareRelocation()` validates worktree leases (`assertWorktreeLeaseAllows`) on source and destination before moving files and installs a relocation fence via `WorkerRegistry.acquireRelocationFence()` under `withLeaseMutation`. While active, overlapping worktree archive lease acquisitions and relocations into/out of leased worktrees fail with `409 COMMAND_IN_FLIGHT`. `finalizeRelocation` holds the fence across subagent file moves; `rollbackRelocation` releases it on failure.

## Parent session linkage

`SessionBootstrap` and `HostSessionBootstrapSchema` accept optional `parentSessionId: EntityIdSchema`. `SessionRegistry` initializes the `SessionJournal` with it, persists it via `references.put()`, preserves it across cold restores and live reopens, and includes it in session listings.

## Fast session creation and deferred worker bootstrap

With `deferred: true` in `HostSessionBootstrapSchema`, `POST /internal/sessions` creates the native session file, stores its reference, initializes its projection, and returns `201 RuntimeSession` immediately while running `admit()` and worker boot in the background. Follow-up runs, mode changes, and branch controls wait on `SessionRegistry.openingPromise(rootSessionId)`.

Post-admission catalog registration failures call `SessionRegistry.registrationFailed(rootSessionId, generation, cause)`, marking the journal `unavailable`, settling active runs as `failed`, and stopping only that worker generation via `WorkerRegistry.stopGeneration(rootSessionId, generation)` under `withRoot`. If the service stops before deferred admission finishes, a later reopen can supply a missing `mcpConfigPath`, while an already-recorded `mcpConfigPath` cannot be replaced.

## Live session reopen

`POST /internal/sessions/:rootSessionId/reopen` restores cold roots for sends, non-abort controls, forks, and branches (reads, abort, steer, follow-up, and rename do not reopen). Canonical routes cache live root confirmation from successful reopens or run acknowledgements and clear it on failed dispatch, reopen failure, delete, relocation, or worker unload; only well-formed `SESSION_NOT_FOUND`, `SERVICE_UNAVAILABLE`, or `SESSION_RESTORE_FAILED` refusals (never `worker_capacity`, `RUN_ACTIVE`, or `COMMAND_IN_FLIGHT`) trigger one reopen-and-retry.

- Live, ready, connected roots return from `SessionRegistry.liveReopenRuntime()` after scope validation without creating a new worker generation; `opening` roots join the in-flight open; cold, `unavailable`, stopping, or disconnected roots go through `admit()` + `reopen()`.
- Reopen may promote a listed native session bound to its workspace, agent-directory owner, and root identity (native children addressed as roots fail with `409 INVALID_REQUEST`).
- Scope mismatches return `403 UNAUTHORIZED` (bootstrap check) or `409 INVALID_REQUEST` (`open()` check); missing references return `503 SESSION_RESTORE_FAILED`; corrupt references return `500 SESSION_RESTORE_FAILED`.
- Native JSONL storage appends timestamped `custom` entries (`ohpichamber.private-roots.v1`, `session_exit`) on open/dispose, so reopen preserves parsed `message` records and projections rather than raw file bytes.

## Permanent session deletion

When a worker is live, deletion verifies the transcript against it, stops it so exit diagnostics cannot recreate files, and then deletes native transcript and artifacts. Cold sessions drop transcript and artifacts directly without booting a worker; `withStoppedRoot` refuses deletion while a worker is registering for that root.

## Durable prompt receipts

`SessionReferences` persists prompt admission receipts in `session-references.json` via atomic temp-file + rename + directory fsync writes, keyed by `${sessionId}:${correlationId}` and validated on load (corrupt rows fail as `SESSION_RESTORE_FAILED`).

- `SessionRegistry.prompt` and streaming steer/follow-up paths persist `rejected` receipts (fixed static detail, never raw `reasonUnavailable` paths/provider text) before returning deterministic pre-dispatch errors, and `accepted` receipts (`runId`, `userMessageId`, and `queuedAt` for steer) before returning worker admission acks. Receipt write failures escalate to `503 SESSION_RESTORE_FAILED`.
- Receipts expire 24 hours after decision (`expiresAt`), pruned lazily on writes and startup, and deleted with the session.
- At admission, only matching-operation `accepted` receipts replay; cross-operation correlation IDs re-enter live admission (without overwriting an existing terminal `accepted` receipt). `rejected` receipts do not block retries and upgrade to `accepted` if a retry succeeds; writes serialize on the document `tail` chain.
- Streaming admissions adopt `correlationId` as the queued `messageId` when supplied. Cold `send` replays reconstruct terminal run state from transcript turns when settled, falling back to `status: "running"` only if unsettled and only on `ENOENT` (other cold read errors return `503 SESSION_RESTORE_FAILED`).
- `GET /api/agent/v1/sessions/:sessionId/prompt-receipts/:correlationId` reads the supervisor's in-memory map without touching workers: registered sessions return 200 (`accepted`, `rejected`, or `unknown`); unregistered sessions return `404 SESSION_NOT_FOUND`; corrupt rows return `503 SESSION_RESTORE_FAILED`.

## Named daemon ownership after promotion

The session worker's named-service `ToolSession` binds session-change registration and launch-completion delivery directly to the native `AgentSession` (avoiding `Object.create` receiver issues with private fields). Empty broker listings succeed; listing failures preserve existing shell state.

Named daemon services remain owned by their broker session id after `/btw` promotion. `WorkerRegistry` retains retired ids in memory for the supervisor's lifetime (a supervisor restart does not restore this lineage) and passes it to workers through private bootstrap. `WorkerShell` authorizes listing, logs, stdin, and stop against current and retired ids only, while projecting every service under the current session and generation. Catalog aliases are generation-scoped and are not the service ownership authority.


## Worker capacity and idle eviction

`WorkerRegistry` enforces `WORKER_CAPACITY_POLICY` (`maxActiveRootWorkers: 5`, `idleEvictionTimeoutMs: 600000`, `reapIntervalMs: 30000`) on `kind: 'session'` roots only (stateless catalog and usage workers do not consume slots). Slots are reserved synchronously before async boot so concurrent opens cannot oversubscribe; overflow returns `503 SERVICE_UNAVAILABLE` with `details.reason: "worker_capacity"` and current/maximum counts. An existing root at the cap may still reopen, restart, or receive work.

- **Session eviction**: Reaps idle workers when `SessionRegistry.isIdleForEviction()` is true and there are no active runs, pending prompts, `running` subagents, pending worker operations/Host actions, unresolved approvals/questions, lifecycle mutations, openings, restart reservations, pending goal continuations (`runtime.continuationPending`), or running background Shell jobs. Uses graceful `stopEntry`, leaving the root `unavailable` to reopen cold.
- **Stateless & spare workers**: Stateless catalog/usage workers stop after `statelessIdleTimeoutMs` (default 600,000 ms) unless holding pending operations, Host actions, or queued mutations (abandoning in-memory OAuth flows). The spare pool holds at most 1 pre-warmed worker for `spareLifetimeMs` (120,000 ms), refilling only for recently active workspaces.
- **Delete/reopen races**: Reopen re-checks deletion before `workers.start` (`409 COMMAND_IN_FLIGHT` or `404 SESSION_NOT_FOUND`); `withStoppedRoot` blocks deletion if an opening registered concurrently (`409 COMMAND_IN_FLIGHT`).
- **Stop failure escalation**: `stopEntry` sends the IPC `stop` and a process-group SIGTERM and grants the worker `cooperativeGraceMs + stopTimeoutMs` to exit through `stopWorkerProcess`; when the child is still alive after that deadline it escalates once to a SIGKILL process-tree kill, because a detached worker whose leader dies leaves its group running. A stop counts successful only when the child provably exited without that post-deadline escalation, no exception interrupted the stop, and Windows descendant cleanup completed — a signal exit qualifies, because the registry only needs the process gone. A failed stop emits an `error` worker diagnostic naming whether escalation was needed, and a worker still alive after the process-tree kill is retained in a leftover set that `close()` SIGKILLs so it cannot outlive the registry unreaped. Callers that stop a worker after a projection failure (journal append failure in `SessionRegistry.onEvents`/`onInteraction`, subagent lifecycle failure, catalog registration failure) report a failed or rejected stop through the same diagnostic channel describing only what the caller observed — the stop failing or rejecting, not the escalation outcome the worker registry already reports precisely — instead of swallowing it, so no zombie worker can persist unobserved. A restart or stateless replacement already refuses on an unclean stop (`503`); eviction re-checks entry removal.
- **Subagent lifecycle & bounds**: Worker exit settles `running` subagent records to `cancelled` (`settleSubagentsForExit` / `settleSubagentsForClose`), while parked records stay resumable. `DELETE /internal/workers/:rootSessionId` evicts idle roots on demand (`409 RUN_ACTIVE` or `COMMAND_IN_FLIGHT` when busy). A `subagentId` is unique only within its root session, so child records key by `subagentKey(rootSessionId, subagentId)` and collision guards apply within a root, not across the service. `WorkerRegistry.dispatch` times out commands after `operationTimeoutMs` (default 120,000 ms, `503 SERVICE_UNAVAILABLE`); `listHubSubagents` uses a 10 s timeout and merges live rosters over settled persisted records (`SessionRegistry.initialize()` settles non-terminal persisted child records to `cancelled`).
- **Startup readiness probe**: `AgentService.start()` proves the worker pipeline by booting and stopping a scratch root inside a temporary profile (`readiness-probe.ts`) before marking the service ready. The probe's HOME-scoped caches (`.bun/install`) can still be held by a lingering process when the profile is removed, so the removal retries and never throws startup or shutdown off its path.

## Explicit plugin application

`POST /api/agent/v1/workspaces/:workspaceId/plugins/apply` with `strategy: "restart-idle-sessions"` holds the coordinator's admission/mutation exclusion across target capture, preflight reservation (`SessionRegistry.restartIdleSessions()`), restarts, and result publication without incrementing the plugin revision. Active runs, pending prompts, controls, interactions, child-index writes, worker commands, Host actions, lifecycle mutations, or running background Shell jobs refuse preflight before any worker stops. Accepted roots sharing the requesting native plugin root restart using persisted transcripts, scopes, and child references (reusing captured admission authority) and report actual new generations or explicit failures. Node and UI processes never load native plugins; plugin mutations do not restart active sessions automatically.

## Stateless workspace worker refresh

Registered workspaces pre-warm stateless workers in the background (pre-warm failures surface on the next real read). Read-only catalog ops (`catalog.models.read`, `catalog.providers.read`) run concurrently; mutations serialize per agent directory with CAS. Ready stateless workers are reused only when execution scope, directories, config paths, and effective spawn environment match; changed scope/env triggers an idle stop and fresh worker (refused if operations are pending). Spawn env combines an explicit process/locale/proxy/OMP allowlist with the Host-authorized directory overlay (stripping/overriding `OHPICHAMBER_INTERNAL_SECRET`, `OHPICHAMBER_MANAGED_PROCESS_TOKEN`, and `PI_CODING_AGENT_DIR`, while preserving `OMP_PROFILE`/`PI_PROFILE`).

## Host-internal typed judgments

`POST /internal/workspaces/:workspaceId/judgment` answers OMP typed judgments (`noul`/`choice`/`score`; `box` is not accepted because the route carries no images) on the workspace's stateless worker. The body is `{ purpose, state, questions }` — the canonical `JudgmentRequestBody` wire shape, with `state`/`questions` matching `@oh-my-pi/pi-ai` judgment types verbatim — and the success body is `{ answers }` keyed by question id. `WorkerJudgment` resolves OMP's `resolveJudge` from the workspace settings and model registry alone (no session model fallback, session ledger, or cost gate: the stateless worker owns no session), passing `purpose` through so ledger entries and telemetry spans name the caller. A judge that resolves no candidate or fails every candidate throws `MODEL_UNAVAILABLE` (503); validation failures are `INVALID_REQUEST` (400); neither ever becomes an empty answer map. Session workers refuse the operation (`UNSUPPORTED_CAPABILITY`): judgments are stateless-only.

## Native plugin catalogs

Workspace `/plugins` routes dispatch typed envelopes to Bun workers (`NativePlugins` constructs fresh `PluginManager` and `MarketplaceManager` per operation so SDK file caches never mask committed edits). Node performs auth, schema validation, and routing only; neither Node nor UI imports native plugin code.

- Package install/update/remove operations belong to the resolved native profile/XDG plugin root (with root-keyed uint64 revision CAS independent of provider/agent revisions); project marketplace mutations select roots by nearest native project registry; local source mutations select roots by exact `.omp/extensions/` directory.
- `GET /plugins` reads installed metadata and cached marketplace catalogs offline; `GET /plugins/marketplace` refreshes via `updateAllMarketplaces()`.
- Workspace overrides write atomically via `getProjectPluginOverridesPath(cwd)` (refusing symlinks, fallback shadowing, or creating a `.omp` directory that would shadow an ancestor project registry — OMP anchors project registries at `<root>/.omp` unless `<root>/<PI_CONFIG_DIR>` already holds install state). `GET /plugins/lifecycle` exposes manifest features, saved feature selections, and saved nonsecret project settings; workspace secret writes are refused (the file belongs to the project and can be shared or tracked). Doctor output and public errors redact native paths. Native configuration snapshots restore prior files after a partially failed configure operation.

## Native extension control center

`GET`/`PATCH /api/agent/v1/workspaces/:workspaceId/extensions` share the catalog coordinator and agent-directory owner-revision CAS (409 on stale `expectedRevision`). `NativeExtensions` projects every provider from `getAllProvidersInfo()` and items loaded with `includeDisabled: true` (keeping shadowed/disabled rows visible, matched by winning provider and path).

- Provider switches update `disabledProviders`; item switches update `disabledExtensions` via `toExtensionId`; `userSource` switches update `enabledProviders`. Kinds without per-item IDs (SSH hosts) report `toggleable: false` and return 422 on toggle.
- Writes reload, validate, set, flush, and reload (returning `SERVICE_UNAVAILABLE` on failure). Reads never mutate a revision.
- Extension and plugin revisions are separate owners: UI reads authoritative `/extensions` revision before writes and never cross-assigns revisions. Projections redact host roots (`<agent>`, `<workspace>`, `~`), URLs/SSH fields, and drop absolute-path warnings while never exposing secrets.

## Local native extension source

Local authoring under `.omp/extensions/` allows only flat `.ts`, `.js`, `.mts`, and `.mjs` files, rejecting symlinks and reading via no-follow descriptors. Bun parses syntax without executing uncommitted code before atomic replacement; a syntax failure leaves the previous file intact. Import/factory errors surface during readiness or explicit idle-session restart (`RELOAD_REQUIRED` remains until idle restart). Only the explicit idle-session restart operation changes active runtimes.

## Native file resources

- **`behavior-files`** (`GET`/`PUT`/`DELETE /api/agent/v1/workspaces/:workspaceId/behavior-files`, opt-in): Manages flat `rules/*.md|mdc`, flat `instructions/*.md`, `RULES.md`, and `SYSTEM.md` under workspace `.omp` or the selected agent directory (rejecting symlinks, ancestors, and foreign paths) with agent-catalog revision + file content version CAS. New enabled rules require rulebook, always-apply, or trigger metadata (`APPEND_SYSTEM.md`, hooks, and SSH are not writable). Writes refuse to create a local `.omp` that would shadow an inherited system prompt or enabled sticky rule.
- **Commands, templates, and skills**: `WorkspaceRoutes` and `NativeFileResources` use `loadSlashCommands`, `loadPromptTemplates`, and `loadSkills` for discovery/expansion without starting sessions. `POST .../commands/expand-text` expands raw input once through the command-then-template pipeline (session dispatch keeps SDK expansion disabled so prepared text is never expanded twice). Writes use same-directory temp files, preserve existing frontmatter/unowned `ohpichamber` keys, and confine paths via symlink/realpath checks to `.omp/{commands,prompts}` or `<agentDir>/{commands,prompts}`. Commands and installed Skills discovery uses the settings catalog (`config-only` switches stay in `config.yml`, including `skills.customDirectories`, `skills.ignoredSkills`, `skills.manualSkills`, `skills.includeSkills`, personal Claude/Codex user switches, and OpenCode switches; `skills.registryUrl` is outside the GUI allowlist).
- **Host-owned skills**: `POST /internal/workspaces/:workspaceId/skill-files/commit` holds the coordinator queue across Host source reconciliation, the `host.skill-source` IPC callback (never callable by model tools), durable source publication, and generation fanout. Root admission reconciles Host source journals under the same queue; `reconcile` and `apply` provide explicit recovery and runtime fanout. Descriptions and expansions use `skill://` base URIs with private roots redacted.

## Native approval and worker-pinned settings

Tool calls use OMP's approval system directly; nothing in the worker or the Host authorizes operations on its own. Workers install `setClientBridge` and tool UI context on root sessions so both ACP permissions (`bash`/`edit`/`delete`/`move`) and `ui.approve` land on `InteractionManager`. Unconfigured `tools.approvalMode` defaults at runtime to `'write'` (never persisted; user settings win).

- SDK-built children (Task subagents, `/tan` clones, Vibe workers, revivals, `/cleanse` repair workers) inherit prepared extensions through OMP with no fork mediation; the spawning call's approval is the child's authorization boundary. `/cleanse` receives no `host` or `cwd` and scans the worker's `cwd` (`input.cwd`) with pristine OMP initialization.
- Worker-pinned lifecycle settings: `cfgBashReapBackground: false`, `cfgTaskCrossInstance: false`, `cfgTitleRefreshOnReplan: false`, `cfgToolsIntentTracing` default on, and `tanFork: true` for `/tan` sessions.
- `WorkerModeController` wraps vibe-mode exit teardown in `withQueueDrainPaused`; `createAgentSession` sets `disableExtensionDiscovery: true` and `extensionRoots.mode === 'explicit-only'` to block ambient `.omp/tools`, `.claude/tools`, `.codex/tools`, and disabled plugin directories.
- The SDK patch adds four hooks (`observeBashJobs`/`emitBashJobEvent`, legacy `xdev*` tool-command migration, `initialModelRefreshStrategy: 'offline'`, and credential-shaped URL path redaction in `redactUrlForLog`); see [Replaying the SDK patch](../../vendor/omp/b55cd1bb/README.md#replaying-the-sdk-patch).

## Native web search

`GET`/`PUT /api/agent/v1/workspaces/:workspaceId/web-search` and `PUT`/`DELETE .../web-search/credentials/:providerId` serialize reads, mutations, and root admission in `WebSearchCoordinator` by `agentDirectoryId` with uint64 revision CAS (mode-0600 sidecar under native OS file lock; `409 CATALOG_CONFLICT` includes `currentRevision` and redacted `state`).
- Mutations persist to `agentDirectory/config.yml` and `AuthStorage.credentials.set/remove`, then fan out `apply` to active roots sharing that `agentDirectoryId`. Workers validate the whole batch against the Web Search key allowlist before staging anything (a refused change leaves nothing applied), update live layers (`modelRoles` via `setModelRole` to sync runtime-override slots; `retry.fallbackChains` has no runtime-override sync), reconcile tools, and verify effective/layered values (`searxng.endpoint` verifies against the layered value because of its env fallback). Unverified roots report `reload-required` (`failed` in the per-root outcome list, making the batch `partial`). Failed pending SDK saves quarantine the worker. Persisted mutations with any worker failure return `partial` even when every application failed; worker errors expose codes, never native exception text or secrets.
- `providers` lists native `web/*` search models; grounding-capable chat models remain valid selectors in `web` role/fallback chains. A persisted chat selection that still resolves against the native web-role pool is kept by GET and appears in the UI as a provider missing from the catalog; the role-chain projection omits selectors whose provider is unavailable, so a client resubmitting such a projected chain can drop them.

## Historical usage

`GET /api/agent/v1/usage` runs OMP's `syncAllSessions` and reads `stats.db` in the default agent directory (including TUI sessions) inside a cold usage worker (failed sync/read returns an error, never empty success). Filters support inclusive `from`, exclusive `to`, viewer IANA timezone, `provider`, and opaque project/workspace IDs (scoped to Host-authorized session folders).

- Pricing uses the default agent's `ModelRegistry` (bundled + `models.yml`; unknown is `null`). Reasoning tokens are counted once per request (`output` includes `reasoning`, never added to `total`). Usage records on sessions likewise publish informative `reasoning` without adding to `totalTokens`.
- `accounts` projects native AuthStorage usage reports and history to quota/usage fields without credentials or account identity; reports and history fail independently (`null` + `errors`).
- `/usage/tools` reads Host-authorized registered references with per-source error isolation (`partial` while valid siblings survive; total failure errors).

## Native workspace cache warming

`GET`/`PUT /api/agent/v1/workspaces/:workspaceId/cache-warming` (`agent-contract/src/warming.ts`) persists `cfgProvidersCacheWarming` to the workspace `.omp/config.yml` via a stateless worker and fans out session-only `AgentSession.setCacheWarmingMode` overrides to active roots (`applied`, `partial`, `failed`, or `no-active-workers`; stopped roots are not started). Native `CacheWarmer` owns scheduling and provider traffic; live application is a session-only override that does not rewrite configuration. If saving the service catalog-revision file fails after native Settings flush, the supervisor restores its in-memory revision, skips fanout, and returns `503 SERVICE_UNAVAILABLE` with `CacheWarmingPartialWriteDetails` (`nativeConfigurationCommitted: true`, `liveApplication: 'not-started'`); there is no atomic rollback across the native file write and the service revision file.

## Native approval projection

Workers keep exact native tool inputs service-private and publish only the tool name and a redacted, truncated one-line summary. `always-allow` sends OMP's one-shot native allow and caches the exact command + resolved `cwd` in the bridge's per-session allowance set. OMP's bare-tool `allow_always` is never selected: its cache key is the bare tool name, which would silently allow every later call of that tool including critical commands OMP never means to cache.

- Every bash call resolves native approval (`BashTool` patterns, approval mode, per-tool policies, restricted folders) before consulting the allowance set, so a mode switch or a `bash.patterns` edit applies to the very next call. Override-forced calls (`!resolved.override`) are never cached or matched: a verbatim repeat of an always-allowed critical command prompts again.
- The allowance set caps at 500 entries (FIFO eviction) and clears on changes to `tools.approvalMode`, `bash.patterns`, `tools.approval`, or `tools.restrictedFolders`, on in-flight races across those changes, and on session close. Never persisted to Host SQLite or OMP config (approval policy schema version 2 deletes legacy session allow policies).

## Permission modes for tool execution approvals

Execution approvals (`WorkerInteraction.requestPermission` and `InteractionManager.requestApproval` via `approveBash`, `ui.approve`, or observed `ui.select`) set `permissionRequest: true`. Unobserved `ui.select`, `confirm`, `input`, `askDialog`, and plan reviews always remain on screen.

- Each request loads the session's permission mode from the Host over `permission.mode.load` IPC (`ask` or `auto`; never cached). Workspace or session deny policies win at request time and before programmatic acceptance.
- Policy-resolved requests emit no canonical card events; visible cards emit `approval.requested` / `approval.resolved`. An `auto` request is approved only after re-verifying pending status, epoch, generation, unchanged mode, and no deny.
- Host mode updates push to `POST /internal/sessions/:id/permission-mode`, triggering `SessionRegistry.reconsiderPermissions` on pending execution approvals.

## Goal verification, guidance, and native goal mode

Each worker owns a `GoalVerifyingController` (subclass of `RpcGoalController`):
- Active goals run verification on terminal `agent_end` while `continuationPending` is true (the session is never reported settled mid-verification); `complete` calls `completeGoalFromTool()` so OMP journals the completion from the same event, `paused` pauses the goal, and failed/unresolvable judges produce no verdict, falling back to native continuation subject to the turn cap.
- Uses OMP's `resolveJudge` (`purpose: 'goal-verification'`, session cost gate, `journalJudgmentUsage`, so billed attempts land on the session ledger). The check sees the objective, the last eight message texts and tool calls, todo phases, and tokens used; `needs_user` holds only when every unfinished part waits on the user. `sessionGoalChecker` selects `judge` (`'classifier'`, default) or `smol`/`tiny`/`default` (`'small-model'`); `sessionGoalMaxAutoTurns` (1–200, per goal ID) pauses the goal at the cap and resets on new goals or explicit `create`/`resume`. Both capture into worker env (`OHPICHAMBER_SESSION_GOAL_CHECKER`, `OHPICHAMBER_SESSION_GOAL_MAX_AUTO_TURNS`).
- `stopForHostAbort` aborts the in-flight judge and discards stale verdicts; ended goals report dropped continuation so the Host's pending-continuation marker clears. A decided check reports settled even while its promise unwinds, so a just-paused goal stays resumable.
- `goal-guidance.ts` (`goalGuidanceExtension`) and `wake-reply-guidance.ts` (`wakeReplyGuidanceExtension`) inject transient `custom` context messages per provider request (after `goal-mode-context` and after synthetic wake messages carrying `<ohpichamber-wait`, `<ohpichamber-pull-request`, `<ohpichamber-session`, `<ohpichamber-workflow`, `<ohpichamber-page-answer`, or `<ohpichamber-share-answer`) without entering persisted transcripts.
- Session control supports `goal` `create`, `pause`, `resume`, and `drop`; `create` requires a nonempty objective and accepts an optional positive integer token budget (`null` for none). `create`/`resume` refuse active runs; restricted profiles without `'goal'` in `allowedTools` refuse goal entry. Reopened active goals restore paused; dropped goals report Main; completed goals keep a terminal display record. `SessionMode` publishes the objective, native status, budget, and tokens used. Native controls do not write legacy Host goal metadata; stored legacy goal metadata is ignored.

## Plan mode and subagent delegation

When `OHPICHAMBER_PLAN_ALLOW_AGENTS` is set in the worker bootstrap environment, `enterPlan` and plan restore retain the native `task` tool alongside Plan mode's tool set; leaving Plan mode restores previous tools. While `ohpichamber_knowledge` is enabled, its description and a `context` hook following `plan-mode-context` direct explicit save requests to `knowledge.save` (`kind: "plan"`), keeping `local://` for Plan mode proposals or explicit local-file requests.

To identify child rows for root-surfaced approval cards and questions, `WorkerInteraction` stamps `subagentId`/`childSessionId` on the canonical request: `subagentForToolCall` resolves the call through `toolCallToSubagentId`, which `SubagentProjector.handleSubagentEvent` populates on `tool_execution_start` — including events still buffered ahead of the child's first lifecycle frame, since the approval gate fires inside the same window. `Subagent.activeToolCallId` provides fallback correlation for requests the stamp could not reach. Child sessions are headless and produce no cards of their own.

## Speculative session preparation

`POST /api/agent/v1/sessions/prepare` speculatively admits and boots at most one worker per authorized workspace (`{ ok: true, sessionId }`, no user content or secrets). `POST /api/agent/v1/sessions` adopts an in-flight or ready prepared session without duplicating admission or creating conflicting root scopes. Unused prepared sessions reap after 5 minutes via an unreferenced timer; `DELETE /api/agent/v1/sessions/prepare` discards them on draft close.

## Session listing and titles

`GET /api/agent/v1/sessions?workspaceId=...` merges persisted workspace references with OMP's session directory listing (`SessionManager.getDefaultSessionDir`, `listSessionsReadOnly`/`isEmptySession` in `session-listing.ts`), reading JSONL headers only without starting workers. Sessions created outside the app appear by their OMP identity and title; a referenced session keeps the Host's opaque `rootSessionId`, correlated to OMP storage by its session file. `RuntimeSession.title` and timestamps come from OMP storage rather than Host metadata.

`PATCH /api/agent/v1/sessions/:sessionId/title` applies `SessionManager.setSessionName(title, 'user')` on live workers or opens/flushes/closes OMP's session manager on cold sessions. Live workers auto-title unnamed roots once after the first turn settles, retrying once via `session.generateTitle(context, customSystemPrompt, signal)` (`#advanceDeferredTitle`) if OMP's default prompt returns empty `<title/>` — which it does for greetings, so without the retry a greeting-only session would stay untitled (aborted by next prompt or close; manual or existing titles win). Title updates emit `session.updated { title }` to open clients.
