# Chat column

## Ownership

The column binds one shown session to its transcript, composer, navigation, loading state, and work-status placement. The sync layer owns session records and history loading; the timeline controller and scroll hook own row navigation and viewport positioning. Composer state owns inset calculation and publication, and the layout right slot owns the shared width animation for work status and the context panel.

## Invariants

- Session ID and directory move together through deferred selection so timeline keys, subscriptions, and loader targets stay aligned; live selection updates the sidebar, URL, and tab before the transcript transition finishes.
- Pinned columns navigate locally and reset only when their owner supplies a different origin. Their timeline dialog is local, while the main column uses app state for the global shortcut. Return-to-parent hides at the pinned origin (already in main chat) and shows in deeper subtasks.
- Mobile message selections use a column-owned controller so quoted comments target that column's composer.
- Pinned sessions issue bootstrap demand for their own directory because app bootstrap covers only the active directory and globally selected session. History retention tracks the rendered session through deferred switches until commit.
- Automatic draft opening reads live selection and rechecks the store inside its effect so routing or effect replay cannot override a selected session; the automatic flag preserves the persisted last-session pointer for cold-launch restore.
- Archived space sessions are read-only (also enforced by the server); new drafts can still inherit an archive directory before sending.
- Read-only chats keep permission and form docks answerable without mounting `ChatInput`; parent and child views share requests, and running subagents remain stoppable.
- Prompt ownership falls back to the global session record when the selected directory's live store lacks it. Cross-worktree workers load transcripts through the parent's directory and stay read-only until Take over clears operator-child metadata, regardless of the subagent prompting setting (`isOperatorChildSession` wins over `allowPromptingSubagentSessions` in `resolveChatPromptReadOnly`).
- Blocking requests scope to the current session and its descendant subagents; unrelated directory sessions cannot block the column.
- Live activity (`useColumnSessionActivity`) derives from canonical session status (`useSessionStatus`, defaulting to `idle`) and clears while scoped blocking permissions or forms are pending.
- Part-update suspension applies only to the active streaming message while no UI page waits on the user; waiting pages and opened Activity rows read live record parts.
- Failed initial history loads show their error and retry even if live notices arrived; partial records cannot mask a transcript load failure.
- Only command subagent reports open separate transcript turns; call reports finish their tool row, runs predating loaded history stay in the subagent list, and reply-block commands stay in those blocks.
- History trimming reacts to turn starts and ends with a delay exceeding send and turn-end glide windows; prepending history does not rearm trimming, and readers away from the end retain loaded history across columns.
- Loading older history releases live follow before prepending; short non-scrollable histories remain manually pageable, and hash navigation releases follow while positioning.
- Linked-message probing precedes history traversal to avoid paging for missing targets; only 404 establishes absence.
- Work-status readouts follow a draft's pending worktree or directory override. Pinned columns leave app-wide work-status flags to the main chat, which clears them on unmount.
- Switching transcripts reveals a bottom-pinned or already aligned reading position before paint. Only an outstanding position hold hides the incoming list; retained row commits and measured size changes notify the end follower.
- Transcript edge fades track the scroller; dragging its overlay scrollbar transfers follow ownership to the reader.
- `ChatTranscriptContext` marks only the main transcript eligible for settled assistant table expansion; each table measures against its nearest DOM chat scroller so retained timelines cannot borrow the active viewport. Pinned columns mount the same viewport with the context off, so their tables keep the message-width layout; the context is absent from Btw transcripts and other Markdown surfaces.

## Decisions

### Why the compact draft label wraps with its trailing text

The heading sizes to the padded column so long project names cannot widen it. The project name wraps in a clipped single-line box alongside immediate trailing punctuation (`?`, `,`), while following words flow normally and the column scrolls when taller than the viewport.

### Why prompt ownership reads the global record

Cross-worktree workers load transcripts through the parent's directory without joining that directory's session list; the global record carries ownership metadata so a missing live record cannot expose an editable composer.

