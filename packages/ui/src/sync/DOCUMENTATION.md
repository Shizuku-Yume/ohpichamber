# Sync architecture, event handling & store update rules

## Scope

This document covers client-side session and data synchronization in `packages/ui/src/sync` under the Canonical API contract and store update rules.

### Session data scopes

1. **Directory-scoped sync stores** (`sync-stores.ts`, `ChildStoreManager`): created on demand per initialized directory; own live session state, inline-part messages, approvals, questions, snapshots, queue, catalog, shell jobs, and runtime statuses. Backed by single-flight per-session SSE (`subscribeSessionEvents`) and `client.listSessions(workspaceId)`. Read via `useSessions()`, `useSessionMessages()`, `useSessionStatus()`, `useSessionPermissions()`, `useSessionForms()`, `useSessionPartsForMessages()`, `useDirectoryStore()`, and `useDirectorySync()`. `sync-runtime-context.ts` owns shared contexts; `session-message-hooks.ts` and `session-message-records.ts` (re-exported by `sync-context.tsx`) own selectors and snapshots. Pre-mount reads share the same store and loader with a 30 s expiry if no provider mounts, without creating another transcript authority.
2. **Global sessions cache** (`packages/ui/src/stores/useGlobalSessionsStore.ts`): global active and archived session lists, entity maps, active root/parent-child/directory indexes, and Session Retention cleanup. Covers cold, archived, and unopened directories. Live truth across initialized directories comes from `useAllLiveSessions()` and `useGlobalSessionStatusStore`.

### Cross-cutting admission and live derivation rules

- **Held attachments** (`held-attachments.ts`): `saveOnSend` and `saveCopyOnSend` save through Host-owned `saveWorkspaceAttachments`, not agent SDK temp-file APIs. Input-store prep updates only the captured draft's unchanged files; native prompt and queue admission prepare held files before uploading Canonical attachment identities. Failed saves block admission, runtime changes drop old Host results, and path-note sizes measure uploaded bytes.
- **New-draft admission**: `onSessionCreated` reports the acknowledged session and resolved Host directory before mode application or first prompt. Composer reference transfer and failed-send restoration use that receipt, never a later live selection; runtime changes suppress stale metadata writes and notifications.
- **Pending forms and approvals**: Pending questions/forms stay in each directory child's `form[sessionId]` bucket; canonical snapshots and question events replace only that session's requests, subscribers observe only their buckets, and historical tool output is not a pending-question authority. Ordinary child-session lineage does not imply operator-child or workflow-agent takeover; pending tool approvals keep CAS-scoped canonical responses, and taking over a ruleset never becomes blanket approval.
- **Live work and cost alerts**: `session-live-work.ts` derives Guest tool intent and context fill only from reducer-admitted events and adopted snapshots (snapshot tools must belong to the active run, terminal events clear live tools, compaction invalidates context readings, and the bounded cache resets with the runtime). `session-cost-alerts.ts` runs after `handleEvents` applies live `message.created`/`message.updated` (with `usage`) or `subagent.updated`; a root alerts when `readSessionCostTree` (canonical `usage.cost.total` + `useSubagentsStore`/child costs) crosses a threshold upward. Snapshot adoption and `hydrateParent` bypass `handleEvents` so history never replays alerts; each root tracks its highest announced threshold until the runtime changes (raising a threshold allows one new alert).

## Snapshot startup and cold-send recovery

