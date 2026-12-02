# Chat turn controls

## Ownership

This module owns turn headers, activity-fold presentation and motion, prompt navigation, and the scroll-to-bottom pill. [Turn projection](../lib/turns/DOCUMENTATION.md) owns row construction and final-answer selection. [Chat scroll](../lib/scroll/DOCUMENTATION.md) owns viewport positioning, and [chat column](../column/DOCUMENTATION.md) owns session binding and placement around the composer.

## Invariants

- The prompt header names the turn in the DOM and owns its sticky row. The fold and final answer sit in separate list rows, so the fold's `aria-controls` includes both IDs when an answer exists.
- Final-answer identity comes from projected turn rows; independently detecting completion from live parts would fold content before an answer row exists.
- Shown pages stay visible through folding, even when a turn ends without an answer. Hoisted pages suppress their original tool rows; final-answer text stays in the answer. While work continues, steps after the last page stay below it even when trimming removes the page's original message from the preview.
- The collapsed preview keeps one latest-row window across content above and below shown pages. Expanding a fold preserves its header's position under the pointer.
- The sticky header fade stays within the user row's reserved gap (matching page/header background tokens): the desktop fade fits the 44 px reply gap with 8 px of solid background below the bubble, and the mobile fade clears always-visible actions.
- Mobile sticky-header spacing passes pointer events through to content beneath the gap. Header data variants restyle the user row so toggling sticky headers rerenders turns without rerendering every message.
- Pinned navigators leave main-chat shortcut state untouched. An open navigator suspends history trimming while the reader browses.
- Opening the navigator centers the current prompt once; subsequent active-prompt updates do not move the open list, and prepending history preserves the first row's screen position and highlighted prompt.
- Navigator row offsets are relative to its positioned list. Keyboard movement scrolls that list directly (not `scrollIntoView`, which can scroll the chat); loading earlier prompts preserves list focus.
- Selecting a prompt suppresses hover reopening until the pointer leaves the corner; pointer departure leaves a keyboard-opened panel open until selection, Escape, or blur.
- The navigator overlay passes pointer events through outside its indicator and panel.
- The scroll pill shares the composer's input column and replaces the hidden status row away from the live edge. Its background-work button stays a sibling of the scroll button, sharing label and shortcut with the status row.
- The scroll pill's desktop height includes its border and matches the 28 px status row; min-height allows the mobile 36 px touch-target floor, keeping the icon centered and the status label in a 20 px line box so descenders are not clipped.

## Decisions

### Why activity diffs parse after settling

The activity report renders only after a turn settles, keeping diff parsing off token-frequency updates while allowing later tool metadata to refine the report.

### Why row collapse skips height animation

The virtualized list compensates for height changes above the viewport; immediate collapse delegates positioning to the list.

### Why glide uses transforms instead of layout positions

Transform-only motion replays upward movement without shifting layout or scroll following. The last child provides a persistent anchor whose relative rectangle cancels the shared transform.

### Why preview height holds across small row shrinks

Holding a floor below the latest row prevents an end-following reader from bouncing on alternating row heights. The floor grows before paint, resets on width changes, and releases shrinks beyond 96 px so departing large rows do not leave excessive blank space.

### Why the navigator uses a fixed tick glyph

A bounded tick indicator marks approximate position with a stable footprint as history grows; a hover delay avoids opening on passing pointer movement.

### Why the navigator uses an opaque backing instead of blur

An opaque backing keeps transcript text readable behind the ticks without re-blurring on every streamed frame.

### Why the scroll pill mirrors status text without status-row animation

Status-row animation machinery does not fit the pill's 28 px height, so the pill uses a static single-line status label.

### Why the background-work tooltip is delayed

Delaying the tooltip prevents passing pointer movement over the button from covering the live status text beside it.
