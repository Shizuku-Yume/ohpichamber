# Chat composition

## Ownership

This module connects chat columns, message rows, composer controls, discovery
pickers, and session feedback. Nested column, composer, message, Markdown, and
timeline modules own their respective contracts. Sync owns authoritative session
records and execution state; the Canonical Client owns agent access; host
capabilities use `RuntimeAPIs` and `runtimeFetch`.

## Invariants

- Closed desktop autocomplete does not subscribe placement to the full composer
  text; opening a popup reads the current `ComposerText` value before measuring
  the caret. Draft-target fallback waits for Git classification and repository
  branch/worktree discovery so unknown discovery never resets a restored
  worktree to the project root.
- A column's composer and transcript follow the same shown session. Pinned
  columns isolate navigation, selection, draft input, and focus; app-wide
  pending input targets the main chat unless addressed otherwise.
- A nested BTW transcript can read another directory's store while its actions
  still target the containing column.
- Pinned columns follow a moved session's authoritative directory; restoring a
  pin cannot admit an unknown folder (live session admission owns that step).
- Deferred selection takes an empty origin and a same-session directory change
  immediately so neither remounts the composer or reads a moved session back into
  its old store.
- Review-session metadata determines independence even when an older record
  retains a parent ID; only presentation makes a review read-only.
- Chat text-size variables stay scoped to the column so app chrome outside chat
  keeps its configured size.
- Message search mounts under a session key so stale hits cannot focus messages
  after switching sessions. Search reads the server index (including unloaded
  history) and uses message links to load targets.
- Hidden reasoning is excluded from search. Selecting a reasoning hit opens its
  activity and reasoning folds first; only the latest target stays active, and
  non-reasoning navigation clears it.
- Search highlights leave Markdown intact and repaint remounted rows. Matches
  stay inside text nodes, using length-preserving matching so source offsets stay
  exact.
- Search steps through individual matches (summing server `matchCount`, or 1
  per message when absent), centering each match between the top fade and
  floating composer and painting only the active one solid. Re-stepping a
  single match recenters it after scrolling away. Jumps are instant because
  rows above measure dynamically during movement.
- Match lookup walks `data-message-row` attributes in order from the previous
  match's row (or from the first row by match index), stepping into unmounted
  rows rather than skipping them (pixel gaps reflect unmeasured estimates, not
  row count). Hits track their part and order across remounts; when rendered
  text has fewer matches than counted (e.g. link targets or code-fence tags),
  stepping clamps to the last rendered match or the message container.
- Reasoning inside an answer is searched as its own hit (including with
  collapsible thinking off); hoisted step text is a copy and never searched as
  a row of its step.
- Matches inside nested scrollable containers scroll that container first;
  matches clipped by a collapsed prompt bring the prompt into view.
- Search presses arriving during navigation queue sequentially; any reader
  input (wheel including inside embedded pages, touch, or non-search-bar press/
  key) cancels navigation, drops queued steps, and aborts the message request.
- History navigation checks the list's renderable row index before stopping a
  history search: a loaded reply without its turn opener is not a finished
  target, while folded and windowed rows remain revealable through the list.
- Timeline actions apply only to user prompts. Injected context folds onto its
  prompt so quote-only prompts keep a searchable title; background reports stay
  separate entries.
- The timeline dialog prevents history trimming while open and aligns initial
  selection with its opening scroll position.
- Closed dialog shells preserve queries, but message and goal subscriptions mount
  only while visible or closing.
- Non-active message rows avoid context-store updates; extension actions read
  their record on click so part updates do not rebuild action lists.
- Long-answer slices share their message ID for search and quoting while only
  the first slice owns the navigation anchor. Turn-level copy includes earlier
  assistant steps before the final answer.
- A recovered assistant step's connection error does not mark the whole turn
  failed if a subsequent step continues the turn.
- Error boundaries recover only fallbacks that existed before a session switch,
  preserving errors first caught in the new session.
- Session error feedback waits for a successful status snapshot before treating
  an absent status as idle. Synthetic and switch records cannot mask an
  unanswered prompt, and inline assistant errors are not repeated.
- No-reply verification rereads the session on a bounded schedule before showing
  its notice; failed reads still settle verification, and cancellation isolates
  stale prompts.
- Assistant completion timestamps finish turns; other roles use creation
  timestamps.
- Long errors mount only a preview until expanded; expansion is per error, with
  full text under `aria-live="off"`.
- Goal creation requires an available progress-checking model and the server
  loop; managing an existing goal stays available without that model.
- Goal dialog updates seed only untouched input (including asynchronously loaded
  file objectives). Completed goals stay read-only; goal usage stays hidden
  until accounting or a budget supplies data, and goal audits can finish after
  the agent goes idle.
- Review offers inspect the whole working tree; finished or disputed reviews
  stay visible until dismissed.
- Pointer presses on mobile agent, model, effort, and goal-arm controls
  preserve editor focus so blur does not hide the keyboard and shift the target
  before click; opening a management sheet releases focus and blocks the
  opening finger from selecting a sheet item.
- Model and agent catalogs bind to the composer's target directory. Controlled
  selections never restore from the main chat's catalog or history, and loading
  catalogs establish neither absence nor invalid effort.
