# Model picker list

## Ownership

`ModelPickerList` is the shared searchable model list used by the composer
model menu, mobile model sheet, multi-run model chooser, and agent model
selector in Settings. It owns row construction (Auto, leading action,
Favorites, Recent, and one section per provider), search-field keyboard
navigation, the details card, starring, collapsing, and reordering. Callers own
the enclosing popup/sheet, footer text, and pick action.

## Invariants

- The entire list runs through one virtualizer where section captions are rows;
  only rows near the viewport mount regardless of provider or model count.
- Highlight state lives in `IndexSelectionStore` outside React state so arrow
  navigation re-renders only the two affected rows.
- Focus stays in the search input, which tracks the highlighted row via
  `aria-activedescendant` (cleared when that row unmounts). Provider sections
  wrap their rows in named `role="group"` containers.
- Recent omits models already listed in Favorites. Provider sections always list
  every model of that provider.
- At rest, a row shows its provider logo (when outside a provider header),
  name, context size, and a set star. Unset stars, open section chevrons, and
  effort badges appear on hover or highlight.
- On coarse pointers (`pointer: coarse`), rows are at least 44px tall and the
  key-hints footer is hidden. With `onEntryDetails`, rows omit stars and expose
  them inside the details sheet opened by long press or right-click.
- `allowedProviderIds` distinguishes an omitted restriction from an empty
  allowlist (which exposes no providers, even in authenticated-only pickers).
  `isModelAllowed` adds capability filtering on top.
- With `providersStartCollapsed`, search temporarily expands matching providers
  without altering stored collapse state; outside search, explicitly opened
  providers and the current model's provider start open unless explicitly
  closed.
- Metadata subscriptions cover both `models.dev` metadata and live provider
  records for models absent from `models.dev`.
- Dragged rows remain mounted across scroll, and releasing a drag never selects
  a model or toggles a section.
- Keyboard events from controls inside a row stay on those controls; the sticky
  fade permits keyboard-generated clicks whose pointer coordinates are zero.

## Decisions

### Why one virtual list and not per-section virtualizers

With captions as rows in a single virtualizer, large multi-provider catalogs
mount only visible rows on open. A separate sticky overlay shows the current
top section's caption because `position: sticky` cannot stick inside
absolutely positioned virtual rows.

### Why the virtualizer's view is capped at the window

On the popup's first layout before `--available-height` resolves, the scroller
would otherwise measure the full unclipped height and mount every row. Capping
observed and initial viewport height (`initialRect`) to the window keeps the
first frame bounded and prevents a tall-to-short height jump.

### Why one details card and not a tooltip per row

A single `ModelPickerRowCard` follows the highlighted row's DOM element
(`TooltipContent anchor`), tracks virtualization remounts, closes when the row
leaves view, and opens only when a side has room for its full width plus the
10px gap. Even when capability and cost data are missing, the card still shows
the provider name to distinguish same-named models.

### Why row heights are measured by kind and not by row

Rows of the same kind share a font-dependent height persisted across opens.
Measuring one row per kind avoids re-observing every row during opening
animations.

### Why reveal requests follow selection and not every row change

Opening, query changes, or selected-model changes request a scroll reveal once
the target row exists; starring or collapsing shifts surrounding rows without
scrolling. Stationary pointers do not override highlight on open or scroll.

### Why row refs stay stable and detached refs wait until commit

One callback per navigation index avoids reattaching refs on every render.
Clearing `aria-activedescendant` waits until commit end so a row remounting in
the same commit does not trigger duplicate screen-reader announcements.

### Why starring keeps focus in the search field

Unstarring can remove the focused row and move popup focus to the footer.
Keeping focus in the search field prevents that jump, and star presses stop
propagation so they cannot initiate a row drag.

### Why the scroller keeps its bottom fade

The fade indicates the list continues beneath the key-hints footer.

### Why the whole row drags and not a grip

Rows and captions act directly as drag handles (8px threshold for mouse, 250ms
press for touch) to avoid grip clutter. `dnd-kit` attributes are omitted from
rows to preserve `role="option"`, sortable captions use a `div` with button
semantics, and provider drags collapse every provider to its caption while
portalling the drag preview into `document.body` to avoid popup transform offsets.

### Why mobile reuses this list

The mobile sheet passes `onEntryDetails` and `providersStartCollapsed` to
`ModelPickerList` rather than maintaining a separate mobile list implementation.

### Why a long press swallows the next click

A finger lifting after a long press dispatches a click that would otherwise pick
the row or hit the newly opened details sheet backdrop and close it immediately.
