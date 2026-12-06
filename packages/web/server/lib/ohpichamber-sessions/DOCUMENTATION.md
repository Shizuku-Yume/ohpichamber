# Native session Host helpers

## Ownership

This directory owns Host metadata and archive persistence, linked-item helpers, task naming, unread/duration projections, and worktree-move coordination. Agent execution, history, and live status belong to the Canonical Agent API and the Agent Service. Git owns checkout creation, bootstrap, and removal.

## Canonical session service composition

`createCanonicalSessionService` lives in `canonical-session-service.ts` and is the single composition point: it validates the injected dependencies, builds the shared Agent Service `request` helper, and wires the focused modules. `routes.ts` only registers HTTP routes and keeps route-layer concerns (problem-details shaping, query serialization, admission-not-ready responses). The service surface is split by domain ownership:

- `session-service-core.ts` owns admission and liveness lifecycle (speculative prepares, `withSessionAdmission`, reopen, scope resolution) plus create/fork/prepare. It composes the four smaller surfaces below through constructor injection; the circular-looking edges are constructor-injected (`scopeFor`/`reopen`/`hostScopeFor`/`metadata`/`updateMetadata`/`withSessionAdmission` are passed down, never imported back).
- `session-prompt-delivery.ts` owns send/steer/follow-up dispatch, delivery claims, cold-refusal retry, and acceptance receipts.
- `session-listing.ts` owns workspace inventory projection with per-session error isolation.
- `session-metadata-surface.ts` owns archive/unarchive, metadata get/set, rename, and session links, including the metadata write broadcast fallback.
- `session-operations.ts` owns abort/control, branch selection, BTW rekey, and family deletion.
- `session-queries.ts` owns read-only snapshot/history/receipt projections with out-of-scope validation.
- `session-relocation.ts` owns relocation recovery/commit/rollback and move-to-worktree. It never imports core; `assertWritableScope` is a pure helper in `session-service-types.ts` and liveness invalidation arrives as the injected `forgetLive`.
- `worktree-archive-lifecycle.ts` owns worktree-archive capture/finish/rollback, restore pin/finalize/cleanup, delete claim/finalize, archived-session listing, and the claim generation token. The relocate edge for restore moves is injected.
- `session-service-types.ts` holds every cross-module type plus stateless helpers (`parseCommand`, `assertWritableScope`, archive batch parsing) and the few zod schemas shared across module boundaries. It has no closures or state.

The composition creates two shared mutable collections once — `relocationControls` (in-flight relocation serialization, read by both core scope resolution and relocation) and `liveRootSessions` (liveness truth, mutated through injected `rememberLive`/`forgetLive` closures) — because their writers and readers span modules. Everything else is single-owner state inside its factory. The flat service object shape returned to callers is unchanged; the composition assembles it property-for-property.


## Persistence

- Canonical metadata patches may supply `expectedRevision`. The Host checks it inside the SQLite transaction and returns `409 METADATA_CONFLICT` without mutating or broadcasting stale writes; omitting it preserves merge-patch behavior.
- `host/session-state.ts` composes the stores on one shared SQLite connection. Shutdown fences new admissions, drains accepted work, and closes the connection.
- `session-metadata-store.js` is the durable Host metadata authority. Its storage `SessionMetadata` type retains legacy projection fields and is distinct from the gateway's validated public Agent Contract DTO.
- Read failures never pass as empty metadata and never authorize writes over unseen fields. Legacy file conversion is explicit and reports partial/error outcomes without writing SDK session records.
- `archive-store.js` persists archive state independently of worker execution and checks session write authority.
- Archive and root deletion call optional `onSessionsRetired` synchronously (fire-and-forget, never blocking or failing the archive/delete response) with the retired root and deleted family IDs so `project-actions` can stop agent-owned terminal runs (`../ohpichamber-control/project-actions.ts`). Unarchive is not a retirement. Archive and unarchive also call `onSessionArchiveChanged` with each id's project directory resolved at the route, and a successful delete — warm or cold, including worktree-archive family deletion — calls `onSessionDeleted` with every retired id and the project directory, because the canonical stream never reliably reports a deletion (the session's own stream is torn down with it). Both feeds are fire-and-forget like `onSessionsRetired`.
- Worktree-archive session facts are held in a claim-keyed pending map between capture and finish and publish exactly once, only after removal commits: the archive rolls back when worktree removal fails, so publishing `session-archived` at capture would announce an archive that never happened, and a throw during the store finish leaves the commit uncertain, which is why publication waits on success. The entry leaves the map in `finally` whatever happens, so a store failure cannot strand it, and a rollback drops it unpublished. The worktree archive route writes `session_archive` directly — no Host archive callback, no canonical frame — so without this finish-time publication subscribers would never learn of it. A worktree-archive family deletion captures the family directory before completion removes the Host session rows, because afterwards the scope is unrecoverable and the deletion facts would carry no project directory.

