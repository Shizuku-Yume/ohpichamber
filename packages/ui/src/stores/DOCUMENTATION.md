# UI Stores

## Purpose

`packages/ui/src/stores` owns app-level Zustand stores for persistent UI state, runtime state, and feature caches.

Put state in a store when it is:

- shared across distant parts of the app
- needed outside a single component subtree
- cache-like and keyed by runtime identity (directory, branch, session ID)
- updated imperatively from multiple surfaces

Keep high-frequency local component state inside components.

## Architecture

### Host filesystem and directory context

`lib/host-filesystem.ts` owns Host home/chat-root discovery, directory availability, listing, creation, filesystem search, and the ambient directory context. It uses `runtimeFetch` for Host routes and the desktop `FilesAPI` for local listing/creation when available, without loading an agent SDK. Web/PWA, Electron, hosted mobile, and Capacitor share the active authenticated Host transport; injected desktop home applies only to the local runtime.

- An unavailable home is not an authoritative empty chat root. Directory probes return `missing` only for confirmed missing/non-directory paths; permission, offline, and malformed responses stay `unknown`.
- The 400 ms directory listing cache and in-flight sharing belong to the Host owner and reset on runtime/transport reconnection; old completions cannot populate replacement cache maps.
- Search uses `/api/fs/search`, preserves file/directory selection and ignore flags, and enforces a 30-second read deadline plus caller cancellation.

`useDirectoryStore.ts` owns directory navigation history, persisted `lastDirectory` / `homeDirectory`, and home/chats-root bootstrap:

- Home resolution runs at module load and after every runtime switch; only the newest generation commits (`homeResolveGeneration`).
- Before login on a password-protected server, initial probes return 401 and `isHomeReady` stays `false`. After authentication, the session gate calls `ensureHomeDirectoryResolved` and waits up to 10 seconds (awaiting any in-flight resolution instead of replacing it).
- When no `lastDirectory` is stored, the app targets the server's managed chats root (`noProjectDirectory`, resolved via `resolveChatsRootDirectory` keyed by request-time runtime key) instead of opening the whole home directory. Until the chats root resolves, `isHomeReady` stays `false` and `currentDirectory` stays empty so the session gate waits.
- `goToNoProjectDirectory` switches to the chats root and clears `lastDirectory` locally and on the server (`''`).
- Host switches carry nothing across hosts:
  1. Home lookup starts after `subscribeRuntimeEndpointChanged` subscribers rebind the client.
  2. After a switch, only the new host's own responses name the home (`bootHomeFallbacksApply` becomes `false`).
  3. `resetForRuntimeSwitch` sets `currentDirectory: '/'`, `isHomeReady: false`, and clears `hostFilesystem` directory without overwriting the previous host's persisted `lastDirectory`.

### Catalog and configuration stores

Canonical catalogs are consumed through their owning feature stores and `canonicalClient`. Directory-scoped configuration stores (`useAgentsStore`, `useCommandsStore`, `useSkillsStore`, `useMcpConfigStore`, `useSnippetsStore`, and the provider half of `useConfigStore`) track both:

- a per-directory map (`agentsByDirectory`, `commandsByDirectory`, `skillsByDirectory`, `serversByDirectory`, `catalogsByDirectory`, `directoryScoped`)
- an active-directory mirror (`agents`, `commands`, `skills`, `mcpServers`, `snippets`, `providers`)

Settings resolves its own non-persisted directory via `useSettingsDirectory` (`useUIStore.settingsProjectPath`). Loaders accept an explicit directory (defaulting to the active directory), so browsing another project in Settings never alters the active chat's catalogs or calls `setActiveProject`. Failed authoritative reads preserve the prior catalog and expose an error.

Native worker `catalog.updated` events carry MCP or skill catalog state for the addressed root session; they are not provider, model, or agent reload notices, and the sync layer stores them per root session separately from Settings catalog reads.

#### `useConfigStore`

[Configuration store](./config/DOCUMENTATION.md) owns slice composition, persistence, and runtime/epoch invariants. Key cross-store rules:

- `config-store` (persist version 1) stores selections only; provider/model catalogs stay in memory, backed by IndexedDB (`configCatalogCache.ts`, schema version 4, max 24 directories, `writeChain` serialized) and a synchronous `localStorage` mirror (`ohpichamber-config-catalog:`, max 1 MB, max 24 entries) for first-paint continuity.
- Stored catalog records use a strict allowlist (excluding headers, API keys, and request bodies). Live loads write the cache 3 seconds after applying (`CATALOG_PERSIST_SETTLE_MS`).
- Selection setters (`setProvider`, `setModel`, `setAgent`, and resolved model writes) skip redundant `set()` calls to avoid unnecessary persist writes, while equal `setAgent` calls still update session memory and model resolution.
- Model selection cascade (`selectionResolution.ts`):
  1. Manual pick (`selectionSource === 'manual'`) or promoted draft (`materializedDraftSessionId`)
  2. Project `defaultModel`/`defaultVariant`, `chatsDefaultModel`/`chatsDefaultVariant` (Host profile defaults for chat drafts only, without replacing OMP defaults), or OMP `settingsDefaultModel`
  3. `lastSelectedModel` (written only by the composer picker and favorite-model shortcuts; skipped if hidden)
  4. Unconfigured fallback (`FALLBACK_PROVIDER_ID = "opencode"`, `FALLBACK_MODEL_ID = "big-pickle"` in code, else first visible model, or unfiltered first if every model is hidden), gated on `settingsDefaultsLoaded`.
- `currentVariant` and `currentVariantSelection` (`{ override, inherited }`) always update together. An explicit `Default` writes `override: null` (sends no effort); restore paths with no saved effort pass `undefined` so inherited defaults still apply. Unknown models cannot disprove a remembered effort. `variantAfterResolve` carries manual effort picks across directory switches (`preserveManualModel`).
- `agentSelectionSource` tracks agent picks independently from `selectionSource`. Session-level agent/model following uses `useSelectionStore` (`followSessionAgent`, `isSessionModelSwitched`, `markSessionModelFollowed` keyed `provider/model#variant`).
- `selectKnownCatalogModel` falls back across loaded directory snapshots for display labels while selection, variants, and validation stay on the active catalog.
- `worktreeProjects.ts` persists worktree-to-project default mappings (`oc.worktreeProjectMap.v2`, max 8 runtimes) so project defaults resolve before async worktree discovery completes.
- `modelsMetadata` fetches `/api/ohpichamber/models-metadata` (with `If-None-Match` ETag revalidation) or `models.dev` during browser idle time (`requestIdleCallback` / 1 s fallback), falling back to `deriveModelMetadata`. Live catalog `contextWindow` and `maxOutputTokens` override cached `models.dev` limits.
- Global OhPiChamber defaults share one 15-second cache (`OHPICHAMBER_DEFAULTS_FRESH_MS`); failed reads clear the cache immediately so the next activation retries.
- Provider reads share one in-flight request per `(generation, runtimeKey, directoryKey)`; `fresh: true` waits out any prior in-flight read before requesting again. On failure, active directories without `providersLoaded` schedule one 3-second retry (`PROVIDERS_RETRY_DELAY_MS`).
- `initializeApp` records `lastInitFailure` (`serverUnreachable`, `agentServiceUnavailable`, `unexpected`) for startup recovery.
- Voice API keys stay on the server (`config/voice.ts`); legacy browser keys migrate before `refreshVoiceApiKeys` (coalesced per runtime).

#### `useProviderSettingsStore`

`useProviderSettingsStore` owns non-persisted page-level provider and model catalogs for Settings. `refresh()` emits a `'providers'` config-change event (causing `useConfigStore.refreshKnownProviderDirectories` to invalidate and reload known directories at concurrency 4) before reloading the page catalog. Generation and runtime-key checks discard stale completions.

#### `useAgentsStore`

`useAgentsStore` owns native workspace `Agent` profiles via `canonicalClient.getAgents`, `createAgent`, `updateAgent`, and `deleteAgent` using `expectedRevision` CAS.

- `agentConfigBridge.ts` breaks the circular initialization dependency with `useConfigStore`.
- `invalidateAgentsLoadCache` increments the per-directory generation so callers after a change wait out any in-flight read from an older generation and fetch a fresh catalog.
- Mutations update the directory catalog and revision directly from the response and emit `'agents'` config-change events.
- Retryable bootstrap failures on the active config directory trigger bounded recovery (`retryAgentsWhenReady`: waits for `waitForAgentServiceConnection`, then retries up to 3 times with 250 ms / 500 ms backoff) once `useConfigStore` reports `isInitialized && connectionPhase === 'connected'`. Non-retryable errors remain visible.

#### `useCommandsStore`

`useCommandsStore` owns native command catalogs via `canonicalClient.fileResources` (`getCommands`, `createCommand`, `updateCommand`, `deleteCommand`) with `STARTUP_RETRY`, a 5-second per-directory TTL, in-flight request deduplication, `BigInt` monotonic revision guards, and `resetForRuntimeSwitch` (which increments generation and clears catalogs, drafts, and selection). `resolveCommandDirectory` / `selectCommandsForComposer` hold composer lists empty while a draft's worktree start directory is `pending`.

