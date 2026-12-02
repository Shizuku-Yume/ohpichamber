# Composer

The chat composer: the prompt language, the editor that renders it, and
everything between typing and sending.

`ChatInput.tsx` composes the `input/` hooks and render helpers. Selection, draft
lifetime, reference preparation, queue capture, and submission each have one
state owner there. Agent commands, skill/resource expansion, and sends use the
Canonical Client; file access and tracker notifications use Host services.
Queued configuration is captured before delivery and retains its runtime-switch
revision across async preparation. Document mentions prepare before consuming a
draft so failed reads leave the draft intact; pasted-image path citations
persist through the workspace Host upload service.

For `/btw` aside behavior, see [the BTW panel doc](../btw/DOCUMENTATION.md). In
the composer, `/btw` sets `btwPanel.pending`, captures an in-memory
`btw-pending:` key (never persisted to durable drafts), omits attachments,
references, and synthetic context, and suppresses `isExpandedInput`, shell mode,
mentions, and queue/top rows while active.

`ChatContainer.tsx` keeps one `ChatInput` mounted when a new-session draft
materializes into its first session: draft UI fades out (120ms), then the
parent translates the editor to its session position (180ms transform-only
FLIP; skipped under reduced motion). `session-ui-store.ts` flags materialized
sessions so selecting an existing session switches without animation. Never
split draft and session into separate remounting branches.

The compact new-session welcome owns a bounded vertical scroll area above the
composer whose title and starter chips center via automatic block margins when
they fit and scroll top-aligned when taller; keep the composer outside it and
retain the `oc-draft-center` keyboard motion hook.

`ComposerFloatingPanel` is the shared frame for `BtwPanel`, `FormDock`,
`PermissionDock`, `PlanReviewCard`, and `PromptHistorySearchPanel`, anchored
`bottom-full` at input-column width above the composer. It writes `--chat-floating-panel-clearance`
and `data-floating-panel` onto `[data-composer-bound]` so the floating status
row and `ScrollToBottomButton` shift up, the transcript tail spacer grows, and
the recap hint hides without resizing the transcript or composer.

`QueuedMessagesStrip` and `SessionSuggestionChip` render inside `composerTopRows`
above the editor. Visibility priority hides `SessionSuggestionChip` whenever the
composer has content, a draft is open, `/btw` is active or visible, the queue is
non-empty, or a blocking form/permission is open; `QueuedMessagesStrip` hides
during `/btw` or new-session drafts without pausing server delivery. Multiple
queued messages collapse behind an `aria-expanded` header backed by
`useUIStore.messageQueueExpanded` (false by default), retaining drag-to-reorder,
edit, send-now, and remove actions for the column's `parentMessageQueueTarget`.

## Floating composer

In normal sessions the composer slot (`ComposerSlot`) sits absolutely over the
bottom of the transcript while drafts and expanded input keep it in flow. A
`ResizeObserver` writes its height directly to `--chat-composer-inset` so
composer growth updates the timeline tail spacer without rerendering the
timeline.

### Session mode selector

`ComposerModeSelector` renders a non-searchable four-option menu (Main, Plan,
Vibe, Goal) with Radix tooltips and arrow-key navigation: after `ModelControls`
on desktop and right of `MobileModelButton` on mobile.

In drafts, transient mode and goal objective live in `NewSessionDraftState`.
Submitting a Plan or Vibe draft calls `mode.set` after creating the session and
before dispatching the prompt; Goal drafts create the goal directly via
canonical control without a redundant prompt turn.

In established sessions, the selector reflects `RuntimeSession.mode` and
`session.updated` events (holding an acknowledged mode across cold worker boot
until the matching snapshot lands). Selecting Main, Plan, or Vibe while idle
calls `mode.set`; selecting Goal opens `SessionGoalDialog`. Controls disable
while a run is active, and Plan disables when `ModelCatalog.planRoleAvailable`
is not `true` (shared across workspaces via `refreshDirectoryCatalogs`). Active
goal display and lifecycle controls live in `SessionGoalRow` and
`SessionGoalDialog`.

Glass surfaces do not nest (`backdrop-filter` creates a backdrop root): popups
anchor outside the box and `.oc-dictation-overlay` hides composer contents
while open so only one glass surface renders.

## Layers

