# @ohpichamber/agent-contract implementation notes

This package holds two wire contracts:

1. The Canonical Agent API contract for `/api/agent/v1` (sessions, events, catalogs, errors), documented per topic in `README.md`.
2. The Host git wire contract in `src/host-git.ts` for the `/api/git` payloads the Host server emits and its clients parse: git status (single and batch-stream entries), file status rows, branch lists, worktree listings, network-operation plans and snapshots, and the contributor-destination / checkout-trust payloads.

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

## Maintenance rules

- The schemas are the single definition. Server routes validate outgoing payloads with them; clients parse responses with them and surface parse failures as errors, never as empty data. Neither side keeps a local copy or a hand-written TypeScript mirror.
- When the server gains a new field or variant, it is added here first and both sides update in the same change. Strict objects mean forgetting either side fails loudly at the boundary.
- `z.infer` types are the only TypeScript declarations of these shapes; consumers must not redeclare them.
