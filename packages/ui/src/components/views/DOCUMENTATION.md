# Retained context views

## Ownership

This folder owns shared context views and page-level composition. Child modules document file browsing ([`files/DOCUMENTATION.md`](files/DOCUMENTATION.md)), diff view composition ([`diffView/DOCUMENTATION.md`](diffView/DOCUMENTATION.md)), Pierre integration ([`pierreDiff/DOCUMENTATION.md`](pierreDiff/DOCUMENTATION.md)), Git controls ([`git/DOCUMENTATION.md`](git/DOCUMENTATION.md)), usage reports (`usage/`) and walkthroughs ([`walkthrough/DOCUMENTATION.md`](walkthrough/DOCUMENTATION.md)). Runtime adapters own reads and mutations; stores own durable state and shared caches.

## Invariants

### Archive loading and admission

- Archive selectors depend on archived membership and parent titles rather than subscribing to the whole session entity map.
- A session in a missing worktree becomes eligible only after the server confirms its folder is gone; existing unregistered folders remain behind admission.
- Message search always passes an explicit admitted-folder set so queries never span the entire index.
- An empty archive is authoritative only after the session list loads; pending and failed loads keep their own states.

### Plan identity and writes

- Saved plans carry their owner explicitly because open plans can outlive directory switches and managed-chat owners have no registered project.
- Blank or heading-only plans open in edit mode initially even when preview is preferred.
- Load and save effects key on primitive document identity so rebuilding equivalent owner objects never reloads or flushes buffers.
- Managed-chat plans cannot start Improve or Implement via `createSession`, which lacks per-session directory setup.
- Pending saves track the newest buffer synchronously in refs (same-batch edit + unmount), ignoring editor echoes of supplied text.
- Debounced saves and close-time flushes share a per-document queue; writes mark only their captured edit revision saved, and every queued write captures document and runtime identity so runtime switches never cross-send buffers.
- Switching plans or unmounting flushes the outgoing buffer first; reopening awaits that document's queued writes before reading.
- Plans missing on initial read stay unsaveable; external updates replace clean text while unsaved edits keep priority; moves wait for a written revision.
- Plan sends use the owner's project and prompts (including new worktrees), naming the full plan path or falling back to inline content when omitted. Only Implement runs as a goal, setting armed state explicitly and distilling oversized objectives; session-to-plan linking is best-effort.
- Sharing stays in the plan list because a move changes the plan ID held by open saves and todos.

### Terminal ownership and geometry

See [`../terminal/DOCUMENTATION.md`](../terminal/DOCUMENTATION.md) for cell sizing, clipboard activation and teardown.

- Emulator identity belongs to the tab: resolving a PTY session never remounts the WASM viewport. Inactive tabs keep viewports, only the active tab holds a stream, and scrollback updates stay in the leaf subscription.
- Visible tabs wait for Ghostty's fitted grid before spawning (avoiding zsh end-of-line mark wrap); hidden tabs estimate size and resize once fitted, and running PTYs never resize from container estimates.
- Parent close callbacks read through refs so parent renders never reconnect streams. Closing an exited tab removes it before server cleanup so action reruns do not lose reused tabs; exit ownership also accepts force-killed cleared sessions.
- Portless named addresses for loopback ports take precedence over server announcements.
- Touch copy/paste live in the toolbar, starting clipboard reads inside click handlers; touch keys omit tooltips because long presses swallow clicks.

### Catalog installation and authentication

- Selectors return stable empty collections to prevent external-store render loops.
- Installed skills match frontmatter names against the catalog; deletion keys on authored skill folder and scope without touching same-named copies elsewhere.
- Installation groups skills per source into one clone using repository-root relative paths, skipping existing components, skipping all on skill conflicts, and requiring explicit plugin confirmation.
- An entry's primary component drives setup while runtime status overrides missing optional bundle parts. Active sign-in panels survive reconnection; both failed and connected OAuth transports permit fresh authorization.
- MCP config writes trigger a best-effort reload for OAuth; failed connection attempts refresh status so `needs_auth` can open sign-in while transport errors keep failed state.

### Settings navigation and tracker reads

- Mobile Settings seeds deep-link handling from the mount-time slug without re-entering remembered pages. Header Back and Android Back share the page-list-item ladder, with the shell handling root presses only.
- Phone Settings preserves list offsets per instance across pages and keeps search results in a separate list; split pages keep their item list mounted under open items.
- Settings links and search open the owning page and retry reveal for bounded frames while detail pages load.
- Tracker lookup accepts only the linked item; remembering missing issues prevents background refreshes swapping to same-numbered change requests.
- Linked items outside a project's fork network stay read-only through a matching host account. New unreadable tabs open externally and close; restored tabs and failed owned reads show inline errors and Retry.
- Mounted tracker tabs refresh clocks live and invalidate server answers on explicit refresh.

