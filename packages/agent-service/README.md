# @ohpichamber/agent-service

Private Bun Agent Service and dedicated OMP SDK worker processes. The Node Host supervises it via `createAgentServiceSupervisor` (`packages/web/server/lib/host/agent-service-supervisor.ts`); Electron keeps that Host in-process. Hosted mobile and Capacitor connect to the Host and start no local worker. Guest clients have no access to these private routes.

Detailed module invariants and feature contracts live in [DOCUMENTATION.md](./DOCUMENTATION.md).

## Lifecycle

Running from source requires Bun 1.4.4+ on `PATH`. Build with `bun run build` (emits `dist/index.js`, `dist/worker/index.js`, and `private-protocol` declarations in `dist` so the Host consumes protocol types without compiling Agent Service sources). The service runs only under the Host supervisor; starting without IPC exits with code `1` without listening.

The Host sends a 256-bit token over spawn IPC; the service accepts only a 64-hex value (10s timeout) and never reads or logs it via env, args, or URLs. Every HTTP request requires `X-Internal-Secret` and a loopback peer on `127.0.0.1`. Stdout emits `{ "type": "agent-service.listening", "port": ... }` for endpoint discovery (not readiness). IPC `disconnect`, `SIGTERM`, and `SIGINT` stop the service and its workers.

`GET /api/agent/v1/ready` returns `{ "ready": true, "engine": "omp", "version": "1.0.0", "ompVersion": "..." }` only after an ephemeral probe worker (own temp profile and workspace, deleted on exit) initializes the real SDK factory, disposes its session, and exits 0. Startup is bounded to 15s; orderly stop gets 5s before forced termination. On Windows only, readiness stop snapshots worker descendants (Toolhelp PID + creation time) before IPC stop, allows up to 1s for cooperative exit before `SIGTERM`, and force-terminates any surviving snapshot descendant; inspection failures, unreadable identities, or surviving descendants fail readiness.

## Private worker operations

- `POST /internal/workers` — admits a root session.
- `GET /internal/workers` — returns authoritative worker state and generation.
- `POST /internal/workers/:rootSessionId/restart` — retires the old generation before launching its replacement.
- `DELETE /internal/workers/:rootSessionId` — stops the worker and waits for process exit.
- `POST /internal/worktree-leases` — Host supplies `{ leaseId, directory }` (service never mints IDs); releases every session, stateless, and usage worker at or inside `directory` and returns `201 { leaseId, released }` after entry removal, child exit, and `waitForWorkerProcessTree` exit (unconditional on Windows). Refuses with `409 RUN_ACTIVE` (active run) or `409 COMMAND_IN_FLIGHT` (starting worker, pending op, action, running shell job, restart reservation, session storage in directory, duplicate ID, or overlapping directory), creating no lease.
- `DELETE /internal/worktree-leases/:leaseId` — idempotent `204` (including unknown IDs); cancels in-flight directory canonicalization with no tombstone.
- Lease fences live in memory (no TTL, persisted marker, or replay; bounded by the Host restart hold and IPC-disconnect stop). Overlap checks, fence installation, and worker snapshots run synchronously in one lease-mutation chain; admission and pre-`spawn` checks inside a fence fail with `409 COMMAND_IN_FLIGHT` (`details { leaseId }`).
- `POST /internal/sessions/:rootSessionId/worktree-archive-delete` — Host-private; accepts reserved operation ID and exact project, workspace, agent-directory, and session family IDs (never caller paths), validates native references/owner, serializes against the stopped root, and uses an operation-scoped durable intent/receipt (retired by the Host after commit). Incomplete or changed native owners are refused.

Bootstrap carries opaque root/project/workspace IDs, absolute private `cwd` and `agentDirectory`, optional `sessionsDirectory`, and optional Host-resolved env overlay. Independent roots use separate processes even in the same workspace; replacement and shutdown serialize per root; a second active run is rejected while abort interrupts the first.

Only `kind: 'session'` roots count toward `WORKER_CAPACITY_POLICY.maxActiveRootWorkers` (5); stateless catalog and usage workers do not. At capacity, the supervisor evicts the least-recently-active idle session worker first; when all active workers are busy, admission fails with `503 SERVICE_UNAVAILABLE` (`details.reason: "worker_capacity"`). Session workers idle for `600000` ms (with no active run, pending op, unresolved approval/question, restart reservation, or running background Shell job) stop gracefully and reopen cold (`30000` ms unreferenced reaper).

