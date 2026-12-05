# UI hooks

## Ownership

`packages/ui/src/hooks` holds React hooks connecting shared surfaces to app state: session activity/status, timeline scroll ownership, TTS/dictation, URL routing, shortcuts, directory/project/worktree resolution, background sync, and the desktop tray bridge. Hooks own subscription lifetimes; domain mechanics live in `components/chat/lib/scroll/DOCUMENTATION.md`, `lib/voice/DOCUMENTATION.md`, `lib/dictation/DOCUMENTATION.md`, `lib/router/DOCUMENTATION.md`, `lib/worktrees/DOCUMENTATION.md`, and `lib/source-control/DOCUMENTATION.md`.

## Invariants

- **Host invalidation sync**: Quota cards reload their provider catalog on `guests-changed` and control-stream reconnect (coalescing reads, rejecting stale runtimes, keeping the prior catalog on failure). `useHostInvalidationSync` mounts once in both app roots (`App` and `MobileApp`) for Guest marks, quota providers, and `apis.trackers` (required key, possibly `undefined` on older servers) so all surfaces share the same invalidations.

### Per-turn diff reads

- `useCanonicalTurnDiff` reads only the Canonical per-turn diff contract. `ready`, `empty`, and `unsupported` are terminal and cached per runtime and turn; `failed` states (`diff.error`) and transport failures (`error` with `diff` null, never an empty file list) are uncached so retry/reopen/settle reads again.
- Reads stay mutable (uncached, refetching on every idle transition) until the turn provably finished (`idle` status or transcript settled with a newer turn); `unknown`/`unavailable` status never caches, including pinned live turns (pinned historical turns are immutable).
- Missing sessions or settled empty transcripts resolve empty without reading.
- `useTurnFileRequestRouting` settles pending pill file requests via `openTurnFile` or clears when unavailable. `useTurnFileMissedDetection` (`useMobileChangedFileOpen.ts`) marks requests `missed` when absent from both settled turn diff and working list, switching nested repositories once if needed; on phones, `useMobileChangedFileOpen` falls back to opening the file in Files scoped to its session folder (bringing Files forward only on a still-shown successful open).

### Session activity and queued sends

- Pending permissions or active forms report idle in `useSessionActivity` so Send stays available to supersede the prompt; ended forms hold nothing and keep Stop and Queue.
- Live status (`running`, `awaiting_approval`, `awaiting_input`) or active compaction (`snapshot.compacting !== null`) marks the session busy; `idle` marks it idle. Missing or `unavailable` status resolves to `unknown` (keeping Stop) only when a native `activeRunId` binding exists (preferring `snapshot.session.activeRunId` over the projected session), and `idle` otherwise.
- Background subagents run in child sessions without blocking parent prompt admission.
- Queued message persistence/delivery are server-owned (`stores/DOCUMENTATION.md`); `useMessageQueueHoldSync` holds the server queue during auto-review runs and re-asserts every 2 minutes until end or unmount.
- In `useAssistantStatus`, `activeModel` reads the latest assistant message unless a newer user prompt follows it (null until the next assistant message) or compaction is active. `retryInfoOf` reads the newest `auto_retry_start` notice on the active assistant message and clears once a tool call or non-empty text part follows.
- `useTraySync` merges status across synced child stores and `useGlobalSessionStatusStore` so missing/idle entries never overwrite busy/retry entries. Child-store subscriptions are selector-bound (`session`, `session_status`, `permission`, `form`) through `ChildStoreManager.subscribeAllSelected`, whose own registry subscription binds stores that appear later — there is no rebind interval. Because the manager itself is replaced on a runtime switch while the tray effect outlives it (the hook runs in `App`, outside the keyed `SyncProvider`), the binding is re-resolved at the top of every flush: whichever manager `getSyncChildStores()` then names is the one subscribed. The switch itself schedules a flush through the effect's `subscribeRuntimeEndpointChanged` subscription, because a switch whose first global writes are reference-equal no-ops fires no wide-store subscription at all; once the new keyed `SyncProvider` has registered its deps, that flush binds the new manager. Subscriptions to the wide stores (`useUIStore`, `useSessionUIStore`, `useGitStore`, `useProjectsStore`, `useGlobalSessionsStore`, `useQuotaStore`) schedule a flush only when the fields the snapshot reads actually change, so streaming-frequency writes elsewhere in those stores cost no tray work.

### Agent memory, terminal keepalive & catalogs

- The client memory store feeds Project notes, Work status memory counts, and OhPiChamber tools settings (server `packages/web/server/lib/session-knowledge` decides what sessions receive). Directories resolve to their project before keying (preventing worktree-path splits), pass as an explicit parameter because the hook runs above `SyncProvider` (where `useEffectiveDirectory` throws), and reload on `agent-memory-changed`.
- `useTerminalSessionKeepalive` touches active non-exited terminal session IDs per directory via `terminal.touchSessions` every 10 minutes while online.
- `useSettingsModels` and `useSettingsImageModels` read directory-scoped catalogs from `useConfigStore`, calling `loadProviders({ directory })` only when unloaded or empty (retaining prior catalogs on failure). `useCallableModelProviders` unions configured catalog providers with `ompSettings.modelRoles`.

### Live readouts & on-demand loading