### Comparison caches and file freshness

- Submodule summaries compare HEAD to index (staged) and index to checkout (unstaged); only checkout includes internal uncommitted/untracked work.
- Sticky-scrollbar binding observes column structure without deep virtualized rows, finishes geometry reads before writes, and suppresses mirrored scroll echoes.
- Git mutations act on the selected repository while session/panel tabs key to their root; authoritative session-worktree attachment controls repair fields.
- Reintegrating commits applies only to local scratch branches, never fork PR branches tracking a non-origin remote.
- Integration conflicts are server-shared state reloaded by `hooks/useIntegrateConflicts.ts` on topology events and cleared on runtime switches; conflict cards act by record revision, display relocated-session results, and show finishing state instead of file actions until settled.
- Reverts limit concurrency to avoid starving browser read connections while the server serializes per repository.
- Mutation controls await fresh status while branch lists and history refresh in the background; status paths are unique by server contract without local deduplication.
- Dirty-switch push failures leave the committed branch selected; local-only commits toast; partial reverts block checkout until verified clean.
- Conflict recovery and commit drafts belong to the effective repository (including nested selections); pull conflicts keep merge-in-progress state while cherry-pick and revert conflicts require manual resolution outside the shared dialog.
- PR remotes cache by runtime and directory so remounts preserve keys without flashing.
- Branch-scope coercion waits for confirmed unavailability (unrequested null status is unknown); metadata retry exhaustion and settled missing bases stop spinners.
- Bounded metadata retries advance only on external request-state transitions and reset exhaustion on directory changes in the first render.
- Range-cache reservations deduplicate reads, release when paths leave the request, reject stale completions by identity, clear immediately on range changes with a stable empty map, retain up to `RANGE_CACHE_IDLE_ENTRIES` LRU idle entries, and pause when hidden.
- Content polling confirms text changes with a second read before applying (keeping failed reads pending) and tolerates sub-ms mtime jitter.

## Decisions

- **Archive row batching:** Batching bounds initial DOM work for large archive lists while preserving ordinary grouped-list layout.
- **Markdown search with DOM Ranges:** Painting `Range` highlights avoids mutating React-owned text while search/outline controls sit outside the container; rescans preserve the active index, lowercase mapping aligns expanded UTF-16 units to whole source characters, unsupported highlight APIs still keep counts/navigation, and keystrokes debounce before walking the DOM.
- **Floating editor panels:** Outside-click handlers ignore their own toggle button so pressing it closes instead of immediately reopening; outline navigation preserves preview focus for find shortcuts.
- **Toolbar measurement:** Toolbars measure rendered controls after mount/content changes (updating on resize and font events) instead of fixed breakpoints that misfit translations and scope controls.

## Retained view lifecycle

Archive rows apply the shared session-admission rule before search, counts and grouping; unregistered host destinations stay hidden without mutating the global cache, while managed chats, live spaces and read-only space archives keep existing ownership and selection gates.

`ContextPanel` keeps file, diff and walkthrough views mounted and passes `visible` (panel open + active tab) so hidden surfaces pause effects that CSS hiding would leave running. The desktop tab strip checks the file editor's selection guard alongside its close guard (`Save/Discard/Cancel`; non-file switches keep the dirty draft in memory without prompting; there is no per-tab draft cache). Tabs belong to the project root even when viewing a nested repository in Git/Changes.

Zones defer leaving/entering `inert` until animations settle (`useOpenWhenSettled`, `isZoneExposed`, `useZoneInteractive`, `useOpenUntilSettled`). While hidden, the docked `CodeMirrorEditor` is `detached` from the DOM (preserving state and scroll), because hiding it in place with CSS/`inert`/`aria-hidden` costs a 200–300ms Chrome accessibility frame. `CodeMirrorEditor` reconfigures only changed compartments so `FilesView` and `PlanView` keep line-number identities. The go-to-line field focuses in its opening layout effect rather than an animation frame so Enter/fast typing cannot re-trigger the closing toolbar menu.

## Comments and viewer contracts

See [`../comments/DOCUMENTATION.md`](../comments/DOCUMENTATION.md) for comment field/card behavior and selection placement.

