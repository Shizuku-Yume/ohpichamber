# Host Runtime Documentation

## Purpose

`packages/web/server/lib/host/` owns Host Gateway infrastructure: Agent Service supervision, workspace/session containment and SQLite operational state, canonical `/api/agent/v1` gateway routing, attachment storage, approval policies, credential handoff/resolution, skill-source ownership, Host-action IPC, and shared Host utilities for Web, PWA, Electron, and mobile surfaces.

Server lifecycle, CLI parsing, base auth/core routes, static serving, and feature composition live in `../server-frame/DOCUMENTATION.md`; settings normalization lives in `../settings/DOCUMENTATION.md`; project roots and icons live in `../projects/DOCUMENTATION.md` and `../appearance/DOCUMENTATION.md`; tunnels live in `../tunnels/DOCUMENTATION.md`.

## Modules

- `settings-routes.ts` & `settings-files.ts`: register `GET`/`PUT /api/config/settings` with atomic profile/device/surface persistence through `../settings/DOCUMENTATION.md`.
- `pwa-session-shortcuts.ts`: populates recent-session shortcuts for authorized callers from `ohPiChamberSessionService.list()`, scoped to registered Host workspace scope IDs; unauthorized manifests omit session titles.
- `path-utils.ts`, `login-shell-env.ts`, & `executable.ts`: PATH heuristics, login-shell environment merging, and regular-file executable probing used by Electron and terminal shell resolution.
- `sse-stream.ts` & `theme-watch.ts`: response backpressure for Host event streams and custom-theme folder watching.
- `agent-service-supervisor.ts`: spawns the separate Bun Agent Service, discovers its loopback endpoint, verifies Linux process birth identity (`managed-process-registry.ts`, `pidfd-terminator.ts`), routes approval-policy and permission-mode IPC, brokers worker Host-action calls, and delivers the internal secret over private spawn IPC (never via environment variables).
- `agent-runtime.ts`: integrates the supervisor, scope runtime, `skill-file-owner.ts`, and `approval-policy-store.ts`, admitting workspaces and resolving authorized scopes.
- `agent-scope-store.ts` & `agent-scope-runtime.ts`: manage project, directory, workspace, and session containment in Host SQLite (`host-metadata.sqlite`), validating roots against configured projects, Git worktrees, linked nested worktrees, and managed chats.
- `session-state.ts`, `metadata-sqlite.ts`, & `metadata-conversion.ts`: open `host-metadata.sqlite` (`0600` file, `0700` new directory) and expose `sessionMetadataStore`, `archiveStore`, `sessionFoldersStore`, `agentScopeStore`, `attachmentStore`, `directCommandAdmissionStore`, `initialize()`, `flush()`, `close()`, and `databasePath`.
- `attachment-store.ts` & `attachment-routes.ts`: store attachment binaries (`0600`, `att_[A-Za-z0-9_-]{24}.bin`) and metadata in `host_attachments` with scoped upload, validation, download, and prompt-delivery path resolution.
- `private-credential.ts`: handles explicit user-selected credential handoff (`POST /api/agent/v1/credentials/preflight`) to Bun `AuthStorage` and private credential resolution (`createSelectedCredentialResolver`) for Host consumers (quota, TTS, routing).
- `approval-policy-store.ts`: owns `host-approval-policies.sqlite` for persisted tool-input allow/deny rules.
- `host-action-channel.ts`: brokers worker Host-action calls (`worker.action.request/result/cancel`) against captured bootstrap scope and live scope re-reads. Both IPC ends share `hostActionTimeoutMs`; only interactive `secret.run` omits the 2-minute transport deadline (its execution timeout is user-settable up to a 10-minute maximum).
- `canonical-routes.ts`: registers `/api/agent/v1` (status, ready, capabilities, projects, workspaces, queue, sessions, attachments, skill files/catalogs, credentials preflight, and proxied agent routes). Non-stream proxied calls arm a 60 s timeout with a `timedOut` flag so timeouts return `503` instead of dropping the response.
- `mcp-oauth-callback.ts`: serves `GET /api/agent/v1/mcp/oauth/callback` for remote/mobile MCP sign-ins using a bounded in-memory `state` map whose entries are consumed on use; unknown, expired, or replayed states render a readable error page and never reach the Agent Service (in-flight flows end on Host restart).
- `file-resource-agent-routes.ts`: routes native file-resource projections (commands, prompt templates, skills); expansion executes only in Bun workers.
- `skill-file-owner.ts`, `skill-file-routes.ts`, `skill-catalog-owner.ts`, `skill-catalog-routes.ts`, & `skill-repository-identity.ts`: manage workspace (`.omp/skills/`) and agent (`skills/`) authored skill files, marketplace/repository installs, and revision-checked explicit worker application.
- `prompt-delivery-runtime.ts`, `direct-command-admission-store.ts`, `behavior-prompt.ts`, & `behavior-routes.ts`: prompt delivery, direct command admission tracking, and workspace behavior instructions.
- `auto-sentinel.ts`: the single Host owner of the retired Auto model sentinel rule. Auto model routing is deleted, so the sentinel (provider `ohpichamber`, model `auto`) names no real provider and never will; anywhere it survives in a captured or stored send selection it is no selection at all, and normalizing it to null at the send boundary lets downstream default-model resolution apply exactly like an absent selection. Variant and reasoning effort travel with the model, so they clear alongside it. Session creation and prompt delivery both funnel through `normalizeRetiredAutoSendOptions`.
- `legacy-data.ts` & `legacy-attachment-importer.ts`: detect legacy OpenCode data directories and import explicit selected legacy attachments.
- `models-metadata.ts` & `openrouter-model-info.ts`: the `/api/ohpichamber/models-metadata` cache and the `POST /api/ohpichamber/openrouter/model-info` handler; the routes themselves are registered by `self-update/ohpichamber-routes.ts` (the self-update module owns `/api/ohpichamber/release-notes`, `/api/ohpichamber/models-metadata`, and the openrouter model-info route).
- `session-runtime.ts`: in-memory state machine for session activity phases (`busy`, `cooldown`, `idle`), attention state, and pending approvals/questions/page waits driven by Canonical events and snapshots.
- `event-pipeline.ts`: owns the canonical-event fan-out chain that Host composition subscribes to the global message-stream hub. Ordering is a correctness contract: a `session.deleted` event first unsubscribes every deleted session id (best-effort, fire-and-forget); `sessionRuntime.processCanonicalEvent` applies the raw hub scope; `messageQueueRuntime.observe` is awaited before anything downstream so queue state settles ahead of dependent runtimes; lineage, permission auto-accept session observation (`session.updated` only), and turn-duration recording then run synchronously in that order; session-assist, session-work, context-obligatory, and linear status observe the scope re-keyed to the event's session id; `dispatchResultsRuntime` then runs so result settlement observes an already-dispatched queue, and `notificationTriggerRuntime` runs last so user-facing notifications observe fully settled state. `event-pipeline.test.js` pins this order end-to-end through a real `createGlobalMessageStreamHub` without fixed sleeps.
- `shared.ts`: Markdown/YAML frontmatter read/write helpers (`parseMdFile`, `writeMdFile`) and directory helpers (`getAncestors`, `findWorktreeRoot`).

