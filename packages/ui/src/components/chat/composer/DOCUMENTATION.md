# Composer

The chat composer: the prompt language, the editor that renders it, and
everything between typing and sending.

`ChatInput.tsx` composes the `input/` hooks and render functions. Selection,
draft lifetime, reference preparation, queue capture and submission each have
one state owner there. Agent commands, skill/resource expansion and sends use
the Canonical Client; file access and tracker notifications use Host services.
Queued configuration is captured before delivery, and submission retains its
runtime-switch revision across asynchronous preparation. Document mentions are
prepared before consuming a draft, so a failed read leaves the draft intact.
Pasted-image path citations persist through the workspace Host upload service,
not through an agent SDK temporary-file endpoint.

Native `/btw` questions use the parent's selection and return ephemeral records,
not independent sessions. Their pending composer key is UI draft identity only;
record IDs never drive canonical session model lookups. Per-BTW SDK-session
model, agent and permission overrides are not supported by the native contract.

`ChatInput.tsx` (one directory up) composes the hooks and render helpers in
`input/`. Those modules hold the composer's state and event handlers and wire
the language, editor, attachment and submission modules together.

`ChatContainer.tsx` keeps one `ChatInput` mounted while a new-session draft
becomes its first session. Draft-only UI first fades for 120ms while the editor
stays in place. The parent then moves the editor to its final session position
with a 180ms transform-only FLIP animation. Reduced-motion mode skips these
transitions. `session-ui-store.ts` marks sessions materialized from a submitted
draft, so selecting an existing session while a draft is open switches without
animation. Do not restore separate draft and session composer branches:
remounting the editor loses focus and interrupts the transition. Keep the
existing mobile fixed-position rules unchanged.

The compact new-session welcome owns a bounded vertical scroll area above
the composer. Its title and starter chips share one non-shrinking group with
automatic block margins: centered when it fits, top-aligned and fully
scrollable when large text or a short viewport makes it taller than the space.
Keep the composer outside that area and retain the `oc-draft-center` keyboard
motion hook.

`ComposerFloatingPanel` is the shared frame for `BtwPanel` and
`QueuedMessageChips`. They mount inside the composer form, outside both the
full editor and collapsed mobile pill, with one absolute `bottom-full`
anchor, input-column width, gap, and glass surface. Appearing, disappearing,
or collapsing a panel does not resize the transcript or composer.
The frame also owns the header row through its `header` and `compact` props;
callers supply controls and content, not their own header padding.

`SessionSuggestionChip` is not a frame: it renders as the composer's own top
row, inside the box and inside the mobile pill, so the surface stays one
shape. Visibility priority is BTW, then a nonempty queue, then suggestion.
Every BTW frame, including its collapsed strip, creation state, and pending
draft, hides the other two. Composer content also hides suggestion;
new-session drafts hide both queue and suggestion. Hiding the queue does not
pause its delivery.

The queue header toggles an `aria-expanded` disclosure with the current count.
Its open/closed state is one persisted preference in `useUIStore`
(`messageQueueExpanded`, open by default), shared by every session and
surviving session switches and reloads.
The expanded list retains its drag sensors, ordering, edit, send, and remove
actions, and clamps to available space above the composer. It receives the
composer's main-session queue target instead of resolving the global selection,
so embedded chat columns address their own queue.

The shared frame measures its height and gap into the chat column's
`--chat-floating-panel-clearance`. The floating status row and
`ScrollToBottomButton` translate upward by that amount, the transcript's tail
spacer grows by it (so the frame never covers the last rows), and the column
carries `data-floating-panel` while any frame is mounted so the recap hint
hides instead of landing over the transcript. Unmounting clears the offset
and the marker; resizing or collapsing the frame updates it.

## Floating composer

In a normal session view the composer slot is an absolute layer over the
bottom of the transcript (`ChatContainer`), and the input box is glass
(`oc-glass-composer`). The draft screen and the expanded editor keep the slot
in flow. A `ResizeObserver` on the slot writes its height into the chat
column's `--chat-composer-inset`; the timeline's tail spacer reads that
variable plus a fixed gap, so the last row always ends above the composer.
The variable is written straight to the DOM, so composer growth never
re-renders the timeline: the list's own footer observer extends the content
and the scroll hook's pinned-end observer keeps a reader on the end. The
mobile keyboard choreography is unchanged: the form inside the slot is still
the keyboard mover and the column shrinks around it at settle.