- **Line-number drag selection:** `FilesView` and `PlanView` pass gutter config from `comments/useLineNumberDragSelection.ts`, tracking drags on `window` (so pointer drift into code or past editor edges scrolls and updates ranges instead of freezing on the ~40px gutter) and ignoring `isDragReleaseClick` in click-outside handlers.
- **Code selection comment:** `comments/useCodeSelectionComment.tsx` uses `FilesView` visibility via `useFileComments` and `useFileEditorExtensions` without reconfiguring the editor.
- **Stable comment hosts & focus restoration:** Because Pierre keys annotation wrappers by index and resets DOM on updates (and CodeMirror redraws block widgets around edited lines), `renderAnnotation` returns the same DOM node per annotation id with open editors appended last. Both `PierreDiffViewer` and `CodeMirrorEditor` record and restore focus post-render if nothing else took focus.
- **Code-based comment anchoring:** Pending comments in `FilesView` and `PierreDiffViewer` re-anchor across content updates via `useInlineCommentController` (`lib/commentAnchor.ts`) using commented lines plus before/after neighbor context (working across restarts and closed files without needing prior text). Unmatched comments anchor near surviving neighbors and set `changedCode` (quoting both old and current lines in prompts). Partial patches, unready `FilesView` loads, empty/missing sides and read-only History diffs never trigger missing-code moves; unmatched hunks move only when a neighbor confirms the match.
- **Sideways scroll widgets:** `CodeMirrorEditor` publishes `--oc-editor-width` so `.oc-block-widget > *` sizes to the viewport and sticks past the fixed gutter.
- **Pierre hook order & line selection:** `PierreDiffViewer.tsx` calls `pierreDiff/` hooks in fixed order because instance effects depend on earlier annotation/selection refs. Pierre owns `onLineSelected` (a capture `pointerdown` clears single selections before same-number opposite-side clicks; `+` keeps `onGutterUtilityClick`; unfinished comments block accidental deselection).

## DiffView, review scopes and Find

File-tree rules live in [`files/DOCUMENTATION.md`](files/DOCUMENTATION.md), diff-view module contracts in [`diffView/DOCUMENTATION.md`](diffView/DOCUMENTATION.md), and Git control details in [`git/DOCUMENTATION.md`](git/DOCUMENTATION.md).

`DiffView` gates discovery, comparisons, reads, measurements and keyboard nav on visibility (hidden surfaces keep only runtime/directory-scoped dirty paths and pending range reservations reset safely). Unscoped tabs (`diffScope: null`) prefer Branch over `working` when a comparison base exists, resolving via `useBranchPullRequestBase` and `hooks/useBranchPullRequestRequest.ts` (chosen base > open PR target > recorded/detected parent > worktree guess) without persisting automatic fallback to `working`; explicit entry points keep their scope. The comparison picker places the bound remote's default branch first and rejects bases on other remotes.

The pull request picker (`git/PullRequestComparisonSelector.tsx`, `git/PullRequestFilterButton.tsx`, `components/references/referenceFilterPanel.tsx`) belongs to `usePullRequestComparison`: it defaults to Open (`state=all` for All/Closed/Merged via `pullRequestListState`), disables status filters when `advancedSearch` status qualifiers control the query, filters loaded rows client-side while keeping Load more/Retry and chosen filter items reachable, drops filters/search on close, and stops `Enter` inside `Command`. Branch comparisons re-read only files whose `revision` changed (`branchPathRevisions` in `useRangeKeyedCache`), falling back to status revision when absent.

### Pushing for review and nested repositories

Hosts with `features.createByPush` replace the PR form with tip subject, topic, hashtags, WIP, private and Push for review (`useBranchPush().pushForReview`, never Publish; enabled on the target branch). `git/changeIdPreflight.ts` blocks missing Change-Ids on older commits and offers `GitAPI.addChangeIdToHead` when only HEAD lacks one; open changes offer Upload patchset while `localRevision.uploadedAs` is null, and the header chip shows `stacks.preview.position`.

