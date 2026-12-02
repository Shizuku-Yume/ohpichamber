# Shared UI primitives

## Ownership

Owns runtime-independent controls and Base UI integration, including dropdown focus and dismissal. Feature-specific model filtering belongs to `components/model-picker`.

## Invariants

### CodeMirror history and lifecycle

- `CodeMirrorEditor` and the chat composer share `lib/codemirror/focusedHistory.ts`. Native history events targeting an unfocused editor cancel and route only to focused editable CodeMirror content (empty history or outside focus never falls back to another editor).
- Desktop menus send `openchamber:history-action` via `useMenuActions`, which cancels the event and runs Undo/Redo directly on CodeMirror whenever CodeMirror content is `document.activeElement` (including inactive windows, empty, or read-only history); other focused elements leave it uncancelled for Electron native history.
- Read-only mode disables direct editing and state-changing commands. Widget containers belong to the editor instance across viewport disposal, and detached edits map the remembered scroll snapshot through document changes.
- Hidden editors detach their DOM in a layout effect on the same commit (avoiding 200–300 ms Chrome accessibility frames) after snapshotting scroll offsets, preserve last real gutter/visible widths while hidden, reconfigure compartments only on changed inputs, exclude bottom panels from the scrollbar frame, and track widget field focus across focus and pointer events without reviving focus on unfocusable presses.

### Dropdowns, menus, and popups