### Why hold the previous transcript instead of flashing a skeleton

A bounded hold prevents skeleton flashes between uncached sessions until the target becomes renderable or the hold expires, skipped when no previous session is visible or the target is a newly materialized draft.

### Why close search during render instead of in a passive effect

Closing search synchronously on session change prevents a commit from focusing an old match under the new session ID.

### Why route search by focus instead of a global chat shortcut

Focused editors keep their own search; unfocused pages route the shortcut to the last pressed chat column, or leave it alone when search is disabled.

### Why share the reply's speech key instead of a separate auto-read key

Using the reply message ID lets the message control reflect playback and stop it. Busy and retry status keep the auto-read baseline active across permission waits; pinned columns do not auto-read.

### Why retain timelines by session ID instead of full session key

Because a directory can settle after opening, keying cached timelines by session ID avoids duplicate hidden copies while still remounting on full-key changes. Mobile retains only the open timeline to bound memory.

### Why table expansion uses context and nearest-scroller geometry

`ChatTranscriptContext` enables expansion only in the main transcript, while each table queries its nearest containing chat scroller so retained timelines never measure against the active session's viewport.

### Why keep a permanently reserved history header

Toggling the load-older button inside a fixed header avoids shifting an end-pinned transcript during sends and reverts.

### Why reserve composer space in the footer rather than list overlay height

The list footer reserves space for the floating composer, its gap, and docked panels so the last line stays readable without double-counting overlay height; while working, it also covers full composer growth allowance.

### Why publish insets directly to registered readers

Resize observers write `--chat-composer-inset` and `--chat-composer-tail-inset` straight to registered DOM readers so composer growth resizes the footer without rerendering the timeline.

### Why observe the slot node rather than component mount

Because the session gate can mount the composer slot after initial commit, node-based observation attaches when the element exists.

### Why learn resting height only from the natural composer

Read-only banners, mobile comment composers, and morph-pinned heights are shorter than the natural composer and would falsely classify it as grown, hiding the recap hint.

### Why place the recap in the tail spacer rather than an answer row

Row paint containment clips content outside each row; positioning the recap inside the spacer prevents transcript shifts and hides it when work, composer growth, or a floating panel occupies that band.

### Why anchor composer riders together

Sharing a zero-height anchor (`data-composer-riders`) on the slot's top edge keeps the status row and scroll button synchronized across keyboard motion and the mobile pill morph.

### Why reserve minimum status height before measurement

Reserving a fixed minimum keeps the transcript end stationary when the status row mounts a commit after opening; measurement adds only extra height and the external 8 px margin.

### Why settle geometry before reveal instead of fading in

A microtask-closed reveal gate holds visibility until synchronous child layout effects and initial viewport positioning settle (bounded for continuously growing content), avoiding layout jumps and fade delays.

### Why wire the history loader during render

The scroll hook and timeline controller cross-reference via a ref so entry restoration in the same commit's layout effect sees the current loader; linked-message traversal suspends trimming while paging.

### Why jump between turns instead of smooth-scrolling virtual rows

Virtual row remounts can cancel long smooth scrolls; prompt navigation jumps immediately, maps synthetic turns to the preceding user prompt, and requires at least 3 real prompts before showing the rail (omitted in narrow mini chat).

### Why preserve layout capacity instead of measuring visible work-status cards

Measuring the containing row prevents visibility from altering its own fit; eligible panels stay mounted for transitions, the right slot reserves width under the context panel, and overflow panels fall back to overlays.

### Why hold stopped-space loads instead of timing out

Session messages live inside the space, so stopped or unreachable spaces hold loading and show their placeholder until space recovery or reauthentication retries them.

### Why blink loading rows instead of pulsing continuously

Hydration skeletons use the shared 1 s blink (`useWaitingBlink`) and pause animation when the desktop composer expands.

### Why enforce a 1 px minimum scroller width

Zero-width rows lose scrollable height and their saved scroll position.