| Directory | Owns |
|---|---|
| `language/` | Prompt grammar: `@` references, `/` and `$` tokens, markdown, and active autocomplete triggers |
| `editor/` | CodeMirror view, decorations, caret and selection handling |
| `state/` | Composer lifecycle: history traversal, draft stash/restore, mobile shell, popup placement, draft targeting |
| `comment/` | Mobile comment mode: quoted-selection state, scope ownership, and transient shell |
| `submit/` | Outgoing message assembly, slash command planning, fork, and guest slash command routing |
| `attachments/` | File path, inline mention, and drop payload helpers |
| `ui/` | Presentation (`ComposerAttachmentControls` lists files, GitHub, Linear, and `contributes.attach` guests; panel guests use `lib/guests/item-store.ts`, dialog guests use `GuestAttachDialog` / `GuestHosts.tsx` and preserve opaque `data` without adding it to context text) |
| `text.ts` | Text splicing, markdown auto-pair, and ordered list continuation |
| `largeTextPaste.ts` | Large plain-text paste detection and double-paste gesture state machine |
| `largeTextPasteOffer.ts` | Ask-toast offer ID begin/resolve guards |

`useComposerPaste`'s `handlePaste` orchestrates URL-over-selection markdown
links, clipboard files, and large plain-text pastes. Pasted, dropped, and
picked files share `attachFilesWithCitation`: every file attaches and inserts a
`[name]` citation in the draft — images get a unique generated name first,
other files keep their own name and are cited only after they attach. Pickers
allow all file types; binary formats no model reads stay local chips and become
path notes at Send. A copied file's filename text is suppressed so only the
citation lands in the draft. Internal file-tree drops insert project-relative
`@` mentions.

Large pastes (>= 2,000 chars or 25 lines) follow the `largeTextPasteBehavior`
setting: `ask` offers a toast, `attach` converts at once, `inline` pastes as
text, `inline-double-paste` pastes inline first and converts when the same
paste lands again within 1 s (`DOUBLE_PASTE_WINDOW_MS` in `largeTextPaste.ts`).
Attaching builds an in-memory `text/plain` `pasted-context-N.txt` file, inserts
its bracket citation, and sends it through the same attachment pipeline as a
picked `.txt`. Ask-toast actions read live composer and attachment state when
chosen, so typing or other attaches between paste and choice stay consistent;
short text, images, and URL wraps bypass the large-paste path. File inputs and
drops use browser `File` objects across web/PWA, Electron, hosted mobile, and
Capacitor, and unfinished reads are abandoned when their captured draft changes
(the input-store attachment-read generation goes stale).

## The prompt language

`language/` is the single source of truth for highlighting, send resolution, and
autocomplete triggers:

- `mentions.ts`: `@` references; trailing sentence punctuation stays outside the
  highlighted span, and mentions remain plain editable text rather than atomic
  tokens.
- `prefixTokens.ts`: generous scanner for `/command`, `/template`, `$skill`
  (including grouped relative slash names and the fullwidth currency aliases
  `¥`, `￥`, `＄`), and `#` snippet tokens; catalog membership, not syntax,
  determines the highlighted identity, and unknown `/tokens` stay prose.
- `triggers.ts`: at most one picker opens (`command > skill > mention > internal
  scheme > emoji`); comment-only fields expose `/template` picking via
  `matchSnippetTrigger`.
- Expansion and argument substitution run once in the worker via
  `api/fileResourceExpansion.ts`; queued text carries `fileResourcesExpanded` so
  native output is not expanded twice. Comment fields expand `/template` before
  context capture while keeping quoted code verbatim.
- `tokenize.ts`: single-pass highlighter producing all editor ranges.

## The editor

`editor/` wraps CodeMirror over a plain string (`getValue()` is sent verbatim).
Because CodeMirror normalizes `\r\n` to `\n`, **never compute caret positions
from raw inserted string lengths**: a caret past the end makes `dispatch`
throw, the transaction never applies, and the un-normalized text in React
state crashes again on the next restore. Use `replaceWithCaret`
(`editor/documentEdits.ts`), which measures the normalized change. Width-
affecting styles (such as bold/italic) are supported cleanly in CodeMirror.

Every platform keeps `drawSelection()` enabled — removing it makes CodeMirror
enforce cursor association on the native selection, which iOS answers with
severe input lag; this is not platform-specific and must not be undone.
`composerSelectionExtension` (`editor/theme.ts`) switches selection painting
by platform:

- Non-iOS (`composerNativeSelectionExtension`): restores native selection paint
  (using `--interactive-selection` with its authored alpha, and
  `--interactive-selection-foreground` for selected text — never diluted or
  replaced with the primary action color) and shows the native caret only
  during non-empty range selections (a visible native caret while typing makes
  the browser re-render its caret UI after every keystroke, felt as input lag).