### Session mode selector

The composer presents a single searchable mode dropdown (Main, Plan, Vibe, Goal) with Radix tooltips and keyboard filtering:
- On desktop, the mode trigger sits immediately after `ModelControls` in the footer's right-aligned action group, occupying the visual layout slot vacated by the retired agent picker (rather than nesting inside `ModelControls`).
- On mobile, it mounts to the right of `MobileModelButton` inside `mobileModelRow`.

In draft sessions, transient mode selection and any typed objective are held in `NewSessionDraftState`. When submitting a draft with Plan or Vibe selected, the composer applies `mode.set` through `canonicalClient` immediately after `materializeOpenDraftSession` creates the session, before dispatching the initial prompt. Submitting with Goal selected invokes native goal creation directly via canonical session control, initiating the goal run without dispatching a redundant prompt turn.

For established sessions, the dropdown selection reflects the authoritative `RuntimeSession.mode` snapshot and subsequent `session.updated` events; local selection state is never maintained independently. Selecting Main, Plan, or Vibe while idle issues `mode.set`, whereas selecting Goal opens the native objective dialog. Mode controls remain disabled while a provider run is active. Plan mode availability is governed by workspace `ModelCatalog.planRoleAvailable` from the OMP resolver; when unavailable, Plan is disabled with a tooltip directing the user to OMP settings. The composer reads that catalog for its session's own directory, and `modelRoles` is one record in the shared agent directory, so a Settings role write invalidates `planRoleAvailable` for every workspace: `refreshDirectoryCatalogs` re-runs the directory bootstrap lane for every initialized directory, not only the one the Settings page describes.

Active goal display and lifecycle management are retained by `SessionGoalRow` and `SessionGoalDialog` (objective, status, token budget, pause, resume, and drop). The standalone `SessionGoalButton` and inline objective counter are retired in favor of the unified mode dropdown.


Glass does not nest: a `backdrop-filter` element is a backdrop root, so a
glass child only blurs its parent's content. Popups therefore anchor to the
wrapper outside the box, and the dictation overlay (`.oc-dictation-overlay`)
never stacks glass on glass: a CSS rule in `design-system.css` hides the
composer's own contents while it is up, leaving the box as the single glass
surface on desktop and the overlay itself on mobile.

## Layers

| Directory | Owns |
|---|---|
| `language/` | What the text *means*: `@` references, `/` and `#` tokens, markdown, and which picker a caret asks for |
| `editor/` | The CodeMirror view that renders the language and owns the caret |
| `state/` | Composer-local lifecycle state: ArrowUp/ArrowDown browsing, draft stash/restore, mobile shell, popup placement, draft targeting |
| `comment/` | Mobile comment mode: quoted-selection state, its scope ownership, and the shell that replaces the composer while a comment is written |
| `submit/` | Turning what the user has into what gets sent. `guestCommands.ts` routes an extension's slash command (`contributes.commands`) before anything is sent: `/name args` never reaches the model, the extension resolves it into a chip |
| `attachments/` | Files: paths, drop payloads |
| `ui/` | Presentation. `ComposerAttachmentControls` lists files, GitHub, Linear, then guests with `contributes.attach`. `"panel"` opens the rail. `"dialog"` opens `GuestAttachDialog` with that guest iframe and `ready.surface: "dialog"` (loading `attachEntry` when the manifest declared one). `host.attach` writes the composer chip. Clicking that chip reopens the guest with the chip as `ready.item`: dialog guests get it as a prop, panel guests through `lib/guests/item-store.ts` and the rail. Message and session actions (`contributes.actions`) travel the same two roads with a `GuestMessageItem` / `GuestSessionItem` (`lib/guests/dialog-store.ts` `openGuestWithItem`); the dialog they open lives in `layout/GuestHosts.tsx`, not here, and an `attach` from it closes it through `handleGuestAttach`. The chip keeps the guest's opaque `data` (also on the `guest-issue` / `guest-pr` context part metadata and the session `LinkedGuestIssue` snapshot) so it comes back byte-identical; it is never part of the context text. Mobile skips that list. |
| `text.ts` | How inserted text meets the text already there |
| `largeTextPaste.ts` | Detect large plain-text pastes and build virtual `.txt` files |
| `largeTextPasteOffer.ts` | Ask-toast offer id begin/resolve (supersede + double-apply guards) |

