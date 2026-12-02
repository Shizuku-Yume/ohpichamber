# BTW panel

## Ownership

This module owns the `/btw` aside panel (`BtwPanel`), `<inject>` extraction (`extractBtwInject`), and the parent-scoped panel selector (`useBtwPanelState`). `@/lib/btw` supplies the in-memory `btw-pending:<parentSessionId>` draft identity; transient panel state lives in `useBtwStore`.

## Invariants

- `/btw` runs as a parent-scoped ephemeral aside rather than creating a separate session before promotion. `useBtwStore` keys `pending`, `pendingSend`, `ephemeralRecordId`, `ephemeralText`, `ephemeralStatus`, and `collapsed` by `parentSessionId`.
- Pending `/btw` drafts use `btw-pending:<parentSessionId>` in memory only and never write to durable draft storage.
- Submitting while `btwPanel.pending` is open sends `canonicalClient.askBtw(parentSessionId, primaryText)` without attachments, references, or synthetic context, and ignores responses whose `pendingSend` symbol was superseded.
- Exiting an unsent, non-sending pending `/btw` clears its panel state, in-memory draft, inline comment drafts, and selections; exiting a sent or running aside collapses it (`collapsed: true`) so the main composer returns to the parent.
- While a BTW panel is visible (pending or holding an ephemeral record, expanded or collapsed), `PermissionDock` and `FormDock` stay hidden above the composer.
- `BtwPanel` binds Escape on `window` when expanded (`!collapsed` and `pending || ephemeralRecordId`), yielding to IME composition and already-prevented events; composer and popup Escape handlers run first.
- Cancelling calls `canonicalClient.cancelBtw(parentSessionId)` once `ephemeralRecordId` exists, or exits while pending.
- A completed aside (`ephemeralStatus === 'completed'`) offers branch promotion via `canonicalClient.branchFromBtw` (calling `rekeySession` if the returned `sessionId` differs from `parentSessionId`, then clearing the panel). If `extractBtwInject` finds `<inject>...</inject>`, it also offers injection via `canonicalClient.steer` with a `canonicalClient.createRun` fallback on `RUN_NOT_FOUND` / 404, each with its own command ID.

## Decisions

### Why primitive subscriptions and memoization instead of whole-store updates

`useBtwPanelState` subscribes only to `state.byParent[parentSessionId]` and memoizes the returned state object, while `BtwPanel` is wrapped in `React.memo`. Unrelated parent session updates and composer keystrokes do not rerender the panel.
