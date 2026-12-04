# Layout

## Ownership

This module owns the shared layout header, session sidebar, workspace zone
frames, file tree, project-action controls, and guest extension hosts. Tab
store scopes and seeding belong to `stores/DOCUMENTATION.md`
(`useSessionTabsStore`); surface implementations own their content and editors.

## Context panel file tabs

`ContextPanel` owns the open-file strip in each workspace zone, mounting
`FilesView` without a duplicate tab row. Its context menu acts on the
right-clicked tab even when inactive (`contextPanelPaths.ts` formats relative
paths and disambiguates duplicate filenames; `files.revealPath` reveals files
outside browser clients). The file strip enables `SortableTabsStrip`'s
`scrollWithWheel` option so vertical wheel input scrolls overflowed tabs without
changing the active file or showing a scrollbar.

## Header session tabs

`SessionTabsStrip.tsx` renders the horizontal working set of sessions in the web
and desktop header while `sessionTabsEnabled` is on; when off, `Header.tsx`
shows the plain session title.

- The store persists IDs and order only; tabs whose sessions are absent from the
  loaded list stay stored without rendering so partial loads do not drop the
  working set.
- Tabs use a fixed width (`w-44`), scroll horizontally on overflow with an edge
  fade, and fade long titles (`.session-tab-title`) instead of truncating with
  an ellipsis.
- Running/unread dots sit at the trailing edge only while active; the project
  icon sits at the leading edge and swaps to the close button on hover or focus.
- Right-click opens the session menu (`HeaderSessionActionsMenuItems.tsx` over
  `SessionActionsMenuItems`) on the clicked tab without activating it, with
  "Close other tabs" first. With tabs off, the title menu shows the same items
  for the current session.
- A `+` button after the last tab (outside the scroller) opens a new draft in the
  tabs' folder. While tabs are shown, `TitlebarLeftControls.tsx` hides its
  duplicate New session button; full-page surfaces hide tabs and restore it.
- An open new-session draft appears as a trailing tab titled with its first line
  or "New session", and leaves the strip on navigation while staying in the
  sidebar.
- On desktop, Cmd/Ctrl+W closes the active session tab (or the window when none
  remain); web uses `close_session_tab` (Alt+W by default).

## SidebarFilesTree modules

`SidebarFilesTree.tsx` composes `sidebarFilesTree/`: `useFileTreeListing`
(per-root cache in `treeCache.ts`, loading, refresh on file changes),
`useVirtualFileTree`, `useFileTreeToggle`, `useFileTreeDragDrop`,
`useFileTreeDialogs`, `useFileTreeOpening`, `useFileNameSearch`, and
`useFileTreeGitMarks`. Keying the content component by runtime and directory
resets tree state cleanly on root changes while `treeCache.ts` preserves
listings across sidebar toggles.

## Invariants

- Zone placement moves an entire surface on drop (from rail icon, panel tab,
  header, or nested terminal strip). Targets measure at drag start; dragging
  outside its source consumes the source action even on miss.
- A zone renders only its own tabs and retains its last visible tab while
  closing because store reconciliation may already select another surface.
- Zone frames register body and toolbar hosts and start layout animations before
  keep-alive panes attach; settle hooks run after the animation-start effect so
  detachment and interactivity settle in one commit.
- A toolbar receives a header slot only while its pane is visible; otherwise it
  renders inline, and empty/loading toolbars keep the zone label visible.
- Docked sizes stay fixed across folders and surfaces. Expanded zones preserve
  chat size on window resize while leaving a usable chat column or row; side
  tree-only zones shrink to the tree while the bottom zone keeps its width.
- Fit calculations use the workspace row width, the other zone's stored size,
  and `sidebarPendingWidth` rather than measuring a departing zone mid-animation.
- `zoneFitWatch`'s store slice must name every `useUIStore` input of `sidesShown`/`anyZoneExpanded`/`canZoneExpand`; extending those helpers without extending the slice leaves the watch blind to the new input.
- `ZoneFitArbiter` restores displaced zones only in their original project and
  restores a folded sidebar only if the user has not toggled it. Expanded folds
  persist across restarts; zone transfers retain the fold until released.
  Bookkeeping updates precede reentrant store writes.
- Cross-window sync adopts placement without changing what each window has open;
  saves lacking placement leave other windows' moves untouched.
- The right slot interpolates one width for the context panel and work-status
  card, computing card eligibility even while the panel is closed. Gutters belong
  to card margins; the slot establishes its own stacking context.