Service and worker launches pass Bun's `--no-env-file`. Workers inherit `BUN_BE_BUN=1` when standalone OMP runs as Bun, and spawn with an explicit process/locale/proxy/OMP allowlist plus the Host overlay (case-insensitively reserving `OHPICHAMBER_INTERNAL_SECRET`, `OHPICHAMBER_MANAGED_PROCESS_TOKEN`, `PI_CODING_AGENT_DIR`). Ambient Host credentials are not inherited; provider credentials come from the authorized overlay or `AuthStorage`. `WorkerInfo` omits OS PIDs (`pidExposed: false`) and redacts env values and private paths.

Only `src/worker/` imports the OMP SDK. Disposal closes `SessionManager`, then `AuthStorage`; `SessionRegistry.close()` settles openings and closes `WorkerRegistry` before persistent references. Workers configure `initialModelRefreshStrategy: 'offline'`, `enableLsp: false`, `disableExtensionDiscovery: true`, `hasUI: true`, `interactivePrompts: true`, and `mcpManager` (`enableMCP: mcp !== undefined`).

## Sessions and recovery

`POST /internal/sessions` creates or reopens a Host-authorized root, persisting only private bootstrap refs and the SDK session filename (no env values, Host metadata, or transcript copy). A healthy live root is returned without admission or replacement. Cold roots stay unavailable with no active run until reopened with Host env. Reopening an unavailable/cold root preloads policies before replacement spawn: a pre-spawn policy failure preserves an existing live worker, while a post-spawn failure terminates the replacement and marks the session unavailable.

The private `/api/agent/v1/sessions` namespace (list/detail, snapshot, history, runs, abort, delete, SSE) and `/internal/sessions/:sessionId/runs` are Host-wrapped private routes.

OMP alone writes messages; the worker binds canonical IDs and per-cycle refs in native custom entries after SDK persistence settles. One outer run may span multiple model cycles (`turn_end` does not complete the run). Tool failure stays distinct from provider failure; failed provider runs retain partial output without affecting sibling roots; projection or persistence failures stop the affected worker. `allowedTools` restricts model-invoked tools (`null` inherits default active set, `[]` exposes none, arrays set the exact list, including frontmatter `tools: []`).

Steer and follow-up admission hook queued-message preparation to commit captured context, developer instructions, synthetic messages, and non-image attachment refs alongside the native user message without `nextTurn` buffering or mid-turn transcript edits. Web/PWA, Electron, hosted mobile, and Capacitor share this admission path. Context keeps input order (`developer` instructions before its custom message) in both direct and queued deliveries.

Each prompt context entry projects to `<messageId>:context:<index>` (model-facing text + optional `metadata.ohpichamberContext`, redacted in display fields; `TextPart.metadata` is optional). Revert peels contiguous hidden turn-preparation entries (`date-cwd-reminder`, context companions, hidden custom notices) with the prompt, stopping at real user/assistant messages, `model_change`/`thinking_level_change`, or `private-roots`, then rebuilds in-memory display context after `navigateTree`. Projection tracks context parts by `partId` so `message_end` does not duplicate `part.started`.

Validated `PromptContext` session/message refs bind to the exact native user entry object persisted by the SDK (never role/timestamp or latest-turn inference) and expose `sessionMentions` (optional on v1 refs) in live parts, snapshots, and branch-aware cold history. Canonical text parts decode with `z.strictObject`, so Host and UI must deploy the updated decoder together; older decoders are not assumed to accept the field.

The journal retains the newest 1,000 ordered events and a 100-turn tail (snapshot + cursor captured together). SSE checks cursors before headers (`400 INVALID_CURSOR` on syntax, `410 RESYNC_REQUIRED` on stale epoch/missing coverage) and closes streams on epoch change or overflow; reopens start a new epoch. History uses an opaque branch-version/leaf cursor. Deletion removes native SDK storage before the service reference; archive and operational metadata remain in Host SQLite.