- Matching CodeMirror 6.43.9's iOS predicate (`composerIOSSelectionExtension`):
  raises `.cm-selectionLayer` above opaque token backgrounds (normally at
  `z-index: -1`), expands clip padding by 8px for handle dots without shifting
  layout, and suppresses CodeMirror's synthetic selection rectangles so only
  iOS's system overlay paints. Do not add a second custom layer or imitated
  handles: overlapping translucent rectangles darken at their seams and
  imitated handles drift from the geometry WebKit manipulates. Installing the
  native-selection workaround on exact-match iOS makes WebKit re-measure the
  caret after every decoration redraw, worst during IME composition.
- Elevated field foreground drives the caret color; desktop autocorrect stays
  off via ASCII case-insensitive `autocorrect` attributes (`editor/autocorrect.ts`)
  to avoid CodeMirror's double-space period revert.
- `composerLanguage.ts` retokenizes the full prompt on each change so editor
  highlighting and send-time parsing always share one grammar.

## Ordering rules worth knowing

- `editor/ComposerEditor.tsx` focuses the view *before* setting selection when
  forwarding padding clicks so CodeMirror reveals its drawn caret.
- `submit/buildOutgoingMessage.ts` orders queued messages oldest-first (oldest
  becomes primary, followed by its captured `QueuedContextPart`s), then composer
  text (with inline `@path` mentions and skills resolved at send/queue time),
  then `buildComposerContext` parts (inline comments, synthetic texts, linked
  references; PR instructions precede diffs). `withoutShareLinkKeys` strips share
  link keys from outgoing text.
- Linked issue/PR resolution uses `useReferenceScope` (`components/references/`):
  the directory itself if a repository, otherwise all repositories under it; pasted
  links resolve via matching remote (`useFolderOfRepository`) or host link read
  (`linkReadContext`).
- `sessionReferences.ts` walks canonical history cursors until the linked
  message is found or history ends, stopping on runtime switches and leaving
  missing/failed links as literal text.
- Extension slash commands run first (`submit/guestCommands.ts`), excluding names
  reserved by composer local commands or workspace commands (`reservedComposerCommandNames`),
  so an extension can never shadow a built-in or a skill. `/name args` never reaches
  the model: the extension resolves it into a chip. `runGuestCommand` targets the
  mounted rail pane or a headless `PluginPane` in `GuestHosts`; a returned chip
  populates `pendingGuestIssue` (the same slot a panel's `attach` uses), `null`
  shows an info toast, and errors or a 20s timeout (`GUEST_REQUEST_TIMEOUT_MS`)
  restore the cleared text and toast an error. Queueing runs the command instead
  of queueing it.
- OMP slash builtins come from the workspace command catalog's `builtinCommands`.
  Typed/queued builtin commands dispatch via session `command` control and emit
  their result as a notice without consuming attached context or submitting a
  prompt; `/compact` keeps its dedicated compact control precedence.
- Local slash commands (`submit/slashCommands.ts`) run before attached context
  is consumed: session actions (`/undo`, `/redo`, `/compact`, `/timeline`,
  `/handoff-review`, `/fork`) require an active session and leave attachments/
  context intact; magic prompt commands send attached context with their
  generated prompt and restore text, mentions, files, comments, and synthetic
  context on failure. Local commands execute immediately rather than queueing.
- `state/useComposerDraft.ts` keys drafts by `(runtime, directory, session)`,
  debounces typing writes, flushes on lifecycle edges (`visibilitychange`,
  `freeze`, `pagehide`, unmount), skips one write during restore, and records
  deleted signatures so queued timers cannot resurrect cleared drafts.
  `migrateDraft` moves text, attachments, and linked references when an open
  draft is retargeted or a session changes directory; the source is cleared
  only after the destination write is confirmed, so a failed write leaves the
  text recoverable where it was. Disabling draft persistence keeps these
  transitions in memory without durable writes. Fork replays
  (`pendingComposerRestore`) restore after draft load, add missing citations,
  and select the attachment draft before paint.
- `state/useDictationOrigin.ts` binds dictation transcripts to the draft active
  at `onStart`; if the user switched sessions before completion, the transcript
  appends to the origin's draft via `restoreDraft` (never auto-sent in the
  visible session) with a toast.
- `state/useDraftTarget.ts` keeps restored/bootstrapping worktrees pinned until
  the host confirms a missing directory, clears dirty warnings on target change,
  and rechecks dirty state on Git status/index updates for the selected directory.
- `ui/DraftTargetSelectors.tsx` provides a ranked searchable desktop project
  picker (resetting query on close), a Select worktree picker, and mobile bottom
  sheets (`ProjectPickerSheet`, shared with Settings), returning focus to the
  composer after keyboard selection.