Snapshot and workspace reads use `STARTUP_RETRY`: non-retryable failures stop immediately, exhausted failures preserve prior state and surface a loader error, and retired loads stop before another request. Adopted snapshots invoke `onSnapshot`, which attaches SSE only while the session holds a stream (see [stream lifecycle](#stream-lifecycle-and-disconnection-rules)).

- **Discovery recovery**: Discovery recovers materialized root sessions via the same snapshot loader when a newer head or epoch changes run control; older discovery cannot displace newer live state, and failed recovery preserves cached transcript and activity. Stop requests snapshot recovery when its authoritative read finds no active run, clearing stale controls without relaunching.
- **Cold-send recovery**: Cold snapshots remain worker-free and unsubscribed. Normal sends from a cold or absent snapshot request a recovery snapshot only after native acceptance, queued behind any in-flight load within the startup budget before stream attachment; snapshot errors never replay or reject an accepted send, and the stream attaches from the returned cursor. Manual history retry followed by send takes the same path.
- **Shared behavior and notifications**: Web/PWA, Electron, hosted mobile, and Capacitor share this Canonical Client pipeline (gap recovery, pending-request snapshots, reference preservation, monotonic Host metadata revisions, non-overwriting cross-directory status seeding). Host notifications arrive on the separate control stream and validate envelopes (including desktop-delivery flags) before showing shared-answer/plugin toasts or calling `RuntimeAPIs.notifications`; local desktop delivery is not duplicated, and a remote Host's desktop delivery does not suppress local notifications.

## Host operational metadata authority

Read/modify/write metadata actions send the confirmed Host revision; `METADATA_CONFLICT` re-reads and recomputes the merge patch up to 3 attempts, while other errors and runtime switches reject without retrying.

- **Ownership**: Host owns operational metadata (pins, color, icon, notes), workspace associations, archive state, and folder membership; OMP owns session titles in session storage. Execution records and UI caches are not metadata fallbacks. `PATCH /api/agent/v1/sessions/:sessionId/metadata` requires `{ changes: { ... } }` and returns `SessionMetadataState` (`{ sessionId, revision, metadata }`).
- **Monotonic revisions**: Revisions are non-negative decimal uint64 strings compared via `compareCounters(left, right)` (length then lexical). `mergeHostSession` (`event-reducer.ts`) rejects older `headSequence` within the same epoch, older `metadataRevision`, and older `archiveRevision`.
- **Discovery and scoped failures**: Discovery is event-first (`ohpichamber:session-created` refreshes the affected directory; stream restarts re-list via reset) with a 120 s periodic re-list backstop (`sync-context.tsx`) for out-of-band CLI/cold mutations. `client.listSessions(workspaceId)` returns `{ items: Session[], errors: Record<string, string> }`; `isSessionDiscoveryFailed` (`globalSessions.ts`) preserves cached `Session` records in failed scopes instead of treating absence as an authoritative empty snapshot, while sibling scopes reconcile normally.
- **Metadata ownership guards**: Prompt, goal, and review metadata operations retain submission-time runtime key and switch revision; switching away and back or to another Host invalidates them without automatic replay. Session knowledge reads recheck that owner after an earlier delivery report and before the next Host request; ordinary read failures may omit knowledge, while stale ownership rejects the send.

### Why a shown session's record is read again instead of waiting for events

Events can drop during stream gaps or offscreen parks, and warm switches skip `syncSession`, leaving stale metadata or Context sources visible.

While Work Status Context sources are visible and enabled (`useSessionRecordDemand`), `ChatContainer` (`useSessionRecordRefresh` / `refreshSessionRecord`) reads `getSession` and `getSessionMetadata` once per visit and on reconnect (`online`, `isConnected` false-to-true, subsequent `event-stream-ready`). Pinned columns and mini chat have no Work Status and never read; cold opens use `syncSession` (`loadHostState`). Reconciled reads preserve in-flight live edits and never restore missing or archived rows.

### Workbench metadata: pins, unread marks and turn length

Pins, unread marks, and last-turn duration live in Host operational metadata (`packages/agent-contract/src/metadata.ts`): `ohpichamber.pinned = { at }`, `ohpichamber.workbench = { lastIdleAt?, viewedAt?, lastTurnOutcome? }`, and `ohpichamber.turn = { endedAt, durationMs }`.

- **Pins**: Pin IDs are a pure derivation over the global session records (`ohpichamber.pinned` in metadata, active and archived) overlaid with the optimistic pending slice in `useSessionPinnedStore`. There is no separate pin list to reconcile because the Host metadata record is the only authority: any surface's write — including another window's — becomes visible the moment the session record carries it, and nothing local can disagree with the server once the optimistic slice clears. `usePinnedSessionIds()` composes both stores, `readPinnedSessionIds()` serves imperative reads, and either a metadata write or `resetSessionPinsForRuntimeSwitch` invalidates them. `migrateLegacyPins` runs once per runtime boot as a `serverStateBoot` entry, moving legacy `localStorage` (`oc.sessions.pinned.v2`) pins into metadata and retaining failed writes for the next boot. `toggleSessionPin` serializes clicks per session via `pinQueues` so the last click wins server-side.
- **Unread marks**: Unread when `lastIdleAt > viewedAt` or `viewedAt` is absent. `isSessionUnread` reports top-level, unarchived sessions only (subtasks roll up to parents). `markSessionUnreadSeen` advances `viewedAt` optimistically and restores the prior watermark on failure unless replaced by something newer.
- **Turn length**: Host measures `run.started` to `run.completed`/`run.failed`/`run.cancelled` by `runId` and writes `endedAt`, `durationMs = max(0, finishedAt - startedAt)`, `lastIdleAt`, and `lastTurnOutcome` in one patch (subsession runs skip and roll up into the root). `getRecordedTurnDurationMs` renders only when `endedAt` is within 1 s of `lastIdleAt`.
- **Subtask turns**: Child records carry no idle mark; collapsed activity and tray counts union metadata unread with `useNotificationStore` before applying `notifyOnSubtasks`. `useNotificationStore` is never authoritative for a top-level row.

## Session record publisher (`session-publisher.ts`)

One session's record lives in several holders at once: the global sessions store, the session row of every directory child store whose list carries it, the runtime copy inside each snapshot, and the `pendingMetadata` buffer. Every write — `loadSessions` discovery, `refreshSessionRecord` (`use-sync.ts`), the `onSnapshot` republish, and all of the `session-*-actions` modules — goes through `publishSessionRecord` / `publishSessionRecords` so no holder can drift ahead of another; readers use `findPublishedSession` for the freshest merged copy and `revisePublishedSession` for read-modify-write against it. The publisher exists because the merge must follow each field family's own authority rather than the write that happens to arrive:

- **Field families merge on their own counters** (`mergePublishedCopies`): runtime fields (`epoch`, `headSequence`, `runtimeStatus`, `activeRunId`, `updatedAt`, `mode`) pick the freshest copy — same-epoch copies compare by `headSequence`; cross-epoch copies cannot compare heads (the sequence restarts each epoch), so live-status rank decides first (a copy mid-run outranks a settled one), then head, then `updatedAt`. Metadata and archive state pick the highest `metadataRevision`/`archiveRevision` across full copies via `mergeHostSession`. A child row advanced by live events therefore outranks a stale global copy and even the patch the server just confirmed, because its counters are newer. Cross-family fields never compare against each other — the clocks behind them are unrelated.
- **Presence-carrying optionals union across copies**: `title`, `continuationPending`, and `loop` come from the freshest runtime copy first, but a copy that never carried the field cannot erase the value another copy holds. The merge union is asymmetric on purpose because a snapshot or list-time copy carries presence, never absence: the holder simply never learned the field.
- **Buffered `pendingMetadata` participates as a metadata-only copy**: it joins the merge on the row's runtime frame so its revision competes for the metadata family even before any store projects the session. Runtime-only copies are represented as full `Session` frames with the zero metadata/archive family (`metadataRevision`/`archiveRevision` of `"0"`, `metadata: null`) — the zero revision is the bottom of every counter ordering, so the frame competes for runtime fields and never wins a revision merge against a real copy, which makes the revision-guarded host merge total over every carrier without partial types. Buffers join on the row's runtime frame (or that zero-family frame when only a snapshot exists) so the metadata family is complete even when the frame is runtime-only; otherwise the buffer would sit out the metadata competition entirely.
- **Directory gating**: the merged record installs into the global store and into every child store whose rows, snapshot, or buffered metadata already overlap the session. A store that never held the session stays untouched unless the publish names its directory explicitly — rows must not materialize in stores whose list never named the session, because discovery lists are the authority on directory membership. An archived record never inserts into a store that does not hold it yet (discovery excludes archived rows), though it still updates rows already present. An explicit caller-named directory admits the row even when nothing in the store overlaps the session yet, while the resolved workspace directory alone only narrows an existing overlap.
- **Snapshots are runtime-only**: a publish syncs `title`/`continuationPending`/`loop` into the snapshot's runtime copy but never run control — epoch, head, status, run id, and mode are live-channel truth that reaches the snapshot exclusively through the event pipeline and snapshot fetches; writing a list-time record back would resurrect runs the live channels already finished. Symmetrically, `installSessionSnapshot` keeps the row's metadata/archive family when it merges the snapshot's runtime frame into the projected row, because a snapshot read carries no fresher metadata than the stores.
- **Buffered metadata release**: `installHostSession` releases the `pendingMetadata` entry when the row arrives even when the merge leaves the record unchanged (the buffer's revision lost or tied), because the buffer exists only to bridge the gap before the first row — once the session is projected the row itself carries the family. Deletion events release the buffer too, so a deleted session's metadata cannot land on a later session reusing the id.

## Canonical workspace resolution and directory bootstrap

`bootstrapGlobal` (`bootstrap.ts`) runs `client.listProjects()` and `client.listWorkspaces()` via `Promise.allSettled`, records scoped errors in `discoveryErrors`, retains cached entries matching error IDs, and commits valid siblings.

`bootstrapDirectory` (`bootstrap.ts`):
1. Calls `client.resolveWorkspace(directory)` (`POST /api/agent/v1/workspaces/resolve`); public `Workspace` carries identifiers, name, and relative display path (no Host filesystem path), and only the admitted caller directory binds the returned workspace ID.
2. Registers the mapping via `registerWorkspaceDirectory(workspace.workspaceId, directory)`.
3. Runs two concurrent lanes:
   - `sessions`: `loadSessions` (`session-discovery.ts`, wired into the bootstrap in `sync-context.tsx`) calls `client.listSessions(workspace.workspaceId)`, merges each row through `mergePublishedRecord` (preserving mutations and deletion tombstones newer than captured `sessionRevision`) and fans the merged rows out through `publishSessionRecords`, materializes live sessions without snapshots, recovers parent task records on newly discovered children, seeds scoped runtime statuses, and retains prior state on failed discovery. A mutation that landed after the read started outranks the whole fetched row (`sessionEventRevision` newer than the captured revision keeps the store's row); otherwise the publisher merges every holder's copy, with the store's own rows and the snapshot's runtime copy widening first so the snapshot frame competes for the runtime fields. Only a root session has a snapshot to materialize — a child is read through its history when opened — and discovering a child must also recover its parent's task tool record. A metadata record announced before the read is newer than the row the list carries, and the list is the first place its directory is known, so those rows install through `installSessionList`, the same path an event uses. Session mutations are event-driven (creates arrive through `ohpichamber:session-created`, archive/delete/rename through the canonical stream, and both reset paths re-list on stream restart); the provider's interval re-list is only the recovery backstop for mutations no event covers yet — sessions created or deleted outside the Host (OMP CLI) and cold renames — so it runs on a long cadence instead of re-listing every workspace every few seconds.
   - `environment`: calls `getModels`, `getProviders`, `getAgents`, and `refreshBackgroundShells` via `client.getShellSnapshot({ kind: "workspace", workspaceId })`.

`ChildStoreManager` deduplicates bootstrap demand by normalized directory path and caps concurrency at 2 (`selected` > `active-project` > `expanded` > `visible` > `background`), returning separate `sessions` and `environment` statuses. Each read runs inside `STARTUP_RETRY` (8 attempts, 1 s–8 s backoff, ~39 s waits) with independent stale-runtime/directory guards and `ProblemDetails.retryable`. Failed environment initialization stays failed (never marked complete) and requeues once after `sessions` finishes if idle and unqueued; `isRetryableBootstrapError` retries network, HTTP 408/429/5xx, `retryable: true`, and unclassified errors once per connection signal, leaving other 4xx and `retryable: false` failures failed until inputs change.

## Parked admission on cold start

`subscribeSessionAdmission` parks a routed `?session=<id>` selection whose directory is not yet admitted:

- Stays parked while global discovery has not indexed the session or resolved its directory (project-list arrival alone does not discard it).
- Drops only when discovery completes (`hasLoaded`) and the session is absent, or when newer navigation supersedes it (permanently removed projects stay parked invisibly).
- Restores once admitted, and `adoptAuthoritativeSessionDirectory` promotes guessed selections after discovery commits.
- Root sessions in linked checkouts strictly inside a registered project admit only by exact recorded directory via `nestedSessionOwners` (read-only association verified against unscoped Host workspace listing rows; drops on relisting removal; never joins the project list or worktree topology).
- Per-chat sessions bind their Host-relative `displayPath` directories globally from `listWorkspaces` (resolved against the project root) so snapshot fetches address the owning workspace.

## Ownership map

| Layer / Store | Owns | Scope & Update Frequency |
|---|---|---|
| `ChildStoreManager` & `child-store.ts` | Priority-scheduled directory bootstrap plus `session`, `message`, `permission`, `form`, `snapshot`, `queue`, `catalog`, `shell`, `session_status` | One runtime & directory store; 33 ms stream flushes & discovery |
| `SessionMessageLoader` | Single-flight message loading, pagination (`HistoryPage`), snapshot recovery (`SessionSnapshot`), prefetch, optimistic reconciliation, cache retention | One runtime, directory, and session ID |
| `event-pipeline.ts` | Single-flight per-session SSE (`subscribeSessionEvents`), contiguous sequence gating, backoff recovery, stream invalidation | Active session streams across all directories |
| `session-discovery.ts` | Directory session-list discovery: revision-gated merge against in-flight mutations, publisher fan-out, live-session materialization, child-parent recovery, scoped runtime-status projection | One runtime, per directory, single-flight |
| `stream-lifecycle.ts` | Viewed/external/stream-request registry, off-screen slot choice, stream park/resume timers, child-session detection for stream authority | One runtime across all directories |
| `event-reducer.ts` | Pure canonical event reducer: uint64 sequence checking (`compareCounters`), inline `message.parts`, approvals, questions, queue, catalog, shell, cleanse, advisor, Host metadata | Directory store state transitions |
| `session-publisher.ts` | The one write path for session records: cross-holder revision merging, directory-gated fan-out, snapshot runtime-copy sync (see [Session record publisher](#session-record-publisher-session-publisherts)) | All record writes in active runtime |
| `sync-runtime-registry.ts` & `sync-refs.ts` | Per-`SyncProvider` `SyncActionDeps` bag keyed by runtime; imperative session reads and pre-discovery directory hints resolve the active provider's bag | One bag per mounted provider instance |
| `global-session-status.ts` | Incremental non-idle status index reconciled from events/snapshots (`SessionRuntimeStatus`) plus active-ID set | All known directories in active runtime |
| `session-ordering.ts` | Ephemeral lifecycle rank comparing roots to roots and siblings sharing `parentSessionId` | All known sessions in active runtime |
| `session-activity-timing.ts` | Run/turn elapsed time from `run.started`/`turn.started`/`turn.completed`/`run.completed` and live activity | All known sessions in active runtime |
| `global-blocking-requests.ts` | Cross-directory pending approvals, questions, and Host page waits (see [Blocking request coordination](#blocking-request-coordination)) | All initialized directories in active runtime |
| `scoped-blocking-requests.ts` | Pending approvals and questions for a session and its subagent descendants | One session hierarchy |
| `background-shells.ts` | Background shells (`ShellJob`, `RunningShell`, `ShellSnapshot`) via `shell.updated` and workspace `ShellSnapshot` | All known sessions in active runtime |
| `useCleanseStore.ts` | Live Cleanse progress (`discovering`, `repairing`, `verifying`, `completed`, `failed`, `cancelled`) with same-epoch sequence & opaque epoch scoping | All known sessions in active runtime |
| `useAdvisorStore.ts` | Live Advisor watchdog notes with same-epoch sequence, opaque epoch scoping, and note deduplication | All known sessions in active runtime |
| `send-reconciliation.ts` | Interrupted-send receipt polling and shadow state keyed `${sessionId}:${correlationId}` (`accepted`/`rejected`/`unknown`) | Ambiguous in-flight sends in active runtime |
| `session-action-deps.ts` | Shared action kernel: dependency-bag access, canonical record publication and metadata fan-out, branch installation, load invalidation, live-store removal, connection wait, live-activity derivation | Leaf module; imports no feature module — session directory resolution and navigation side effects arrive through the `registerSessionDirectoryResolver` / `registerSessionNavigationHooks` inversion registries wired by `session-selection.ts` at module init. Because `useConfigStore` reaches `session-ui-store`/`session-selection` while this module is still mid-evaluation, registration can run before its body finishes, so each registry box lives behind a hoisted function declaration (keyed in a `WeakMap` by that function) rather than a `const`/`let` that would still be in TDZ |
| `session-send-actions.ts` | Native send pipeline (`sendMessage`, `optimisticSend`), per-session send ordering, ambiguous-send adoption, optimistic echo reconciliation, abort/compact/builtin controls | Sends in active runtime |
| `session-steer-waits.ts` | Steer echo promotion, delivery watches, queued-steer restore/settle | Steer waits in active runtime (imported by `session-send-actions.ts`, never the reverse) |
| `session-metadata-actions.ts` | Metadata CAS mutations (`patchSessionMetadata`, linked issues, pins, work state, context-obligatory messages, titles) | Metadata writes in active runtime |
| `session-lifecycle.ts` | Session CRUD, deletion finalization and chat-directory cleanup, relocation, branch navigation (revert/refetch), forks, slash undo/redo | Lifecycle mutations in active runtime |
| `session-archive.ts` | Archive/unarchive batch planning, commit, and restore status re-reads | Archive transitions in active runtime. Archive discards a session's status, so after restore only a fresh live read — never an older directory snapshot — can certify it idle, and a rejected read is unknown rather than idle; those re-reads are the commit cost and run with bounded concurrency. Sessions whose archive must rewrite a linked session's metadata (review/btw parent unlink or fork delete) stay on the per-session path rather than the server batch |
| `session-request-replies.ts` | Approval/question CAS replies, subtree dismissal with card restore | Blocking-request replies in active runtime. A terminal event can race a failed reply, so recovery prefers a fresh native pending-set replacement and restores the prior card only when that state is unknown |
| `session-ui-store.ts` | Active selection + draft state and its trivial mutators; navigation/draft member surface wired to the owning feature modules (`session-selection.ts`, `draft-session.ts`) | App UI state (navigation & draft edits) |
| `session-selection.ts` | Selection and runtime memory: `setCurrentSession`, runtime-switch prepare/restore, directory resolution/conflict reporting, rekey, remembered directories; registers the directory resolver and navigation hooks into `session-action-deps.ts` at module init | Active selection in active runtime |
| `draft-session.ts` | New-session draft lifecycle (`openNewSessionDraft`/`closeNewSessionDraft`/target overrides), the shared workspace-resolution cache and chat-directory preparation, `resolveDraftWorkspace`/`persistDraftTarget`/`resolveCreatableDraftDirectory`/`clearPendingDraftPreparation` draft-creation helpers, `NewSessionDraftState`/draft types | Draft state in active runtime |
| `draft-materialize.ts` | Draft admission/materialization: `materializeOpenDraftSession`, `createSessionWithDraftLifecycle`, worktree bootstrap/start-directory resolution for the materializing draft; reads the shared workspace cache through `draft-session.ts` (one-way dependency, never the reverse) | Draft admission in active runtime |
| `session-send-path.ts` | Send routing primitives: `resolveSendSelection`, `expandCanonicalSkills`, `assertSendRuntime`, `routeMessage`, `admitPromptAttachments`, send types | Send path in active runtime (imports `sendMessage` from `session-send-actions.ts`, never the reverse) |
| `draft-submit.ts` | The draft/existing-session message submission as an explicit step machine - prepare echo -> create session -> apply mode/goal -> admit attachments -> dispatch - each step carrying its compensation; inputs captured once at submit time in a `DraftSubmitCapture` (no mid-flight live-store reads of mutable values) | Composer/guest/plan/multirun first sends |
| `assistant-session-create.ts` | `createSessionFromAssistantMessage`: worktree creation + session create + first send for the assistant fork flow | Assistant fork actions |
| `session-worktree-store.ts` | Per-session worktree attachments AND worktree attachment metadata + topology: `worktreeMetadata`, `availableWorktrees`, `availableWorktreesByProject`, `worktreeDiscoveryByProject`, `nestedSessionOwners`, `setWorktreeMetadata`/`getWorktreeMetadata`, runtime-switch topology memory, persisted topology subscriber | Worktree topology and attachments in active runtime |
| `useGlobalSessionsStore.ts` | Global active/archived entities plus root, parent/child, and directory indexes | All opened project/worktree session lists |
| `session-warming-sync.ts` | Hydrates `useSessionWarmingStore` for active root (and reconnect) and prunes deleted sessions after global snapshots | Active runtime via `SyncRuntimeEffects` |
| `viewport-store.ts` | Scroll anchors, session memory, timeline loading indicators | App UI state (scroll & switches) |
| `attachment-files.ts` | Attachment picker allowlists, MIME/content validation, structured-text sanitization, HEIC conversion | Local chat attachments |
| `document-attachments.ts` | Bounded Office/OpenDocument extraction, text serialization, embedded-image extraction, positional citations | Office chat attachments |
| `input-store.ts` | Pending input text, synthetic parts, attached files, pending guest attach, and draft-id-bound native share / Dictate payloads (consumed only by that draft's composer) | Composer input state (typing & attachments) |
| `selection-store.ts` | Per-session model, agent, and variant/effort overrides | App UI state (picker changes) |
| `voice-store.ts` | Voice mode, connection, and activity state | App UI state (voice toggle) |
| `extension-waits.ts`, `pr-watch.ts`, `useAutoReviewStore.ts` | Hydrate-once Host lists (extension waits, PR watches, auto-review runs) with `idle | loading | ready | error` status; failed hydrates never install an authoritative empty list and retry with bounded backoff (`hydrate-retry.ts`, 500 ms/1 s/2 s) driven by the sync modules, so surfaces render an empty list only once a read actually succeeded (`ready`) | All sessions in active runtime |

`hydrate-retry.ts` episodes: each trigger (subscribe, stream reconnect, failed mutation recovery) opens an episode with a fresh retry budget, sharing a read only while it is still pending because the snapshot is authoritative whenever it is read. An episode ended by unsubscribe or runtime switch is inert — its continuations can neither publish status nor reschedule, and they do not block the next episode.

## Native authored file resources

Commands, prompt templates, and authored skills use `CanonicalClient.fileResources`. Directory stores retain catalogs and decimal revisions (preserving prior catalogs on failed reads and invalidating pending publication on runtime switch); inherited resources are read-only.

The composer and goal objective submit leading `/name` input through `api/fileResourceExpansion.ts` without substituting `$ARGUMENTS` or positional placeholders. The worker expands slash commands then prompt templates once, classifying output as command, template, or unmatched text (even when unchanged); command bindings override template bindings, and selected `agentId`/`modelSelection` override prompt bindings. Goal prep reuses this output, queue admission captures expanded text/skills/bindings with provenance preventing double expansion, context comments support leading `/template`, and expansion failures reject the send.

Native session skills expand via the addressed root's active skills catalog revision and worker generation (workspace authoring IDs do not substitute); Settings commits remain Host-owned with persisted source revision distinct from worker apply results, and skill links open the canonical Settings resource. All four surfaces route expansion through the Canonical gateway without importing SDK code or selecting localhost.

## Event pipeline and sequence gating

Ephemeral BTW (`btw.delta`/`btw.completed`), subagent (`subagent.updated`), recap (`session.recap`), and suggestion (`session.suggestion`) observations share the per-session sequence; the directory reducer advances the live head before their dedicated stores (`useBtwStore`, `useSessionRecapStore`, `useSessionSuggestionStore`, `syncSubagentUpdate`) apply them so duplicates and gaps cannot mutate those stores or cause false gap recovery. `run.started`/`turn.started` clears the session's suggestion.

`event-pipeline.ts` subscribes via `canonicalClient.subscribeSessionEvents(sessionId, cursor, onEvent, onInvalidated, onError)` to the `CanonicalEvent` discriminated union (32 data variants + `stream.invalidated`) defined in `packages/agent-contract/src/events.ts`. Every data event carries the `DataEventEnvelope` fields `{ sessionId, epoch, sequence, timestamp }`, and user text parts retain typed `sessionMentions` across events, history, and snapshots.

### Sequence gating invariants

`applyDirectoryEvent` (`event-reducer.ts`) validates every event against `SessionSnapshot`:

1. **Epoch match**: `event.epoch !== snapshot.session.epoch` returns `{ kind: "resnapshot", state }`.
2. **Duplicate check**: `compareCounters(event.sequence, snapshot.session.headSequence) <= 0` returns `{ kind: "duplicate", state }`.
3. **Contiguity check**: Only strictly contiguous sequences (`BigInt(event.sequence) === BigInt(snapshot.session.headSequence) + 1n`) apply; any gap triggers `{ kind: "resnapshot", state }`.
4. **Ownership mismatch and structural recovery**: Returns `{ kind: "resnapshot", state }` on:
   - `approval.*` or `question.*` where `sessionId !== id` or `epoch !== event.epoch`
   - `queue.updated` where `queue.sessionId !== id`
   - `catalog.updated` where `worker.workspaceId !== snapshot.session.workspaceId` or `worker.rootSessionId !== snapshot.session.rootSessionId`
   - `shell.updated` where `job.sessionId !== id`, `job.epoch !== event.epoch`, or `job.workspaceId !== snapshot.session.workspaceId`
   - `part.completed` where `part.partId` has no owning `messageId`, or `part.delta` targeting a non-text/non-reasoning part
   - `tool.started` / `tool.completed` with unknown `toolCallId`
   - `session.compacted`
5. **Stream invalidation**: `stream.invalidated` carries no sequence or cursor; replay exhaustion, epoch changes, and delivery overflow trigger snapshot recovery. Unexpected closures trigger transport error recovery; intentional teardown does not.
6. **Opaque cursor ownership**: Only the Host supplies `SessionSnapshot.cursor`; the pipeline never parses or synthesizes it, advancing local `headSequence` while keeping the snapshot cursor for recovery.
7. **Flush batching**: Events throttle to `FLUSH_FRAME_MS` (33 ms), with the first event after idle flushing immediately and applying in one transaction that clones only touched slices.

### Stream lifecycle and disconnection rules

`stream-lifecycle.ts` owns the stream registry (viewed sessions, external viewers, per-session send requests) and the attach/park/off-screen machinery behind `createStreamLifecycle`; `sync-context.tsx` keeps only the provider wiring. One tab per runtime holds the origin's off-screen live stream slot through a Web Lock (`ohpichamber:offscreen-session-stream:<runtimeKey>`); without Web Locks each tab keeps its own slot. The single off-screen live session a tab streams while holding the slot is a session waiting on the user before a running one, keeping the already-attached one on ties; other off-screen live sessions update through session discovery. Leaving an idle chat frees its connection at once, because rapid switching must not hold one stream per chat visited.

- **Stream budget**: Browsers share 6 HTTP/1.1 connections per origin across tabs, and each stream holds one, so excess streams stall every other request (including approval responses). A session holds an SSE stream only while viewed (`setActiveSession` or external viewer), selected as this tab's off-screen live slot, requested by a send within the last 15 s, or actively streaming BTW deltas (which are transient and cannot be replayed). Idle chats detach immediately on switch; off-screen streams still wanted or whose run just ended recheck every 15 s and detach when no longer wanted, so post-run events such as suggestions still arrive and expired send requests release; a parked session reattaches from its snapshot head (`epoch:headSequence`) when viewed again. Off-screen live sessions (`running`, `awaiting_approval`, `awaiting_input`) share one origin-wide slot under Web Lock `ohpichamber:offscreen-session-stream:<runtimeKey>` (preferring user-waiting sessions; ties keep the attached stream; 1 slot per tab without Web Locks), while remaining off-screen live sessions and parked sessions that start running elsewhere update through session discovery's recovery snapshot.
- **Evicted stream detachment**: `SessionCacheRetention` eviction calls `pipeline.detach(target)` rather than reconnecting.
- **Snapshot setup reattachment**: `SyncProvider` attaches streams for existing snapshots once on mount (`childStores.children`).
- **Disconnection status invalidation**: `onDisconnect` sets `sessionStatusInvalidated` and reports `"unavailable"` to `applyGlobalSessionStatusSnapshot` for the addressed session ID, clearing ghost active indicators immediately.
- **Reconnect pacing**: Exponential backoff with a long cap for offline/background waits and permanent canonical 4xx failures (`408`, `429`, and resync-required remain transient); duplicate callbacks and obsolete recoveries cannot start a second recovery owner.
- **Resume signals**: `online`, visibility becoming visible, persisted-page restore, system resume, auth returning to `ok`, and `useConfigStore.isConnected` false-to-true (covering Host restarts while online) interrupt pending recovery once, cleaned up on unmount or runtime switch. Offline invalidates live status.
- **Observed run outcomes**: Accepted `run.completed` and `run.failed` events deduplicate completion/error notifications and bounded error summaries; historical snapshots never invent unseen activity.

### Native tool completion and Host refresh hints

Accepted live events feed `sessionEvents` and `fileTreeChanges`. Calls and results keep separate `partId` identities paired by `toolCallId`, producing one hint per terminal call and result; duplicate or gapped events and historical snapshots emit no side effects.

Recovery snapshots advancing epoch or `headSequence` request one directory file-tree invalidation after commit (coalesced with the 2 s directory batch); unchanged or initial snapshots do not. Native `bash`, `edit`, and `write` completion hints invalidate Host Git status with a 250 ms per-directory debounce (denied and read-only calls excluded). File-tree writes use native `path`; raw edit modes and commands coalesce whole-tree hints until `run.completed`, `run.failed`, or `run.cancelled`. Runtime reset cancels timers and clears pending/deduplication state.

## Independent Host metadata and durable queue

`SessionSnapshot` carries `session` (`RuntimeSession`), opaque Host `cursor`, `activeRun`, `branch`, `window`, `turns`, `messages`, `approvals`, `questions`, and `requestRecovery`.

### Run control authority

Run control (`session.runtimeStatus`, `session.activeRunId`, `activeRun`) is live observation driving Stop/Send and abort targets. A canonical snapshot replaces run control wholesale with one exception: if the snapshot read started before an accepted acknowledgement updated `runControlRevision` (`sessionEventRevision` alone does not), stays in the live epoch with head <= live head, reports `activeRunId: null`, and live state still binds a run, the loader keeps live `runtimeStatus`, `activeRunId`, and `activeRun` (seeded before the first snapshot from the projected row and `runControlActiveRun` so non-null `activeRunId` always pairs with `activeRun`) until a snapshot owns run control. `installRuntimeRun` accepts acknowledgements only when free or matching the run at the request-start epoch/head baseline; terminal acks release only their named run. `deriveSessionActivity` maps missing or invalidated live status with an active run binding to `unknown` so Stop remains available.

Host metadata and durable queue live separately from snapshots:
- Metadata uses `GET`/`PATCH /api/agent/v1/sessions/:sessionId/metadata` (`SessionMetadataPatch` requires `{ changes: { folder?, isPinned?, color?, icon?, notes?, ohpichamber? } }`).
- Durable `QueueItem` discriminates on `status: 'queued' | 'leased'` with `context: ContextDescriptor[]` and `createdAt: number`; `installQueue` (`event-reducer.ts`) checks `queue.revision` monotonically.
- Failed metadata or queue reads preserve prior authoritative data: `session-host-reads.ts` reads each authority with its own outcome, a failure never installs empty data, and it retries the reads with bounded backoff (500 ms, 1 s, 2 s). Each snapshot load resets the retry budget and cancels the pending timer, so a refresh or reconnect recovers the reads; entry invalidation, eviction, runtime reconfiguration, and disposal cancel pending retries without rescheduling.
- `installSessionMetadata(..., { bufferUnknown: true })` buffers metadata for unprojected directory sessions in `state.pendingMetadata` (highest revision wins) until `installHostSession` releases it. `applyCanonicalMetadataEvent` enables buffering on only one child store (because the wire event omits directory); events for sessions absent from the global store are still dropped without fabricating sessions. With no snapshot, `applyDirectoryEvent` installs `session.updated` carrying `event.session` and accepts `session.deleted` instead of forcing a resnapshot.

## Freshness is same-source ordering

`session.updatedAt` (Agent Service transcript mtime) and `metadata.ohpichamber.*` (`Date.now()` on the Host) come from separate clocks and must never be compared against each other:

- `lib/sessionAssistMetadata.ts` keeps assist payloads when `generatedAt >= hostTurnEndedAt(session)` (or when no Host turn stamp exists).
- `lib/sessionWorkMetadata.ts` applies the same rule to `suggestDoneAt` and `reviewOffer.at`.
- `sync/host-session-status-seed.ts` uses no client-clock age window: listed running sessions seed immediately and live streams correct them.
- `lib/sessionSourceClock.ts` owns Host-clock readers (`ohpichamber.workbench.lastIdleAt`, `ohpichamber.turn.endedAt`, `ohpichamber.reviewOffer.at`).
- `oxlint.config.ts` enforces `tools/oxlint/ohpichamber/rules/no-cross-source-time-compare.ts` in `packages/ui/src` (erroring on `session.updatedAt` vs Host stamps/`Date.now()`/`now`; `overviewModel.ts` carries a justified inline disable for multi-day presentation windows).

## Approvals and Questions (CAS Interaction)

Approvals and questions use `RequestCAS` (`version`, `epoch`, `workerGeneration`; `version` starts at `'1'` and increments on resolution):

- **Approvals**: Pending when `status === 'pending'` and `version === '1'`; terminal statuses (`'approved' | 'rejected' | 'revoked' | 'expired'`) record `resolvedAt` and `resolution` (`approve`, `reject`, `always-allow` with session policy, `always-deny` with workspace policy). Responds via `canonicalClient.respondApproval(sessionId, approvalId, reply)`.
- **Questions**: Transition `'pending'` -> `'answered' | 'cancelled' | 'expired'`, carrying `prompt`, optional JSON Schema `schema`, and optional `response`. Responds via `canonicalClient.respondQuestion(sessionId, questionId, reply)` (`{ action: 'answer', response }` or `{ action: 'cancel' }`).

### Blocking request coordination

- `scoped-blocking-requests.ts`: aggregates pending (`status === 'pending'`) approvals and questions across a session and its subagent descendants.
- `global-blocking-requests.ts`: maintains cross-directory pending counts/items. `replaceGlobalBlockingRequestSnapshot` authoritatively replaces pending approvals/questions on snapshot recovery (expiring prior epochs) without clearing on failed reads and without touching `pages`.
- Host-side page waits (`awaitAnswer` / secret card) emit `ohpichamber:page-waiting`/`ohpichamber:page-settled` on the UI event stream (carrying only page ID and title, never answer data or secret values); `control-stream-sync.ts` folds them via `applyWaitingPageEvent` keyed by `sessionId` (the wire carries no directory, resolved from the existing entry or canonical session lookup). Because the canonical journal cannot carry page waits, `host-session-status-seed.ts` reads `getPendingBlockingRequestsSnapshot` from `/api/sessions/status` on connect/reconnect/stream-ready and replaces the `pages` index via `applyGlobalPendingPages` (preserving live events newer than the captured per-session page-mutation revision, and keeping prior pages on failed/malformed fetches; Host snapshot refreshes preserve open pages while run end, session deletion, or Host restart clears them).
- `settleSeededBlockingRequestsForSettledSessions` clears seed-only permission/form entries once a directory list reports the session non-waiting (`unavailable` excluded); `host-session-status-seed.ts` rechecks applied global status before seeding so already non-waiting sessions are never seeded.
- `blocking-request-target.ts`: `findBlockingRequestTarget` checks the directory store once loaded and falls back to the cross-directory index before load; `openBlockingRequestTarget` opens the session and reveals the request (`request-reveal.ts`); `useSessionBlockingRequestCounts` reads the same union.

## Catalog changes apply live

`catalog.updated` delivers `CatalogUpdate` (`kind: 'mcp' | 'skills'`), retained per worker root-session ID and catalog kind after checking workspace/root-session ownership. Revisions advance monotonically within a worker generation; stale generations require snapshot recovery. Models, providers, and agents remain independent workspace reads during bootstrap. `refreshDirectoryCatalogs` re-runs the bootstrap lane for every initialized directory after a settings write moves a fact they all derive: `modelRoles` is one record in the shared agent directory, so a write changes `planRoleAvailable` (which the composer reads to disable Plan) for every workspace, while the settings page names only its own directory — a session in another project's directory would keep the pre-write catalog and Plan would stay disabled while every visible catalog said the role existed. The lane owns the read, so invalidation asks for a forced bootstrap run rather than fetching catalogs beside it.

## Compaction and step summaries

Compaction emits `session.compacted` (`compactionId`, `tokensBefore`, `completedAt`, optional `method`, `tokensAfter`, `summary`, `warning`), triggering a full resnapshot. Messages strictly use `'user' | 'assistant' | 'system'`, with step summaries represented as `StepSummaryPart` (`type: 'step_summary'`, `partId`, `title`, optional `durationMs`) in `message.parts`. `session.updated` projects `snapshot.compacting` (`{ method, reason?, startedAt } | null`, cleared on abort/skip/retry or compaction resnapshot) and `snapshot.todos` (`TodoPhase[]`, including `[]` on `todo_auto_clear`), read directly by `TodoTray`.

## Workspace lifecycle and directory eviction

`ChildStoreManager` enforces `MAX_DIR_STORES = 30`, `DIR_IDLE_TTL_MS = 20 * 60 * 1000` (20 min), and `EVICTION_GRACE_MS = 30 * 1000` (30 s). Stores stay pinned while mounted in `useDirectoryStore(directory)`, matching the selected session directory, holding pending blocking requests, or bootstrapping. Expired unpinned stores dispose via `EventPipeline.clearDirectory(directory)` and `SessionMessageLoader.clearDirectory(directory)`.

## Session message loading and cache retention

`SessionMessageLoader` is the single-flight authority for session transcripts:

1. **Target & single-flight**: Addressed by `SessionMessageTarget` (`{ directory, sessionId }`); concurrent callers share one in-flight Promise.
2. **Load state & cursors**: `SessionMessageLoadState` tracks `status` (`'idle' | 'loading' | 'ready' | 'error'`), `loadingKind` (`'initial' | 'older' | 'refresh' | 'prefetch' | null`), `error`, `resolved`, `limit`, `cursor` (`HistoryPage.nextCursor` only, never the opaque `SessionSnapshot.cursor`), `complete`, `generation`, and `updatedAt`.
3. **Snapshot & history**: Initial/resync loads fetch `SessionSnapshot` via `client.getSnapshot(sessionId)`, commit via `installSessionSnapshot`, and attach SSE via `EventPipeline.attach(target, snapshot)`. Older pages use `client.getHistory(sessionId, { cursor, limit })` (`loadOlder` waits for initial materialization); `materializeSessionSnapshots` ingests `Message[]` with inline `parts`.
4. **Optimistic reconciliation**: `optimisticAdd` / `optimisticSend` insert client-generated pending records; echoed canonical `messageId` values promote in place. Definite transport failures roll back only unconfirmed records (never promoted echoes); ambiguous transport failures leave them to `send-reconciliation.ts`. Accepted sends retain the echo until its canonical counterpart appears—either the user message named by the accepted run's turn (when visible and not the send's own echoed correlation id) or an exact-content user message absent before the send (covering host-origin prompt turns whose `Turn.userMessageId` is allocated inside projection).
5. **Guards, failures & eviction**: Completions check loader generation, runtime key, and newer deletion tombstones. Failed snapshot/history reads preserve authoritative state/cursor without marking complete; metadata and queue failures stay isolated. Eviction clears messages, snapshot, part ownership, `sessionEpoch`, `sessionCursor`, `sessionStatusInvalidated`, SSE stream, and timers.
6. **Child transcript identity**: Child sessions are read only through the history route (snapshot/metadata/queue/event routes are root-only), resolved from directory store then global cache, with activity from the live subagent record. Children keep their own `epoch` and `headSequence = "0"` (never copying parent values), and history pages never overwrite projected session rows. A refresh merges the first page into the visible transcript with incoming content winning on collision (a tool result joining its call, a part completing), preserving unchanged message references and never dropping pages the user already paged in; pagination is adopted only when the page covers the whole transcript or nothing further was paged yet.
7. **Live child transcripts**: A child has no event stream, so its opened transcript stays fresh through `createLiveChildTranscriptSync` (`event-pipeline.ts`): `handleEvents` notes every accepted `subagent.updated` carrying a `childSessionId` (terminal updates included — the final steps after the last running read would otherwise never arrive), and the coalescer re-reads the child through `messageLoader.refresh`, single-flight per child and at most once per 2 s while progress streams in. Children whose transcript was never opened (`coversHistory` false) are skipped, so unwatched subagents cost no history reads.

### Prompt resend recovery (`prompt-resend.ts`)

`resendWhileUndelivered` retries only on verified 503 `AGENT_UNREACHABLE` (returned on canonical prompt routes before forwarding while the Agent Service is starting), reusing the same correlation id and `Idempotency-Key` at 500 ms, 1 s, 2 s, and 4 s delays (no resend starts >10 s after the first attempt). All other failures and rejected fetches stop immediately; exhausted resends fail via `markUndeliveredTransportFailure` (`@/lib/relay/transport-error`), rolling back and restoring the composer draft without reconciliation.

The loop stops on `abortCurrentOperation` (bumping stop generation) and re-verifies captured runtime key and revision before every wire attempt. Sends to one session serialize on their captured runtime (`inSessionSendOrder` in `session-send-actions.ts`) so resends cannot be overtaken; sends to other sessions or stale runtimes do not wait.

### Send reconciliation (`send-reconciliation.ts`)

`session-send-actions.sendMessage` mints a UUIDv4 correlation id used as `Idempotency-Key`, receipt key, and (for optimistic sends) pending record id. `send-reconciliation.ts` is the sole interrupted-send resolver, keyed `${sessionId}:${correlationId}` and guarded by runtime key and revision on every poll.

When `isAmbiguousSendFailure` detects ambiguity—transport loss (timeout, connection error, 408/503/504 without a verified problem document) or verified `COMMAND_IN_FLIGHT`—the draft is not restored and the pending echo remains while polling `canonicalClient.getPromptReceipt(sessionId, correlationId)` (`GET .../prompt-receipts/:correlationId`) for up to 10 minutes, setting `confirmationChecked` on resolution. Definite verified problem documents (e.g. deterministic 4xx) skip reconciliation and restore the draft immediately. Steer/follow-up deliveries use the same polling without an echo or transcript materialization.

- **`accepted`**: Reconciles by `receipt.runId` (or content match for host-origin turns), removing the echo once the canonical message appears; if the worker died before authoring the turn, ordinary snapshot recovery settles it.
- **`rejected`**: Removes the echo, restores composer text/drafts/attachments once, and shows the error toast.
- **`unknown`**: Remains pending without auto-restoring the draft (preventing duplicate sends); after window/retention expiry the user uses manual copy-text.

On quiet take-back (server revert), `installAuthoritativeBranch` calls `dropOptimisticNotInSnapshot` once after installing the post-revert snapshot, removing only shadow objects absent from the snapshot. Receipts persist in Agent Service storage across worker/service restarts, whereas the reconciliation loop and optimistic echo die on UI reload (post-reload, canonical history is authoritative; durable sends belong in the durable queue).

### Draft submission step machine (`draft-submit.ts`)

`submitSessionMessage` owns the first-send flow the store's former `sendMessage` member held: sending composer text into an existing session or materializing an open draft into one. It runs as an explicit sequence of steps, each capturing what it needs up front and holding its own compensation, unwound in reverse on failure:

1. **prepare echo** (draft submissions only): insert the optimistic user echo for the fake `draft_<id>` session and flip the selection to that id. Compensation: remove the echo and restore the prior selection.
2. **create session**: `materializeOpenDraftSession` with the captured draft. Compensation: the server session is intentionally kept - it exists server-side and is discoverable - while local echo/selection/draft state unwinds.
3. **apply mode/goal**: the draft's mode or goal, then the composer-armed goal. Compensation: an armed goal that was not applied is re-armed.
4. **admit attachments**: `admitPromptAttachments` for the composer files and per-part attachments.
5. **dispatch**: `routeMessage` plus the input-history append closure.

Every input is captured once at submit time in a `DraftSubmitCapture` - content, provider/model/agent/variant, draft snapshot, target session/directory, attachments, runtime key and revision - so nothing the user changes mid-flight (a new selection, a new draft) corrupts the in-flight send. Selection recording and the viewport `lastUserMessageAt` write target the captured session id, not whatever is selected later.

On failure the rollback restores the draft text and composer state: the echo is removed, `currentSessionId` returns to the pre-submit target, and the draft is restored open so the typed text and composer attachments survive - for creation failure **and** for post-creation failure (mode/goal/attachment/dispatch), which the base store flow did not restore. The restore only fires while the draft id still matches and the selection still belongs to this submission (the fake id, the pre-submit target, or the tracked created session), so newer user navigation is never clobbered. An unapplied armed goal is re-armed. Ambiguous failures skip this path entirely and resolve through `send-reconciliation.ts` instead.

### Whole-session cache retention

`SessionCacheRetention` (`SessionMessageLoader`) evicts whole transcripts (never trimmed) after `SESSION_CACHE_IDLE_TTL_MS = 5 * 60 * 1000` or above capacity (`SESSION_CACHE_LIMIT` = 20 on web/Electron, `CONSTRAINED_SESSION_CACHE_LIMIT` = 6 on mobile), in LRU order excluding viewed, externally viewed, active (`running`/`awaiting_approval`/`awaiting_input`), pending-request, in-flight send/load, and `retainSessionHistory`-pinned sessions. `evictSessionHistory` clears caches (`dropSessionCaches` removes messages, snapshot, `partOwner`, `sessionEpoch`, `sessionCursor`, session status, permission, form, and `sessionStatusInvalidated` for the session), sets `entry.evicted = true`, detaches SSE (`releaseDerivedCache` -> `pipeline.detach(target)`), releases timers, and clears the session's steer-wait records (`clearSteerWaitsForSession`). `admitPrefetch` prevents prefetch from displacing visited sessions near capacity.

## Cache helper native retention and batch contracts

### Session retention (`session-retention.ts`)

- `buildSessionRetentionCandidates`: filters by `onlyArchived`, ranks by `archivedAt` (archived) or `updatedAt`, protects the 5 most recent (`RETENTION_KEEP_RECENT = 5`), selected/active/pinned/in-work/`/btw` sessions (using admitted workspace-directory bindings for local pins) plus all `parentSessionId` ancestors of protected sessions, and orders children before parents (`childrenLeft`). `retentionCutoff` shifts earlier by recorded absences (`currentRetentionAbsences`) within the period so away time does not expire sessions.
- `runSessionRetentionCleanup`: serializes via `useSessionRetentionRunStore`, aborts on `runtimeKey` change, deletes/archives via `deleteSession`/`archiveSession`, and read-modify-writes `localStorage` (`ohpichamber.sessionRetention.clock`) while pruning expired absences. First run with no stored history initializes the clock and skips (`no-history`); enabling auto-cleanup resets the clock (`resetRetentionClock`). `useSessionAutoCleanup` requires a visible document and user activity (`pointerdown`, `keydown`, `focus`, `visibilitychange`) within 10 minutes.

### Batch archive, deletion cleanup & child discovery

- `session-archive-batch.ts`: `requestSessionArchiveBatch` calls `POST /api/ohpichamber/sessions/archive` (`{ directory, ids, archivedAt }` -> `{ outcome: 'archived', archived: [{ id, archivedAt }], failedIds }`); `requestSessionUnarchiveBatch` calls `POST /api/ohpichamber/sessions/unarchive` (`{ ids }` -> `{ outcome: 'restored', restored: string[], failedIds }`), reconciling stamps and clearing `archivedAt`/`archiveRevision` on unarchive.
- `session-deletion-cleanup.ts`: `cleanupPersistedSessionState` purges queues, folders, multi-select, inline comments, pins, input history, and composer drafts for `{ runtimeKey, directory, sessionId }`, guarded by `identity.runtimeKey === getRuntimeKey()`.
- `child-session-discovery.ts` (`selectNewChildSessions`) avoids reintroducing known archived subagents; `forked-session.ts` (`applyForkedSession`) commits forked sessions guarded against concurrent patches and local creates.

## Live cross-directory session and status view

- `global-session-status.ts`: maintains `statusById` and `activeSessionIds` from canonical lifecycle events (`session.status`, `run.*`, `turn.*`) and `applyGlobalSessionStatusSnapshot` (using `knownSessionIds` for per-session clears); token/part streaming does not scan or publish global status.
- `session-ordering.ts`: promotes sessions between `active` (`running`, `awaiting_approval`, `awaiting_input`) and `settled` (`idle`, `unavailable`), comparing roots with roots and siblings with shared `parentSessionId`; supports `promoteRestoredSessionOrdering`.
- `session-activity-timing.ts`: tracks run/turn elapsed time from canonical run timestamps/IDs (stale completions cannot settle newer runs); persisted starts live in the runtime-scoped v2 namespace with a 30 s max absence and 90 s restore adoption window.
- `background-shells.ts`: tracks `ShellJob` keyed by `(sessionId, workerGeneration, jobId)` (no reopening terminal jobs within an epoch; monotonic workspace snapshots invalidate prior-epoch ended jobs); keeps turns open while running; `replaceDirectoryShells` accepts `ShellSnapshot` only; `startShell`/`stopShell` update `BackgroundShellsStrip` and Guest observation until the matching terminal event arrives.
- `runtime-live-memory.ts`: caches non-idle `SessionRuntimeStatus` per runtime/directory with `LIVE_STATUS_TTL_MS` (15 s); ignores idle transitions.
- `session-title-context.ts` & `session-title-generation.ts`: `collectNativeTitleTurns` pairs messages with `getTurns()` (including attachment-only prompts) for manual AI-rename (new-chat auto-titles are OMP's); validates `headSequence`, `updatedAt`, `archivedAt`, and `title` before committing via the OMP title route.
- `session-error-log.ts`: keeps the last 20 diagnostic error summaries in memory.
- `first-server-connect.ts`: fires once on the first successful current directory bootstrap (never on partial/failed/obsolete runs).
- `host-session-status-seed.ts`: `seedGlobalSessionStatusFromHost()` additively seeds live status from `listSessions()` without overwriting live observations (fetching snapshots only for `awaiting_approval`/`awaiting_input` sessions), and fetches `/api/sessions/status` for pending page waits.
- `agent-startup-wait.ts`: tracks prompt connection waits by runtime-switch revision with owned completion tokens (presentation only).

## Session directory resolution and actions

`session-directory-resolution.ts` resolves directory ownership in priority order: `authoritative` (session `workspaceId` via `resolveWorkspaceDirectory`, or containing child store) > `selected` > `attachment` > `worktree-metadata` > `remembered`.

### Session action rules

The action modules (`session-lifecycle.ts`, `session-archive.ts`, `session-metadata-actions.ts`, `session-send-actions.ts`, `session-request-replies.ts`) mutate via `CanonicalClient` and verifies captured `runtimeKey` and switch revision before store updates (rejecting mutations across runtime switches). Every record write fans out through `publishSessionRecord` / `publishSessionRecords` (see [Session record publisher](#session-record-publisher-session-publisherts)) against the captured action-dependency bag, and record reads use `findPublishedSession` so a mutation built from one holder cannot clobber fresher fields another holder carries:

- **Restore & bulk delete**: Restoring a root restores its archived subsessions; subsessions under archived/unknown parents fail alone and restore only with their parent, whereas subsessions archived independently restore alone with their own archived subsessions (`isRestorableOnItsOwn` in `session-restore-rule.ts`, shared with Archive and chat header menu; `undo` restores exactly what archive moved). Bulk restore sends one `/api/ohpichamber/sessions/unarchive` batch (500-id cap) and updates live statuses at concurrency 4 without booting workers. Bulk delete runs per-session deletes at concurrency 4 with failure isolation, runtime-switch stop, and settled shared-directory cleanup (skipping pre-delete review-metadata reads when held session records already carry Host metadata).
- **Branch navigation**: `selectSessionBranch` rewinds transcript only (never files); `revertAndReportFiles` (`revert-outcome.ts`) warns via `chat.revert.toast.filesUnchanged` on revert (`/undo` replaces `chat.revert.toast.undo`; `/redo` keeps `chat.revert.toast.redo`).

### Stop before the model answers takes the prompt back

Composer Stop and Esc invoke `stopCurrentOperation` (`prompt-take-back.ts`). When the latest user prompt has no visible assistant text, tool call, or subsequent system record (`unanswered-prompt.ts`; reasoning alone does not count), Stop interrupts the run, waits up to 5 s for idle (no take-back on timeout), re-verifies the unanswered tail, calls `selectSessionBranch`, and restores text/attachments via `pendingComposerRestore` from the worker's revert draft (preserving positional attachment markers). Reverted `ohpichamberContext` parts split idempotently by content identity (`chat-context-restore.ts`) into `useInlineCommentDraftStore`, `useLinkedReferenceDrafts`, and `setPendingSyntheticParts`; session links remain in prompt text. Subagents, staged reverts, non-empty queues, non-empty composers, and read-only banner stops keep plain `abortCurrentOperation`.

### A steer waiting for the agent appears in chat with a dashed outline

Steered messages sit in OMP's steering queue until picked up at a step boundary (run abort drops them). The client sends an optimistic echo carrying its correlation id, which the worker adopts as `messageId` with `<messageId>:<index>` and `<messageId>:attachment:<index>` part IDs. `SteerAck` returns `messageId` and `queuedAt` (echo is hard-failed if `messageId` diverges; waiting state uses `queuedAt`).

`steer-wait-store.ts` persists `{ sessionId, messageId, runId, queuedAt, content }` per runtime in session storage; `watchSteerDelivery` clears records when a canonical turn owns `messageId` or the run binding changes, and `settleSteerWaitsForRunEnd` sweeps records on terminal run events. Records expire lazily after 30 minutes and clear with their echo on `evictSessionHistory` or `cleanupPersistedSessionState`. On reload, `restoreQueuedSteers` (`onSnapshot`) settles delivered/ended records and idempotently re-arms watches via `restoredSteerWatches`. `useShownSteerWait` waits a 1.5 s grace period from first-rendered `queuedAt` before hiding the timestamp/revert-fork-pin actions, swapping to `SteerWaitOutline` (`useRoundedBox`), and announcing to screen readers.

## Store splitting and selector hygiene

`SyncProvider` exposes `SyncRuntimeContext` (`useSyncRuntime()`, ref-stable `childStores`, `messageLoader`, `client`, `runtimeKey`, subscribable `currentDirectory`, changing only on runtime/endpoint changes) and `SyncContext` (`useSyncSystem()` / `useSync()`, adding `currentDirectory`). Hooks that accept an explicit directory or need only runtime facilities consume `useSyncRuntime()` to skip re-renders on directory switches.

- `useSession` / `useSessionSelector`: select the exact session with `Object.is` equality.
- `useSessionDirectory`: selects only `workspaceId` and subscribes to `subscribeWorkspaceDirectories` so metadata/timestamp updates do not re-render directory-only consumers.
- `useSessionMessagesSelector` / `useLiveSessionsExcluding`: preserve selected references under equality; selectors rendering inline parts must include those parts. Selection state binds to the mounted hook/runtime (runtime-key changes remount `SyncProvider`).
- `useSessionPartsForMessages(sessionId, messageIds, directory)`: subscribes only to `store.getState().message[sessionId]` via `subscribeDirectorySessionMessages`.
- Streaming derivation subscribes at the directory store owner (completed inner turns stop trailing assistant streams while outer runs stay active). Session reads and writes outside React go through `sync-refs.ts`, which resolves the active provider's dependency bag from `sync-runtime-registry.ts` at call time — see [Runtime-scoped action dependencies](#runtime-scoped-action-dependencies).
- `applyDirectoryEvent` clones only mutated state slices to preserve reference equality on untouched slices.

## Runtime-scoped action dependencies

`sync-runtime-registry.ts` holds one `SyncActionDeps` bag per mounted `SyncProvider`, registered by runtime key. The bag carries the provider's `childStores`, `messageLoader`, stream attach/detach and optimistic echo callbacks, the current-directory getter, and its directory hints/session caches (`sessionDirectories`, `cachedSessionSlices`, `cachedSessionsById`, `cachedSessionDirectoryById` — memoized cross-directory reads invalidated per bag, never shared across providers). `registerSessionDirectory` remembers explicit session routing in the bag before directory discovery catches up, so a session the user just opened resolves to its directory ahead of the next list read.

The bag exists because a runtimeKey alone cannot identify a provider instance: endpoint hops A→B→A and same-key remounts reuse the key, so anything keyed by it alone would let a callback surviving the switch write into the replacement provider's stores. Each bag carries a unique `token` and the registry keeps only the latest instance per key, so `getActiveSyncActionDeps` never hands out a replaced provider's bag, and `isActiveSyncDeps` requires both the key to be active and the bag to still be the registered instance. Actions in the `session-*` modules capture the bag once at entry (via `actionDeps()` in `session-action-deps.ts`) and thread it through every post-await store write: key and switch-revision checks reject the work once its runtime leaves, and even a write that slips past them lands in the captured provider's own stores — never in a replacement runtime's, because the captured bag is the only store set the action can reach. Synchronous readers in `sync-refs.ts` (`getSyncSessions`, `getAllSyncSessionMap`, `getSyncSessionDirectory`, …) resolve the active provider's bag at call time instead; before the provider mounts or after it unmounts they answer empty rather than reading a predecessor. `registerSessionDirectory` remembers explicit session routing in the active bag so pre-discovery lookups resolve before directory discovery catches up.

## Runtime endpoint switching and lifecycle scoping

`SyncProvider` (`sync-context.tsx`) is keyed by `runtimeKey` (`subscribeRuntimeEndpointChanged`):
1. `subscribeRuntimeEndpointWillChange` stops the outgoing pipeline, clears global bootstrap/view scope, and invalidates older async completions.
2. React unmounts the old provider and mounts a fresh one under the new `runtimeKey`.
3. `bootstrapGlobal` resolves the new runtime's baseline while generation checks block outgoing completions.

Same-key transport changes preserve child stores, selection, history, and optimistic state while recovering snapshots over the new shared Host transport across all four retained surfaces.
