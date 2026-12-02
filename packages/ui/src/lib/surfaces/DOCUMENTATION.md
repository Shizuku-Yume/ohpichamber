# Context Surfaces

## Purpose

`packages/ui/src/lib/surfaces` owns the declarative registry of desktop/web context panel surfaces switched by `components/layout/ContextPanelRail.tsx` and rendered by `components/layout/ContextPanel.tsx` and `components/layout/ContextSurfacePanes.tsx`.

## Model

Full-screen extension pages (`contributes.page`) are separate from this registry: they appear in one sidebar-header menu, share `useUIStore.openGuestPageId` mutually exclusively with Archive and Scheduled tasks, mount `PluginPane` with `surface="page"`, close on runtime switch/uninstall/disable, and are not persisted (`openContextSurface` and guest `openSurface` cannot open them).

- **1:1 mode mapping:** each surface maps to one `ContextPanelMode` in `useUIStore`. Built-in modes (`modes.ts`) stay a closed list; installed guests add `plugin:${id}` via `extras` on `sortContextSurfaces` / `getVisibleContextRailSurfaces` (import guest types from `ohpichamber-sdk`, never copy them).
- **Rail scrolling:** overflows without a scrollbar using `ScrollShadow` (`surface` background fades rather than a CSS mask, avoiding a full-height GPU texture), keeping the configure button pinned below the scroller.
- **Availability:** `'always'` surfaces stay on the rail; `'has-content'` surfaces (`subagents`, `chat`, `pages`) appear only while a matching tab exists or `subagentsShown` / `receivedPagesShown` is true, and never vanish while a tab is open.
- **Zone sizing:** defaults to 640 px (`CONTEXT_ZONE_DEFAULT_WIDTH`) on side zones and 320 px on the bottom zone, persisted per zone in `useUIStore.contextZoneSizes` (hydrating from the last-touched folder or `widthByMode`/`heightByMode`, ignoring `widthFractionByMode`). Sidebar toggles and window resizes leave zone width fixed unless the chat would drop below its minimum column (`ContextPanel` stores chat width only while expanded or ceiling-bound, deferring updates during side-column animations). Without an editor, the file surface uses `contextEditorTreeWidth` (shared with the docked file tree; resizing updates it without touching zone width, discards legacy `file-tree` entries, suspends panel expansion until an editor reopens, and docks to `fileTreeSide`, right by default in Settings -> General -> Navigation). Header layout icons toggle whichever column sits on their side.
- **Pointer-locked drag resize:** writes slot and card dimensions once per frame with CSS transitions off (avoiding 60–90 px CSS-transition lag at roughly a fifth of the main-thread cost). Avoids inherited custom properties on the slot and `cursor` on the document (a window overlay holds the cursor and blocks embedded pages from stealing pointer moves), and holds layout animations (`holdLayoutAnimation` in `lib/layoutAnimation.ts`) so markdown tables, scroll shadows, active-turn spy, and off-screen chat layout (`components/chat/lib/scroll/DOCUMENTATION.md`) wait until pointer release (the session sidebar drag holds it too).
- **Ordering and visibility:** `useUIStore.contextRailOrder` is applied by `sortContextSurfaces`, keeping built-in/extension groups together at each group's first position, preserving pre-group orders, appending missing surfaces, and dropping unknown IDs. `ContextRailSurfacesDialog` edits order and visibility via `SettingsSortableVisibilityList`, keeping unavailable extension IDs at the end (Escape cancels an active drag before closing the dialog). Phone workspace tabs (`lib/mobileWorkspaceTabs.ts`) keep their own per-device order/hidden set; guest extensions are unsupported on mobile runtimes (`packages/ui/src/lib/guests/load-catalog.ts` marks the guest catalog `unsupported` when `isMobileSurfaceRuntime()` is true, leaving phone opt-in fields/UI inactive).
- **`getVisibleContextRailSurfaces`:** single visibility filter shared with `switch_context_surface` (`lib/shortcuts`) so rail badge numbers match keyboard shortcuts. Drops user-hidden surfaces (`useUIStore.contextRailHiddenSurfaces`), walkthrough below `WALKTHROUGH_MIN_WIDTH` (768 px), Tracker unless a source-control account is connected or an item is open in it (a `pr` tab with `targetPath`), and `has-content` surfaces without tabs or shown signals.

## Zones

Surfaces open in `right` (default), `left` (between session sidebar and chat), or `bottom` (under the chat column only; side zones keep full height) via `lib/workspace/zones.ts`. The chat stays centered.

- **Per-surface, per-device placement:** `useUIStore.contextSurfaceZones` maps `left` or `bottom` (absent = `right`). Per directory, `right` uses top-level panel fields and `left`/`bottom` live in `zones`, read via `getZoneView` / `resolveZoneActiveTab` so tabs never leak across zones.
- **Moving surfaces:** drag a rail icon, a tab strip item (`zoneSurfaceDragContext`), or a zone header (`components/layout/zoneDrag.ts`), or pick "Move panel to …" from a tab/rail context menu (`moveContextSurfaceToZone`). Targets measure once on drag start and apply on drop; surfaces move whole without splitting tabs across zones.
- **Keep-alive vs remount:** keep-alive surfaces (`file`, `diff`, `browser`, `terminal`, `walkthrough`, received `pages` item tabs) mount once in `ContextSurfacePanes` and portal into zones via `MovablePane` (Electron `<webview>` reloads on reparenting, so browser tabs reload when moved). Zone-rendered surfaces (`git`, `pr`, `notes`, `context`, `pages` list tab) remount on switch and restore from stores/snapshots.
- **Narrow fit (`ZoneFitArbiter`, `lib/workspace/zoneFit.ts`):** keeps chat at >= 320 px by folding the session sidebar, then closing the opposite side zone, restoring both when the zone closes.
- **Expanded zones (`Mod+Shift+F`, `toggle_context_panel_expanded`, View menu, `lib/workspace/toggleExpandedZone.ts`):** stay in layout beside the chat rather than covering it so users can still write to the agent while reading diffs/pages. Stores chat size in `useUIStore.contextZoneExpandedChatSizes` (defaulting to sidebar width; min 320 px width, or 200 px height beside `bottom` while keeping >= 320 px zone width), leaving docked zone sizes untouched and folding the session sidebar unless toggled by the user (`ZoneFitArbiter`).
- **Cross-window sync:** moves sync across windows via `storage` (`zoneSync.ts`), while each window keeps its own open zones.