## Ownership boundary

- Private OMP SDK objects (`SessionManager`, `AuthStorage`) exist inside Bun workers only; the Node Host never imports the OMP SDK.
- Host SQLite owns opaque root, workspace, and session scopes, operational metadata, attachments, and approval policies.
- Web/PWA, Electron (embedded Node Host in main process), hosted mobile, and Capacitor mobile share this gateway boundary; mobile connects to a remote Host and runs no local workers or credential stores.
- Production startup launches only the canonical Agent Service after publishing the Host listener, Git credential-helper endpoint, and process handlers. Service startup failure leaves canonical operations returning `503 SERVICE_UNAVAILABLE`.

## Supervisor, runtime, and process cleanup

- `createHostAgentRuntime` exposes `start()`, `stop()`, and idempotent `close()` (which stops the service and closes the approval policy store, preventing restart).
- Bun/service resolution order: explicit `bunPath`/`entrypoint` args → `OHPICHAMBER_BUN` / `OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT` operator overrides → standalone bundle (`resolveWebAgentRuntime()`) → `bun` on `PATH` with workspace `@ohpichamber/agent-service`. Operator OMP executables retain `BUN_BE_BUN=1` only when explicitly supplied.
- `createAgentServiceSupervisor` exposes refcounted `holdRestarts()`/`resumeRestarts()` and `start(true)` / explicit `stop()`. While a hold is active, `scheduleRestart` returns without consuming a restart attempt and `start(true)` spawns nothing, with any pending restart timer cleared; `resumeRestarts` drops one hold and, at zero holds without an active child, reuses `start(true)`. An explicit stop clears all holds. Host composition installs one hold around worktree archive operations (acquiring the Agent Service lease with a Host-generated ID, releasing it and resuming restarts in the matching `finally`), so a crash during archive defers respawn until removal finishes and the lease releases.
- `managed-process-registry.ts` records Linux process birth identity alongside binary and entrypoint; orphan reaping checks birth identity again before signalling, and missing birth verification leaves the process untouched. `pidfd-terminator.ts` supports libc `syscall` pidfd fallback on Linux x64/arm64 and fails closed without falling back to numeric PID signalling. Non-Linux orphan reaping refuses to guess process identity.

