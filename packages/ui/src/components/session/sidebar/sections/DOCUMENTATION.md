# Sidebar sections

The sidebar is an ordered list of sections: five built-in (`pages`, `chats`, `pinned`,
`work`, `projects`) plus user-defined sections that filter works or group whole
projects. This folder owns section membership, the sections manager/editor, and Pin to
lists; row rendering and projection stay in `../sessionSidebarRowModel.ts` and
`../SessionSidebarRows.tsx`.

- `lib/sidebarSections.ts` (mirrored by `packages/web/server/lib/settings/settings-sidebar.ts`):
  stored shapes, `sidebarSectionsSchema` (drops invalid entries, restores missing
  built-in sections in default order), `matchesSidebarSectionFilter`, and editor templates.
- `sectionMembership.ts`: `resolveVisibleSidebarSections` (what the surface renders,
  including an active draft) and `resolveSidebarSectionMembership` (works and projects
  per section).
- `workFacts.ts`, `useSidebarLiveFacts.ts`: filter inputs (`SidebarWorkFacts`) and
  gated live-state/clock/plan subscriptions.
- `sectionActions.ts`: popover UI store (`useSidebarSectionsUiStore`) and section,
  visibility, page-list, and pin-list writes.
- `SidebarSectionsManager.tsx`: manager popover, section editor, page-list editor,
  and `sidebarSessionBatchSize` control (`SIDEBAR_SESSION_BATCH_MIN`–`SIDEBAR_SESSION_BATCH_MAX`,
  one shared reveal batch size for all limited lists). Rows drag anywhere outside
  their controls (`../rowDrag.ts`); in the sidebar, sections drag by their caption
  (`../projects/SortableSidebarSection.tsx`).
- `PinToMenu.tsx`, `NewPinListDialog.tsx`, `apps/mobileSidebar/MobilePinToSheet.tsx`:
  Pin to submenu, new-list dialog, and mobile sheet.

## Invariants

- The manager ignores outside-close events on its own toggle button so clicking the
  button closes it cleanly. Escape inside a child menu closes that menu before
  discarding the section editor.
- Batch-size edits commit on blur or Enter so typing multi-digit values does not clamp
  intermediate digits.
- Switching between work filters and project grouping preserves unsaved editor choices.
  Saving a project group keeps only `projectIds`; an empty work filter cannot be saved.
- Text-phrase entry handles Enter and Escape before the surrounding form and panel,
  while IME composition retains both keys.
- Session-record facts (`work`, `looksDone`, `scheduled`, `pin`, `openGoal`, links) are
  cached in a `WeakMap` by `Session` object identity (`workFacts.ts`). Subagent work
  state never counts toward the work's state.
- A custom work section lists every matching work, so a work can appear in multiple
  custom sections. In work excludes works already listed by a visible non-state custom
  section (sections filtering on `states` and project groups exclude nothing from In
  work; hidden sections exclude nothing).
- A section's `claims` toggle ("Also show under projects" off) controls only whether its
  listed works are removed from `projects` and the `timeline` view (`claimedKeys`).
  Pinned (`keepPinnedInPlace`, default on) and In work (`keepWorkInPlace`, default off)
  use the same mechanism; In work never removes a pinned work from its project, so
  section order does not affect project removal.
- A project group (`grouping: 'project'`) takes whole projects exclusively (`claimedProjectIds`)
  so each project header renders in one place (preventing duplicate keys and sticky
  headers): from `projects`, `timeline`, and later project groups. Its works still
  appear in custom work sections.
- While a sidebar search query is active, each matching work appears once in the first
  section that lists it and is excluded from later sections, `projects`, and `timeline`.
- Custom work sections list works in lifecycle order without pin lifting
  (`getTimeOrderedSessions`), paged by `sessionBatchSize`. Pinned and `timeline` keep
  the pin-first lifecycle order.
- Caps: `SIDEBAR_SECTIONS_MAX` (24) custom sections and `SIDEBAR_PIN_LISTS_MAX` (24) pin
  lists. The editor and Pin to stop offering new entries at the cap.
- Activity filters (`today`, `two-days`, `week`, `stalled`) read a local-hour clock while
  any visible custom section uses an activity filter (`useSidebarClocks`), so `today`
  turns over at local midnight in any time zone; `timeline` drives only `timelineTodayStart`.
  Anchor placement in `anchors` and `timelineAnchors` is owned by `../works/DOCUMENTATION.md`.
