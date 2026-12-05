# Hosted surface selection

## Ownership

`runtimeSurface.ts` decides between the mobile and desktop app shells in a hosted browser, stamping the choice on `window` at boot for `isMobileSurfaceRuntime()` callers. Capacitor and Electron use fixed surfaces and skip the heuristic. Live tablet layout inside the mobile shell belongs to `useTabletLayout` (`device.ts`).

## Invariants

- Explicit stamps or `?surface=` overrides supersede the heuristic and stop the resize watcher.
- Phones are classified by screen short side `< 600` CSS px (the same constant `useTabletLayout` treats as the tablet floor, so small landscape tablets stay desktop) and `(pointer: coarse)` (excluding mouse-driven touch laptops matched by `hover: none` / touch-point checks); the short side is rotation-invariant, so rotating a phone never reloads the document.
- Coarse-pointer tablets and fine-pointer touch desktops follow viewport width (mobile up to 768 CSS px, so tablet rotation can reload into the other shell).

# Injected window globals

## Ownership

`packages/ui/src/types/window-globals-core.d.ts` declares every primitive/structural injected `__OHPICHAMBER_*__` window global (bridge bootstrap values, platform flags, Capacitor) plus dev-only hooks; `window-globals.d.ts` declares the globals whose types import from owning modules (the desktop bridge, zustand store exposure, performance counters). `desktopBridge.ts` owns the `DesktopBridge` type and `getDesktopBridge()` accessor, `desktopWindowControls.ts` owns window-control layout resolution, and `desktop.ts` re-exports both beside its own platform/accessor helpers (`getDesktopPlatform`, `hasElectronRuntime`, `invokeDesktop`) — consumers read injected globals through those accessors rather than casting `window`.

## Invariants

- Each injected global is declared exactly once. Reads of the `__OHPICHAMBER_*` desktop bridge, platform, and Electron globals go through the `lib/desktop.ts` accessors rather than casting `window`; `window.Capacitor` reads go through the shared declaration in `window-globals-core.d.ts` directly, and the remaining `window as typeof window & { ... }` sites cover globals outside this contract (widget snapshot hooks and similar).
- `window-globals-core.d.ts` stays free of `import()` type references so it adds no type-graph edges; globals whose types come from owning modules live in `window-globals.d.ts`, and a module inside the settings/i18n type graph must not depend on that file's augmentations being visible, because composite project references do not guarantee it.
- `lib/i18n/runtime.ts` is consumed directly by Electron `.mjs` scripts whose compilation has no `@/` path mapping and none of the ui type declarations, so it keeps its own `declare global` for `__OHPICHAMBER_HOST_LANGUAGE__` and must not import `@/`-aliased modules; anything it needs from the ui tree has to resolve through extension-explicit relative imports that are themselves free of aliased imports.

# On-demand imports

## Ownership

`chunkLoadRecovery.ts` owns import retries and recovery navigation; callers own their fallback.

## Invariants

Imports retry once by default. Browser failures reload once per error signature within 30 s; detached flows (e.g. image capture needing the page after fallback) pass `reloadOnFailure: false` to keep retries/errors while suppressing page reload.

# Native session notifications

## Ownership

`nativeNotifications.ts` clears Android and iOS delivered banners for viewed sessions without waiting for server push. Desktop clears its own via Electron IPC (`desktop.ts`); browsers have no delivered list. `sync/notification-store.ts` checks `nativeSessionBannersAvailable` before computing session IDs so non-native surfaces skip native work.

## Invariants

- Banners clear only when matching `sessionId`, active connection `serverId` (`apps/mobilePushIdentity.ts`), and push ID (`nid`; Android `ohpichamber.nid` in extras copied by `SealedPushMessagingService`, iOS `nid` in `userInfo`). PR alerts, other-server banners, and unattributed banners stay.
- Opening a session clears banners for it and all descendants—archived included—via `parentSessionId` and workflow/operator `metadata.ohpichamber.parentID` (`sync/session-unread.ts` `getSessionFamilyIds`); review sessions link via other metadata and keep their banners.
- "Mark all as read" clears banners for every session known to this runtime's store (including permission requests with no unread mark); the mobile menu offers it while banners exist and rechecks as sessions load (`hooks/useHasNativeSessionBanners.ts`).
- Removal checks slot + push ID so newer replacement pushes stay: Android lists via the push plugin and removes via `PushBanners.remove` (`PushBannersPlugin.java`, `SeenBanners.java`) under a post/remove lock; iOS lists via `PushBanners.list` (`ios/App/App/PushBanners.swift`, reading `UNUserNotificationCenter` directly because the push plugin rejects `getDeliveredNotifications` before APNs registration on offline cold start) and removes by collapse identifier while `nid` still matches (no delivery lock exists on iOS). Failed Android list reads before registration are harmless; the next view clears them.
- Session IDs and server identity must belong to the same runtime (runtime switches mid-bridge-load abort the clear).
- The native loader returns plain wrapper functions rather than Capacitor plugin proxies (whose `then` property traps resolved Promises); `nativeNotifications.plugin.test.tsx` and `nativeNotifications.ios.plugin.test.ts` test against real proxies.

