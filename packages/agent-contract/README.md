# @ohpichamber/agent-contract

Shared JSON wire types and Zod validation for the Canonical Agent API at `/api/agent/v1`. The Host, Agent Service and clients import this package; OMP SDK objects stay private to the Agent Service. The separate `ohpichamber-sdk` package owns the Guest extension contract. The package also holds the Host git wire contract (`host-git.ts`): the zod schemas for the `/api/git` payloads — status, file status, branches, worktrees and network-operation plans/snapshots — shared by the Host server and its clients.

`src/index.ts` exports each DTO and its `<Type>Schema`. Public package imports resolve to compiled JavaScript and declarations in `dist/`, so Node Hosts do not need a TypeScript loader or Bun. The package depends only on Zod.

From this directory:

```sh
bun run build
bun run test
bun run lint
```

Routing, state authority, revisions, recovery and execution semantics are owned by the Host and Agent Service. Schema validation checks wire records; it does not establish provider availability, dynamic JSON-schema support, authorization or endpoint implementation. Runtime owners sanitize SDK errors, secrets and private paths before publishing projections.

## Problem details

`errors.ts` owns two validated wire shapes. `ProblemDetailsSchema` is the Canonical Agent API problem document: its `code` is a `ProblemCode` (canonical protocol codes), and cross-field refinements pin the HTTP status for protocol-specific codes. `HostProblemDetailsSchema` is the wider Host-owned shape answered by Host routes outside the canonical protocol: its `code` is a `HostProblemCode`, the union of `ProblemCode` with the small generic Host-only set (`FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `UNPROCESSABLE_CONTENT`, `OPERATION_FAILED`). The union exists because the Host's canonical proxy routes legitimately emit canonical-coded problems on Host-side decisions (for example `INVALID_ORIGIN` before the request ever reaches the Agent Service), so clients parsing any Host error response use `HostProblemDetailsSchema`; Host routes outside `/api/agent/v1` restrict themselves to the generic codes. Both shapes require `type` to be `urn:ohpichamber:problem:<code>`.

## Session state and events

`SessionUpdatedPayloadSchema` and `SessionStatusPayloadSchema` share the same cross-field refinements for unstamped worker projections and stamped Canonical events. Adding the event envelope uses `safeExtend` without dropping checks. `SessionSnapshotStateSchema` shares branch, selection, compacting and todo fields with projection seeds; cursor, run and window checks stay on `SessionSnapshotSchema`.

## Provider accounts

Provider account rosters keep the strict `{ revision, providerId, accounts }` shape, where `active` is the explicit pin or the projected stored provider credential. The `account-selection` GET returns `ProviderAccountSelection` with selection mode, explicit `pinnedCredentialRef` (`null` in automatic mode) and overriding auth source. The `automatic` mutation takes only `expectedRevision` and returns `{ revision, providerId, accounts }`; `select` pins a stored ref.

## Questions and forms

`questions.ts` owns the `omp.ask` control schema. Native HTML forms are parsed inside the worker into optional/required controls, immutable option identifiers with separate display labels, disabled choices, initial values and safe Markdown context; raw HTML is never mounted. Native hidden fields, numeric conversion and constraint validation stay worker-private. `QuestionReply.action: "update"` saves current form values in the worker without answering and advances the pending CAS version. Only native form drafts with `timeoutResetAt` may advance their version while pending; updating resets `timeoutResetAt`, and a new-version `question.requested` event updates the countdown without publishing draft contents. Timeout submits the worker's last accepted values (including defaults and incomplete controls) to OMP. A form without a native timeout waits for a reply or run cancellation.

## Todos, context metadata, and turn diffs

Todos use `pending`, `in_progress`, `completed` and `abandoned` statuses without blocker metadata. Restored native todo snapshots and reminder notices map `blocked` to `pending`, and the UI applies the same normalization to tool-result details; live canonical writes reject `blocked`.

Text parts accept optional `metadata` (a JSON object). The composer pins a context chip's `ohpichamberContext` payload onto the part carrying the chip's model-facing text so the chip identity survives projection, history and wire round-trips; consumers ignore unowned metadata keys.

`turn-diff.ts` owns `GET /api/agent/v1/sessions/:sessionId/turns/:turnId/diff`. `TurnDiff.state` is authoritative and every state answers HTTP 200: `ready` carries non-empty `files` rows, `empty` means the turn wrote nothing, `unsupported` means the turn predates OMP change-journal coverage while its transcript proves mutation evidence, and `failed` carries sanitized retryable detail in `error`. Provenance comes from OMP's append-only per-write journal (tool, `session` or `subagent` identity, epoch-ms `at`), never from tool-history guessing or a workspace diff. File rows publish workspace-relative POSIX paths only and exclude writes outside the session workspace. `before` and `after` hold replayed full contents (`null` when absent), `patch` holds the service-computed unified diff, and `truncated` / `incomplete` mark size-budget drops and unreplayable chains without erasing the row. A `renamed` row requires replayed content equality between delete and create. Cross-field refinements enforce rows only in `ready`, `error` only in `failed`, `previousPath` only on `renamed`, `subagentId` only on `subagent` provenance, and no replayed content on `incomplete` rows.

## Session metadata, workbench fields, and controls

Session metadata carries typed OhPiChamber workflow fields, including review offers and `btwPromoted`. `SessionMetadataPatch` accepts native field updates and explicit `null` deletion; review-offer timestamps and promotion markers are validated rather than carried in an untyped extension object. `SessionCreateRequestSchema` accepts optional `parentSessionId: EntityIdSchema` for child session links within the same authorized workspace and project, and `RuntimeSession` projects it.

`SessionControlRequest` accepts `compact.abort` without a run ID; its acknowledgement reports whether native compaction was active when cancellation was requested. Native lifecycle events clear projected compaction state. Subagents may carry optional `stage`, `completionPercent` (0–100) and `recentOutput`; native terminal status clears active-tool/retry indicators. Ordered task steps remain native and surface through canonical `task` as OMP's readable brief.

The Host stores cross-device workbench fields in the same operational record: `pinned: { at }` is the sidebar pin, `workbench: { lastIdleAt, viewedAt, lastTurnOutcome }` tracks unread state (`lastIdleAt > viewedAt`) and the last turn outcome, and `turn: { endedAt, durationMs }` records turn duration. The Host updates `workbench.lastIdleAt`/`lastTurnOutcome` and `turn` from canonical `run.completed`/`run.failed`/`run.cancelled` events, and clients advance `workbench.viewedAt` via metadata patches.

## Prompt receipts

`prompt-receipts.ts` owns the durable prompt-submission receipt contract. `PromptReceiptSchema` records one admission decision keyed by the caller's correlation/idempotency ID: `accepted` carries `runId` (plus `userMessageId`, and for steer admissions `queuedAt`), `rejected` carries sanitized Problem `code` and `detail`, and both stamp the decision time and a 24-hour `expiresAt`. `PromptReceiptResultSchema` returns `accepted`, `rejected`, or `unknown` (authoritative no durable decision). The Agent Service persists receipts in `session-references.json`; the Host proxies queries. Correlation IDs travel via idempotency header and internal envelope rather than `PromptRequest`, so queue captures never persist them per item.

## Usage

`usage.ts` accepts optional inclusive `from` and exclusive `to` epoch-millisecond bounds (`to` defaults to now), an explicit viewer IANA timezone, and optional opaque project/workspace IDs (no filesystem paths or range shortcuts). Reports distinguish partial per-source failures from complete empty success. `output` includes `reasoning` (never added to `total`). Unavailable reasoning tokens and tool duration medians are `null`; tool outcomes track successful, failed and unfinished calls. `accounts` projects native AuthStorage usage reports and history to quota fields only, rejecting identity and credential fields; native source parsing stays worker-private.

## Plugins, extensions, and file resources

`src/plugins.ts` distinguishes global npm/git package installation (`PluginManager.install`, no scope parameter) from native marketplace user/project installation. Plugin settings are JSON-safe and described by native setting definitions; secret values are excluded from public catalogs. Local extension IDs identify flat source files under workspace `.omp/extensions/`.

`ExtensionInventorySchema` models the extension control center:
- `providers`: every registered discovery provider with `enabled`, `userSourceEnabled`, `foreignUserSource` and `itemCount`.
- `items`: discovered rows across all 11 native capability kinds with `id`, `kind`, `providerId`, `scope` (`user | project | builtin`), display-safe `path`, `enabled`, `shadowed`, `shadowedBy`, `disabledReason`, `toggleable`, optional `description`, `triggers`, knowledge `content`, and sanitized `metadata`. A shadowed row is never `enabled` and carries no `disabledReason`; every other disabled row names one.
- `kinds`: native display name per kind.

`ExtensionInventoryStateSchema` pairs `ExtensionInventorySchema` with the agent-directory owner revision. `ExtensionToggleRequestSchema` carries `expectedRevision` and exactly one target (provider switch, `userSource` opt-in, or item `extensionId`; item and `userSource` together are rejected). `PluginCatalogStateSchema` embeds the same inventory for initial reads, while extension routes and revisions are owned independently of the plugin registry revision.

Mutation results report committed persistence separately from each worker's applied revision. Explicit apply requests carry `strategy: "restart-idle-sessions"`; the service owns the worker-generation transition and reports actual outcomes. All counters are canonical uint64 decimal strings.

Catalog runtime rows belong to the requested workspace. Global package, user-marketplace and global-settings mutations, plus explicit Apply, may return worker outcomes from sibling workspaces sharing the same private native plugin root, retaining each worker's real workspace and generation identity. Plugin revisions are owned by that native config/profile/XDG root independently of provider catalogs and agent-directory overrides; project marketplace mutations select affected roots by nearest project registry identity.

Plugin setting and feature writes select `settingsScope: "global" | "workspace"` independently of installation scope. `globalSettings` holds saved declared nonsecret global values and `settings` holds effective values after project overrides, with `globalConfigured`, `configured` and `overridden` flags. Editing global settings never creates or writes a project override file. `PluginLifecycleStateSchema` is opt-in through the lifecycle route and carries feature metadata and saved nonsecret project settings without extending `PluginCatalogStateSchema` or `PluginMutationResultSchema`.

`file-resources.ts` defines strict command, prompt-template and authored skill file records. Command/template mutations carry the selected catalog's decimal uint64 `expectedRevision`; authored skill mutations carry the Host source's `expectedSourceRevision`. Discovery IDs are opaque and grant no filesystem authority; a skill's optional `authoredSkillId` maps a discovered managed file to the Host authoring catalog.

## Agent tool grants

`Agent.allowedTools` is required: `null` inherits the SDK's captured default active tool set, `[]` grants no model tools, and a non-empty array is the exact allowlist. Canonical profile metadata preserves that distinction; native frontmatter is parsed by the SDK when canonical metadata is absent.

## Host tool table

`host-tools.ts` is the one declaration of every Host tool: its name, the settings key that gates it, its default enablement, the actions it admits, and the prompt-facing description the worker registers. The worker schema (`packages/agent-service/src/host-action-protocol.ts`), worker registration, Host enablement push, control-service allowlist and the Settings rows all derive from this table so the copies cannot drift apart — the original incident motivating the table was the Terminal panel toggle doing nothing because the worker's action allowlist never admitted `terminal.list`/`terminal.read`. `agentExposed: false` keeps an implemented action CLI-only; the worker schema never admits it.

`ohpichamberToolDescription({ scriptWaits })` is the `ohpichamber` tool description with script-wait syntax admitted; the base description never teaches the syntax. The script-wait gate is a placeholder seam the codebase-cleanup effort's task 05 removes.

`resolveHostToolEnablement(settings, { workflowAvailable })` maps the settings document onto per-tool booleans using each tool's declared key and polarity. A malformed (non-boolean) or missing key falls back to the declared default, so a settings read failure or a corrupt entry never silently flips a tool off its default-on or default-off posture. `workflowAvailable: false` force-disables `ohpichamber_workflow` regardless of the setting.

## Host git wire contract

`host-git.ts` owns the zod contract for the `/api/git` payloads the Host server emits and its clients parse: `HostGitStatusSchema` (plus the batch-stream entry union), `HostGitBranchListSchema`, `HostGitWorktreeInfoSchema`/`HostGitWorktreeListSchema`, `HostGitNetworkOperationPlanSchema` and `HostGitNetworkOperationSnapshotSchema` with their sub-schemas, and the contributor-destination and checkout-trust payloads. Schemas are strict objects: a renamed or unexpected field fails validation, so contract drift surfaces as a parse error at the boundary instead of corrupting client state. See `DOCUMENTATION.md` for the wire-shape decisions behind nullable, optional and server-internal fields.
