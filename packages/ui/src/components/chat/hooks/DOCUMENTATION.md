# Chat hooks

## Ownership

These hooks coordinate timeline history, turn projection, hash navigation and
the column-local quote-mark registry. The sync layer owns history retrieval,
[turn projection](../lib/turns/DOCUMENTATION.md) owns turn construction, and
[chat scroll](../lib/scroll/DOCUMENTATION.md) owns list positioning and follow.

## Invariants

- Derived timeline models key weakly on message arrays so trimming or eviction
  can release transcripts.
- Prepend compensation captures geometry before fetching and applies it in a
  layout effect before paint, including for background prepends; retaining the
  old first message identifies a prepend even when a tail append lands in the
  same commit.
- Loading-state commits keep a pending prepend snapshot armed and refresh its
  geometry so the height delta counts only newly prepended rows.
- Bottom-pinned prepends return through `goToBottom`; ordinary appends stay
  owned by auto-follow so competing writes do not jitter the viewport.
- Virtualized history owns its keyed prepend and measurement corrections;
  controller anchor restoration runs once when virtualization first enables.
- Non-virtualized history preserves the anchor or added height itself. Its
  mobile momentum watchdog corrects only upward drift and cancels on touch.
- While pinned, the latest model turn sets the active rail entry before its DOM
  node is measurable. Navigation holds the target indicator through intermediate
  smooth-scroll spy reports until arrival or timeout.
- Message-history search checks mounted-list row availability when a list
  exists because a page can end mid-turn without its prompt row. Search is
  bounded and waits for any competing history load.
- Scroll-triggered history demand requires upward reader movement outside the
  interaction guard; prepend compensation and settling events cannot trigger it.
- Hash navigation retries as turns load, applies once per session visit, and
  orders its session-reset effect before the hash effect.
- A notice after the last turn retires that turn from the live tail so it stays
  in history above the notice.

## Decisions

### Why desktop history loads before the top

Loading ahead lets fetched pages land above the viewport where keyed
compensation is precise, avoiding the estimated-height zone at the very top.

### Why mobile history uses an explicit button

Prepending during an active touch gesture can race native momentum scrolling;
an explicit load from the resting top avoids that race.

### Why an underfilled desktop viewport loads one batch

A short initial window cannot scroll far enough to trigger demand; one
automatic batch advances history while the load-older button handles the rest.

### Why quote marks live outside column React state

The composer publishes marks to a stable column-local store read by the
highlight layer, so publishing, hovering, and popover interaction do not
rerender the chat column.