# Shared library contracts

## Ownership

`packages/ui/src/lib` owns shared session metadata readers, runtime transport/credentials, project API clients, file/selection helpers, and device-local coordination (subfolder `DOCUMENTATION.md` files own specialized modules). The server owns stored project data and execution; native shells own privileged device operations; `sync/` owns authoritative session and transcript state.

## Invariants

### Session identity and side conversations

- `/btw` panels belong to their parent's metadata link across reloads; inherited history boundaries locate by transcript identity (surviving message ID rollovers/clock skew). `/btw` forks replace the inherited `ohpichamber` namespace before local insertion (preventing sidebar flash and source link leakage), send position-independent boundary instructions, include revocation notices on every send after promotion, and capture only settled records on mid-turn fork plus a fresh server text snapshot of any unfinished step.
- Forked sessions take the prompt's directory, normalize Windows paths on directory-child insertion alongside global metadata upsert, unlink `/btw` forks before deletion when missing their first question (rename failures alone do not invalidate), and strip source-owned links/scheduled-run markers while pausing active goals (copying file objectives only while the fork owns the same goal). Context-pin mapping retries once on temporary page-read failure and leaves pins untouched if still failing.
- Work hints/assists show only for the latest idle turn, hide during live work, invalidate on revert, and expire on newer idle timestamps. Stored turn durations match only their named idle transition; metadata/record caches replace immutably and share parsed data read-only.
- Display lineage follows same-folder work origins with cycle protection without altering server subsession semantics (plain forks and multi-run lanes stay roots).
- Explicit user titles stay independent of worktree task names; generated titles summarize user context and final assistant output, skipping plugin plumbing.
- Session pins scope by runtime, directory, and session, keeping original timestamps across moves and closing work membership without creating work metadata where none existed.
- `ohpichamber://` links address the active instance without granting public access; parsing stays DOM-free and linear for Markdown workers, generic external links block `ohpichamber://`, and Markdown admits only validated session and extension-install links.
- Linked items store display snapshots (refreshed on relink); source-control identity includes instance (keeping bare `github.com`), discussions use canonical external links, tracker links retain the legacy Linear kind for older clients, repository threads deduplicate across sources, and mismatched provider URLs are not fetched as that thread.
- Goal objectives use session-keyed files (distilling oversized audit objectives to criteria or head/tail excerpts); edits preserve accounting, explicit resume grants a new continuation allowance, and pause/removal stops the current turn.
- Review handoff waits for an idle parent and all live descendants, then reads a completed assistant record after the prompt. Review sessions inherit source permission mode (including `ask`) and project standing knowledge, keep response-style entries unchanged, match model-specific variants by model, and apply new selections before server takeover.


### Runtime transport and credentials