- The Folders filter selects root folders by ID across projects (matching filed sessions,
  worktrees, and spaces; worktree-internal folders and Chats are excluded) from
  `foldersMap` with no extra fetch. Deleting a folder removes it from every section filter
  (`removeFolderFromSections`) and drops sections left with an empty `folders` filter.
- `scheduled` is a work `kinds` option for works whose top-level session has
  `openchamber.kind === 'scheduled'` (cleared on fork).
- The `text` filter ("Title or branch") holds up to `SIDEBAR_SECTION_PHRASES_MAX` (12)
  phrases, matching any phrase via `SIDEBAR_SEARCH` word-prefix matching against top-level
  session titles, worktree name, and branch (not subagent titles, so helper runs do not
  pull unrelated works into a standing section). "Save as section" in search seeds a
  custom section this way and closes search. Persisted store `merge` validates cached
  sections through `sidebarSectionsSchema`.
- Section definitions and pin lists are profile settings (`sidebarSections`,
  `sidebarPinLists`). Visibility is per-surface: `sidebarHiddenSections` for custom
  sections and `pages`, and `sidebarShowChatsSection` / `sidebarShowPinnedSection` /
  `sidebarShowWorkSection` for those built-in sections; `projects` is always shown.
  When a save omits built-in sections, `keepOmittedBuiltinSections`
  (`packages/web/server/lib/settings/settings-sidebar.ts`, called by `settings-helpers.ts`)
  preserves their stored placement.
- Pages visibility (`sidebarHiddenPages`) and order (`sidebarPageOrder`) are shared
  across surfaces as lists of page IDs (`overview`, `source-board`, `scheduled`,
  `archive`, `stats`, `integrations`, `guest:<id>`). Unknown IDs from other surfaces
  keep their position; pages missing from `sidebarPageOrder` are inserted after their
  default predecessor (`../pages/sidebarPageOrder.ts`). When every page is hidden,
  Pages renders nothing.
- Sections, pin lists, and hidden sections belong to the runtime instance (`sectionsOwner`
  in `useSessionDisplayStore`). Switching to another instance resets the startup cache
  to built-in defaults until that instance's settings arrive (`dropSectionsOfOtherInstance`);
  transient runtime keys preserve it.
- Live state (`running`, `needs-answer`, `unread`, `failed`) is subscribed only while a
  visible custom section filters on it and the sidebar is visible (`useSidebarLiveFacts`).
  Unread (`isSessionUnread`, from `metadata.openchamber.workbench`) and failed
  (`runtimeStatus === 'unavailable'`) come from session records; running (`collectOpenTurnSessionIds`)
  and waiting requests come from live stores.
- Plan filtering (`links: ['plan']`) loads project context once per targeted project
  (or all projects when `projectIds` is empty) via the background gate and refreshes on
  `project-context-changed` without polling (`useSidebarPlanSessions`).
- Pin list assignment lives with the pin: `openchamber.pinned.list` in session metadata
  (retaining `pinned.at` across list moves via `withSessionPinned`) and `<at> <list>` in
  `branch.<name>.openchamberPinned` for worktrees. The built-in Pinned section shows
  pins in the default list (`DEFAULT_PIN_LIST`) and project pins without a list
  (`pinList === null`). Deleting a pin list strips it from section filters and drops
  sections left with empty `pins`; pins in that list stay pinned in their projects.
- Pinned Chats appear in custom sections whose `pins` filter matches their list; all other
  custom filters exclude Chats. A pinned Chat leaves Chats only when the matching Pin
  section has `claims` enabled.

## Design rationale

- **Work filters instead of separate session lists:** Built-in and custom sections share
  one work index, ordering, and row model rather than duplicating lineage, ordering, and
  Track / Done logic.
- **Single-section project claim, non-exclusive custom filters:** Dragging sections does
  not change which works match custom filters; `claims` only decides whether works stay
  under `projects`, and new sections default `claims` to `false` ("Also show under
  projects" on) so live-state sections do not move rows out from under the pointer each turn.
- **Pages in its own view and fields:** `sidebarHiddenPages` and `sidebarPageOrder` stay
  separate from `sidebarSections` (supporting extension IDs up to 128 chars), and editing
  pages switches the manager view rather than expanding inline so the Pages row stays
  single-line and draggable.
- **Opaque manager surface:** `SidebarSectionsManager` uses `bg-surface-elevated` with
  `oc-glass-floating` so child `oc-glass-popover` dropdown menus remain legible over the panel.
- **Pin to submenu:** Replaces a separate Pin action in row menus (`PinToMenu`) so named
  lists reuse pin metadata without adding menu length.