- One shared clock drives all live readouts and waiting indicators to batch frames: spinners step every 250 ms, counters/blinks step every 1 s, and idle pages draw 0 frames.
- `useOnDemandComponent` loads modules before rendering instead of using `React.lazy`/`Suspense` (avoiding React's 300 ms minimum fallback delay on first open).
- Provider logo discovery wraps `import.meta.glob` fallibly so non-Vite runtimes (e.g. Bun tests) fall back to remote URLs. Custom brand aliases (`BRAND_LOGO_ALIAS`: `GLM`, `Grok`, `Kimi`) map to bundled artwork while staying out of `providerLogoIds` so extension `glm` logos are not replaced by `zhipuai`; `REMOTE_LOGO_ALIAS` bridges models.dev naming differences.

### Chat timeline & list scroll memory

- `useChatTimelineScroll` owns `following-end` vs `free-scrolling` with `maintainScrollAtEnd` disabled. Real user gestures (wheel, touchmove, pointerdown, key, frame scroll, row expand) bump a generation counter so in-flight automatic movement aborts on mismatch without guard, settle, or entry-stick timers.
- Reading positions are captured before hiding (before ref cleanup clears geometry); unknown at-end reads never clear saved records, and hidden containers never overwrite them. Message links page history until found or exhausted (ruling out typos/reverts), whereas remembered positions stop after a few batches.
- `useListScrollMemory` handles scrollers that unmount with their list (`ScrollableOverlay` `memoryKey`/`memoryReady`, `ChangesPanel`, `ReceivedPagesTab`), recording per-key scroll offsets and restoring once in a layout effect before short placeholders clamp scroll. Unready/loading/failed/stale-query views neither record nor restore; `null` keys start at top, `undefined` keys do nothing, keys include `(runtime, directory, session, query, filter)`, and refreshing lists keep rows mounted. Highlighted-row alignment (e.g. directory picker) runs only on selection change. The module-level map survives panel unmounts (callers passing a custom `memory` map must pass a stable reference); virtualizers receive `initialOffset` via `savedListScrollOffset`. Swapped-content single scrollers use `usePreviewReturnScroll` (`components/references`).

### Read-aloud, TTS & dictation

- Audio unlock, foreground eligibility, and active-reading ownership live in `lib/voice/DOCUMENTATION.md`; dictation capture, replay, and salvage live in `lib/dictation/DOCUMENTATION.md`.
- Local TTS pipelines sentence synthesis (playing chunk 1 while synthesizing chunk 2) and splits only the first chunk at a clause boundary (reducing time-to-first-audio without chopping prosody later).
- Cancelling dictation dismisses the overlay immediately without awaiting mobile WebView audio-graph teardown (~1 s).
- Read-aloud automation adds every finished message present at session open to its baseline (never auto-playing on open or trim-back), and a reply claimed in one window is skipped by others.

### Polling, control-stream sync & settings

- Live streams are authoritative for the session list; timed snapshots only catch missed deletions while visible (desktop shells use shell visibility events rather than `document.visibilityState`, because disabled background throttling keeps hidden windows reporting visible and a hidden-start window would never start polling). After a stream gap, only the head of the list is read; deletions wait for the next full sweep.
- Catalog hooks (guests, marks, source control, trackers, quota providers) re-read on control-stream reconnect; hooks that only read stores leave loading/switching to the owning surface. Notifications share the single control stream (avoiding extra HTTP/1.1 `EventSource` slots).
- When an active `browserProvider` extension is paused, removed, or loses approval, the server resets it to `builtin` and announces the reset; the hook mirrors the store and notifies the user.
- `useConversationSearch` discards stale non-current responses; `useMessageSearch` keeps prior hits visible while the next query loads to avoid flashing empty.
- `useSettingsFileSync` listens for `settings-files-changed` and reconnects, invalidating the settings cache immediately on event arrival (advancing the read revision so in-flight reads cannot commit stale documents or discard racing save echoes) and coalescing sync + theme adoption to one follow-up read.

### Routing, directories & worktrees

- Route writes suppress during route application, and only the latest applied request normalizes history. URL-named sessions wait for bootstrap without being dropped early; empty routes supersede pending startup and close Settings.
- Directory priority: `session > worktree attachment/metadata > draft override > chat root > global directory` (shared by hook and imperative resolver). Managed chat drafts carry no directory until named by the server (never inheriting the active project's files/commands/skills); concrete directories resolving to no project also never fall back to the active project. Settings keeps its own project selector without calling `setActiveProject`.
- Secondary worktrees probe at git toplevel; opening a surface re-probes cached "not a repository" / "no commits yet" states and submodules (no polling). Unresolvable selected repositories drop and trigger re-discovery without auto-reselecting failed probes. Established roots keep their own data and offer submodules in the picker (only roots with no repository temporarily auto-select a nested one until their first commit). Change surfaces suppress uncommitted noise while a worktree's setup/reset is pending.

### Keyboard, focus & platform behavior

- Shortcut handling is scoped to desktop vs mobile UI capabilities. Editable-target completion keys consume sequences only when the prefix was armed from that target; double Escape in a chat composer stops the run (first press arms for 3 s; composer-handled Escapes do not arm).
- Shift tracking reads `shiftKey` on every keyboard/pointer event and resets on window blur (keyup events can be swallowed). Document root scroll snaps back to `0` against Chromium caret-reveal scrolling.
- Tray and dock badges admit only sessions with a sidebar row (so counts can be opened/cleared); tray status unions synced child stores and the cross-project status map rather than polling per directory.
- Native push visibility tracks `App.appStateChange` because WKWebView `hasFocus()` can falsely report false while active. Native apps use a custom idle-timer plugin on iOS (`navigator.wakeLock` requires tap) and re-request Android wake lock on visibility. Background worktree archive retries stay quiet (at most one toast per failing worktree) and never open foreground trust prompts.