`ChatInput.handlePaste` owns paste orchestration: URL-over-selection markdown
links, clipboard files, and large plain-text pastes. Pasted, dropped and picked files
share `attachFilesWithCitation`: every file attaches and is cited in the draft
as `[name]`; images get a generated unique name first, other files keep their
own name and are cited only after they attached. Pickers allow all file types;
binary formats no model reads stay local chips and become path notes at Send. A copied file's filename text
is suppressed so only the citation lands in the draft.

File inputs and drops use browser `File` objects, including native mobile
picker results. Internal file-tree drops insert a project-relative `@` mention.
The same attachment store owns local reads and restored message files across
web/PWA, Electron, hosted mobile, and Capacitor; unfinished reads are canceled
when their captured draft changes. Guest attach and reference pickers keep
their existing context-chip contracts.

Large pastes (about 2,000 characters or 25 lines) follow the composer setting
`largeTextPasteBehavior` (`ask` / `attach` / `inline`). Attaching creates an
in-memory `text/plain` file named `pasted-context-N.txt`, inserts a bracket
citation, and sends it through the same attachment pipeline as a manually
picked `.txt` file. Ask-toast actions read live composer/attachment state so
typing or other attaches between paste and choice stay consistent. Short text,
images, and URL wraps keep their existing paths.

## The prompt language

`language/` is the single source of truth for composer syntax. Everything that
needs to know what a token means — highlighting, send-time resolution, and the
autocomplete triggers — goes through it.

**This is the invariant that matters most in this module.** Before it existed,
the `@` rule was written four times with divergent cleanup and the `/` rule
three times with different valid character sets, so a token could be painted as
a reference and then not resolve as one. Adding a construct meant finding every
copy.

- `mentions.ts` — `@` references. The `start..end` span is the reference
  itself and is what gets highlighted; in `see @a/b.ts,` the comma is sentence
  punctuation, not part of the file being referenced. Mentions are plain
  editable text: deleting a character edits the token and reopens the mention
  picker, the same way `/skill` tokens behave — not an atomic delete.
- `prefixTokens.ts` — native `/command`, `/template`, and `$skill` names, including grouped relative slash names. Scanning is deliberately generous; catalog membership, not syntax, determines the highlighted identity. An unknown `/token` stays prose. Legacy `#snippet` syntax is not interpreted.
- `triggers.ts` — exactly one picker is active, with precedence `command > skill > mention`. Native templates share the leading-slash command palette; comment-only fields offer a leading-slash template picker.
- Expansion and argument substitution are worker-owned. `api/fileResourceExpansion.ts` forwards raw input to the shared native command-then-template pipeline once, preserving canonical agent/model bindings and authoritative command/template/text classification.
  Goal preparation reuses its delivery expansion; queued primary/additional text carries capture provenance so native output is not expanded twice.
  Comment fields support leading `/template` invocation before context capture; quoted code remains verbatim and failed expansion restores the submission.
- `tokenize.ts` — one pass producing every highlight range. Adding a construct
  to the language means adding it here, once.

## The editor

`editor/` wraps CodeMirror. The document is a plain string: `getValue()` is
exactly what gets sent, so nothing downstream serializes a rich document model
back into a prompt.

The document is not, however, the string it was given: CodeMirror normalizes
line endings, so a `\r\n` pair becomes one break and the document ends up
shorter than the inserted string. **Never derive a caret position from the
length of text you are inserting** — a caret past the end makes `dispatch`
throw, the transaction never applies, and the un-normalized text stays in React
state to crash again on the next restore. Every edit that moves the caret goes
through `replaceWithCaret` (`editor/documentEdits.ts`), which measures the
change instead of the string.

The composer previously painted a transparent `<textarea>` over a mirror
`<div>`. That restricted highlighting to styles which do not change glyph
advance width — colour, background, underline — because anything else made the
mirror drift out from under the caret. Bold and italic were impossible, and the
overlay was disabled outright on mobile, where wrapped text drifted anyway.
**Those constraints are gone**; adding a width-affecting style is now a
question of design, not of feasibility.