## Operational session state

`createHostSessionState({ dataDir, fsPromises?, path?, now? })` initializes `host-metadata.sqlite`:

- SQLite stores metadata, workspace associations, archive timestamps, folder scopes, agent scopes, and attachments; session titles come from OMP (`RuntimeSession.title`), ignoring legacy `session_metadata.payload.title`.
- `ohpichamber-sessions/turn-duration.js` records `workbench.lastIdleAt`, `lastTurnOutcome`, and `turn` from canonical `run.completed`/`run.failed`/`run.cancelled` events (matched by `runId`, skipping subsessions). Every committed write broadcasts `ohpichamber:session-metadata`.
- Worktree archive session associations and progress live in SQLite alongside Git refs. Overlapping admissions, deletions, and relocations are refused; in-flight `create`/`fork`/`reopen` admissions hold a scope fence across Host restarts (`409` on lost outcome). Recovery clears only a root `create` admission left by a prior Host process or answered with a problem response in the current process after reading the complete workspace session listing; `fork`/`reopen` and lost current-process `create` replies stay fenced.
- Metadata merge patches serialize per session inside one SQLite transaction with decimal string revisions; malformed rows or DB errors throw `METADATA_CORRUPT`, `METADATA_READ_FAILED`, or `METADATA_WRITE_FAILED`.
- `listAll()` returns `{ entries, errors, conversion }`: one corrupt entity or folder scope does not hide healthy siblings, and source-wide conversion errors mark absent entries unknown rather than empty. Archive `null` timestamps are restore tombstones; folder deletion tombstones retain a 30-day retention policy.

### Canonical agent scope and containment