Recap reads inspect registered and already-discovered native sessions in an authorized workspace without starting a worker or persisting a reference (`404 SESSION_NOT_FOUND` when missing, empty list if no recaps). Promoted refs override discovery data; discovered branches use their own file and workspace (only registered subagents inherit root workspace scope).

## Projection, compaction, and usage

`WorkerProjection` translates SDK events for `SessionJournal`:

- **Compaction**: completed `auto_compaction_end` (not aborted/retried/skipped) emits opaque `session.compacted` (`compactionId`, `tokensBefore`, `completedAt`).
- **Token usage**: extracts `providerId`, `modelId`, and `TokenUsage` (`input`, `output`, `cacheRead`, `cacheWrite`) onto `message.created`/`message.updated`, indexed in history and snapshots.
- **Run and turn lifecycle**: `run.started` through incremental updates to `completed`, `failed`, or `cancelled`.
- **Live cancellation**: `requestCancel(runId)` latches abort intent before awaiting native abort so `turn_end`, `agent_end`, or late completion resolve as `cancelled` (`beginRun` clears the latch). History reports open active-run turns as `running` until settled.

## Approvals and questions

`WorkerInteraction` initializes `pi-tui` theme synchronously (`ensureThemeSync`) and wires `initializeExtensions` and `setToolUIContext` for builtin tools. `ApprovalRequest` projects tool name, redacted/truncated one-line input summary, and `policyTarget` only for native session allowances (`bash` + `*`), keeping raw inputs and targets service-private. Multi-question replies preserve native question IDs, enforce mutual exclusion between `selectedOptions` and `customInput`, and validate before consuming a handle.

Private session routes (`GET approvals`, `POST approvals/:approvalId/respond`, `GET questions`, `POST questions/:questionId/respond`) check version, epoch, and worker generation (`410` stale/expired owner before `409 { expectedVersion, actualVersion, currentRecord }` CAS), reserve CAS atomically, emit via the journal cursor, and include pending requests in snapshots. Cancellation, 5-minute expiry, abort, shutdown, failure, and replacement are terminal; epoch reconnect keeps pending items, while a new epoch replaces them.

