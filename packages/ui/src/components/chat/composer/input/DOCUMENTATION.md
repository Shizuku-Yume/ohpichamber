# Chat input composition

## Ownership

This directory owns `ChatInput` composition, local state, event handlers, and
rendered form/dialogs; parent composer directories own prompt language,
editor, attachment conversion, and outgoing-message builders. `ChatInput`
connects typed domain slices so each hook selects only the fields it reads
without extra runtime dependencies or subscriptions.

## Invariants

- In an existing session, the displayed model (pending pick, active turn,
  directory snapshot, then preferences) is distinct from an explicit switch.
  An explicit model or effort pick is captured before asynchronous work and
  consumed only on acceptance of that exact pick. Automatic restoration and a
  pinned tab's cached settings never arm a switch. A root prompt never infers
  an agent from saved settings. OMP persistent effort requires live support
  for the selected model, not a cached capability.
- Follow-up actions read canonical `awaiting_input` status. Queue entries alone
  never enable Send; host-owned entries cannot contribute attachments or send
  options.
- Hook order and effect ordering are fixed, including draft restoration before
  pending text consumption. Text store, editor view, refs, and stable handlers
  share `ChatInput`'s lifetime; render helpers add no wrapper components or DOM
  layers, and the file picker stays mounted outside pill/full-editor branches.
- Submissions capture target, selections, effort revision, and recovery state
  before async preparation so later switches cannot redirect sends or failure
  recovery.
- `useComposerSending` publishes both outgoing handler refs; external submit
  requests run after draft restoration, and dictation handles only recorded
  transcripts.
- Abort prompt ownership follows the outgoing session; abort acknowledgement and
  shortcut reach belong to controls, and file-drop eligibility belongs to drop.
- New Chat drafts key on `NEW_CHAT_DRAFT_DIRECTORY` while their prepared
  directory resolves so early keystrokes cannot lose or strand text.
- Draft restoration precedes pending-input consumption. Deferred focus is
  replaceable and cancelled when history search opens; pinned chats focus only
  when already active.
- Input handlers read the live document before React renders the previous key.
  IME composition (including WebKit's `keyCode` 229 fallback) bypasses
  autocomplete interception. Picked commands insert directly via touch
  `pointerup` without breaking composition; Enter submits directly when the
  typed command matches the highlighted row, while Tab and partial matches
  complete.
- Shell-mode entry (`!`) consumes its trigger in the same transaction across
  keyboard and paste paths so subsequent caret writes do not read stale text.
- Empty-composer ArrowUp recalls the last non-scheduled queued message via the
  Host atomic take. Local slash commands run before attached
  context is consumed; session action and builtin control commands keep draft
  text, mentions, and persisted drafts intact until accepted, clearing them only
  if the user has not switched drafts or typed mid-flight.
- New worktrees stay pinned while their list refreshes; target dialogs keep the
  project they opened for across draft changes.
- Attachment and reference callbacks bind to their starting draft so late
  completions never mutate a switched-to draft; failed references leave no empty
  chip.
- File intake reserves a citation before inserting text, follows converted
  filenames, and cites rejected files only after attachment succeeds. Sends and
  queue writes wait for pending intake to settle.
- Draft text and attached comments decide which files leave on Send (including
  annotation screenshots). Deleting a citation omits its file while undo
  restores it; missing names survive reload as unavailable chips.
- Mentioned documents and images convert at send/queue time; queue capture
  resolves confirmed mentions, snippets, and context against what the user saw.
- Session-link and reference resolution writes synchronously to refs so an
  immediate send sees them; concurrent resolutions cannot overtake each other,
  and unreadable links remain literal text.
- Shared-page keys pass only to server intake and never remain in queued or sent
  text; pasted shared pages replace selections directly rather than wrapping as
  Markdown links.
- Failed sends and failed queue writes restore consumed text and context under
  their captured owner while preserving newly typed text and attachments.
- Queued edit restores via atomic take: text lands in durable draft storage
  before async attachment reads, re-read attachments reuse `attachment://`
  `serverPath` without re-uploading, restored files attach under the target draft
  identity, and mobile expands from pill to editor before focusing. Send-now
  passes a captured null agent explicitly as `null` (root selection), never
  `undefined`; queued goals (objective and token budget) re-arm on edit or
  send-now. Older queue rows without preserved originals restore partially and
  notify the user.
- Questions holding a turn require inbox delivery (`awaiting_input` / steering)
  to avoid deadlocking the queue; shell and local action commands do not defer
  them.
- Comment mode's only submit attaches the comment; normal sends and queue
  actions stay inert, normal draft state stays untouched, and comment dictation
  never writes to the normal draft.
- Dictation belongs to its starting draft, commits composed text to draft state
  before submission for failure recovery, and releases submit holds on all exits.
- Mobile panel state publishes before blur so keyboard dismissal does not
  collapse the editor beneath the sheet; mobile dictation and model-sheet hosts
  stay outside pill/editor conditionals so morphs never interrupt recordings or
  hide sheets. Salvage text height clamps to editor and screen bounds.
- Large-paste choices bind to their original draft and read live text/attachments
  when resolved; explicit choices restore post-insertion selection after focus.
  Unmounting a focused composer disables native image commits for the next
  focused field.
- Programmatic text restoration suppresses typed-token pickers; completions mark
  themselves before synchronous callbacks, and caret edits apply text and
  selection in one transaction.
- Native first-message requests wait for target project defaults, append to
  existing drafts without auto-sending, and drop requests if the draft changed.
- Pending form and permission scope covers the column and descendant sessions.
  `btwPanel.pending` owns submission for `/btw` while queue actions stay on the
  parent; promoted `/btw` branches rekey the parent session.
- Bookkeeping references are attach-time snapshots whose failures do not fail an
  accepted send; new-session bookkeeping reads the minted ID only when the
  captured send had no session.
- Model metadata, visible-agent arrays, language registries, and controlled
  selections retain object identity across unchanged content to avoid
  rescanning catalogs or retokenizing on keystrokes.
- Goal objective character count tracks text length only while armed;
  acknowledging an abort clears the previous run's hold.

## Decisions

### Why the file picker keeps one node across composer variants

Keeping the `<input type="file">` outside pill and full-editor branches prevents
variant changes from detaching an open native picker or clearing its ref, and
memoization avoids reapplying attributes during streamed updates.

### Why optional dialogs mount on first open

Closed lazy components still load their chunks; gating dialog bodies behind a
first-open flag defers diff/Shiki bundles until opened while keeping them
mounted for exit animations.

### Why mobile composer state outlives the editor node

The collapsed pill unmounts the editor, so preset and dictation submits read
pending draft state directly while the kept CodeMirror view avoids rebuilding
on expand.

### Why queued sends return to the live edge instead of a user-row anchor

Queueing creates no optimistic user row for an anchor to claim, so queued sends
return the viewport directly to the live edge.

### Why stable callbacks are event-only

Their identity spans the composer lifetime while closures refresh each render;
calling one during render can read stale state, whereas event handlers read live
stores and editor values.

### Why hooks and render helpers share the composer instance

Keeping state and effect lifetimes together preserves editor focus, pending
work, and memoized props without shifting update boundaries.

### Why dependencies travel as domain objects

Passing typed slices lets render helpers and hooks declare only the fields they
consume without coupling to declaration order.