Selection rendering: every device runs CodeMirror's `drawSelection()` — it
keeps typing on the drawn-selection code path, and removing it makes
CodeMirror enforce cursor association on the native selection, which iOS
answers with severe input lag. **That much is not platform-specific and must
not be undone.** What differs is who paints the selection, and
`composerSelectionExtension` (`editor/theme.ts`) picks that per platform.

When CodeMirror 6.43.9's iOS predicate does not match,
`composerNativeSelectionExtension` layers over `drawSelection()`: it re-shows
the native selection, and — only while a range is selected — the native caret,
hiding the painted layers those replace. The native selection is the one that
shows for two reasons: the painted layer sits behind the content, so tokens
with their own background (inline code, fences) cover it completely; and the
platform's selection drag handles attach to the visible native selection and
take their colour from the caret, so a transparent caret means invisible
handles. The range-only caret scoping is load-bearing — a native caret visible
while typing makes the browser re-render its caret UI after every keystroke,
felt as severe input lag.

When CodeMirror 6.43.9's exact iOS predicate matches,
`composerIOSSelectionExtension` leaves selection-handle geometry and appearance
to CodeMirror. CodeMirror puts the handles in `.cm-selectionLayer`, normally at
`z-index: -1`; the extension raises that layer above the content so opaque
token backgrounds cannot cover them, and leaves it transparent to touch.
The handle dots extend 8px past their range; matching scroller padding and
negative margin expand the clip area without moving the text or changing the
composer height. iOS still paints its taller system selection overlay even
when CSS makes `::selection` transparent. The extension therefore suppresses
CodeMirror's synthetic selection rectangles on iOS while leaving its handles,
cursor path and `nativeSelectionHidden` facet active. Otherwise the grey system
highlight and themed rectangle overlap with visibly different heights.
Do not add a second custom layer or custom handles here: overlapping translucent
rectangles make selection darker at their seams and imitated handles drift from
the geometry WebKit actually manipulates. What iOS avoids is installing the
native-selection workaround above: explicitly restoring native paint and caret
makes WebKit re-measure them after every decoration redraw, and the composer
rebuilds every decoration on every keystroke. That cost is felt worst during
IME composition.

The non-iOS native selection uses `--interactive-selection` directly, including
its authored alpha, with `--interactive-selection-foreground` for selected text.
Do not dilute it again or substitute the primary action color. Both composer
caret paths follow the elevated field foreground; the file editor/terminal cursor
color may belong to a different background. The iOS system overlay owns its visible selection fill.

The content element keeps the existing correction policy: on in the mobile UI,
off elsewhere. CodeMirror also reads the attribute and reverts Apple and
Android's insert-period-on-double-space only when its value is exactly `off`.
`editor/autocorrect.ts` uses the HTML standard's
[ASCII case-insensitive `autocorrect` keywords](https://html.spec.whatwg.org/multipage/interaction.html#attr-autocorrect)
to keep desktop word correction off while avoiding that CodeMirror-only
revert. Its platform checks deliberately match CodeMirror's own browser flags.

`composerLanguage.ts` retokenizes the whole document on every change. The
composer holds a prompt, not a source file: it is short enough that a full pass
is cheaper and far simpler than incremental mapping, and it keeps the editor
and the send path reading the same grammar.

## Ordering rules worth knowing

- `editor/ComposerEditor.tsx` forwards a click on the composer's padding by
  focusing the view *before* setting the selection: CodeMirror reveals its
  drawn caret through a class it only writes while applying an update, so the
  selection has to be the update that follows the focus.
- `submit/buildOutgoingMessage.ts` flattens queued messages, the composer text,
  context drafts and linked references into the local outgoing-message shape.
  The oldest queued message becomes primary. Every attached context item
  (inline comments, terminal selections, browser annotations, PR context,
  linked issue/PR) retains local text and structured metadata built by
  `lib/messages/contextParts.ts`. Canonical prompt capture formats this
  context before delivery. Canonical transcript text parts carry validated
  session mention identities, preserved by Agent Service projection across
  streams and native history. PR instructions precede the PR diff.
  The same module's `buildComposerContext` captures that context when a message
  is **queued** instead of sent: the chips leave the composer with the message
  (as `QueuedContextPart`s on the queue item), the server delivers them through
  `queuedContextToParts`, and editing the queued message puts them back.
  A queued message is placed as captured — its
  mention, file mentions, and skill instruction were resolved when it was
  queued, never at delivery — and its context follows it before the next
  queued message.
- Linked issue and PR resolution uses the board's default scope for the
  session's folder (`useReferenceScope` in
  `components/references/useAttachReferences.ts`, over `useBoardRepository`):
  the folder itself when it is a repository, or every repository under it when
  it is not. In a multi-repo folder the picker lists them together and attaches
  each item through the repository it was listed from; a pasted link is read
  through the repository whose remote names it (`useFolderOfRepository`), else
  one on the link's host (`linkReadContext`). A folder that is a repository is
  never scanned for others.