#### `usePluginsStore`

`usePluginsStore` owns the native plugin catalog (`canonicalClient.plugins`) and capability extension inventory (`canonicalClient.extensions`).

- `loadedDirectory`, `loadedRuntimeKey`, `requestedScope`, and `loadGeneration` bind reads to the selected workspace; failed reads keep the previous catalog and set `error`.
- Plugin mutations serialize behind `mutationTail` against the latest committed catalog revision, then refresh the extension inventory independently.
- Extension toggles serialize behind the same tail using `extensionRevision` CAS (`canonicalClient.extensions.inventory` / `toggle`), keeping extension settings independent from the plugin catalog revision.
- Configuration saves do not restart sessions automatically; `applyPlugins` triggers explicit `restart-idle-sessions`. Runtime endpoint changes clear all state.

#### `useMcpConfigStore` and `useMcpStore`

- `useMcpConfigStore` owns workspace MCP server configurations (`getWorkspaceMcpConfig`, `configureWorkspaceMcp`, `applyWorkspaceMcp`) with `expectedPersistedRevision` CAS, per-directory error/apply-result maps, and runtime-switch/mutation-revision guards.
- `useMcpStore` owns per-directory runtime MCP status across active non-unavailable root sessions (`getMcpCatalog`), per-directory `LoadPhase` (`unknown` until read, `ready`, or `error` while preserving prior status), `ensureFresh` dedupe, `testConnection`, and `forgetDirectory` (which increments `directoryGenerations` to retire pending reads for stopped directories). Runtime switches reset both stores.

#### `useSnippetsStore`

`useSnippetsStore` owns native prompt templates (`PromptTemplateEntry` / `PromptTemplateCatalogState`) via `canonicalClient.fileResources` (`getPromptTemplates`, `createPromptTemplate`, `updatePromptTemplate`, `deletePromptTemplate`, `expandPromptText`).

- Mutations serialize against the viewed catalog `revision` CAS and bump `mutationRevisions` so earlier reads cannot overwrite newer state.
- `loadSnippets(directory)` populates `catalogsByDirectory` without altering a different Settings-selected `directory`.
- `expandText` sends leading `/name` invocations to the worker and throws on expansion failure or runtime change.

#### `useSkillsStore` and `useSkillsCatalogStore`

- `useSkillsStore` owns discovered native skills (`skillsByDirectory`, opaque `skillId`) and Host authored skill files (`filesByDirectory` / `detailsByDirectory`) via `canonicalClient.fileResources`.
- Mutations use the viewed `expectedSourceRevision`, parse `SKILL_APPLY_FAILED` partial-apply details (`lastMutationResult`) so saved sources are reported separately from worker apply failures, and keep raw `SKILL.md` / supporting-file contents without metadata interpretation.
- `useSkillsCatalogStore` owns skill repository sources, scanning, and installs (`canonicalClient.skillRepositories`), capturing workspace/generation scope on entry and coordinating `useSkillsStore` reload on install.

### Feature cache / query stores

Performance-sensitive keyed caches (`useGitStore.ts`, `useGitHubPrStatusStore.ts`, `useWalkthroughStore.ts`, `useFilesViewTabsStore.ts`) should be consumed through narrow leaf selectors.