Non-submodule nested `.git` folders appear as `dir/` (`nested_repository`). Desktop Changes lists their files read-only (refreshing on `contentRevision`, offering "Open as project"); nested sub-repos show the note without recursion, and mobile Changes shows the note only. Repository selection belongs to [`useGitStore`](../../stores/DOCUMENTATION.md#usegitstorets) and `useNestedGitDirectory`, independent of diff rows.

### Find in changes

Changes and `WalkthroughView` search whole changesets via `diffFind/` (`Cmd/Ctrl+F` via `find_in_file` when focused/visible and not inside another `data-find-surface`; `Cmd/Ctrl`-click jumps to the next match after that side/offset). `useDiffFind` and `useDiffFindSurface` load each file source's current diff (batching local scopes once via `diffFind/findDiffBatch.ts` / `getGitDiffs` with per-file fallback) serially on open, showing `N+` while loading (avoiding spinner layout shift) and counting failed reads without silencing them.

Matches render as `--status-warning` `<mark>` elements inside syntax tokens in the shadow root, re-applied on `onPostRender` and mutation-observer drains. Jumps scroll virtualized/gated viewers into view with bounded retries (or pin walkthrough step headers). Invariants:

- Sources memoize by file list, layout and data revision; layout changes rematch without invalidating diffs, and whitespace filtering matches viewer lines.
- Empty/closed bars share `NO_MATCHES` to avoid render loops; serial loaders read state through refs; closing stops new reads and preserves resolved diffs.
- Anchors wait for their target file or clear on close/edit/normal open; "No matches" waits for reads to settle; failed-read notes wrap within bar width.
- Window-capture `Escape` prevents parent zone-frame listeners from closing the panel first while ignoring IME composition and external fields.

`WalkthroughView` gates discovery and source loading on visibility while retaining generated results and active jobs.

## Native turn history and mobile fallback

Last turn has no per-turn snapshot diff (`DiffView` shows the localized Last turn label and "Not available in this app." with `null` count/data and no retry/spinner, consuming pending chip requests without switching to Changed). Completed-turn changed-file chips open current file contents. Native undo changes the transcript branch only; it never restores files on disk (`sync/revert-outcome.ts` warns accordingly).

On phones (`apps/MobileChangesSurface.tsx`, `hooks/useMobileChangedFileOpen.ts`, `hooks/useTurnFileRequestRouting.ts`), tapping a changed-file chip resolves in order:

1. Settled turn diff holds the file -> open turn detail.
2. File lives in another nested repository (`findFileRepository`) -> switch once (`repicked` loop guard) and wait for working list.
3. Selected repository's working list holds the file -> open working diff.
4. Neither holds it (`missed`) -> stat and open in `FilesView` scoped to the session folder, keeping the Changes list on refusal, out-of-folder paths or superseded taps.

Long non-virtualized changes lists (<1,000 rows) share one `DelegatedTooltip` (`ui/row-tooltip.tsx` via `data-row-tooltip`) in its own component to avoid per-row tooltip overhead and parent rerenders.

## Files toolbar, large files and metrics

- **Files toolbar:** `renderFileToolbar` (`ActionToolbar`) keeps save status (fixed width; canvases supply their own button), mode toggle (plus HTML annotation), find and whole-file comment visible; go-to-line, symbols, wrap, read-aloud, file actions and auto-save sit in More. Mode-incompatible tools switch to source first (preview find searches Markdown); read-only files omit source tools; switching to preview closes go-to-line and symbols.
- **Large text files:** Files over 200,000 characters default to code preview (still editable via normal toggles). `fileEditorContent.ts` never truncates writable drafts or dirty baselines and restores detected line endings on save; Host rejects saves if the file disappeared on disk; large previews hash full draft content while previewing. Markdown plans resolve relative images from their own directory (personal or custom repo folder).
- **Code metrics:** Editor, code preview and `PierreDiffViewer` share `editorCodeMetrics.ts` (`editorCodeLineHeight(size)`, default 12px/20px; Markdown uses 14px body / 12px code). Virtualized diff `lineHeight` must match `--oc-code-line-height` on `diffs-container`, updating via `VirtualizedFileDiff.setMetrics` on font changes so diff hosts are not recreated. `.cm-scroller` carries the CodeMirror line height to override base theme defaults; phones/tablets return `null` from `useEditorCodeMetrics()` for Pierre so `mobile.css` sizes hold.
- **JSON tree previews:** `FilesView` enables JSONC mode for `.jsonc` (strict JSON elsewhere) and bounds `JsonTreeView` via `min-height: 0` flex height (chat caps at `400px` / `70vh`) so the virtualizer (>200 rows) stays inside the pane instead of overflowing. `JsonTreeViewer` renders `dir="ltr"` with `fileTreeRowPaddingLeft`, `FileTreeIndentGuides`, a copied `FileTreeChevron` (avoiding RTL flip), `flattenTree` closing brace rows, and 26x24px `::before` tap targets overriding mobile 36px button floors.

## Where review comments reopen and PR comparisons

`components/comments/useOpenCommentSource.ts` dispatches comparison comments as `CommentLocationRequest` (`lib/commentLocation.ts`) to `UnifiedReviewScopeView` (`hooks/useTakenCommentLocation.ts`, `hooks/useReviewScopeCommentJump.ts`) or mobile Changes (`hooks/useMobileChangesCommentNavigation.ts`; `DiffView` ignores them). It opens the matching PR, commit (even past page 1) or branch against the recorded base (without saving it as the branch base), loads the full file and scrolls to the line—dropping the jump if the repo, checked-out branch, recorded base, mutable PR head, scope or visibility no longer matches.

`PullRequestComparisonSelector` and `usePullRequestComparison` read published PR patches via `/api/walkthrough/pr-diff` (`lib/diff/pullRequestDiff.ts`), discarding stale board handoffs on account rebinds. `pullRequestSnapshotCache.ts` deduplicates in-flight reads and caches up to 8 snapshots / 32 MiB (allowing one oversized PR). `gitPushEvents` invalidates matching runtime/directory snapshots synchronously on successful pushes (immediate if visible, deferred if hidden; status polls never invalidate PRs; external pushes need manual Refresh). Expanding collapsed PR context calls `useGitComparison.fetchFullFile` (`/api/walkthrough/pr-file`) rather than disk.

Comparison comments attach `lib/diffCommentOrigin.ts` so drafts stay scoped to their diff; whole-file comments (`components/comments/useWholeFileComment.tsx`, lines `0–0`) render cards and toggle editors inside sticky file headers (or between the toolbar and scroller in `FilesView`). Walkthrough shares PR snapshots without triggering generation.

## Archive page

`ArchiveView` separates empty-query browsing (workspace buckets + sessionless archived worktrees on desktop; all archived items on mobile) from `useConversationSearch` (`lifecycle: 'archived'`, matching `ses_` IDs, fuzzy titles and message excerpts via `openSessionLink` without restoring). `SearchStatusMark` and `SearchInMenu` reset on clear/close; mobile renders failed-search errors inline. Entries filter through `isRestorableOnItsOwn` (`sync/session-restore-rule.ts`), hiding subsessions whose parents are also archived. Archived worktrees (`lib/worktrees/worktreeArchive.ts`, `useWorktreeArchiveActions`) and read-only deleted isolated-space buckets (`useSpaceArchivesStore`) list above sessions; deletions stay desktop-only.

## Terminal exits, reconnects and office diffs

- **Shell exits:** `TerminalView` closes tabs on live `exit` or `exited` snapshots (releasing server sessions; last tab closes the panel) unless `terminalCloseOnExit` is off. Reply-launched `terminal` command tabs never auto-close and stay exited with output even if their server session disappears (`stores/DOCUMENTATION.md`). Desktop `Cmd/Ctrl+W` routes through `lib/closeTabTarget.ts` (settings/full-page overlays first, then last-focused tab target, then window).
- **Reconnects:** `lib/terminalApi.ts` retries with backoff. Interactive viewport writes never cross socket connections: the current socket must deliver the terminal's snapshot before input flows, and after a reconnect or cached-tab reattach input stays blocked until the user chooses Resume typing (never queuing input or clearing the shell line, since an automatic reopen could send the tail of a command whose beginning never arrived). Live terminal query replies and programmatic action interrupts still proceed.
- **Office diffs:** `getFileDiff` and `getCommitFileDiff` return `docx`/`xlsx`/`pptx`/`odt`/`ods`/`odp` as data URL pairs for `OfficeDocumentDiff` (workbook changed cells or extracted text). Branch/PR views call `useGitComparison.fetchVersions` (`GET /api/git/range-file-versions` or PR route with `binary=true`), keeping the binary placeholder if a provider returns text.

## Zone animation performance

Context zones animate via `lib/layoutAnimation.ts`; surfaces defer or batch heavy work during motion:

- **Stacked diff windowing:** Large lists mount in batches or via `StackedDiffWindow` (lightweight rows from 1,000 files up, mounting full entries near the viewport or while in use; see [`diffView/DOCUMENTATION.md`](diffView/DOCUMENTATION.md)).
- **Hover survival across refreshes:** `PierreDiffViewer` tracks line hover even without hunk anchors and clears on wrapper pointer-leave so resting pointers keep action buttons across rebuilds.
- **Deferred file commit:** `FilesView` awaits `whenLayoutSettled` before applying newly read files (confirming load identity) so Markdown parsing does not stall panel opening.
- **`inert` exit:** Only `FilesView` with a mounted `DetachableEditorMarker` (docked CodeMirror editor) leaves `inert` immediately on open; rendered previews wait for animation end (`zoneInteractiveContext.ts`) to avoid restyle stalls.
- **Browser stage pinning:** `useSteadyStage` pins `<webview>` width during zone animations/drags (`GROW_STEP` when outgrown, `data-zone-size` pre-sizing for known expands, `DRAG_REST_MS` settle during drags) to prevent multi-process resize frame drops.