- `sessionReferences.ts` follows canonical history cursors until a linked
  message is found or history is exhausted. Missing, unreadable, and failed
  reads remain unresolved rather than becoming session-only references: the
  link stays as text and the existing paste/send warning reports it. Reads
  stop if the active runtime changes between pages.
  Web/PWA and Electron use the shared Host gateway; hosted mobile and
  Capacitor use the same shared UI and configured Host gateway.
- Extension slash commands are routed first (`submit/guestCommands.ts`,
  entries from `useGuestCommands` minus every name the composer already
  knows, so an extension can never shadow a built-in, an OpenCode command, or
  a skill). The command text is cleared and `runGuestCommand`
  (`lib/guests/run-command.ts`) asks the extension: the rail pane if it is
  mounted, otherwise a hidden headless `PluginPane` that `GuestHosts` mounts
  for the call. A returned chip lands through
  `useInputStore.setPendingGuestIssue`, the same slot a panel's `attach` uses;
  `null` is an info toast; an error or 20s of silence restores the text and
  shows an error toast. Queueing runs it instead of queueing, like a local
  command. `CommandAutocomplete` lists the same entries with the extension's
  name as their badge, and the language highlights them as known `/tokens`.
- OMP slash builtins come only from the workspace command catalog's
  `builtinCommands`. The composer loads that catalog for typed commands as well
  as the palette, which synthesizes builtin rows independently of disk templates.
  Send and queue planning preserve builtin identity; dispatch uses the session
  `command` control and displays returned output as a notice, without consuming
  attached context or submitting a prompt. Local actions keep precedence:
  `/compact` uses the dedicated compact control and compaction projection.
  File commands and prompt templates keep their native expansion path.
- Local slash commands are planned by `submit/slashCommands.ts` before any
  attached context is consumed. Commands that act on session or UI state
  (`/undo`, `/redo`, `/compact`, `/timeline`, `/handoff-review`) take only
  their command text and leave comments, files, and linked context attached;
   magic prompt commands send that
  context with the prompt they produce. Session actions are planned only when
  a session exists, so typing one into a new-session draft stays on the normal
  send path. A local command is never queued as text: queueing runs it
  instead. A failed prompt command restores everything it consumed: text,
  confirmed mentions, files, comment drafts, and pending synthetic context.
- `state/useComposerDraft.ts` — a draft belongs to a (runtime, directory,
  session) identity. Writes are debounced while typing but forced at every edge
  where the page may stop running, because a pending timer is not a saved
  draft. Two orderings are load-bearing: the debounced write is skipped once
  while a draft is being restored, and a deleted draft's empty signature is
  recorded before a queued write could resurrect it.
  Retargeting the same new-session draft, or moving the same session to another
  directory, carries text, attachments and linked references to that identity.
  A different draft id, session or runtime keeps its own content. Confirmed
  file mentions do not carry across directories. Disabling draft persistence
  keeps these transitions in memory without durable writes.
  Fork replay text and files arrive in `input-store.pendingComposerRestore`,
  addressed to the fork's runtime, directory, and session. The hook consumes
  them after loading that identity's draft and adds missing attachment citations
  so restored files participate in sending. Selection alone is not enough:
  the deferred chat column can still show the source composer. Ordinary
  pending text insertions keep their existing path in `ChatInput`.
  The hook also selects the attachment draft before paint. `input-store.ts`
  owns its in-memory files and scoped send recovery, documented in
  `packages/ui/src/sync/DOCUMENTATION.md`.