- `createHostAgentScopeRuntime` and `createAgentScopeStore` validate configured Host projects (`readSettings().projects`), registered Git worktrees, linked non-prunable worktrees whose primary checkout sits strictly inside a registered project (admitted read-only via `discover()`, bounded to depth 4, 512 entries/dir, 2000 dirs/project, 60 s fingerprint cache / 2 s partial-scan cache), and `managedChatsScope` (`OHPICHAMBER_CHATS_DIR`, which takes precedence over overlapping projects and excludes contained paths from legacy `lastDirectory` promotion).
- `probeRepositoryPrimaryRoot` scrubs inherited Git location env vars (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_COMMON_DIR`, `GIT_NAMESPACE`) and rewrites backslashes only on Windows.
- Scopes resolve through `realpath` and `validateDirectoryPath`. Workspaces whose checkout no longer exists (`ENOENT`) remain authorized (`checkoutRemoved: true`) only while linked to a worktree archive or archived sessions; `admitWorkspace` skips registering them and prompt delivery refuses send/steer/follow-up with `409 SESSION_READ_ONLY`.
- When admitting a workspace, `createHostAgentRuntime` forwards `getEnvironmentForDirectory(cwd)` to worker admission only, never to the service process, stripping internal secrets, `PI_CODING_AGENT_DIR`, `OMP_PROFILE`, and `PI_PROFILE`.
- Historical usage (`GET /api/agent/v1/usage`, `/usage/tools`) validates optional inclusive `from` and exclusive `to` bounds (`to` defaults to now), a viewer IANA timezone, and optional opaque project/workspace IDs in Node, authorizing both global and filtered scope sets before forwarding opaque references to Bun. The service may read only registered native references in that set; client filesystem paths and the process-global OMP statistics database are never query sources, and Node performs no transcript parsing or native SDK imports. Partial source failures keep healthy siblings; total source failure remains an error.
- Worktree restore claim release returns an archive to `archived` atomically only before target workspace, HEAD, fingerprints, application, or session movement begins.

### Attachment store and conversion

- `createAttachmentStore` writes `attachments/att_[A-Za-z0-9_-]{24}.bin` (`0600`) transactionally with `host_attachments`, enforcing scope, media type, and byte-length checks on upload, download, and prompt resolution.
- Startup conversion imports `sessions-metadata.json`, `sessions-archive.json`, and `sessions-directories.json` once per scope/receipt: valid records and durable completion receipts commit together, originals remain byte-for-byte intact, receipts prevent stale replay after restart, partial folder conversion uses per-scope receipts so a repaired missing scope imports without replaying converted deletions, and existing SQLite rows take precedence over legacy source records.
- Store `close()` fences new admissions immediately, drains admitted work, and closes the SQLite connection once.

## Canonical gateway and credential handoff

`registerCanonicalHostRoutes(app, options)` mounts `/api/agent/v1` with `Cache-Control: no-store`:

- `GET /health` (optional-auth): `{ status: "ok", engine: "omp", agent: { status, ready } }`.
- `GET /ready` (optional-auth): validates service `/api/agent/v1/ready` against `AgentServiceReadySchema`, else `503 SERVICE_UNAVAILABLE`.
- `GET /capabilities` (authenticated): returns `RuntimeCapabilitiesSchema` (`followUpQueue: true`, `credentialHandoff: true`, `documentExtraction: false`).
- `GET /projects`, `GET /workspaces`, `POST /workspaces/resolve`, `/sessions/:sessionId/queue` (1 MiB parser), `/sessions`, `/attachments` (20 MiB upload parser), `/skills/files`, and `/skills/catalog` routes.
- Authentication accepts validated `ui-session` / signed `ui-passwordless` cookies, paired bearer tokens, or tunnel sessions (never URL/Guest tokens or `X-Internal-Secret`). Mutations and requests with an `Origin` header require `isRequestOriginAllowed(req)` (`403 INVALID_ORIGIN`).
- Native plugin routes (`/workspaces/:workspaceId/plugins/*`) cover package installs, updates, removals, and marketplace fetches; `POST /workspaces/:workspaceId/plugins/apply` restarts idle native sessions explicitly.
- Account mutations (`select`, `automatic`, `remove`, `label`) share auth/origin gates; `account-selection` GET returns selection mode and pinned/override source without extending the roster response.
- Workspace web search (`GET`/`PUT /workspaces/:workspaceId/web-search`, `PUT`/`DELETE .../credentials/:providerId`) uses strict canonical schemas that reject credential fields in configuration writes and secret-bearing responses.

### Speculative session preparation

- `POST /api/agent/v1/sessions/prepare` (`{ projectId, workspaceId }`) starts background admission/warmup (at most 1 per workspace; concurrent calls share the promise; idle-reaped after 5 min via unref'd timers).
- `POST /sessions` adopts any matching in-flight or prepared session to prevent 409 admission conflicts.
- `DELETE /api/agent/v1/sessions/prepare` discards the prepared session; discovery omits prepared managed-chat rows whose folder no longer exists unless they hold archived sessions. `close()` clears all timers and discards remaining prepared sessions.

### Explicit credential handoff and private resolution

`POST /api/agent/v1/credentials/preflight` (256 KiB JSON, `intent: "credential-handoff"`, `consent: true`, `workspaceId`, 1–16 unique selections) returns `207 Multi-Status` (`SelectedCredentialHandoffResultSchema`):

| Selected descriptor | Result status | Result code | Grounding |
|---|---|---|---|
| `providerId: opencode` | `unsupported` | `CONSOLE_CREDENTIAL_UNSUPPORTED` | Legacy Console metadata has no OMP mapping. |
| Stored OAuth (`anthropic`, `openai-codex`, `github-copilot`, `google-gemini-cli`) | `re-auth-required` | `OAUTH_REAUTH_REQUIRED` | Requires fresh user re-authentication. |
| Other OAuth combinations | `unsupported` | `CREDENTIAL_FORMAT_UNSUPPORTED` | No verified OAuth conversion shape. |
| External-environment key | `unavailable` | `LEGACY_ENVIRONMENT_UNAVAILABLE` | External runtime environment is not Host-owned. |
| Key for `anthropic`, `openai`, `google` | `unavailable` | `PROVIDER_CONVERSION_UNVERIFIED` | Historical official-provider records are not auto-imported. |
| `selected-file` (`opencode-auth-entry`, <= 16 KiB) | `imported` / `unavailable` | `CREDENTIAL_WRITE_FAILED` / `SERVICE_UNAVAILABLE` | Written privately to worker `AuthStorage` via `/internal/workspaces/:workspaceId/credentials/handoff`. |
| Other key descriptors | `unavailable` | `SELECTED_SOURCE_UNAVAILABLE` / `SERVICE_UNAVAILABLE` | Unverified source or stopped service. |

`createSelectedCredentialResolver` resolves stored secrets privately via `/internal/workspaces/:workspaceId/credentials/resolve` for Host consumers only.

### Proxied agent routes, shell observation, and Host actions

- Proxied routes validate path IDs against authorized Host scopes and request/query schemas against `@ohpichamber/agent-contract`; SSE streams use `node:stream/promises` `pipeline` with client-disconnect abort.
- Shell observation (`GET /shell/jobs`, `GET .../shell/jobs/:jobId/output`, `POST .../shell/jobs/:jobId/stop`) uses `resolveHostSessionScope` without triggering workspace admission; shell start and non-shell routes use admitting `resolveSessionScope`.
- The Host Action bridge executes worker IPC calls through `invokeHostAction` within the captured workspace root. Host tools and their actions: `ohpichamber` (project/model discovery, session operations, `pr.watch`, waits, schedules, `file.open`), `web` (browser open/snapshot/click/type/scroll/back/forward/inspect/capture/resize — browser credentials remain with the Host), `ohpichamber_knowledge` (session memory list/save/delete/show), `notify` (`notify.send`), `ohpichamber_usage`, `ohpichamber_actions`, `ohpichamber_render`, `ohpichamber_secret` (`secret.run`/`secret.forget`/`secret.request`), and `ohpichamber_workflow`. Cancellation, child disconnect, and shutdown abort in-flight actions.

### Skill source ownership

- `skill-file-owner.ts` is the authoritative authored-skill source owner. Workspace writes stay under `.omp/skills/`, agent writes under the selected agent directory's `skills/`; relative names reject traversal and every managed path component rejects symbolic links (`403` — linked sources are read-only). External discovery roots remain read-only. Raw Markdown and supporting files are preserved without interpreting legacy tool policies.
- `skill-file-routes.ts` mutations compare the selected source's decimal revision before committing (`409 CATALOG_CONFLICT` on mismatch). One opaque Host operation ID binds the authorized workspace, agent directory, source scope, and expected revision; no filesystem paths cross the private source IPC. Under the catalog serialization boundary the supervisor invokes the trusted `host.skill-source` callback, publishes the returned committed source revision, and runs captured-generation fanout. Only the Host callback writes source bytes and its durable journal — it never re-enters service publication or invokes an SDK.
- Before source capture or new root admission, a supervisor-serialized reconciliation callback completes any durable Host source intent and returns the authoritative workspace/agent revision pair; a Host source read requests that same reconciliation before reading a complete snapshot, so reopening or a service-only restart cannot label new files with a stale source pair. Reconciliation never retries worker application: committed sources, active applied revisions, and partial failures remain separate.
- Explicit application after a committed source uses the supervisor's captured-generation/admission-hold fanout. `SkillInstallResult` reports persisted source state separately from `SkillsApplyResult`; partial or failed application throws `SKILL_APPLY_FAILED` carrying the committed result details, and a valid empty/no-active-workers response never claims a root applied the source. Prepared trusted repository installations preserve binary supporting files and reject linked sources before source commit.

## Approval policies and permission mode IPC

- `approval-policy-store.ts` persists saved approval-card answers in `host-approval-policies.sqlite` as exact native tool-input targets (`{ toolName, pattern }`) with opaque IDs and monotonic decimal revisions: `session`-scoped rows are always `allow`, `workspace`-scoped rows always `deny`, and a workspace deny is never auto-answered while a session allow pre-answers its matching card. It backs the interaction manager's auto-answer machinery only — OMP's native approval still evaluates every tool call and nothing in the Host authorizes worker operations. The Node supervisor captures root/project/workspace scope from session bootstrap before forwarding and rejects scope changes. Child IPC uses `approval.policy.list` and `approval.policy.commit`; the service reserves request CAS, awaits a committed revision, and failed writes return `APPROVAL_POLICY_WRITE_FAILED` leaving requests pending. Policies load before reopening a session and apply to future exact native targets.
- Sessions created inside the service by `/internal/sessions/:id/fork` have no Host bootstrap of their own. The supervisor issues a one-child fork ticket for the in-flight request, sends its opaque ID in the private fork body, and accepts the child's `approval.policy.list` claim only when ticket ID and source match; the derived scope is the already-captured source project/workspace/cwd/agent directory with the child's session identity. It never widens the workspace, rebinds an existing session, or copies source-session policies; a missing ticket, malformed acknowledgement, or acknowledgement outside the ticket's child removes the derived scope, and a mismatched or failed fork removes the ticket. Policy list and commit for every other session require a captured bootstrap scope.
- Supervisor permission IPC (`permission.mode.load` → `HostPermissionModeReplySchema`) requires a flat wire payload (`{ type, requestId, sessionId, ... }` — a nested envelope fails parsing and is treated as unauthorized), a matching launched child, and an admitted captured scope whose `rootSessionId` is the requested session. Unadmitted sessions, parse failures, timeouts, and errors reply `mode: 'ask'`, so the card stays. The retired classifier-evaluation exchange is gone with the safety mode: the worker auto-answers an `auto` session itself, so the Host never evaluates a request. The supervisor reaches the policy through `../permission-auto-accept/host-channel.ts` because it is constructed before the policy runtime exists; until composition registers the runtime there, every query fails closed to `ask`, never to an accept. `POST /internal/sessions/:sessionId/permission-mode` makes the service re-evaluate approvals already waiting in that session.

## Host route and utility contracts

### models-metadata.ts
- `getModelsMetadata({ url, ttlMs, timeoutMs } = {})`: caches `models.dev` JSON in memory (10-minute default TTL), falling back to stale cache on network error.
- `toClientModelsMetadata(metadata)`: projects provider `id` and model fields (`name`, `tool_call`, `reasoning`, `structured_output`, `modalities`, `cost`, `limit`, `knowledge`, `release_date`).

### openrouter-model-info.ts
- `registerOpenRouterModelInfoRoute(app, options)`: mounts `POST /api/ohpichamber/openrouter/model-info` (`{ modelIds }`, 1–200 trimmed ids <= 256 chars, strict schema). Fetches `https://openrouter.ai/api/v1/models` (8 s timeout, 8 MiB cap, 10-minute cache without caching failures) and matches exact ids or unambiguous publisher-unique base ids; returns `{ models: [{ modelId, catalog }] }` (omitting models missing positive context/max tokens, input modalities, or input/output prices) and `application/problem+json` errors (`400 INVALID_REQUEST`, `502 PROVIDER_UNAVAILABLE`).

### session-runtime.ts
- `createSessionRuntime({ broadcastEvent, now })`: tracks session status, activity phases (`busy`, `cooldown`, `idle`), attention state, and pending approvals/questions/host page waits (`trackWaitingPage`; preserved across `applySnapshot`, cleared on settle/session deletion/run end without exposing secrets or directories in `ohpichamber:page-waiting`). Exposes `applySnapshot`, `processCanonicalEvent`, `getSessionState`, `getSessionStateSnapshot`, `getPendingBlockingRequestsSnapshot`, `trackWaitingPage`, `getSessionActivitySnapshot`, `getActiveSessionCount`, `getSessionAttentionSnapshot`, `getSessionAttentionState`, `markUserMessageSent`, `markSessionViewed`, `markSessionUnviewed`, `interruptBusySessionsAfterRestart`, and `dispose`.

### shared.ts
- Exports `parseMdFile(filePath)`, `writeMdFile(filePath, frontmatter, body, { flag })`, `getAncestors(startDir, stopDir?)`, and `findWorktreeRoot(startDir)`.