- `useWebSearchStore`: owns canonical workspace web-search config via `canonicalClient` (`getWebSearch`, `updateWebSearch`, `writeWebSearchCredential`, `deleteWebSearchCredential`) with `expectedRevision` CAS, `LoadPhase`, read-error snapshot preservation, and runtime-switch invalidation. Only the newest load commits (`generation`); writes outrank earlier reads and rollback applies only without a newer choice.
- `useSessionWarmingStore`: owns per-session cache-warming state keyed by runtime (`readSessionCacheWarming`, `updateSessionCacheWarming`), in-flight read deduplication (with abort on `force` or `reset`), per-session serialized writes (`writeQueues`) with one `409 CATALOG_CONFLICT` refresh-and-retry, and `'read'`/`'write'` errors that preserve the last entry.
- `useQuotaStore`: stores provider quota `results` separately from `refreshErrors` and `LoadPhase`. Transport/provider errors preserve the last sample and timestamp; explicit unconfigured responses replace old state and clear that provider's error. Concurrent refreshes share one request per `(workspaceId, providerId)` and abort on reset. Runtime reset clears the visible-refresh freshness watermark so the first refresh on the new runtime is never skipped as a duplicate of the old runtime's last read, and retires the auto-refresh interval: consumers are component-owned and remount with the new runtime, so the interval is rebuilt through `updateQuotaAutoRefresh` rather than cleared permanently — clearing the consumer registry instead would orphan still-mounted readouts until their next render cycle.
- `useSmallModelStore`: caches small-model availability for 60 seconds keyed by `(runtimeKey, directory, workspaceId, providerId, modelId)`. Config changes and runtime switches invalidate entries and bump `generation`; failed checks preserve prior knowledge. See [Small Model owner](../../../web/server/lib/small-model/DOCUMENTATION.md).
- `useFileSearchStore`: caches file/directory search results for 30 seconds (max 40 entries, LRU) keyed by `(runtimeKey, directory, query, limit, includeHidden, respectGitignore, type)`. `invalidateDirectory` and `resetForRuntimeSwitch` clear entries and in-flight entries.
- `useAdvisorStore` and `useCleanseStore`: event-only per-session projections guarded by `(epoch, sequence)` `compareCounters` and cross-epoch `updatedAt` checks, reset by `serverStateBoot.ts`.
- `components/views/usage/usageStatsStore.ts`: keeps Stats page reports and lazy `/api/agent/v1/usage/tools` payloads in memory keyed by `(runtime, range, projectDirectory)`, aborting and clearing on runtime switch.

### UI state and browser stores

- `useUIStore`: [UI store composition](./ui/DOCUMENTATION.md) owns slices, `ui-store` persistence (v31), context-panel tabs, and context-window routing/storage.
  - Sidebar open state and width persist independently; `activeSurface` controls primary mobile views and promoted desktop views.
  - `openAgentBrowserTab` records `ownerSessionId` in the calling session's directory; `openContextPreview`, `openContextBrowser`, and `openAgentBrowserTab` coordinate one-shot dev-server waits/reloads through `lib/browser/devServerWait.ts`.
- `useCommitSelectionStore`: session-only LRU map capped at 100 entries keyed by `(runtimeKey, directory, branch)`.
- `usePullRequestSelectionStore`: session-only LRU map capped at 100 entries plus transient `diffRequests`, `diffContexts` (`SourceControlReadContext`), and mobile `changesRepositories`.
- `useBrowserFaviconStore`: in-memory favicon data URLs per origin (max 60 origins, insertion-order eviction), fetched via desktop IPC (`desktop_browser_fetch_favicon`); data URLs stay in memory because persisting them costs more storage than the saved request warrants.
- `useBrowserHistoryStore`: persisted under `ohpichamber-browser-history` (max 20 projects, keyed by `[runtimeKey, normalizedDir]`).
- `useUpdateStore`: Electron desktop updater state (`runtimeType: 'desktop' | null`) and idle-install lifecycle (`idlePhase`, `idleReason`, `idleRemainingMs`).
- `useBtwStore`: transient per-parent `/btw` panel UI state (`collapsed`, `pending`, ephemeral streaming text/status).
- `appLinkTrustStore`: device-local deep-link trust state (never synced to server settings).

### Session and project coordination stores

- `useMultiRunStore`: creates ID-bound multi-run members; run projections and lifecycle belong to [`lib/multirun/DOCUMENTATION.md`](../lib/multirun/DOCUMENTATION.md).
- `useProjectsStore`:
  - `hasServerSnapshot` distinguishes server-confirmed projects from persisted startup hints; `serverSnapshotFailed` records failed syncs without clearing the confirmed list.
  - Project additions use Host-acknowledged canonical paths/IDs; `adoptSessionProject` adds discovered session directories without activating them.
  - `removeProject` cleans `useSessionFoldersStore` scopes.
  - Project labels preserve literal folder spelling. `synchronizeFromSettings` honors `adoptActiveProject: false` so another window's active pointer does not relocate this window when a valid project is selected.
- `useProjectContextStore`: caches per-project notes, todos, and plan links keyed by path-derived project ID.
  - Writes serialize per project (`writeChains`), track per-field mutation revisions (`notes`, `todos`, `plans`), and roll back optimistic updates on failure (note and plan creation are non-optimistic so server IDs/timestamps apply first). The chain tail is stored pre-swallowed so one write's rejection still reaches its own caller while later writes run; `useSessionDraftsStore`'s per-draft `writeQueues` follow the same contract.
  - Forced loads wait for pending writes, and overlapping refresh requests schedule one trailing authoritative read. Runtime `reset()` retires active loads via `generation`.
