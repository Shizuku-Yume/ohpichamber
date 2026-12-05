# @ohpichamber/agent-contract implementation notes

This package holds two wire contracts:

1. The Canonical Agent API contract for `/api/agent/v1` (sessions, events, catalogs, errors), documented per topic in `README.md`.
2. The Host git wire contract in `src/host-git.ts` for the `/api/git` payloads the Host server emits and its clients parse: git status (single and batch-stream entries), file status rows, branch lists, worktree listings, network-operation plans and snapshots, the contributor-destination / checkout-trust payloads, and the mutation and query result payloads enumerated in the mutation-result section below.

Everything below records the reasoning behind the Host git contract so the server and UI copies stay deleted; the schema file itself carries no explanatory comments.

## Why the Host git contract lives here

Before this contract existed, `packages/ui/src/lib/gitApiHttp.ts` carried hand-written zod schemas for network-operation plans/snapshots while the server validated the same shapes imperatively in `network-operation-registry.ts`/`network-operation-storage.ts`; the high-traffic payloads (status, branches, worktrees) crossed the wire as unchecked `as` casts. A field renamed server-side compiled fine and corrupted client state silently. One zod module in the package both sides already share removes both the duplication and the blind casts. Schemas are strict objects because drift must surface as a parse error at the boundary, never as partially-poisoned state.

## Wire-shape decisions

These were verified against the server producers (`packages/web/server/lib/git/*`) and, where behavior depended on simple-git, empirically against simple-git 4.0.2.

### Status (`HostGitStatusSchema`)

- `current` is `string | null`. simple-git initializes `current = null` and only overwrites it when a branch header line parses; detached HEAD yields `'HEAD'` and unborn yields the branch name, but output without a branch header leaves `null`. The simple-git type is `string | null`; narrowing the wire to non-null would mis-declare the producer.
- `aheadBase` is a required key (`string | null`): the producer initializes it to `null` and always emits the key.
- `upstreamComparison` is an optional key with `object | null` value: the key exists only when the producer ran the comparison, and the comparison itself may find nothing (`null`). `diffStats` is optional because light-mode responses omit it. `mergeInProgress`/`rebaseInProgress` are always emitted by the producer (`null` or object) but schema-tolerant (`.nullable().optional()`) so partial producers sharing the schema do not fail.
- `attentionReason` is intentionally **not** part of this schema. The UI's old hand-written type declared it, but the status endpoint never emits it; the field belongs to `canonicalizeWorktreeState` output (a different endpoint, `POST /api/git/canonicalize-worktree-state`). Strictness here is deliberate: a payload carrying `attentionReason` fails, forcing consumers to source it from the right endpoint.
- The single-GET route's legacy non-repository payload (`{isGitRepository: false, files: [], branch: null, ahead: 0, behind: 0}` — note `branch`, not `current`) is deliberately **not** modeled. It is a different shape masquerading as a status; ownership of normalizing or separating it belongs to the server route, and clients must not treat it as a valid `HostGitStatus`.
- The status batch stream (`HostGitStatusBatchEntrySchema`) is a union of `{directory, isGitRepository, status}` success rows and `{directory, error, code}` error rows. The server's synthetic non-repository row (`{current: '', tracking: null, ahead: 0, behind: 0, files: [], isClean: true}`) lacks `unborn`/`aheadBase` and therefore does **not** satisfy the strict schema as of the contract's introduction; the server must emit the full shape (`unborn: false, aheadBase: null`) for non-repositories. This is an intentional forcing function, not an oversight.

### Branches (`HostGitBranchListSchema`)

- Branch detail entries pass through simple-git's `BranchSummaryBranch`: `{current, name, commit, label, linkedWorkTree}`. `linkedWorkTree` is optional because simple-git does not populate it on every listing path. The UI's old optional `tracking`/`ahead`/`behind` fields are never emitted by the server and are excluded — strictness rejects them, so a future simple-git version that starts emitting them is a conscious contract decision.
- Top-level `current` is `string` (never null) but may be `''` (unborn) or a detached-HEAD label absent from `branches`; consumers must not assume `branches[current]` exists.
- `defaultBranches` is always emitted by the server but stays optional in the schema for partial producers.

### Worktrees (`HostGitWorktreeInfoSchema`)

- Keys `title`, `pinnedAt`, `pinList`, `integrateCheckout`, `provenance` are absent when unset; `branch`/`head` are empty strings (not null) for detached/unreadable entries.
- `pinnedAt` is a positive safe integer and `pinList` matches `/^[A-Za-z0-9_-]{1,64}$/` because the server's write side (`worktree-metadata.ts`) validates exactly that; the wire never carries anything else.
- `provenance.prunable` is never emitted by the server's enrichment even though the old UI type declared it; it remains optional for tolerance but strictness covers the rest of the provenance object.

### Network operations (`HostGitNetworkOperationPlanSchema`, `HostGitNetworkOperationSnapshotSchema`)