## Admission and liveness lifecycle

- Session-scoped operations always resolve through the workspace-admitting scope resolver, even for roots confirmed live in this process. Supervisor workspace scope capture is era-scoped to the service child and resets on restart, so re-admission is required for post-restart skill-source authorization.
- A verified refusal (a well-formed Agent Service problem document) completes a `reopen` admission at any HTTP status because reopen is idempotent restoration. Non-idempotent `create` and `fork` admissions leave 5xx failures as uncertain and settle via workspace-listing recovery.
- Stranded `create` and `reopen` admissions share one recovery path settled by the service's complete workspace listing (an absent root cannot be restored).
- A direct-command delivery claim (`host_direct_command`) releases only on a verified refusal proving non-acceptance. Transport loss and uncertain failures leave it pending as `COMMAND_IN_FLIGHT`; accepted rows never release.
- Canonical prompt routes (`POST /sessions/:id/runs`, `/steer`, `/follow-up`) return `503 AGENT_UNREACHABLE` before scope capture, admission claim, reopen, or dispatch whenever the Agent Service supervisor phase is not `ready`. Because this guarantees the command never reached the runtime, clients may safely resend with the same `Idempotency-Key` (`packages/ui/src/sync/DOCUMENTATION.md`). Readiness is read per request so routes recover automatically once ready; failures past the forwarding boundary keep `500`/`503 SERVICE_UNAVAILABLE`.

## Domain boundaries

- Prepared sessions remain speculative until `create` claims them or an authorized operation addresses their session ID; inventory omits un-adopted drafts. Adoption cancels their cleanup timer and claims the pool entry serialized against timeout, discard, and shutdown; operations targeting an entry already claimed for deletion fail with `COMMAND_IN_FLIGHT`. This rule applies across all retained surfaces (web, Electron, hosted mobile, Capacitor).
- Snapshot and inventory reads accept an `AbortSignal`. Failed workspace reads surface explicit inventory errors rather than empty workspaces; Host cleanup rejects partial inventories before removing files.
- Linked-item updates (`session-linked-issues.ts`) mutate the authoritative record at write time, preserve unrelated fields by stable identity/provider matching, and reject ambiguous unlink requests. Link kinds are `issue`/`pull` for native GitHub threads and `external` for everything else, with `guest` accepted only as a legacy write kind for entries earlier builds persisted; the session linker (`session-link.ts`) classifies only GitHub threads natively, so former tracker addresses (linear.app and friends) are plain external links. Write operations (`parseLinkOperation`) accept only those four kinds. Entries persisted by earlier builds with kind `linear` or `tracker` are inert data: storage never validates stored entries against the write schema, and unlinking still matches them by url or identifier equality, so old links stay removable but nothing new can produce those kinds. Host egress (`getMetadata`, `setMetadata`, `setSessionLinks`, `rename`, session listing) projects stored metadata through the agent-contract `projectSessionMetadataForRead` before strict validation: entries of kinds no build can serve and namespace keys outside the contract are dropped from the wire answer rather than failing the whole session read, while the stored document is never rewritten by a read.
- Worktree moves (`worktree-move.ts`) carry explicitly named files rather than inferring ownership from a whole-worktree diff. The mover is captured on first use after Git registration fills the Host bridge (returning `503` without caching missing dependencies before then) and preserves setup-wait retries.
- Unread baselines and turn-duration data are persisted projections, not live activity sources. Shared UI uses the Canonical unread mutation.
- Session creation, dispatch, status, and waiting in the control service use the injected Canonical session service.
