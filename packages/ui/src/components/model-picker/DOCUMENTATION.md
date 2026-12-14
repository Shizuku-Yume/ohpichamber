# Model picker list

## Ownership

`ModelPickerList` composes the searchable list shared by the desktop composer,
multi-run chooser, and Settings chat/image selectors. Callers own the surrounding
popup or sheet, labels, catalog, persisted provider order, and model selection.
The composer's mobile panel uses its own list.

- `useModelPickerSections` applies provider allowlists, model capabilities,
  visibility, fuzzy search, ordering and stored collapse choices. It produces
  the visible sections and the single keyboard sequence together. Each
  section's `base` is the index of its first visible model. A collapsed section
  has a caption but contributes no keyboard entries.
- `useModelPickerNavigation` owns highlight, keyboard handling, focus and row
  reveal. `ModelPickerRows` renders model options, the leading action, inline
  controls, and the footer. `ModelPickerRowTooltip` places model details on
  the side with enough room, allowing for the rail.
- `VirtualProviderRows` mounts only a window of each large provider. It reuses
  a measured single-line height and updates the scroll margin when preceding
  sections resize, collapse, or move. A reveal into an unmounted range scrolls
  the virtualizer first, then aligns the mounted option.
- `useModelPickerSectionRail` tracks the top group, the sticky fade, and jumps
  in the shared scroller. `ModelPickerSectionRail` presents the section buttons.
  `SortablePickerItems` owns mouse, long-press, and keyboard sorting.

## Search and selection

- An omitted `allowedProviderIds` permits all providers. An empty allowlist
  exposes none. `isModelAllowed` narrows that set. Favorites and Recent use
  the same filters as provider rows; `useModelLists` removes favorites from
  recent history. Provider sections retain both.
- Auto is a searchable leading entry. An optional leading action participates
  in keyboard navigation but disappears while searching.
- With `providersStartCollapsed` the current provider and explicitly opened
  providers start expanded unless explicitly closed. Searching temporarily
  expands matching groups without writing to the collapse store.
- Highlight lives outside React state in `IndexSelectionStore`. Row subscriptions
  update the previous and new options; the footer tracks the active entry.
  Search retains focus, with `aria-activedescendant` pointing to a mounted
  option only. A detached option clears the reference after commit so a
  remount does not produce duplicate announcements.
- Opening, querying or changing model requests a reveal once its row exists.
  Starring and collapsing do not re-scroll. A stationary pointer cannot
  override keyboard selection. Keys from nested controls belong to those
  controls, and IME composition does not change model, effort or popup state.
- Model details subscribe to both `models.dev` and provider metadata. A provider
  name alone distinguishes same-named models without metadata.

## Provider rail and sorting

Desktop callers passing provider order or a reorder handler get a start-side
rail for multiple visible sections. `sectionRail` overrides this choice.
Without a rail the list can show sticky captions. The rail never filters the
catalog: a jump expands its target, highlights its first model and returns
focus to search. At the end of the list a short group may not scroll to the
top; its button remains active until the user scrolls or navigates. Providers
sharing a first word get distinguishing labels under their icons.

Sorting commits once at drop. Favorites have separate handles. Providers use
the rail, or the caption when there is no rail. Mouse drag starts after 8px,
touch after a 200ms hold, and Space starts keyboard reordering. Provider
sorting requires a caller-owned reorder callback and is disabled in search
and restricted catalogs. The callback receives the full provider order,
including providers without visible models.

## Thinking

Only a caller with `onVariantKey` gets an inline thinking control. The button
invokes the same explicit forward step as ArrowRight, never the row-pick
action. The composer owns the effective selection, including pinned sessions,
and checks the live catalog again before applying it. The picker reads
`getReasoningEffortLevels` from current chat models, not cached favorite rows
or route names. Persistent is only an explicit supported option; the picker
does not derive a default or maximum from the last option.