- `ContextPanel` can detach into its own window (`ContextWindowLayout.tsx` via
  `WindowLayout.tsx` and `lib/contextWindow/role.ts`). `useContextPanelDetach`
  gates the control (disabled on mobile); `DetachedPanelRail` replaces the rail
  in the main window while detached.
- Full-page surfaces hide the chat, floating controls, work-status card, and
  bottom zone. Selecting a session or draft closes the page; desktop Close acts
  on the full-page surface before session tabs or the window.
- File and terminal Close handlers belong to their editors or strips so file
  closure keeps the unsaved-edits prompt and reconciles panel tabs.
- A file surface always shows its tree or editor; hiding one forces the other
  visible.
- Chat-tab titles read all live directories and global session records, pick
  the newest duplicate session, and keep stored fallbacks for unloaded
  directories. Closed zones and non-chat zones do not subscribe to session
  titles.
- Viewed marking for pinned chat panes is owned by `viewedChatTicker.ts`: one
  window-level ticker fans out to every registered pane and exists only while
  the window is focused and visible, refreshing the 15-second externally-viewed
  stream lease; focus, blur, and visibilitychange evaluate every registration
  at once. A blurred or hidden window keeps no polling interval at all, and
  duplicate registrations of one session release the lease only when the last
  pane closes.
- Browser tabs prefer current page identity over stored opening label and key
  views by directory and tab ID. Restored tabs sleep until shown or woken;
  agent tabs expire on idle while user tabs share a cross-project LRU limit.
  Only Chromium hosts expose agent wake actions.
- Agent browser opens and screenshots stay in background under the calling
  session's project; browser control reads the project's remembered user tab
  even when the zone is closed. Loaded browser views keep stable directory/ID
  order across project switches so webviews do not reload; changing a space
  session or browser profile remounts the view.
- Drafts awaiting a space keep tab ownership under the project while files,
  browser sessions, branches, and commands use the running space once ready.
  Cross-project chats carry their own directory; tabs lacking one use the
  panel's directory.
- Knowledge tabs resolve ownership through the shared ownership hook without
  borrowing the active project for unknown directories.
- Rail visibility stores hidden surfaces so new surfaces appear by default;
  hidden entries drop digit shortcuts. Settings retain temporarily unavailable
  extensions and runtime-filtered entries while keeping groups contiguous.
- Rail modifier badges clear on release, blur, or digit use; consumed digits
  wait for the next hold, and the configuration button takes no digit or sort
  slot. Disconnected integrations close their surfaces.
- The Git rail badge shares `GitView`'s root/nested repository selection and
  refreshes nested repositories independently.
- Guest badges clear when the visible panel opens while microphone activity
  remains visible; counts stay in accessible labels and tooltips.
- Context fill uses the final round-trip's reported window so multi-step cached
  prompts are not summed. Cache hit rate includes non-cached input, cache reads,
  and cache writes in its denominator. Breakdown shares the window denominator
  (expanding to character estimate if exceeded so unattributed remainder stays
  non-negative); unknown/compacted fill uses the estimate.
- Session cost prefers the live session total (falling back to summing loaded
  messages until it arrives); omitted tool results contribute server-reported
  length, and instruction text comes from system messages.
- Message measurements and raw rows key on message-record identity; context-fill
  subscribers update only on fill changes; the rail cost reader mounts only
  while its tooltip is open. Raw previews show message-ID suffixes, stay
  React-escaped, and show zero token counts before streaming.
- The header omits context usage and project/branch metadata while the visible
  work-status card displays them, restoring them when the card hides.
- Session-tab seeding waits for a complete session list. Multi-run lanes share
  one preview tab. Active-tab reveal clears edge fades and accounts for negative
  RTL scroll offsets; activation colors snap.
- Rename keeps the target session ID across switches; a stable ref selects text
  once and wins over menu focus restoration.
- Native window-control clearances and height floors stay in physical pixels.
  RTL mirrors layout while native controls stay on their physical edge.
- The titlebar control cluster mounts once above sidebar and header; both reserve
  its `scrollWidth` footprint, capped to the sidebar width.
- Closed sidebars stay mounted and skip rendering after their close animation;
  only the content landmark becomes inert so the transcript accessibility tree
  is not reserialized.
- Sidebar resize resolves its overlay once (clearing on disconnect), leaves
  React's `maxWidth` intact during drag, clears local overrides when width and
  root CSS variable commit together, and releases on sidebar close.
- Sidebar transitions live in classes for reduced motion. Hover peek leaves the
  column at zero width, accepts mouse hover only (ignoring file/selection
  drags), measures below the titlebar, stays open for portalled menus and
  focused rename fields, and checks document exit if the sidebar slides out
  from under a stationary pointer.