- The wire snapshot's exact key set is `operationId, runtimeIdentity, transport, target, completedSteps, state` plus optional `error, stepResults, hydration`. Bookkeeping (`createdAt`/`startedAt`/`finishedAt`/`expiresAt`) exists only in the server's storage record wrapper and must never reach the wire; strictness enforces that.
- The plan response *is* a snapshot in state `planned` (the registry's `register` returns the same snapshot shape), so `HostGitNetworkOperationPlanSchema` is the same object narrowed to `state: 'planned'` with sync-transport pairing checks. `HostGitNetworkOperationSnapshotSchema` is the full state union. Per-state error-code allowlists are exported as the plain constant lists `HOST_GIT_NETWORK_OPERATION_STATE_ERROR_CODES` (mirroring the server's historical `STATE_ERROR_CODES` exactly), and both the per-state error schemas and the server storage substitution map derive from them, so the contract never reaches into zod internals. Hydration part failures carrying `STALE_BINDING` lift to a `conflicted` operation state, never `failed`, because the conflicted allowlist is the one that admits staleness codes.
- `error.code` values: the server's registry enum is a subset of the old UI enum. The UI-only codes (`REMOTE_URL_USERINFO`, `DESTINATION_SELECTION_REQUIRED`, `CONTRIBUTOR_MANAGED_TRANSPORT_REQUIRED`, `PATH_LENGTH_LIMIT`, `BRANCH_NAME_CONFLICT`) never appear inside a snapshot error — they surface through HTTP problem details — but the shared enum keeps them so one enum type serves both the snapshot and the problem-detail parsing paths. The per-state allowlists still pin exactly what a snapshot may carry.
- `transport` admits three shapes: a single transport, `{fetch, push}` for sync operations, and `null`. `null` is restricted by refinement to server-internal targets (`checkout-actions`, `contributor-fetch`, unbound `checkout-hydration`), which the server creates internally without a client-facing transport. `verification.reason` admits both `system-credentials` and `local-checkout-actions` because the server emits both.
- `target` covers the seven client-planable operations plus the two server-internal ones. `checkout-hydration` has two wire forms — bound (full repository authority + requirements, emitted through the plan API) and internal (bare `{operation}`, emitted for server-created hydration) — modeled as optional fields with an all-or-nothing refinement because zod discriminated unions reject duplicate discriminator values.
- Cross-field refinements (hydration summary derivation, part error pairing, sync step-result requirements, sync transport pairing, partial-clone checkout retention, bootstrap failure-detail pairing) mirror the server's own validators in `network-operation-registry.ts`/`network-operation-storage.ts` one-to-one; both sides now enforce identical invariants from one definition.
- Durable-recovery scrubbing is a documented server behavior, not a schema concern: snapshots recovered after a Host restart drop `actor` and `forceWithLease` and replace error messages with generic constants. Clients comparing targets across restarts must tolerate that loss; the schema accepts both forms because both are valid wire states.
- `HostGitNetworkOperationPlanSchema` rejects `transport: null` because internal operations are never planned through the client API.
- Bounded strings (`boundedString`) validate rather than transform: leading/trailing whitespace is rejected, never trimmed, so parse output always equals input. Newline-containing error messages are accepted by the contract while the server's storage layer rejects them on write, a deliberate skew the storage side owns.

### Bootstrap, contributor destinations, checkout trust

- `HostGitWorktreeBootstrapStatusSchema` pairs failure details with `status: 'failed'` exactly as the server validator does.
- Contributor-destination selection caps `expiresInMs` at 15 minutes, matching the issuer.
- The checkout-trust digest reuses the endpoint fingerprint format because the server issues it through the same fingerprint machinery.

### Mutation and query results

These cover the mutation endpoints whose payloads previously crossed the wire through the client's unchecked `completeStatusMutation` cast or a bare `response.json()`, plus the query endpoints cited with them (stash list/file counts, branch push status, conflict details, commit file diff, directory validation, canonical worktree state). Verification against the server producers in `packages/web/server/lib/git/` recorded:

- `success` is `z.boolean()` everywhere, never `z.literal(true)`, even where today's producer hard-codes `true`: the field is a success flag the type system already admits both values for, and pinning the literal would turn a legitimate future `false` response into a parse crash rather than a handled result. Strictness here is about structure, not value freezing.
- Sequencer results (`HostGitSequencerResultSchema`: rebase, merge, cherry-pick, revert, and the two continue endpoints) always carry `conflict` — the success path emits `conflict: false` — while `conflictFiles` appears only on the conflict path, never as an empty array on success; the cross-field refinement mirrors that exactly. The abort endpoints return a bare `HostGitSuccessResultSchema` shape with no `conflict` key.
- `HostGitCommitResultSchema.summary` is exactly simple-git's parsed `{changes, insertions, deletions}`; the object is constructed literal server-side, so no extra keys exist and strictness rejects drift. `changeId` is the Gerrit format (`I` + 40 lowercase hex) and `notes` is only ever `true` when present.
- `HostGitCommitResultSchema.commit` and `HostGitWorktreeCreateResultSchema.head`/`.branch` tolerate empty strings: the fast path (`returnAfterDirectoryCreated`) returns `head: ''` before the checkout exists, and simple-git's parse can yield empty fields on unusual output.
- `HostGitWorktreeCreateResultSchema.directoryCreated` is a required `z.literal(true)`: every creation path — attach, fast-path, and resume — emits exactly `true`. `sourceFetchReason` is only ever the literal `'access'` (single producer in `worktree-source.ts`), so the schema pins the literal; `sourceFetchFailed` is only ever `true` when present. `bootstrapStatus` reuses `HostGitWorktreeBootstrapStatusSchema` — the same assumption the bootstrap-status endpoint's client parse already makes today.
- `HostGitWorktreePreviewResultSchema` is deliberately separate from the create result: the preview endpoint emits exactly `{name, branch, path}` and nothing else, so a client must not treat preview as a partial create result.
- `HostGitWorktreeValidationResultSchema.resolved` is optional because the outer-catch failure path emits no `resolved` key at all; inside it, `mode` and `localBranch` are always present together on the normal path. `setupFailed` inside an error entry is only ever `true`.
- `HostGitWorktreeTitleResultSchema` carries `applied` and `by` in addition to `title`/`branch`: the server strips only `written` before responding, so the wire shape is wider than the client's old hand-written type declared. This is the drift class the contract exists to catch.
- `HostGitWorktreeArchiveSchema.sessionBinding` is required: every supported host composition wires the archive session service (`runtime.ts`), the binding is joined live at read time rather than stored with the archive, and the UI has always read it unguarded. The route's no-service fallback exists only in partial test compositions, not deployments. Restore and delete results always carry `sessionBinding` on every code path as well; restore's `phase` appears only in the finalizing paths.
- `HostGitConflictDetailsSchema` pins exactly `{statusPorcelain, unmergedFiles, diff, headInfo, operation}` with `operation` in `merge | rebase`. The UI's old hand-written type declared `original`/`modified`/`isBinary`, which the endpoint has never emitted — the schema excludes them so consumers stop reading dead fields.
- `HostGitCanonicalWorktreeStateSchema` keeps the full declared vocabulary for `worktreeStatus` (`pending`/`missing`) and `attentionReason` (`bisect`) even though today's producer never emits them: they are established wire vocabulary the client type has always admitted, and the mobile client can talk to a host running a different version. Enum membership tolerance costs nothing for malformed-payload detection; renamed or missing keys still fail strict parsing. `attentionReason` is a required key with a nullable value — the producer always emits it, unlike the client's old optional declaration.
- `HostGitCheckoutTrustDecisionSchema` models only the skip branch (`{state: 'skipped', digest}`); the run branch is a full network-operation snapshot already covered by `HostGitNetworkOperationSnapshotSchema`. Clients parse the union of the two.
- `HostGitChangeIdResultSchema` pins lowercase hex because git output is always lowercase; the sha allows the sha256 length for sha256 repositories while the Change-Id itself stays the Gerrit sha1 format. The route deliberately drops the `branch` field the underlying helper returns — strictness keeps it that way.
- `HostGitStashEntrySchema` requires a non-empty `ref` because the producer filters empty refs; `HostGitBranchPushStatusSchema` values are positive integers because the producer only lists branches with count > 0, while `HostGitStashFileCountsSchema` values admit zero because failed counts map to 0.
- The legacy `/api/git/push`, `/api/git/pull`, `/api/git/fetch` endpoints have no response schemas: they now always answer a 409 problem directing clients to the planned network-operation API, so there is no success payload to model.
- Server-side typing: `WorktreeCreateResult` in `service-contracts.ts` is `Omit<HostGitWorktreeCreateResult, 'bootstrapStatus'> & { bootstrapStatus: WorktreeBootstrapState }` rather than the bare `z.infer`, because the bootstrap state machine is deliberately loosely typed inside the server (the storage layer widens it again); tightening it is a server-internals refactor of its own. Every other field derives from the contract type, so scalar drift fails to compile. `GitCommitResult` (`commit.ts`) and the archive rows' session-binding view (`routes.ts`) are the contract `z.infer` types directly.

## Maintenance rules

- The schemas are the single definition. Server routes validate outgoing payloads with them; clients parse responses with them and surface parse failures as errors, never as empty data. Neither side keeps a local copy or a hand-written TypeScript mirror.
- When the server gains a new field or variant, it is added here first and both sides update in the same change. Strict objects mean forgetting either side fails loudly at the boundary.
- `z.infer` types are the only TypeScript declarations of these shapes; consumers must not redeclare them.