- `state/useDictationOrigin.ts` — a dictation belongs to the draft that was on
  screen when recording started. The transcript arrives later, after the user
  may have switched sessions in the one mounted composer. `ChatInput` records
  the origin from `ComposerDictation`'s `onStart`, and a transcript whose
  origin is no longer the rendered draft is appended to the origin's draft
  through `restoreDraft`. It is not inserted or sent in the visible session,
  including for **Insert and send**, and a toast says where it went.
- `state/useDraftTarget.ts` presents project and worktree choices. The list can
  omit a restored or bootstrapping worktree, so it must not reset the draft
  destination. The session UI store owns recovery when the host confirms a
  directory is missing. On cold launch, the store keeps the saved project
  binding for a matching directory even before worktree discovery completes.
  The hook owns advisory dirty state and clears it
  when the target changes so a warning never names a previous branch.
  The selected directory's shared Git status updates and index revision both
  trigger dirty rechecks, including unstaged editor saves and successful commits.
  Other directories do not trigger rechecks; failed reads preserve the warning.
- `ui/DraftTargetSelectors.tsx` owns the controlled project/worktree picker
  state and registers its application shortcuts locally. The desktop project
  picker is a searchable popup: it ranks the current projects with
  `rankByQuery` over display label and path, keeps the query and the active
  result as transient local state that resets on every close, and commits
  through the existing project-change flow only on explicit activation.
  Filtering changes the result area below the anchored input without moving
  the search field. The worktree picker remains a Select; mobile keeps its
  bottom sheets. `ProjectPickerSheet` shares the mobile project list and
  transient search state with the Settings selector. Settings passes its own
  directory selection callback, so choosing a project there leaves chat in
  place. Both callers use the same ranked label/path search and project icons.
  The selectors only consume their shared prefix while the
  draft target UI is mounted.
  Keyboard selection returns focus to the current form's composer, including
  when the selected value is unchanged.
- `input/createComposerKeyHandler.ts` maps Ctrl+N/P to the active command, skill, snippet, or
  mention picker after its IME guard.

## Input recall ownership

Prompt recall has two owners on purpose.

- `packages/ui/src/stores/useInputHistoryStore.ts` owns the persisted source of
  truth. It keeps the runtime-scoped global bucket and the runtime + directory
  + session bucket, each capped by the configurable input-history limit. That
  setting defaults to 40 entries. Recall reads the current session's bucket by
  default; the Chat setting can widen it to every project on the runtime.
- `state/useMessageHistory.ts` owns only keyboard traversal through whichever
  bucket the composer was given. Moving away from a position stores the
  composer's current text and attachments as an overlay for that position, so
  the live draft and any edit made to a recalled prompt survive a round trip
  through history. Overlays never rewrite stored history; sending resets them.
- `input/useComposerDraftHistory.ts` applies the recalled text and attachments to the composer and
  places the caret.

In session scope the composer merges two sources, oldest first: the visible
transcript's user prompts (`useUserMessageHistory` in `sync-context.tsx`), so
sessions that predate the persisted store still recall, and the persisted
session bucket, which adds attachments and keeps prompts a revert hid from the
timeline. A prompt present in both collapses to the persisted entry. Global
scope reads the persisted runtime bucket only.

## BTW composer

`/btw` opens an in-memory side panel beside the composer. An empty command
opens the question draft; `/btw <question>` asks immediately. **By the way…**
opens the draft with selected text formatted as a quote. Answers stream into the
panel, and cancelling stops the active question. These questions create no
session and never enter the main conversation's transcript or history.

The panel has transient per-parent UI state only. Its draft uses the same
composer, but does not inherit a session model, agent, permission mode, history,
files or references. Escape discards an unsent draft or collapses a panel with
an answer; it does not send a question or affect the main run. A runtime change
invalidates a pending send. The stream and cancel controls use the active
session's existing canonical event/control transport; no session is created.

## Mobile

`state/useMobileComposerShell.ts` and `state/useMobileViewportPin.ts` are
mostly not state machines but corrections for specific platform behaviors:
mobile browsers dismissing the keyboard before a tap's click lands, iOS
refusing programmatic focus outside a gesture, WebKit leaving the layout
viewport panned after the keyboard hides, overlay chains handing off through a
frame where nothing is open.