## Adding a surface

1. **Built-in:** add a `ContextPanelMode` in `packages/ui/src/lib/surfaces/modes.ts` (validated by `isContextPanelMode`), register its descriptor here, render it in `ContextPanel.tsx`, and add label/hint i18n keys.
2. **Guest panel:** ship `ohpichamber.contributes.panel` (listed via `GET /api/guests`, installed in Settings -> Extensions, rendered in `PluginPane` with Remixicon `panel.icon`; runtime switch clears the catalog). `contributes.attach: true | "panel"` adds a desktop/web chat + menu row opening `plugin:${id}`; `"dialog"` opens a host picker window for `attach` (also from New Worktree guest icons). Omitted on mobile. Never add a built-in mode for a guest.

## Tracker

The `pr` surface lists the checked-out branch's PR/MR or creation form (`views/PullRequestView.tsx`) pinned first without a close button (`closeContextPanelTabs` and tab budgets preserve it). Other tabs are issues/PRs/tracker items (`views/TrackerItemView.tsx`) opened via `useUIStore.openTrackerItem` with `targetPath` = link, dedupe key `${provider}:${IDENTIFIER}` (e.g. `linear:ENG-12`), and `targetDirectory` when cross-project (`components/sourceBoard/openTrackerItem.ts`, `lib/trackers/matchTrackerUrl.ts`). Multi-repo folders without a root repo resolve via matching remote (`useLinkRepository` in `sourceBoard/boardRepository.ts`, origin first then upstream) without altering Git selection. Unserved tracker links open in the browser.

If a link cannot be read on its very first open (`wasTrackerItemRequested`), the tab closes and opens in the browser; restored or previously loaded tabs show an inline error with Open in browser / Retry. Each tab's icon reflects live item state (`repositoryStateLook`, `trackerStateGlyph`) updated by `useTrackedItems` (`lib/trackedItems`) so background tabs stay current without keeping unmounted views alive (merged PRs stop polling).

Changes and walkthrough opened from another project's PR retain `targetDirectory` in memory (`usePullRequestSelectionStore`) and lock down scope/review/editor actions; opening from the rail returns to the panel's project. The rail icon is the descriptor's sprite (`github` by default, `gitlab` when the repository provider is gitlab). A Tracker whose account disconnected closes once the github.com default instance has answered an auth check.

## Workflows

The `workflows` surface (`components/chat/workflows/WorkflowsPanel.tsx`, `lib/workflows/project.ts`) shows runs across the project and its worktrees (plus project-level saved workflows) behind a single responsive header (`useToolbarFit`). The picker groups current-session runs, other-session runs (with Open session), and saved workflows; running a saved workflow confirms and runs in the active session or a new draft session, `WorkflowAnswerBlock` formats JSON answers, active run selection is session/directory-scoped in memory (`lib/workflows/panel.ts`), and finished-run deletions broadcast across clients. Rail/dialog visibility tracks `useWorkflowsSurfaceShown`, `isWorkflowsSurfaceShown`, and `selectWorkflowsShown`; disabling the tool hides the surface and closes open Workflows tabs.

## Shared pages

The `pages` surface (`components/chat/sharePages/received/`) is shown on the rail while `receivedPagesShown` (`receivedPagesStore.ts`) or an open tab exists. Without a tab, the zone renders the newest-first server-wide list with statuses (`received/status.ts`); selecting a row opens a keep-alive tab (`targetPath` = `receivedId`) in `ContextSurfacePanes` so unsent form choices persist across switches. On mobile, `pages` appears in the workspace drawer (`lib/mobileWorkspaceTabs.ts`, never stored in user order) immediately after `status` and opens pages full screen.

## Panel header

Single-instance toolbars (terminal, diff, walkthrough, Git branch/sync row 1, notes search, context session title) mount into the single header row via `ContextPanelHeaderToolbar` (`components/layout/contextPanelHeaderSlot.tsx`). Inactive tabs, the mobile workspace drawer, and nested panes receive a null slot and render inline; the mode label returns when no toolbar mounts.

## Invariants

- Surfaces open only from the rail, command palette, in-content links, `contributes.attach` composer + menu rows, or New Worktree dialog guest icons (`openContext*` in `useUIStore`).
- Keep-alive surfaces (`file`, `diff`, `browser`, `terminal`) preserve state across switches; `chat` keeps tab records, mounts only the active chat column while the panel is open (restoring state from session stores), and mounts no chat when closed; zone-rendered surfaces (`git`, `pr`, `notes`, `context`) remount on switch and restore from stores/snapshots.
- Escape never closes a zone; it belongs to focused content inside.
- Runtime scope is desktop/web `MainLayout` only (the mobile shell does not consume this registry; trackers list on `components/sourceBoard`; persisted `linear` tabs drop on load).
- Walkthrough visibility requires `screenWidth >= WALKTHROUGH_MIN_WIDTH` (768 px) and OhPiChamber's Git routes.