- Active-server routes use `runtimeFetch`; candidate probes, bundled assets, external origins, and data/blob reads use `fetchBypassingRuntimeBridge` (so probes never use active-runtime URLs or credentials).
- HTTP 401 triggers one debounced `/auth/session` confirmation before announcing expiry (excluding login/pairing refusals); streams wait for restored auth, and focus revalidation shares one throttle without periodic polling.
- Runtime URL resolution keeps configured subpaths and drops saved query/fragment data (`URLSearchParams` keeps repeated keys; plain objects override). Space directories travel in query/directory headers even when also in the body; conflicting directory identities fail server-side, and non-Latin-1 header values wait for explicit-marker encoding.
- Custom credentials never follow cross-origin redirects; relay requests match direct routing/auth, and forwarded `Request` objects keep stream bodies intact.
- Allowlisted GET coalescing shares only overlapping requests without `AbortSignal` or streaming, keyed with directory headers, returning independent response clones and clearing on settlement across direct and relay transports.
- Retired-runtime fetches keep their captured transport; same-instance transport switches keep read ownership, whereas switching away and back does not.
- Runtime keys normalize bare origins, cache only against unchanged raw inputs, own no persisted state when disconnected, and activate the relay before minting tokens.
- URL auth refresh shares one scheduler and concurrent mint request with skew-safe expiry; guest tokens are fresh per mount and guest-scoped.
- Browser-owned assets never attach runtime headers or enter the relay. Runtime asset reads bound retained bytes; raster images may use blob URLs while SVGs require opaque-origin data URLs (avoiding same-origin script execution).
- Rollback remains bound to its creating runtime; disconnected owners queue failed cleanup until reconnect without polling.
- Pairing redeems one one-time secret over the first working transport; relay trust pins a P-256 public key (dropping private JWK members, keeping endpoint paths, never persisting the one-time infrastructure grant). `parsePairingConnectionPayload` / `parsePairingConnectionPayloadString` strip whitespace, control, and format characters (including `%0A`, `%E2%80%8B`) only at text edges and inside decoded `p`—not across the whole URL, avoiding turning `& p=A&p=B` into `&p=A&p=B` and diverging from the desktop confirmation prompt (browser `atob` rejects characters Node `Buffer` ignores).
- Desktop probes verify unauthenticated server identity before sending credentials to learned LAN addresses; HTTPS addresses ignore LAN discovery, and empty discovery never clears stored addresses. Relay-capable desktop hosts race a short direct head start against relay fallback (explicit targets beat defaults; late identity-checked direct wins swap transport under the same runtime key).
- Relay probes share one total deadline across transient reconnects, stop on terminal refusal, transfer live tunnels only on success, and measure latency excluding handshake cost.
- Host status publishes immutable snapshots outliving the switcher, superseding stale probes via per-host generations and explicit switch results, and dropping statuses only on authoritative configured-host updates.
- Local desktop identity comes from the shell's reported server (relays match by runtime key; unconfigured addresses redact credentials). Desktop capabilities require trusted local page identity even on a remote API; Mini Chat/notification links preserve owning instances, queued shell actions consume once with isolated failures, and pairing sets the default only when unset.
- Desktop boot (`desktopBoot.ts`) awaits native boot outcome while the UI shell renders before agent init; recovery before the local HTTP origin exists requires native restart. Update failures surface actionable causes and verify target version after reauth. Theme/splash colors are device-only shell state.
- Test seam: `setRuntimeFetchTransport` replaces the network implementation of the non-relay path and `resetRuntimeFetchTransportForTests` restores production behavior while clearing the GET-read coalescing map; `test-runtime-fetch.ts` (`installFakeRuntimeFetch`/`resetFakeRuntimeFetch`) is the per-test helper tests use instead of module mocks. The seam is read at call time, so importing modules under test needs no particular order; relay-tunnel requests keep their own transport and `fetchBypassingRuntimeBridge` always stays outside it.

### Persistence and project APIs