- `useGlobalSessionsStore`, `globalSessions.ts`, and `globalSessionStructure.ts`:
  - Owns active/archived native `Session` DTOs, `entityById`, `structure`, and `sessionsByDirectory`.
  - Canonical discovery lists roots only; `loadSessions` and `refreshSessionsForDirectories` fetch bounded child lists (`listSubagents(rootSessionId)`, shared in-flight per generation). Failed child reads populate `failedChildDiscoveryParents`; `refreshSessionHead` delegates to full discovery while pending child failures exist.
  - Discovery and workspace resolution use `STARTUP_RETRY`, including retrying HTTP 200 responses that contain `SERVICE_UNAVAILABLE` scope errors. Scoped failures populate `discoveryErrors` without poisoning healthy siblings or global `status`; `clearWorkspaceDiscoveryErrors` clears a workspace's root/session errors after successful listing.
  - `DIRECTORY_SESSION_REFRESH_CONCURRENCY` caps concurrent directory refreshes at 2.
  - Full and directory refreshes capture `mutationRevision` / per-session revisions and merge through `mergeHostSession` (`sync/event-reducer.ts`): same-epoch `headSequence`, `metadataRevision`, and `archiveRevision` each guard their own field family as decimal uint64 strings (`compareCounters`), so a listed row cannot roll back metadata, archive state, or live runtime fields a newer copy already advanced. Record mutations written outside discovery route through `publishSessionRecord` (`sync/session-publisher.ts`), which merges every holder's copy before upserting here — see the sync documentation's publisher section.
  - `globalSessions.ts` maintains runtime-local `workspaceId` ↔ directory bindings (`registerWorkspaceDirectory` / `resolveWorkspaceDirectory`); `resetForRuntimeSwitch` clears bindings, completeness, and seeds, and bumps `loadGeneration`.
  - Persisted startup snapshots (`persist-cache.ts`) are non-authoritative until a complete discovery finishes.
- `messageQueueStore.ts`: projects server-owned queues (`sync/message-queue-sync.ts` via `/api/ohpichamber/events`).
  - Capture the queue selection once before attachment admission. A null provider/model pair means follow the session at dispatch; preserve both nulls in the prompt, original draft and rehydrated projection. A half-pair is invalid. An explicit pair remains fixed even if the composer changes during admission.
  - Keys projections by `(runtimeKey, directory, sessionId)`. Rows arriving before session discovery park under the empty-directory key and re-key when `useGlobalSessionsStore`, workspace-directory bindings, or `sessionDirectoryMap` resolve the directory; full-snapshot revisions cover omitted sessions.
  - Hydration/recovery share one in-flight episode per runtime with a 15-second snapshot deadline and bounded backoff retries (500 ms/1 s/2 s, interruptible by a pending resync demand); the wait is interruptible so a fresh resync demand starts the retry at once instead of sleeping out the backoff, a demand already pending when a read fails skips the wait entirely, and a demand is consumed either by the retry it accelerated or by the trailing cycle it forced — never by the first read of a cycle, which cannot reflect it. Legacy migration is skipped synchronously when there is nothing to upload so the first read still fires in the tick `hydrate()` was called; retry exhaustion rejects in `error` without touching the projection, and a stale episode (runtime switched) ends silently; the non-persisted `status` (`idle`/`loading`/`ready`/`error`) marks exhaustion without clearing the projection, so a failed hydrate never masquerades as an authoritative empty queue. Legacy browser-persisted items upload once per runtime.
  - Every item captures full original draft state (`QueuedContextPart` via `buildComposerContext` / `queuedContextToParts`, `agentMention`, `attachments`, `scheduledTask`, `goal` with `objective`); legacy `immediate` delivery normalizes to `steer`.
  - `sendingIds` is non-persisted; `takeQueuedItem` / `popToInput` perform atomic revision-checked server takes; failed mutations re-read instead of guessing.
