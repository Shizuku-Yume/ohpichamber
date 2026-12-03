# Chat scroll

The transcript uses LegendList (`@legendapp/list`) owned by `useChatTimelineScroll`. This module owns what the list does not: anchoring, end-following, viewport restore, and mobile keyboard glide.

## Invariants

- Reading-position memory is scoped to runtime, directory, and session. A session left at its live end clears any remembered anchor and reopens at the end; missing geometry during detach preserves an existing anchor.
- Restore anchors (`MessageViewportAnchor`) name a message, optional slice (`slice`) or hoisted part (`kept`), and `offsetTop`, because pixel offsets alone drift as history windows and row heights settle. Restore reasserts alignment until measurements stabilize within its frame limit.
- Anchor capture compares mounted messages by visible position because pooled DOM order can differ from timeline order. A sticky header touching the top edge reports its pinned position rather than its turn's true start and cannot supply that start. Remembered selection offsets clamp when streamed text shrinks under an endpoint.
- Zero-height row measurements count as 1 px so existing rows do not look like an empty transcript. End detection uses a narrow band so a reader scrolled above the end stays unpinned.
- An upward wheel consumed by a nested scroller leaves follow intact; modified wheels stay shortcuts. A middle-button press outside a nested scroller releases follow because platform autoscroll can move the transcript without further wheel events.
- Any `scrollTop` move away from a remembered end releases follow even without a gesture (`externalScrollUp.ts`), preventing layout above the reading line or another surface's scroll from pulling the reader back on growth. `followStops.ts` owns the stop-target markup scan used by live follow.
- The prompt navigator's active turn is the owner of the last row above half the viewport, avoiding visibility-ratio flips inside long turns; its pinned zone matches the transcript's bottom spacer so the final prompt becomes active even if it cannot cross the midpoint.
- Native smooth glides get a brief start allowance before checking progress. Spring writes (`followGlide.ts`) read back the browser's rounded, clamped `scrollTop` so clamping does not look like an external scroll, and preserve velocity when retargeted as blocks land.

## Decisions

### Why retired scroll content clears in a microtask and not a frame

A scroll target can retain an old timeline until the next paint, and a suspended webview may not render another frame. Cleanup waits for React detach and Markdown cache capture in a microtask, then clears only a detached node that is no longer current so ref reattachment and Strict Mode reuse remain safe.

### Why keyboard glide targets wait for geometry