- Server settings adoption awaits Zustand hydration and isolates side-effect errors; omitted keys stay unchanged, and bootstrap never writes local values back as server defaults. Device fields seed once per runtime into local storage; mid-session save echoes never overwrite this window's workspace/theme choices.
- Auto-save baselines against adopted server values, suppresses echo writes, overlays pending intent on late reads, and keeps toggle-back intent over concurrent reads. Writes coalesce and flush via authenticated keepalive fetch on page/app suspension; failed writes clear optimistic last-known keys for retry.
- Settings surface selection travels via query string (avoiding CORS preflight); browser mirrors omit secrets and computed flags. `invalidateSettingsCache` advances a read revision blocking stale/pre-hydration reads from committing after external edits or reconnects (bootstraps re-read once; live hooks coalesce to one follow-up read; settings GETs bypass `runtimeFetch` coalescing).
- Persisted directories are startup hints; home resolves authoritatively per startup without letting stale probes or auth/transport errors overwrite or erase saved paths.
- Project drafts key per folder with single-consumer legacy takeover; `/btw` prep stays in memory, and share-link keys never persist. Attachment chips own send membership (undoing text restores files; extracted document images follow cited sources; persisted names identify unavailable post-reload files without storing bytes).
- Project setup merges shared/personal entries with provenance; editors mutate only the selected source without returning source marks, and path-derived storage IDs must match the server.
- Shared-command trust binds to exact command hashes; teardown prompts keep their place across concurrent removals, cancelled creation writes nothing, unreadable teardown blocks removal, and unattended removal never approves untrusted commands.
- Authoritative project-context, memory, and search reads throw on failure; memory reads both scopes together and distinguishes explicit disablement from absence, while project-setup callers keep best-effort empty fallback outside throwing editors.
- Project notes/todos pass storage revisions (rejecting stale whole-list writes while preserving concurrent agent item edits); plans address by ID on their owning project without recreating deleted plans on save.
- Magic prompts read one snapshot per operation without falling back to built-ins on failure (empty overrides win, maps keep arbitrary IDs, legacy commit prompts fill only missing split keys), rechecking captured runtime before mutation dispatch. Error responses parse through the shared host-problem fallback (`hostProblem.ts`): a well-formed problem's `detail` is the user-facing message and `details.reason` the machine code, while malformed or partial bodies fall back to the generic host failure message.
- Session knowledge writes server-side before send (including via a space's server) without blocking sends on failure; summary reads share a short cache invalidated on pin writes even for in-flight reads.
- Small-model failures preserve verbatim note text where permitted; source provider overrides composer choice, and short selections skip summarization.
- Model selection uses catalog IDs; effort uses `named | Default | unset` (explicit `Default` blocks fallback, and any picker change supersedes in-flight sends; missing favorites stay stored). Configured default effort applies only to its configured model; model references keep provider/model/variant spelling and variant IDs.
- Voice keys migrate server-side only after confirmed write and are removed from browser storage; env/notification credentials stay server-side (UI sees names/set-state only; secret answers route to the session's server).
- Secret answer/field failures keep their fixed context sentence and append the Host problem detail after it, because a bare problem `detail` can echo a submitted secret value; the card toast shows only the translated fixed sentence, so the detail reaches logs and debugging surfaces without risking the secret on screen.
- Memory badges compare timestamps per scope so acknowledging one project never clears another, keeping new vs rewritten badges distinct.

### Files, Git and interaction

- Omitted Git methods on a registered runtime are unsupported (never fall back to HTTP); successful mutations invalidate status once after payload acceptance, guarded against stale runtimes.
- Sequencer continue results report through `gitSequencerContinueToast.ts` (`reportSequencerContinueResult`), the single owner of the conflict-error/success/parent-record-unreadable toast decision shared by the desktop Git view and the mobile changes surface: a rebase continue with an unreadable parent record warns instead of reporting plain success, and conflicted continues hand their file list back for the caller's conflict dialog.
- Git batches isolate field, runtime, and space contexts, separate cheap checks from slow status reads, chunk overflow, reject on runtime switch before flush, and bump cache versions on forced reads. Generated Git text samples repo history and prefers provider templates; per-file diff concurrency tracks staged/unstaged pairs.
- Managed network operations recover lost execute responses by original operation ID; preconditions run before planning, and review pushes keep dedicated refspecs.
- Worktree creation locks draft targets until settled, restores on cancel, never previews non-existent checkouts, and preserves project subfolders. Branch auto-rename keeps issue prefixes; nested repo detection ignores hidden tooling repos, picks deepest containment for files, and avoids scanning unrelated home checkouts.
- File autosave skips incomplete loads, binaries, and empty drafts over non-empty files (explicit save allows empty writes; clean saves are no-ops). Moves block old-path saves while in flight and rebase live drafts on commit before tab stores update.
- File-open size limits (with smaller mobile budgets) and binary/decoded-content checks run before full reads (SVG stays text). Context-file reads allow external paths and retain binaries for dedicated viewers without conditional empty bodies. Git path matching preserves checkout subfolder prefixes (longest exact suffix wins, shortest fallback for symlinks; Windows drive roots keep trailing slash).
- Tree refresh derives from tool/step signals (including failed tools that may have written), coalesces bursts, and clears pending hints on runtime switch.
- Background network lanes share a fixed aggregate budget with reserved session-list capacity; retired work resolves as unavailable, never empty success.
- Project actions persist per runtime and project; deduplicated terminal responses belong to their creator, and directory listings share normalized terminal keys.
- Terminal sockets linger briefly across tab switches, preserve decompression order, join adjacent chunks before decoding split surrogates, update retained geometry on resize, retry failed gzip snapshots uncompressed, and drop stale URL tokens on pre-open auth failure. Browser host terminals without bearer/headers/relay check same-origin `/auth/session` and use cookie-backed same-origin sockets on confirmed tunnels; other runtimes/spaces keep URL tokens.
- Preview extraction preserves paths and offers every announced server; inferred commands require announcements, fallback candidates stay local, Portless names replace loopback ports only when locally resolvable, and probes stay loopback-only. Project-action URL variables distinguish linked worktrees (failing unreadable branches, stripping separators on empty values, hashing long labels when `crypto.subtle` is available).
- Editor/diff code row heights stay integer pixels (mobile keeps pinned sizing); theme agent colors allocate across the roster (reusing syntax roles on sparse palettes; legacy `#aaaaaa` means unset).
- Quote anchors join DOM text across slices, re-find with surrounding context (offsets break ties only; ambiguous legacy quotes stay unhighlighted; rendered page bootstraps share context limits and include headers). Code-comment anchors normalize indentation and use neighbor lines to disambiguate/reposition across patches.
- Selection overlays merge per-line text-node rects; native/post-long-press clicks do not trigger row activation. Editor Escape belongs to the live editor/Vim panel; IME composition keeps key ownership, and type-to-comment consumes one non-whitespace/non-shortcut code point.
- Message entry animation fires once per detector lifetime; explicit send tracking distinguishes new sends from loaded history.
- Session tab navigation spans rendered tabs only, closing never deletes sessions, last tabs keep workspace drafts, moved sessions keep tabs, initial seeding waits for a complete session list, and completed/removed work navigates away from vanished directories.
- Sidebar section claims run top-down (project groups own whole projects, empty filters show nothing, unknown chips drop independently, category chips OR within and AND across categories, missing built-ins return at default positions).
- In-memory navigation history tracks this window's route; server path aliases retain root identity without client guessing.
- Native clipboard/sharing use shell capabilities inside user gestures (chunking base64; omitting Markdown flavor on plain-text copy). File-icon sprites load on demand via in-document symbols (hidden symbol markup avoids iOS focus traversal while gradients/clips stay in a small rendered SVG; failed loads retry).
- Android IME image declarations target the composer and refresh the input connection on change; native shortcuts arrive via the app-local plugin (delivering taken requests even after unsubscribe against StrictMode; arbitrary deep links cannot trigger prompts).
- Mobile surface identity stays fixed while tablet size class stays live (desktop uses primary-pointer touch detection; soft-keyboard viewport shrinks never remount tablet layout; native hardware-keyboard state beats transient inference). Mobile keyboard insets and tablet chat insets bypass root custom properties to avoid transcript-wide restyles.
- Keyboard-following animations use critically damped springs with plain-linear compositor keyframes (`cubic` fallback on older engines for layout properties). Android Back closes the newest overlay before shell surfaces (popups receive Escape; unfocused sheets register explicitly; focus transitions settle one task later).
- Mobile workspace preferences keep unavailable extension IDs in place, insert new built-ins in default order, temporarily reveal hidden action-opened tabs, treat Pages as transient, gate preview on the native tunnel, and fall back to all tabs if all are hidden.
- Layout-animation observers measure widths after the final drawn frame, keep pinned transcript end frame-aligned, extend through drag holds, deduplicate tasks, avoid CSS selectors on the root profiling attribute, and use slow-start easing.
- `noopener` popups may return null on success; dangerous/internal URL schemes stay blocked, and custom schemes stay separate from native handlers.
- Invisible-text stripping checks whole text parts only (preserving emoji/Persian joiners); JSON tree closing rows keep separate keys for expanded non-empty containers only.
- Legacy project theme-key colors render until replaced by hex; uploaded logos follow the server MIME contract (`customProviderLogos.ts`).
- Plan saves serialize per document and revision (reopen awaits writes and resets watermarks; failed saves allow same-revision retry without blocking other documents).
- Native close-tab routes to the last-used innermost context zone (capturing embedded webviews via registration).
- Exported transcripts keep conversation roles and user-attached context without server plumbing; default effort sentinel stays unnamed.
- Control events trigger authoritative re-reads instead of trusting payload copies (`connection-ready` replays to late subscribers; native mobile uses authenticated fetch for SSE). `ohpichamberEvents.ts` validates `ohpichamber:guest-service-event` and routes `guest-service-event` strictly to the matching Guest frame's `MessagePort`. `ohpichamber:settings-changed` and `ohpichamber:themes-changed` trigger live re-reads and drop malformed envelopes.
- Browser capabilities report per host connection; agent-opened mobile files open only for the visible session.
- Diagnostic exports include only fixed classifications and numeric positions (excluding startup text, raw args, full status), treat empty error lists as no-failure evidence, and prefer ownership records over store containment.
- Scheduled-task candidate validation shares the scheduler's membership rule, chunks past route caps, drops optional malformed fields independently, and targets actual chat/project directories.
- Snippet naming follows server case-insensitive ASCII rules with non-Latin transliteration and shared name/alias collisions; draft starter restore derives scope from its owning settings or project list.
- System font lists keep ordered fallbacks, strip CSS-breaking characters, and preserve variable font ranges. Updater classification keeps unknown installer text so actionable failures stay visible.