- `useSessionDisplayStore`: persists UI display/sidebar preferences (`projectSortOrder` defaults to `'manual'`, `sectionsOwner` tracks runtime key for shared section/pin-list ownership).
- `useSessionFoldersStore`: persists runtime-scoped v2 browser copies (`oc.sessions.folders.v2.index`) with synchronous flush on runtime switch / hide / freeze / unload, generation-guarded hydration, and serialized per-scope server merges (`MAX_CHANGES_PER_REQUEST = 500`, `MAX_RETRY_DELAY_MS = 30_000`, 30-day server tombstones in `deletedFolderIds`). First-contact hydration lives in `sessionFoldersHydration.ts` and is one shared in-flight promise every concurrent caller joins; a failed read rejects it (boot marks the entry `error`, state keeps the device's copy and `serverPhase: 'error'`) rather than answering empty. Recovery has two independent triggers: the store's own retry timer and the reconnecting stream both read again, and either one's success flips `serverPhase` to `ready` — boot's per-entry phase is a boot-time record and does not track that later recovery.
- `useSessionDraftsStore`: persists server-backed drafts with per-draft serialized `writeQueues`, local `unsyncedDrafts` fallback (`ohpichamber.sessionDrafts.unsynced.v1`), `finishedDraftKeys` tombstones to prevent resurrecting sent/discarded drafts, and attachment upload deduplication.
- `useInlineCommentDraftStore`: runtime/directory/session-keyed map (max 50 sessions, max 1 MB serialized with indexed byte accounting) synced across windows via `storage` events (flush pending write, adopt latest storage without writing back, preserve unchanged session array references).
- `useInputHistoryStore`: `ohpichamber-input-history.v1` envelope with runtime-wide (`MAX 8`) and runtime/directory/session (`MAX 50`) buckets, configurable per-bucket cap (1–100, default 40), read-before-write mutation merging across tabs, and quota retry backoff (`[40, 25, 10, 5, 1]`).
- `useSessionPinnedStore` and `useSessionTabsStore`: `useSessionPinnedStore` owns only the optimistic pending-pin slice; pin IDs are derived on read from the global session records through `usePinnedSessionIds()` / `readPinnedSessionIds()` with reference-stable memoization, and legacy `oc.sessions.pinned.v2` entries migrate once per runtime boot via the `session-pins` server-state boot entry. `useSessionTabsStore` maintains scoped preview/pinned tabs (`MAX_STORED_SCOPES = 40`, `MAX_SEEDED_SESSION_TABS = 10`, transient `pinOnOpenIds`) without deleting sessions on tab close.
- `useTerminalStore.ts`: owns per-directory terminal tab metadata (`sessions`) separately from PTY scrollback (`buffers`), keyed by `normalizeTerminalDirectory` (`lib/pathNormalization.ts`).
  - `appendToBuffer` / `replaceBuffer` update `buffers` and `nextChunkId` without mutating `sessions`, avoiding tab-strip rerenders and `partialize` persistence writes during streaming output. Unknown tabs are ignored; closing/removing/rebinding drops the buffer.
  - Action tab IDs stay stable while each command execution gets a fresh terminal ID; `terminalSessionObserver` shares one event-driven refresh pass across visible consumers (focus/online/visibilitychange/`terminal-sessions-changed`/`event-stream-ready`), pausing when hidden/offline with 2 s→60 s backoff retry, and protecting runs mutated after the request started. Composite directory/tab keys use NUL (`\u0000`) because neither component can contain it; default labels increment from the highest remaining numbered label so closes and reloads cannot produce duplicates.

### Storage and settings synchronization

- `utils/safeStorage.ts`: handles durable storage failures per key with ephemeral overrides/tombstones without breaking unrelated keys, removes malformed Zustand JSON on read, and provides one-pass `listStorageKeys`.
- Settings synchronization iterates the registry in [`lib/settings/DOCUMENTATION.md`](../lib/settings/DOCUMENTATION.md): server snapshots update only fields they carry (omitted fields stay unchanged, except `projects`), `updateDesktopSettings` deduplicates against last-seen server values, device-scoped fields stay local, and debounced writes flush on `pagehide` / `visibilitychange` / `freeze` / `beforeunload` (`keepalive: true`) and Capacitor `App.appStateChange`.

## Git / PR Stores

### `useGitStore.ts`

`useGitStore` is the active-runtime, per-directory Git cache (`directories: Map<string, DirectoryGitState>`).

- Loading flags and freshness timestamps (`REPO_CHECK_STALE_THRESHOLD = 60s`, `STATUS_STALE_THRESHOLD = 5s`, `BRANCHES_STALE_THRESHOLD = 30s`, `IDENTITY_STALE_THRESHOLD = 60s`, `LOG_STALE_THRESHOLD = 10s`) are per-directory; prefer `ensureStatus()` and `ensureAll()`.
- Non-repository checks are cached for 60 s; `recheckRepository()` invalidates adapter caches (`notifyGitStatusInvalidated`) and forces a fresh probe and status.
- Status deduplication is scoped to per-directory `indexRevision`; `lib/gitStatusInvalidation.ts` advances `indexRevision` on status-affecting git mutations.
- `fetchStatus({ force: true })` and `fetchAll({ force: true })` bypass store and transport status caches.
- Status requests do not start while a managed worktree bootstrap is `pending`, and pre-bootstrap completions are discarded if the directory enters `pending`.
- Nested repository discovery (`nestedReposByRoot`, `nestedRepoSelection`, `staleClearedSelections`, `ensureNestedRepos`, `useEffectiveGitDirectory`) tracks sub-repos for non-git roots (`null` = discovery failure, `'unsupported'` = unsupported, persisted max 8 runtimes / 50 roots). Failed selected repos enter session-only `staleClearedSelections` to prevent auto-select loops. Worktree/session bootstrap stays keyed on the project root.
- Branch persistence is runtime-scoped and bounded to 50 directories across 8 runtimes.
- Diff cache limits: 30 entries per directory, 200 entries globally, 20 MB total UTF-8 byte cap (`sizeBytes` measured once on insertion).
- Diff prefetch: max 2 concurrent requests per runtime+directory, 15-second timeout (timed-out slots stay reserved until transport settles), max 25/40 files, skips files over 500 changed lines. The in-flight registry, per-fetch abort/timeout race and concurrency accounting live in `gitDiffPrefetch.ts`. Each in-flight prefetch carries an `AbortController`; `resetForRuntimeSwitch` aborts every controller, clears the in-flight maps wholesale, and the abort releases the UI-side wait even when the transport never honors it, so orphaned slots never block the next runtime's prefetches. Aborted slots stop counting against the concurrency cap; merely timed-out slots keep counting until their transport settles.

### `useGitIdentitiesStore.ts`

`useGitIdentitiesStore` owns active-runtime author profiles, `globalIdentity`, `defaultGitIdentityId`, `selectedProfileId`, and `LoadPhase` (`ready` only after all three reads succeed). Runtime tokens and per-profile mutation generations reject stale responses; payloads are parsed with strict Zod schemas.

### Source-control stores

`useSourceControlAuthStore`, `useChangeRequestContextStore`, and `useGitHubPrStatusStore` (transitional name; reads only through `SourceControlAPI.changeRequestStatus` with an explicit `SourceControlReadContext`) own provider-neutral source-control state.

- Status keys include `(runtimeKey, provider, instance, accountId, repositoryId, bindingRevision, directory, branch, remoteName)`. Parameter changes increment `paramsRevision` so stale responses cannot overwrite newer authority.
- `startWatching()` / `stopWatching()` register live consumers without polling timers; watched entries refresh via `noteBranchActivity(directory)` and `noteWindowReturned()` (`WATCH_RETURN_FLOOR_MS = 60s`), while `refreshTargets()` handles one-shot bootstraps. `PR_REVALIDATE_TTL_MS` is 90 s. Status concurrency participates in the aggregate background-network budget (`runBackgroundNetworkTask`) as well as its PR-specific cap, preserving sockets for interactive requests.
- Closed/merged PRs are historical display data, not live authority; hydration resets their `lastDiscoveryPollAt` to `0` so the next watch/return signal revalidates. Authoritative `pr: null` clears a cached PR; failed refreshes keep the prior entry. Older server snapshots and live updates cannot regress fresher local status (`fetchedAt` comparison in `applyTrackedPulls`); bootstrap retries fire only before any PR is known, after which normal discovery signals apply.
- Persisted status cache (`ohpichamber.source-control-status`) is capped at 200 entries with a 12-hour TTL (`PR_PERSIST_TTL_MS`), validated against embedded identity fields on hydration.
- `useChangeRequestContextStore` and `useSourceControlAuthStore` deduplicate per provider instance and preserve complete cached context on read failure.
- Linked session PRs, merge requests, and issues are pushed over `/api/ohpichamber/events` into `useTrackedItemsStore` (`ohpichamber.tracked-items`, max 300 entries, 12-hour TTL, monotonically ordered by `fetchedAt`). Consumers declare visibility via `useTrackedItems` and read via `useTrackedPullVisualSummaries` and `useTrackedIssueStates`.
- `useWalkthroughStore` keys entries, model/language choices, in-flight aborts, and 1-second stage pollers by `(runtimeKey, directory, target)` (including the full `SourceControlReadContext` for PR targets, rejecting responses that do not echo it). Runtime reset aborts requests, stops pollers, and clears `requestedTargets`. Each stage poller also carries its own 2-minute deadline (`STAGE_POLL_DEADLINE_MS`) captured when the generation starts: the tick stops the poller once the deadline passes, so a generate promise that never settles (a transport ignoring the abort signal) cannot keep the interval fetching forever.

## Boot hydration and load phases

`serverStateBoot.ts` centralizes instance-level store hydration and runtime-switch reset via `SERVER_STATE_BOOT_ENTRIES`:

- Hydrated on boot and event-stream reconnect (`bootServerStateStores`): `permission-policy`, `git-identities`, `quota`, `session-pins`, `session-folders`, `web-search`. The `session-pins` entry waits for the global session list before running `migrateLegacyPins`, because deciding whether a legacy local pin's session still exists (and whether it is already pinned in metadata) requires the authoritative records; a pin whose write fails stays in `localStorage` for the next boot.
- Reset-only on runtime switch (`resetServerStateStores`): `mcp`, `skills`, `skills-catalog`, `advisor`, `cleanse`.
- `LoadPhase` (`loadPhase.ts`): `'unknown' | 'ready' | 'error'`. Surfaces treat `'unknown'` as unread (rendering a neutral affordance rather than fabricating `'ask'`, `0`, or `false`) and `'error'` as a failed read preserving prior data.
- `usePermissionStore`: server-authoritative permission auto-accept modes (`ask`, `auto`) with monotonic `revision` guards, lineage resolution (`resolvePermissionMode`), `getSessionMode` falling back to `permissionDefaultMode` while unread or when the lineage holds no explicit mode (`getCurrentPermissionMode` returns `null`), matching the server, which answers such sessions with the current default; `refreshSpaceModes`; and v2 persistence (`legacyCandidate` migrated once per runtime). Legacy on/off wire payloads map `enabled` to `auto`; inherited modes follow the nearest explicit lineage setting.

## Ownership Rules

1. No broad `directories` or `entries` subscriptions in normal UI components.
2. No root pollers for Git or PR.
3. No broad idle sweeps across many directories.
4. Prefer store `ensure*` methods over direct runtime API calls from views.
5. Visible consumers drive refresh; hidden consumers do not.
6. Header must not depend on PR store.
7. A closed context panel or hidden Git surface must not create live PR work.
8. File tree Git status updates only when the file tree is visible.
9. Global session refresh stays bounded and failure-isolated per directory.
10. Global session cache must not drive live activity indicators or message-loading state.

## Selector Rules

Use leaf selectors (`useGitStatus(directory)`, `useGitBranches(directory)`, `useGitBranchLabel(directory)`, `useGitRepoStatusMap(directories, enabled?)`) instead of subscribing to top-level `directories` or `entries` maps or scanning entries during render. Disabled Git selectors retain their last result and stop tracking updates so exit animations stay stable without rerendering.

## Performance Rules

1. Preserve object references for unaffected directories/entities.
2. Keep loading flags per entity/directory rather than global flags on keyed caches.
3. Avoid hidden background refresh work.
4. Prefer one-shot event hints (such as `sessionEvents` Git refresh hints) over polling.
5. Preserve richer `GitStatus.diffStats` when lighter status payloads omit them.
6. Respect bounded diff cache and prefetch caps.

## Refresh Model

### Git

- `GitView` and `DiffView` ensure current-directory Git state while visible, gating status-derived UI until managed worktree bootstrap finishes and a forced fresh read succeeds.
- Status-affecting git mutations invalidate the HTTP status cache on success; `sessionEvents` coalesces live file-mutating tool completions into one pathless hint per 250 ms window per directory (direct saves/reverts deliver immediately; runtime switches cancel pending hints).
- Refresh hints bump `indexRevision` and clear transport status cache before visible consumers re-read; path-scoped hints invalidate only matching cached diffs.
- No root-level background Git polling.

### PR

- `PullRequestSection` is the only live PR watcher (`startWatching`).
- `SessionSidebar` performs one-shot bootstrap for expanded visible groups with missing PR info, skipping missing or `needs-attention` bindings.
- Status and detailed-context caches evict older inactive entries while protecting watched or loading entries.

## Known Intentional Fallbacks

`SessionSidebar` may call `checkIsGitRepository(...)` during initial project/worktree discovery before store state is populated. Keep this narrow bootstrap fallback without expanding it into polling.

## When Editing These Stores

1. Key state by the right runtime/scope identity (`runtimeKey`, directory, branch, session, context).
2. Avoid subscriptions or mutations that fan out rerenders to unrelated consumers.
3. Drive refreshes from visible demand rather than background timers.
4. Reuse existing store caches instead of fetching directly in components.

## Validation Checklist

After Git/PR store changes, verify:

1. Idle desktop app performs no background Git/PR polling on the draft/chat screen.
2. Git view loads status, branches, log, and identity.
3. Diff view opens the target file and stays synced with saves and tool edits.
4. Worktree sessions display branch labels in the header.
5. Expanded sidebar projects/worktrees show PR state without requiring selection.
6. Hidden surfaces create no live background requests.