The next frame observes the keyboard strip, composer slot, and tail spacer after their geometry lands. Showing follows the current end and retargets growth within the remaining duration; hiding preserves geometry until settlement and subtracts strip and composer shrink from its destination so the final clamp does not jump. Transform motion and sticky-header handover are governed by [the composer's mobile choreography](../../composer/DOCUMENTATION.md#mobile).

## Keeping the end

- **Width-driven row shrinks measure in the same frame.** LegendList defers smaller row heights by a frame on web to ride out transient shrinks, which lags text re-wrapping during a resize. `bun-patches/@legendapp%2Flist@3.7.2.patch` (`processContainerLayout`) applies shrinks immediately when a row's width changes (retain across library bumps). The true end comes from the measured bottom of the last real row (`resolveRealContentEndOffset` in `timelineScrollAnchoring.ts`), not `scrollHeight`.
- **The list footer counts.** `list.getState()` omits `footerSize`; the footer ends with a spacer (10vh desktop, 40px mobile) reported via `onMetricsChange`.
- **End-keeping is owned by the hook, not LegendList.** `MessageList` passes `maintainScrollAtEnd={false}`. At rest, pinning writes `scrollTop` in the same frame through width resizes. While streaming (updates flushed between 100 ms throttle frames with only unfinished table rows held back via `lib/streamTextCommit.ts`), `followEnd` glides per frame (jumping to one screen above the end first when further behind, or snapping under `prefers-reduced-motion`). Scroll the DOM node directly: calling `list.scrollToEnd()` per chunk runs extra bookkeeping.
- **The list state decides whether to act; the scroll node supplies the end.** `isFollowGlideUnderWay` checks `getState()` alone to avoid layout reads while gliding toward an unchanged end. Glide targets and end checks read `scrollHeight` because `contentLength` lags unmeasured rows and footer shrinks. Landing gaps up to `FOLLOW_LANDING_SNAP_MAX_PX` (4 px) snap immediately; larger gaps re-run follow rules. Native `scroll` listeners read the DOM node directly because LegendList updates `state.scroll` a frame later.
- **Follow stops at the start of content that outgrows the screen.** `findFollowStops` checks top-first stop targets: with Activity Default collapsed, the start of the live turn's work (first `[data-turn-row]` after its prompt); in all modes, the start of the streaming reply (`data-streaming-reply` on `AssistantTextPart`, with a 16 px gap). With sticky user headers on, stops align under `data-turn-sticky-header`. When gliding to the end would scroll such a start off-screen and the turn or reply exceeds the visible height minus footer (`resolveFollowStop` in `followScroll.ts`), `followEnd` glides to that stop and drops live follow. Each stop triggers at most once while its start was visible (`retireFollowStops`). Expanded activity mode keeps following work until a long answer.
  - The latest turn owns the lowest measured `[data-turn-id]` or `[data-turn-row]` (DOM order inside pooled containers does not match timeline order).
  - Sending retires existing stops before committing the new prompt so an earlier short turn cannot stop the new send.
  - `lastStreamingReplyRef` checks the final reply once on the frame `data-streaming-reply` drops so a closing large block still stops at its start.
  - Growth within `TURN_END_GLIDE_WINDOW_MS` (1 s) after a turn ends still honors follow stops while footer and composer banners arrive; switching sessions clears the window.
  - While `isTurnRunning`, reaching the end does not re-arm follow after a stop; once the turn ends, buffered end-arrival is re-checked so work folding away can re-engage follow.
- **Folded work closes without shifting the reader.** In collapsed activity mode, the fold row opens and closes without height animation, and `maintainVisibleContentPosition.size` keeps the reader's row stationary.
- **Sending glides to the true end.** `scrollToBottomOnSend` starts an immediate glide (or snap under reduced motion) and overrides stops for `SEND_GLIDE_WINDOW_MS` (2 s) so the sent prompt and reply start remain visible above the composer.
- **Gestures inside a page frame release follow.** `ohpichamber_render` pages dispatch `ohpichamber:frame-scroll` (`dispatchFrameScroll` / `onFrameScroll` in `timelineScrollIntent.ts`): upward gestures release follow; downward gestures release only when away from the end.
- **Opening a row releases follow.** Expanding a tool, task, reasoning block, fold, or clamped user message dispatches `ohpichamber:row-expand` (`dispatchRowExpand` / `onRowExpand` in `timelineScrollIntent.ts`) before state changes so the header stays in place and content expands below it (sticky prompts anchored at the top edge expand over their turn without releasing).
  - Issuing a scroll command to the current `scrollTop` clears LegendList's `initialScrollAtEnd` hold.
  - `onTimelineDataChange` offers the scroll-to-end pill when growth below a released reader passes the visible bottom. Resuming follow on collapse or turn end waits one frame (`confirmEndArrived`) so LegendList finishes adjusting estimates and closing animations. `rowExpandReleaseRef` allows follow to resume once an opened short row settles back at the bottom.
- **Waiting pages and forms scroll into view.** `ohpichamber_render` pages with `awaitAnswer` dispatch `ohpichamber:page-waiting` (`dispatchPageWaiting` / `onPageWaiting`) on mount and height change; `resolvePageRevealTarget` (`followScroll.ts`) reveals the whole block above the composer (or its top under the top fade if taller) for readers who have not scrolled away and have auto-follow enabled, re-aiming height updates for `PAGE_REVEAL_SETTLE_MS` (1.5 s). Named reveals (`revealWaitingPage(sessionId, blockId)` from toast/dock actions, using `formWaitingBlockId` on `TranscriptForms` and `findWaitingPage`) bypass remembered positions and reveal even with auto-follow off.
- **Next on waiting `Tabs` reveals the next tab.** `Tabs` emit `ohpichamber:tab-step` (`dispatchTabStep` / `onTabStep`) after switching tabs, reusing `resolvePageRevealTarget` without a page ID (so page height reports do not pull aim back) and using `preventScroll` focus so browser focus does not race the scroll.
- **The list header keeps a fixed 48 px height.** `ChatContainer.tsx` keeps the "Load older" header slot always 48 px and toggles only its inner button (shown while older history exists and the viewport is within two viewport heights of the top, `nearContentStart`): LegendList compensates a header size change only while `maintainVisibleContentPosition.size` is on, which is off for a reader on the end, so a header that came and went would shift the whole transcript mid-glide. Anything else rendered above the rows must keep its height for the same reason.
- **Sidebar and panel animations pin the end each frame and defer spy/shadow layout.** During width transitions (`lib/layoutAnimation.ts`, 240 ms) and column drags (`holdLayoutAnimation`), `resolveRealContentEndOffset` updates the scroll position per frame (preserving offset from end, or 0 when pinned). Scroll-spy and scroll-shadow checks queue via `runWhenLayoutSettled` to run once after animation ends. `MarkdownTable` refits columns from cached natural widths on resize without re-rendering cells unless cap state changes.
- **Width drags skip off-screen message layout.** During pointer drags (`data-columns-moving`), off-screen messages skip layout via `content-visibility: auto` and `contain-intrinsic-size: auto` (`index.css`), re-wrapping once on release; 240 ms toggle animations omit `data-columns-moving` to avoid rebuilding accessibility trees twice.
- **LegendList never shrinks to row content width.** `bun-patches/@legendapp%2Flist@3.7.2.patch` (`handleLayout`) disables LegendList's `< 10 px` content-sizing mode (`needsOtherAxisSize`); carry the patch over when bumping the library. `CHAT_SCROLL_STYLE` keeps `min-width: 1px` because at 0 px rows have no scrollable height, the browser resets `scrollTop`, and a reopened kept list can measure rows before the node (clipping text at the right edge).
- **A turn spans multiple rows.** `lib/turns/timelineRows.ts` emits a prompt row (`turn-head`, carrying `data-turn-id`, `id="turn-…"`, `data-scroll-spy-id`), optional fold header, unattached pages, and message slices (`data-turn-row`, with later slices carrying `data-message-slice`). Messages slice before every 24th rendered part and finished texts ≥ 3,000 chars split between Markdown blocks (`answerChunks.ts`) at paragraphs or headings (`[data-answer-continues]`). Texts with footnotes/link definitions or active streams stay whole; the first slice keeps its React key.
  - All slices of a message share its record (`MessageSliceContext`); copy and export read from the record. Navigation targets the first slice (`[data-message-id]:not([data-message-slice])`); anchors in later slices record `slice`. Hoisted text outside its message (`data-message-hoisted`) is anchored via `data-row-key` and `MessageViewportAnchor.kept` only when no message is visible, restoring without opening the fold.
  - `sortContainerElements` keeps pooled row DOM order aligned to timeline order so text selection crosses slices naturally; `ownsSelection` (`TextSelectionMenu.tsx`) handles cross-slice selections, `getMarkdownSelectionText` (`data-answer-part`) joins Markdown per part, and `findChatQuoteRoots` joins non-nested quote roots across slices. Quote reveal across unmounted slices steps down via `data-message-continues` after emitting `ohpichamber:navigation-release`.
  - Tail rows read live parts from `LiveTailSource` (`timeline/LiveTailSource.tsx`), and `underFold` keeps row fold state consistent while records lag.
  - `pushStickyHeader` translates outgoing sticky prompts upward via `transform` once the turn's last row scrolls under them.
- **Per-row height estimates and touch scroll deferral prevent iOS jumps.** `lib/turns/rowSizeEstimate.ts` supplies `getEstimatedItemSize` (added in `bun-patches/@legendapp%2Flist@3.7.2.patch`, `getItemSize`; carry both patches over when bumping the library) from row content instead of stale measured heights or generic averages — a row keeps its key while what it draws changes, so a stale measured height is a worse estimate than one built from the row. On touch layouts, `deferSizeWhileScrolling` shifts off-screen row positions during momentum and flushes one scroll correction 150 ms after scrolling stops (applying immediately within two viewports of the top so the first row does not shift into view); writing corrections during momentum stalls the fling for a frame even at 2 px.
- **Mermaid diagrams pass plain wheel events through.** Mermaid viewers zoom only on modified wheel events so plain scrolling updates timeline follow state.

### Why the follow draws its own glide

`followGlide.ts` uses a critically damped spring (constant `250`, matching Gecko's smooth scroll) that retains velocity on retarget instead of restarting Chromium's ~250 ms ease curve on every landed block. iOS and iPadOS WebKit (detected via `-webkit-touch-callout`) keep native smooth scrolling (`native` in `followGlide.ts`) and let active glides toward an unchanged end finish.

## Connected scroll work

Effect cleanup cancels follow frames, scheduling sentinels, and return-to-end reassert timers without overwriting follow intent. History navigation scopes waiters and alignment loops (`MessageList`) to the controller's connected lifetime and session identity; retiring the lifetime stops local movement and follow-up paging while letting already-dispatched shared loader requests finish.

### Quote source navigation

Clicking a quote checks whether the source exists before paging older history: confirmed 404 stops and shows a missing-message notice, while unknown failures still page history. Pending reveals cancel on user scroll input, session change, or unmount. Replies without `parentID` use the rendered message index rather than changing turn indexing.

### Why quote reveal waits for text

Navigation opens folded activity before aligning the source, and lazy Markdown fallbacks (`data-chat-quote-pending`) can finish mounting asynchronously. Quote reveal observes mutations inside the target message until it renders without a fallback (canceling on user input, session/scroller change, or unmount). Legacy quotes normalize GFM with double-tilde strikethrough and structural whitespace; modern anchors match literally.

## Session list retention

`ChatViewport` retains up to four `MessageList` subtrees on desktop (one on mobile, because a phone's web view is killed under memory pressure) via `KeepAlive` keyed by `sessionId` — the composite session key also carries the directory, which settles after a session opens, so keying the pool by it would retain a hidden second copy of the open session; inside an entry the list still remounts on a session key change. Active selection drives LRU eviction; loading, error, empty, and draft placeholders hide the pool without unmounting it, and leaving the column clears it. Each entry provides `ChatColumnSessionContext` so hidden messages retain their session identity.

The scroll hook and timeline controller stay column-shared: registration uses the composite session key so late detaches from hidden lists cannot clear the active list, imperative cleanup clears only its own handle, and scroll-shadow cleanup clears outgoing attributes so hidden sibling scrollers do not match CSS selectors. Entries receive fresh message props on return, runtime switches replace the pool, and the limit is an entry count rather than a byte budget. Keeping the pool at `MessageList` preserves turn state, Markdown, and iframe DOM without duplicating the composer or scroll controller; `ChatViewport` snapshots `onBeforeHide` before React hides the subtree so anchors are captured while visible.

## Row identity

- **Rows keep their React tree across live-tail transitions.** Every row renders via `TimelineRow` (`MessageList.tsx`) so becoming or leaving the live tail never remounts a row or resets local state for a transient LayoutEffect measurement.
- **The 8 px post-answer gap belongs to the turn (`gapBelow` in `timelineRows.ts`).** Every turn except one continued by a hidden prompt carries `gapBelow` on its last row from send onward, avoiding 8 px jumps when empty assistant step blocks open or settle.

## Measuring

Do not measure scroll from background or occluded tabs (~1 frame per 500 ms). Use a headless CDP probe logging `scrollTop`, maximum scroll, and last-row bottom per frame (see `scripts/perf/DOCUMENTATION.md`) and verify `scrollTop === max` on resize frames; pair `profile:session` streaming checks with distance-from-end sampling.

Mobile keyboard choreography (`keyboardFollowGlide.ts`) lives in `components/chat/composer/DOCUMENTATION.md` (*Mobile*).