Typed text and salvage text shown after a failed dictation use the same measured
line and screen-height limits. Once the viewport reports usable space, content
scrolls inside the composer so the failed-dictation action row stays inside the
chat screen. A transient non-positive viewport measurement keeps the existing
line cap until the next resize instead of collapsing the editor to zero height.
The salvage reader follows the end only while already there; rewrapping text
keeps a reader who scrolled up in place. Expanding the composer releases this
height floor and uses the existing fullscreen layout.

Their timing and focus invariants live in this document. Platform behavior needs
verification on real hardware.

`state/mobileComposerMorph.ts` plays the pill ↔ composer swap as a FLIP morph
in the native iOS shell only. The swap commits synchronously (`flushSync`); the glass box
(`data-composer-box`) is then frozen at its old height and animated to the
new one (WAAPI) with its rows anchored to the bottom edge, so the footer and
model/agent rows stay where the pill's rows were; the prompt
(`data-composer-morph-prompt`: the pill's text line or the editor block)
travels from its old position to its new one, gained editor lines unfurl
beneath it, and footer controls that exist only expanded fade in over the
second half. The floating composer slot (`data-composer-slot="floating"`, in
`ChatContainer`) is pinned for the tween at the height the transcript should
see — the new one on expand, the old one on collapse — so its
`ResizeObserver` publishes one final inset instead of chasing frames. The
status row, recap hint and scroll-to-end button share one zero-height anchor
on the slot's top edge (`data-composer-riders`, class `oc-composer-riders`):
the keyboard choreography slides it as a mover and the morph moves it with the
box's top edge through the individual `translate` property, so nothing above
the composer jumps when the slot resizes. The
motion starts on the `oc:keyboard-anim` event for its direction, runs on the
shared keyboard timing (`lib/mobileKeyboardTiming.ts`) the composer slide
also uses, and ends on `oc:keyboard-settled`; a fallback timer runs it alone
without a keyboard. The transcript rides it through
`lib/scroll/keyboardFollowGlide.ts` (owned by `useChatTimelineScroll`): the
morph announces `oc:composer-morph` (`hold` with the slot's height delta,
`glide` and `release` when it runs without a keyboard), the glide holds every
automatic end write while a transition runs, lets the geometry land in one
step, and drives scrollTop on the same curve. Mobile browsers, Android and
reduced motion keep the instant swap.

## What a context row opens

A review comment row's head opens what the comment was written on, through
`components/comments/useOpenCommentSource.ts`; on the phone, where a tap on
the row edits the comment, the collapsed row's label is that opener. A comment
on uncommitted changes opens the file at its line (the Files drawer on the
phone). A comment on a commit, a branch comparison or a change request opens
that diff at the line, because the file on disk is another version. A comment on
an earlier agent turn opens that turn's diff the way a turn's changed-file chip
does; one on "Last turn" names no turn and gets no opener. The quoted code keeps
its own behaviour: only a chat quote's reveals its source.

The opener is withheld where the place cannot be shown: a branch comment while
another branch is checked out, and any comment
in the mini chat window, which has no file or diff viewer. A plan comment keeps
no opener: its label is the plan document, which may not be a file yet.

## Mobile comment mode

On mobile, "Comment" on a text selection does not open a floating input. The
selection menu (`TextSelectionMenu.tsx`) hands the quote to this column's
composer through `comment/MobileCommentComposerContext.ts`; `ChatContainer`
creates one controller per column so an embedded column's selections never
comment into a sibling. Desktop keeps its floating input in the selection
menu; only the mobile path changed.

`comment/mobileCommentDraft.ts` owns the lifecycle. The scope (runtime,
directory, session) comes from the visible composer's inline-draft target,
including an expanded or pending BTW composer. A collapsed BTW uses the main
composer's target. The hook publishes that scope before paint; the selection
menu supplies only the quote. The scope is captured when the comment opens and
is the only place the quote may land: attach writes a `chat-quote` draft into
`useInlineCommentDraftStore` at the captured target, never the currently
active session, and a scope change closes the comment instead of re-targeting
it. Attach also refuses at the boundary unless the authoritative scope still
matches the captured one. Every mutation carries the generation of its open,
so a repeated attach or a dictation transcript that arrives after cancel or a
reopen is rejected; `insertAndAttach` checks the generation once for both
steps, so a stale dictation completion neither writes text nor attaches the
newer comment that replaced its own. Attach is once-only; the comment text
itself is optional. The controller closes only after the inline-draft store
accepts the write. A size-limit rejection keeps the quote, typed text and any
inserted transcript open for editing or retry, with a localized error toast.
A stale runtime closes the comment without writing to the new runtime.
Desktop's floating comment input also remains open when the store rejects
an attachment, using the same localized error.

`comment/useMobileCommentComposerMode.ts` is ChatInput's seam: subscription,
scope ownership, and the attach/cancel transitions, flushed inside the tap and
followed by `useMobileComposerShell`'s `expand()` so the restored composer is
focused while the gesture is still live — the only focus iOS raises the soft
keyboard for. The opening tap does the same in reverse: `flushSync` mounts the
shell and its `useLayoutEffect` focus runs inside the gesture. `ChatInput`
swaps the normal composer (pill or expanded, plus its chips and footers) for
`comment/MobileCommentComposer.tsx` while the comment is open — the normal
draft is hidden, not cleared, and comes back unchanged — and keys the shell by
generation so a replaced open remounts it with fresh dictation callbacks.
Every send path (submit, queue, primary action) is inert during comment mode;
the form submit attaches.

While the comment is open, the selection menu keeps the quoted range painted
through its existing highlight overlay (rAF on scroll/resize, no polling); the
Range lives in that menu component only and is released when the comment
ends or the message unmounts. A desktop inline comment moves to the next menu
of the same message instead (see the message module's invariants).

Voice: the comment shell mounts its own `ComposerDictation` whose insert
callbacks target the comment draft (insert-and-send attaches; it never sends).
While it is mounted, the composer's wrapper-level dictation engine is not —
two engines would both answer the global `openchamber:dictation-toggle`
event, and a transcript meant for one editor must not reach the other. A
recording in flight when comment mode opens is discarded by that swap.

The comment editor reuses `ComposerEditor` with `dataChatInput="comment"` so
the `data-chat-input="true"` helpers (`focusChatInput`, shortcut guards) keep
meaning "the prompt editor".

### Why the Dictate quick action waits for its draft and starts through the mic event

The app icon's Dictate action (a native shortcut request, never a link) opens
a new-session draft and leaves `input-store.pendingDraftDictation`, addressed
by that draft's id. `usePendingDraftDictation` starts recording from the
unpinned composer only once it renders that draft: the request is set in the
same turn the draft opens, so the composer can still be showing the session
the user left, and recording there would make that session the dictation's
origin. A request is taken once, and only by the composer showing its draft; a
draft the user leaves before it renders never records. It sends the mic
button's `openchamber:dictation-toggle` event marked `startOnly`, so it goes
through the same capture owner, permission prompt and settings checks as a tap
on the mic instead of a second way into `useDictation`, and it never confirms
or sends a recording that is already running.

## Testing

Tests cover the language, submit assembly, path and drop handling, text splicing,
large-paste detection, paste-offer invalidation, input-history traversal, the
mobile comment lifecycle, and the CodeMirror language extension at the
`EditorState` level. The mobile comment hook also has a Happy DOM integration
suite for the mounted composer's target, stale callbacks, and failed attaches.

Rendering, focus, keyboard behavior, IME and WKWebView are **not covered by
tests** and are verified by hand. That includes ArrowUp and ArrowDown recall,
caret placement after recall, restored drafts, and any edited-entry overlay.
Do not report a change to them as validated on the strength of type-check and
unit tests.

Run tests per file (`bun test <path>`): `mock.module` is process-global, so
suites that install module mocks are order-dependent.

## Enter preference

`keyboardPolicy.ts` owns the submission decision. On mobile, Enter and
Shift+Enter insert a newline regardless of synced settings or CodeMirror's
deferred Shift modifier. Ctrl/Cmd+Enter remains available for external keyboards;
Send and Queue buttons retain their normal behavior. The Enter-to-send setting
and its search entry are hidden on mobile without changing the desktop preference.

The expanded desktop composer always inserts a newline with Enter, including
Shift+Enter, and sends with Ctrl/Cmd+Enter; it ignores the Enter-to-send preference.

Outside mobile and expanded mode, desktop Enter sends by default, and
Shift-modified Enter does not send until the Chat setting is changed.
An explicit choice controls Enter and Shift+Enter there;
Ctrl/Cmd+Enter sends in either configured mode.