- Project actions share one runner above header, dialog, and palette with
  ref-counted observation across views (detecting external clients' runs,
  pausing while hidden, prioritizing running actions in the header pick).
  Settings/trust belong to the project while execution/discovery use the session
  checkout normalized via the store's directory key. Shared-setup actions
  require trust before running (declining runs nothing); transient fetch errors
  keep known actions, and a saved pick that is no longer available falls back
  to the first action. The action chooser sets its highlight only when opened
  so list updates cannot move the user's selection. Auto-discovery listens
  without guessing addresses, opens a sole candidate and stops collecting, or
  keeps listening while presenting multiple candidates.
- Extension frames derive identity from the mounted guest and current
  `contentWindow`; payloads cannot spoof guest, overlay entry, or directory, and
  paused/unapproved guests stay unmounted.
- Only the rail panel consumes parked items and clears badges (preserving Strict
  Mode double-mount consumption). Off-screen execution neither consumes items
  nor clears badges, retains generation answers, and never acquires a
  microphone. Closing the rail zone drops its handed item (`null` on reopen),
  while tab switches, covering, fit-arbiter swaps, and mobile drawers keep it.
- A new guest document retires prior generation waiters while retaining late
  answers for the next listening frame. File delivery and command registration
  wait for hello/load; theme and session pushes do not reload file editors.
  Package changes defer reloading file editors until reopen; scoped auth renews
  on navigation after expiry, and OAuth polling stops only on true unmount.
- Guest turns start only from focused user interaction inside that frame.
  Microphone tickets retire on close while active audio may run behind another
  tab until document, grant, or extension ends.
- Shared extension surfaces acknowledge every frame (including decode failures),
  preserve socket order for input/clipboard, suppress host shortcuts on focus,
  ignore hover-only agent takeover, and release buttons on touch cancel. Unseen
  shared pictures unmount to let the service idle while docked pages remain
  mounted within half-panel bounds; mobile popovers use modal sheets.

## Decisions

### Why lazy surfaces and keep-alive panes

Git, files, diffs, walkthroughs, settings, and guest hosts load lazily so their
editor/view graphs stay out of initial startup; failed loads close so the next
open can retry. Editors, terminals, walkthroughs, and extension pages mount in
movable keep-alive host elements (`moveBefore` where supported) so moving
between zones preserves React and DOM state (Electron webviews still reload on
moves).

### Why conditional measurements and direct drag styles

Zone area enters React state only while expansion or a binding ceiling needs it,
and sidebar-animation changes wait for settlement. During resize drags, slot and
card styles update directly once per frame with transitions disabled while
holding dependent layout work until commit, avoiding per-frame variable restyles.

### Why a drag shield and settled interactivity

A window-level drag shield supplies the cursor and catches releases over
iframes; window release/cancel/blur handlers also terminate file-tree width
grips. Surfaces enter/leave `inert` after animation (except CodeMirror, which
toggles interactivity alongside DOM reattachment to avoid accessibility rebuilds).
Opening focus targets an empty element outside the inert card.

### Why clip overflow and local titlebar width publication

The right slot clips both axes (`data-size` attribute instead of inherited CSS
variables) so tab reveals cannot drag the work-status card sideways.
Titlebar cluster width publishes only to its two spacer readers; root CSS
variables for sidebar width and header height update only on settled changes,
with `ResizeObserver` supplying header height directly.

### Why native header drag listeners and bounded tab regions

Native listeners cover empty header drag regions across portalled toolbars
without stealing gestures from controls. When session tabs overflow
(`data-tabs-overflow`), the scroller provides one bounded Electron no-drag
region while visible gaps (`data-gap-in-view`) restore drag regions via `::after`.

### Why virtualized, cached, and debounced file trees

Only nearby file-tree rows mount, keeping dragged, focused, and animating rows
mounted; `useVirtualFileTree` returns `virtualRows`, `totalSize`, and
`measureRow` so React Compiler does not cache stale `getVirtualItems()` results.
Zero-height measurements while hidden (`display: none`) keep cached/estimated
sizes instead of stacking rows at height `0`. Column widths persist by path and
prune on row changes; per-root listings survive close/reopen, load parents
before children with bounded concurrency, and reload visible listings on file
changes. Rows keep `draggable` on so Chromium recognizes the first mouse move,
converting micro-drags into clicks; each row owns its menu state, and Git marks
are pre-indexed per status update.