- Display-only model/agent labels may fall back to another known catalog while
  the active catalog loads, while validation and sends use the target
  directory's catalog.
- Displayed model and effort describe the next send. Effort options cover named
  levels plus `'off'`; an unset choice inherits OMP's default (`model.defaultReasoningEffort`
  or `settingsDefaultReasoningEffort`), and `'auto'` stays off the wire for
  server-side resolution.
- Session records determine current model and agent; assistant history is a
  fallback only after transcript load when the record lacks a choice. Message
  labels prefer the message's agent and variant, falling back to the first
  assistant step for turn-wide variant.
- Unreconciled session-record switches supersede saved selections; unsent local
  agent picks survive unchanged records until send, and agent-only switches do
  not restore a model previously used with that agent.
- Persisted selections hydrate once: history reloads cannot overwrite newer
  saved picks or convert inherited effort into an explicit choice.
- Saved Auto remains authoritative over routed models in history because the
  server resolves the sentinel per turn; restore waits for routing availability
  and live router switches keep Auto displayed.
- Main chat reconciles its global send agent with the session's displayed agent;
  controlled chats update only their own selection, carrying current effort when
  a new agent has no saved level for that model.
- Variant-array identity follows content so unrelated store updates do not rerun
  effort restoration; missing discovery preserves choices while genuinely
  unsupported levels clear back to inheritance.
- Only user model picks write the new-session fallback model; restores never
  overwrite it.
- Mobile sheets and composer layout follow the UI-store mobile flag (including
  Capacitor tablets); Auto hides agent controls and disables agent shortcuts.
- Autocomplete registries update independently of query ranking. Built-in
  commands take case-sensitive precedence over plugin commands; skills match
  exact registry casing.
- Mention searches pair results with their query. Session ranking snapshots per
  query so live updates do not move the selection, excludes the current session
  and subagents, and requires literal title matches when queries include spaces.
  File search sends the longest token and filters remaining tokens locally;
  extension and filesystem searches settle independently without discarding each
  other's hits.
- While a new query searches, settled rows keep popup geometry and selection;
  new results pick the best match before paint, additions to the same query keep
  the selected row, and closing/replacing cancels the walk.
- File paths stay LTR across locales for marquee and fade geometry; extension
  results append after file results.
- Autocomplete height clamps apply only to fixed-bottom popups (caret placement
  supplies its own bounds), accounting for visual-viewport panning and a minimum
  visible height during keyboard transitions.
- Snippet creation always opens its dialog before writing so an unmatched `#token`
  never writes on accidental Enter.
- Starter fit sums unrounded fractional widths against container width
  independently of visible chips and remeasures on font or column width changes.
- Hidden starter chips stay mounted for measurement without drag sources or
  targets. Drag groups share a context for the mobile trash target, and
  droppable measurement includes targets mounted at drag start.
- Shared project starters stay first and edit only via the repository file;
  personal edits affect personal starters only, sharing writes the repository
  copy before deleting the personal one, and removal markers suppress built-ins
  during bootstrap.
- Starter-management buttons stop Enter/Space propagation while preserving native
  button activation.
- Draft headings persist across one new-session visit (including draft ID
  changes) with reactive index state and literal project-name substitution.
- File reference ranges parse before single-line suffixes (`:10-20` before
  `:10`). Fenced-output matching requires an extension-bearing POSIX path;
  inline-code resolution reads literal paths without that restriction.
- File stat requests send the session's directory header, key caches with NUL
  separators, keep ambiguous basenames plain text, and evict entries on 5xx or
  dropped connections instead of caching missing status.
- Saved image citations use plain Markdown links (leading `!` enters shell
  mode), forward slashes on Windows, angle-bracketed destinations when spaces
  or parentheses appear, and leave unconvertible HEIC linked as a file.
- Modified web-session clicks keep browser navigation; commit existence checks
  asynchronously only on desktop where the bridge can open a fallback without
  popup blocking.
- Permission shortcuts run in capture so Alt+Enter is not consumed as a newline.
  The newest pending request owns its column's shortcuts, and Always requires
  savable rules.
- Form resets compare content rather than object identity; fading docks retain
  their mounted runtime key so old answers cannot submit to a new runtime.
- Form exports omit local routing IDs; recovered questions carry only answered
  fields with typed values.
- Status-label width clips horizontally without clipping descenders vertically;
  working-status presentation stays separate from the composer's status bar.

## Decisions

### Why composer highlighting uses positional emphasis

Word-boundary emphasis prevents arithmetic and identifiers from styling as
emphasis. Weight and slant add to the winning construct's color while decoration
classes preserve font family and size.

### Why highlight resolution sweeps boundaries

Only active ranges compete at each boundary (ties keep input order), and
adjacent identical segments merge once for all renderers without changing source
offsets.

### Why fenced highlighting bounds synchronous parsing

Only synchronously loaded language parsers highlight bounded blocks so typing
never waits on async language loads or large parses; container tags stay
uncolored.

### Why diff highlighting reserves line geometry

A worker tokenizes the flattened diff once while unchanged lines keep ready
colors and cold lines reserve layout, avoiding plain-to-colored flashes unless
highlighting fails.