- Hover dismissal applies only to trigger-hover openings (cleared on close); keyboard or controlled `open` openings stay open when the pointer leaves (cancelling Base UI 1.4's default hover close). Escape, outside presses, item selection, and window blur dismiss normally; submenu hover stays with Base UI.
- `useHeightMorphRef` in `DropdownMenuContent` eases height changes via a content `MutationObserver` (never a box `ResizeObserver` that would restart transitions every frame), while Base UI re-places the popup before paint so the trigger-facing edge stays stationary.
- `dropdownMenuPopupClass` caps height at `--available-height` (overridable by `max-h-*`) with `overflow: visible`; menus (`DropdownMenuContent`, `DropdownMenuSubContent`, `ContextMenuContent`, `ContextMenuSubContent`, session-menu slots) add `dropdownMenuScrollClass` to scroll and cap width at `max-w-[calc(100vw-10px)]`.
- Searchable popups pick their side once before paint and hold it until close (upward popups put search next to the trigger). Open menus disable the desktop title-bar drag region; `Shift+F10` opens context menus explicitly and cancels the original key event.
- Command content lets its parent paint backgrounds for inset shadows; select portals use `display: contents`; native safe-area insets enter select collision sizing and update on viewport resize; merged dropdown refs preserve React 19 cleanup callbacks; dialog initial focus keeps an already-focused control before picking a text field or window.
- Open glass popups temporarily enable the full-viewport blur guard against Chromium stale-blur redraws at zero closed cost. Nested dialogs dim the whole parent popup via brightness, and dialogs from docked panels clear panel surface context.
- Exact `Ctrl+N`/`P` stay dropdown navigation during composition using physical key codes for non-Latin layouts; other composing keys pass through.

### Command palette

- Recent sessions and session-name search share the session admission filter while keeping the raw global cache complete; registering a destination updates open palettes via project/worktree subscriptions.
- Extension entries (session actions, slash commands) are search-only and match header/composer behavior (session actions read the current session on pick; commands wait in the main composer for arguments). Palette and slash menu drop `reservedComposerCommandNames`; `keywords` (extension name, command description) rank below direct text matches, highlighting only the title.
- Input + single list only: no filter chips, tabs, typed flags, or persisted state across openings. Resets on opening (keeping content visible during close animations), holds a fixed top-anchored height, defers idle git loading, and keeps `Tab` default.
- Query results order: Sessions (active by title, project, worktree, or folder) -> Archived (title-only, max 3) -> other name groups by best match -> Messages last (preview of 3; "Show all" switches to a local paged message-only view; `Escape`, empty `Backspace`, or Back returns, and a second `Escape` closes).
- Message search queries `lifecycle: 'all'` (filtered by admitted folders; archived cache marks archived hits, active cache clears stale marks, unknown-lifecycle hits display as active) plus `lifecycle: 'archived'` (adding up to 3 unseen hits to preview or an Archived group in "Show all"; dropped if the server ignores `lifecycle` and returns unmarked hits). Reasoning hits appear only when indexed and visible; disabled search stays silent, loading/unavailable search never claims "No results", and reply/reasoning hits keep distinct row IDs. `openSessionLink` opens archived hits without unarchiving.
- Commands, Settings pages, and projects match word starts (English Settings titles stay searchable alongside translations); file names rank above full relative paths; without a query, already-open files come first, and file search excludes nested worktree copies (raising request limits to compensate). Highlights use the exact matcher input offsets.

### ActionToolbar and tooltips

- `ToolbarButton` (`action-toolbar.tsx`): 24px, 14px icon, color-only hover, selection fill while toggle is on, faded when disabled, keeping one icon and label per toggle.
- `ActionToolbar` takes document-type actions independent of mode, separates groups by space, and folds overflow from the end into "More actions" after `start` yields width via DOM `data-folded` trial rather than fixed 24px math (supporting variable-width status, go-to-line, and localized labels; waits for side-column resize animation settlement). Callers keep status-slot width stable, report menu openings to focus owners, propagate recognition attributes to folded items, and handle transient checks via `onMenuSelect`.
- Tooltip variants: `Tooltip` (non-button targets), `ButtonTooltip` (`action-toolbar.tsx`, standalone buttons including disabled ones via span hover), `HoverTooltip` (`row-tooltip.tsx`, virtualized/unmounting list rows — mounts root only on hover), and `DelegatedTooltip` (`row-tooltip.tsx`, mounted lists via `data-row-tooltip` and one container listener). `HoverTooltip` and `DelegatedTooltip` run their own 300 ms delay (matching `TooltipProvider`), keep state local, stay dismissed after press/scroll until pointer leave, ignore drag/touch, skip delay/animation within tooltip groups, and respect caller-cancelled state changes.

### Mobile sheets, dialogs, and confirmations

- `MobileSheetList` composes `MobileSheetRow`, `MobileSheetSection`, and `MobileSheetSearch` in `MobileOverlayPanel`'s `subheader` without autofocus (keeping choices above the keyboard); chosen rows take selection fill and a check, and virtual model sheets draw matching measures.
- On phones `DialogContent` renders as a bottom sheet via `data-slot` in `mobile.css` (tablet and `items-start` stay centered). Full-window dialogs pass `fullWindow` to omit `pwa-dialog-content` and `oc-window-corners` so unlayered <= 768px `mobile.css` max-height/padding/radius rules do not shrink them.
- Mobile overlays snap keyboard anchor during entrance, then translate on the compositor after entrance: centered dialogs ride half keyboard travel, phone sheets ride all of it, and top-held windows stay still. Close notification runs in layout-effect cleanup during the closing click (preserving iOS keyboard-restoring focus), each panel keeps a stable back-stack identity targeting the newest layer for `Escape`/Android Back, sheets center over the chat column over a full-app scrim, and non-virtual sheets contain overscroll.
- `useConfirmDialog` uses the app dialog (avoiding native confirmation focus bugs on Windows Electron and missing webview support), resolves pending answers as `false` on dismiss, unmount, or replacement, and forwards optional `layerClassName` and `backdropProps` to `DialogContent`.

### Scrollbars, scroll shadows, and virtual rows

- Every user-visible scroller uses overlay scrollbars (only crash fallbacks keep native bars): `ScrollableOverlay` (caller scrollers; accepts `memoryKey` + `memoryReady` for pre-paint offset restore), `AttachedOverlayScrollbar` (library scrollers like `.cm-scroller`; needs a positioned ancestor sharing top/right edges, identical track inset, and drag owner notification), and `PopupOverlayScrollbar` (sibling frame on popup `offsetTop/Left/Width/Height` ignoring scale animation for `DialogContent`, `DropdownMenuContent`, `ContextMenuContent`, framed `Textarea`).
- `OverlayScrollbar` draws thumbs only where computed overflow is `auto` or `scroll` (never taking focus on thumb press), tracks the current container node on every commit (virtualized timelines swap nodes), separates visibility from positioning (skipping DOM work on suppressed programmatic motion and unchanged writes so `:has()` gutter styles do not invalidate), caches geometry, and spans both scroller and sibling thumb for hover timers.
- `useScrollShadow` (shared with `ScrollableOverlay` for virtualized chat lists) tolerates fractional end offsets, skips observing its own attributes, clears attributes when ownership stops, uses same-surface sibling fade bands on opaque scrollers, and defers reads during side-column animation while updating immediately on scroll.
- Virtual lists measure via `lib/measure-shown-row.ts` (`shownRowsOf`, `measureShownRow`) so zero measurements in hidden lists/tabs keep the last measured size (or estimate) instead of causing runaway blank renders.

### Tabs, KeepAlive, controls, and direction

- `SortableTabsStrip` hides scrollbars and shares `tab-strip-wheel.ts` with header session tabs to map vertical wheel to horizontal scroll only when `scrollWithWheel` is enabled, scrollable, and DOM-contained (ignoring portalled menu events); scrolling never selects a tab, and horizontal, `Shift+wheel`, and `Ctrl/Cmd+wheel` gestures keep native behavior.
- Tab dragging translates without rescaling; touch requires long press; RTL uses rectangle sorting. Strip indicators use unscaled offsets, snap on first measurement and membership changes, animate non-composited at `.pill-tabs__indicator--is-animated` duration (preventing WKWebView flicker), size intrinsically for content-sized parents, keep scrolling and folder-qualified labels uncapped, scroll active tabs past edge fades, reach track ends on first/last tabs, and strip native titles on close buttons.
- `KeepAlive` hides null keys without caching, keeps cache updates in component state (immune to abandoned concurrent renders), preserves DOM order on recency promotion (preventing iframe reloads), and invokes `onBeforeHide` for outgoing non-null keys in React's before-mutation snapshot phase.
- `Textarea` offers `:` emoji (`components/emoji/`, `components/inline-picker/`), forwards ref to the textarea, derives resize floor from textarea minimum + overrides + footer + gap + padding (clamping stored heights), and scopes wrapper disabling to the textarea alone.
- Checkbox and radio fills match React props from first paint with neutral selected marks and visible hover/press outlines; dropdown triggers apply `dropdownTriggerVariants` (raised controls use canvas tone in light themes).
- Number inputs read the next step from a committed-value ref (controlled parents must accept commits without rejection or debounce), swallow touch follow-up clicks, and meet the mobile button height floor. Dates use local ISO dates and close calendars when disabled.
- Code, JSON, and file paths stay LTR in every locale; JSON chevrons follow local tree direction and use expanded invisible hit areas below the mobile button floor; palette paths keep direction marks for start truncation; diff counts retain a literal space; Help lists only bound actions; memory legends use tabular fixed-width seconds; context usage after compaction stays unknown until token report (unrounded percentages for display, store-rounded for color thresholds).

### Loaders, branding, celebrations, and toasts

- Spinners step on a 4 fps shared clock using SVG paths (WebKit un-fills button rects/circles); busy dots hold width and keep >= 1 dot.
- Startup overlays hand off without fade on auth/connection loaders, fade via `ready` on the mobile shell, unmount immediately on desktop, reset slow-start delay per restart, hold hints below the centered logo through fade, and omit status text on config updates. About reserves both version rows from frame 1 (`undefined` loading, `null` empty, native shell fallback on server error).
- `scripts/brand/generate.mjs` derives `openChamberLogoArt.ts` and pre-React splashes from `scripts/brand/geometry.mjs` (matching initial pose, isometric projection, larger canvas for levitation, and pre-paint startup palette). Celebrations keep theme-independent colors with outlines on white details and deterministic particle spread.
- Toast `MutationObserver` scopes to the toaster section, compares serialized styles before writing, applies `rem` + interface font (matching duration/hover pause on countdown ring), and uses explicit type aliases to avoid expanding unexported Sonner types.