`always-allow` resolves OMP's one-shot `allow_once` handle and caches the exact command + resolved `cwd` in the worker's per-session allowance set (`{ scope: "session", persistence: "ephemeral" }`, writing no Host policy and never selecting OMP's bare-tool `allow_always`; see [DOCUMENTATION.md](./DOCUMENTATION.md#native-approval-projection)). `always-deny` commits an exact workspace policy in Host SQLite via child IPC before resolving the handle (`APPROVAL_POLICY_WRITE_FAILED` leaves the request pending; committed denial returns `{ policyId, revision }`). Reopen loads policies beforehand, with workspace denial taking precedence.

## Private Host Action RPC bridge

`createHostToolExtension` registers `ohpichamber`, `web`, `ohpichamber_knowledge`, `notify`, `ohpichamber_render` (tool description carries `src/worker/ui-blocks-guidance.ts`; regenerate with `bun run --cwd packages/ui ui-blocks:generate`), `ohpichamber_workflow`, plus `ohpichamber_usage`, `ohpichamber_actions`, and `ohpichamber_secret` (see [DOCUMENTATION.md](./DOCUMENTATION.md#host-tools-and-internal-urls)). Disabled tools omit their descriptions. `WorkerHostActions` bridges `action.request`, `action.result`, and `action.cancel` over child IPC to Host `invokeHostAction` within the workspace root.

## Shell projection

`WorkerShell` owns `AsyncJobManager` (`executeBash`) jobs; Host-started jobs suppress agent transcript delivery while agent-observed foreground jobs stay invisible until they go to the background. Streaming chunks advance UTF-8 byte cursors with a 65,536-byte cap per job (reporting skipped bytes and preserving complete code points); the newest 200 terminal observations survive native eviction. Output checks session, epoch, and generation; stop awaits the job promise and checks stopped status; timeout, nonzero exit, and missing exit status stay distinct; close cancels and awaits owned jobs. `ShellCoordinator` routes `/api/agent/v1/sessions/:sessionId/shell/jobs`, `/workspaces/:workspaceId/shell/jobs`, `/projects/:projectId/shell/jobs`, `/shell/jobs`, and `/api/agent/v1/sessions/:sessionId/shell/jobs/:jobId/(output|stop)`.

## Catalogs, MCP OAuth, skills, stateless completion, and credential handoff

`WorkspaceRoutes` serves `/api/agent/v1/workspaces/:workspaceId/(models|providers|agents)` (plus `PUT .../credential`, `DELETE .../credential/:credentialRef`) and `.../completions` (+ `.../cancel`) on a workspace stateless worker. Host/service errors (`403 UNAUTHORIZED`, `503 SERVICE_UNAVAILABLE`) return HTTP Problem responses directly; terminal run failures return `CompletionResult` (`status: 'failed' | 'cancelled'` with `MODEL_UNAVAILABLE`, `PROVIDER_UNAVAILABLE`, `PROVIDER_FAILURE`, `CONTEXT_LIMIT`, `UNSUPPORTED_CAPABILITY`, or `STRUCTURED_OUTPUT_INVALID`).

`publicModel` uses `getModelPricingStatus` (negative sentinels, `unknown`, `included`, `variable`, or unannotated zeros map to `pricing: null`; explicit `free` keeps `0`; positive `fixed` stays). `NativeModels` runs `Settings.reloadFromDisk` and reapplies model policies on reads/selections, strips inherited chat-model API overrides on protocol change, disables all models with `__ohpichamber_no_enabled_models__/*`, and pins `credentialRef` across `getApiKey`/`getApiKeyWithCredentialForProvider` (failing closed when disabled/deleted without sibling fallback). `NativeAgents` writes a trailing newline before closing `---` frontmatter; bundled profiles expose only tools present in the admitted worker, while explicit workspace profiles reject unavailable tools pre-execution.

`/internal/workspaces/:workspaceId` registers `agentDirectoryId`; `/internal/workspaces/:workspaceId/skill-sources` publishes skill source revisions. `CatalogCoordinator` serializes workspace MCP config, admission, and fan-out across `/api/agent/v1/sessions/:sessionId/mcp/(catalog|config|apply|servers/:serverId/reconnect)` and `/skills/(catalog|apply|expand)`. Workers initialize local skill `catalogRevision` at `"1"` independently of persisted provider/model revision `"0"`. `WorkerSkills.expand` uses `baseDir: \`skill://${skill.name}\`` while `sanitizeRoots` redacts private roots to `[skill-root]`. Subagent IDs resolve to their root worker. Preflight validates enabled roots (`native`, `agents`, `claude`, `codex`, `github`, `opencode`, plugins, `skillshare`, custom directories); `skills.apply` emits `catalog.updated` only on `'applied'`.

Remote (`http`/`sse`) MCP OAuth exposes `GET`/`POST /api/agent/v1/sessions/:sessionId/mcp/servers/:serverId/oauth` (`MCPOAuthRequest`: `start`, `complete`, `cancel`, `disconnect` with `persistedRevision` and `workerGeneration`; `MCPOAuthResult`: `pending`, `authenticated`, `unauthenticated`), authorizing servers/endpoints via Host callback, persisting/reloading `AuthStorage`, and disconnecting active transports on credential removal. On Host-owned MCP config paths, `ENOENT` means unconfigured on reads; malformed, unreadable, or mismatched files fail with `MCP_CONFIG_READ_FAILED`.

Private credential handoff (`/internal/workspaces/:workspaceId/credentials/handoff` with `SelectedCredentialSelectionSchema`) and lookup (`.../resolve` for quota, TTS, and routing) run on the workspace stateless worker without requiring an admitted session.

## Package inputs

OMP 19.6.1 uses 12 core archives and an SDK patch under [vendor/omp/5ab17fa1](../../vendor/omp/5ab17fa1/README.md), plus 6 registry-pinned native packages. The [copy manifest](../../vendor/omp/5ab17fa1/copy-manifest.json) lists the source URLs and SHA-256 digests. If the tarballs are absent, restore the 12 `files` entries to their listed destinations and verify their digests before running `bun install`.

`bun run type-check` resolves the patched SDK via `Bun.resolveSync`, emits declarations into `node_modules/.cache/omp-types`, and type-checks strictly without facades or aliases.