- `input/createComposerKeyHandler.ts` maps Ctrl+N/P (`getDropdownNavigationKey`)
  to the active `command`, `skill`, `mention`, or `emoji` picker after the IME
  guard.

## Input recall ownership

- `stores/useInputHistoryStore.ts` owns the persisted source of truth:
  runtime-scoped global and runtime+directory+session buckets, each capped by
  the configurable input-history limit (default 40 entries). Recall reads the
  current session's bucket by default; the Chat setting can widen it to every
  project on the runtime.
- `state/useMessageHistory.ts` owns ArrowUp/ArrowDown traversal with per-position
  unsent overlays (reset on send; never mutating stored history).
- `input/useComposerDraftHistory.ts` applies recalled text/attachments and places
  the caret. Session scope merges transcript user prompts with persisted session
  entries (deduping to persisted entries); global scope reads the runtime bucket.

## Mobile

`state/useMobileComposerShell.ts` and `state/useMobileViewportPin.ts` handle
mobile keyboard/focus quirks (blur-before-click, gesture-scoped iOS focus,
WebKit post-keyboard pan, and overlay handoffs). Salvage and typed text share
measured line/screen limits and keep the last valid positive line cap across
transient zero-height measurements.

`state/mobileComposerMorph.ts` animates pill ↔ composer transitions via FLIP
WAAPI on native iOS only (browser/Android/reduced motion swap directly): it
commits via `flushSync`, freezes and tweens `[data-composer-box]` height,
translates `[data-composer-morph-prompt]`, pins `[data-composer-slot="floating"]`
to the target inset height, synchronizes `[data-composer-riders]` (`oc-composer-riders`)
on `oc:keyboard-anim` / `oc:keyboard-settled` (using `lib/mobileKeyboardTiming.ts`),
and coordinates transcript scroll via `oc:composer-morph` (`lib/scroll/keyboardFollowGlide.ts`).

## What a context row opens

Review comment row heads open their source via `components/comments/useOpenCommentSource.ts`:
uncommitted comments open the file at line, commit/branch/PR comments open that
diff at line, and earlier-turn comments open that turn's diff. Openers are
omitted for "Last turn" comments, branch comments when another branch is
checked out, plan comments, and mini-chat windows. Only chat quotes reveal
their source when tapped directly.

## Mobile comment mode

On mobile, selecting text and tapping Comment hands the quote to the column's
`MobileCommentComposerContext` (isolated per `ChatContainer`) while desktop keeps
the floating input in `TextSelectionMenu`.

`comment/mobileCommentDraft.ts` captures the active `(runtime, directory,
session)` inline-draft scope and generation at open time: attaches write
`chat-quote` drafts to `useInlineCommentDraftStore` only if scope and generation
still match (closing or rejecting on scope/runtime change or stale dictation),
and size-limit errors keep the comment open with a toast.

`comment/useMobileCommentComposerMode.ts` flushes open/cancel transitions via
`flushSync` inside the tap so focus and soft-keyboard activation happen within
the iOS gesture, swapping the normal composer for `MobileCommentComposer` (keyed
by generation, with normal draft preserved underneath, normal sends inert, and
a dedicated `ComposerDictation` so only one dictation engine listens to
`openchamber:dictation-toggle`). `ComposerEditor` uses `dataChatInput="comment"`
so `[data-chat-input="true"]` continues identifying the prompt editor.

`usePendingDraftDictation` handles the native Dictate app-icon shortcut via
`input-store.pendingDraftDictation`, firing `openchamber:dictation-toggle` with
`startOnly` only once the unpinned composer renders the target draft.

## Testing

Unit and Happy DOM tests cover `language/`, `submit/`, `largeTextPaste*`,
path/drop handling, `text.ts`, `useMessageHistory`, mobile comment lifecycle,
and `EditorState` language extensions. Rendering, focus, keyboard navigation,
IME, WKWebView, ArrowUp/ArrowDown recall, and draft restoration are **not
covered by automated tests** and require manual verification. Run tests per file
(`bun test <path>`) because `mock.module` is process-global.

## Enter preference

`keyboardPolicy.ts` owns Enter behavior:
- Mobile: Enter and Shift+Enter insert newlines regardless of the desktop
  Enter-to-send setting (which stays hidden on mobile); Ctrl/Cmd+Enter sends
  for external keyboards, and the mobile-only `mobileReturnKeySends` Chat
  setting makes unshifted Enter send.
- Expanded desktop composer: Enter and Shift+Enter insert newlines; Ctrl/Cmd+Enter sends.
- Standard desktop: Enter sends by default and Shift+Enter inserts a newline,
  flipped when configured in Chat settings; Ctrl/Cmd+Enter always sends.
