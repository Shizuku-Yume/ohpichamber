# UI store composition

## Ownership

`../useUIStore.ts` creates the single Zustand store, attaches devtools and
persistence, and preserves the public imports used by every UI runtime.
This folder owns its state contract, initial values, persistence, context-tab
transitions, and action groups.

Action factories receive the same store's `set`, `get`, and API. Calls between
groups go through `get()` so they use the current state and actions.
`contextTabs.ts` normalizes tab identities and targets. `contextPanelState.ts`
owns directory-panel transformations and saved-panel sanitization.
Neighbouring stores own terminal state (`../useTerminalStore.ts`) and files view open paths (`../useFilesViewTabsStore.ts`).

## Invariants

- There is one `useUIStore` instance for all action groups.
- Initial arrays, maps, templates, and keyboard preferences are created when
  the store initializer runs.
- Persistence uses the `ui-store` key at version 31 with migration ordering
  and `partialize` field allowlisting.
- Context-tab actions retain their terminal and files-view side effects.
- Browser tab IDs share one module-level sequence across user and agent tabs.
- Consumers import the store, public types, constants, and helpers from
  `../useUIStore.ts`.
- Native modes, reasoning-effort keys, draft/render preferences, browser ownership,
  and same-version persisted-layout sanitization live in these owners.
- Runtime status dialog state (`isRuntimeStatusDialogOpen`, `runtimeStatusText`,
  `isOpenCodeStatusDialogOpen`, `openCodeStatusText`) is transient and not persisted.
- In a context panel window the store is wrapped by `withContextWindowRouting` (`../../lib/contextWindow/routing.ts`): the routed context actions forward to the owning main window over the panel channel instead of applying locally. Persistence switches to `contextWindowPersistOptions` (`../../lib/contextWindow/storage.ts`): shared preferences merge back field by field while zone placement and open tabs persist in the context-window record, so the panel window never moves surfaces in the main window.
- Expanded chat sizes and goal turn caps ignore non-finite updates before
  rounding or clamping, so live state cannot acquire `NaN` or infinity.

## Decisions

### Why action groups share the store

Each group needs current values from other groups, and callers subscribe to
the existing combined state. Separate Zustand stores would change subscription
and persistence behavior, so these modules only compose the original store.

### Why the zone return stack is transient and opt-in on close

`contextZoneReturnStack` records per-zone navigation history only in memory,
never in `ui-store` persistence, so a restart never reopens an old panel when
dismissing a current one. Programmatic jumps (`openContextPanelTab`,
`openTrackerItem`) push the zone's active surface while explicit rail switches
(`openContextSurface`) and plain `closeContextZone` calls clear the stack; only
the panel header close action passes `returnToPrevious: true`, so layout
displacement and shortcuts always close the zone immediately.
