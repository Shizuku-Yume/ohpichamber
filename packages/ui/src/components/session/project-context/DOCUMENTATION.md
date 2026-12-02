# Project Context Panel

Notes, todos, and saved plans for the active project. Rendered by the `notes`
surface in the desktop context rail and by the mobile workspace drawer.

Agent memory is owned by OMP (`memory.backend`: local, mnemopi, hindsight) and
native memory tools (`retain`, `recall`, `reflect`, `learn`, `memory_edit`),
managed in Settings → Memory rather than this panel.

## Files

| File | Owns |
|---|---|
| `ProjectNotesTodoPanel.tsx` | container: store subscription, visible-owner observation, failure toast, header tabs and search toggle, open entry, todo writes |
| `KnowledgeSearchBar.tsx` | floating search bar |
| `NotesSection.tsx` | note list, per-note title/preview, open note, pin, delete |
| `NoteEditor.tsx` | CodeMirror Markdown editor with inline live formatting |
| `TodosSection.tsx` | todo list, add/toggle/delete/clear, drag reorder |
| `PlansSection.tsx` | plan list, create, import, pin, share, delete, open |
| `KnowledgeCard.tsx` | fixed-height list card for notes |
| `KnowledgeSplit.tsx` | wide layout: list column and open entry side by side |
| `KnowledgeEntryView.tsx` | shell for an opened note in place of the list |
| `KnowledgeComposer.tsx` | shared add field for notes, todos, and plans |
| `KnowledgeActions.tsx` | row actions: pin toggle, `⋯` menu, context menu, hover reveal |
| `pendingKnowledgeDeletes.ts` | undo-window delayed deletes |
| `knowledgeFormat.ts` | note title extraction from first line, entry dates |
| `useProjectTodoSend.ts` | sending a todo to a current/new/worktree session |

## Layout

The section tabs (`notes`, `todos`, `plans`) sit in the panel header alongside
the search toggle, expand, and close buttons; in the mobile drawer, the tab row
sits at the top of the panel.

When labelled tabs overflow, the active tab keeps its label and the others show
icon and count (always used in the mobile drawer); if that still overflows, the
active tab drops its label too. The row measures width against hidden copies of
those two layouts rather than a fixed pixel threshold.

Search is a toggle that floats over the top of the list without shifting the
rows below. Escape or the close button closes it and clears the query. The bar
hides while an entry is open and returns with the list. Its tooltip and
placeholder carry the project name (`Search <project>`, `Search Chats`).

One query filters every section so each tab displays its own match count, and
the bar reports when no section matches.

## Wide panel: list and entry side by side

From `1040px` of panel width (`380px` list plus entry pane, measured on the
panel itself), notes and plans switch to `KnowledgeSplit`: the list in a `380px`
column on the start side and the open entry beside it with the selected card
marked. Escape closes the entry and leaves a selection hint; opening the panel
leaves no entry auto-opened. The search bar floats over the list column so it
never covers the entry toolbar.

Opened notes keep a readable line length (`max-w-3xl`). Todos open nothing and
render as one centered column of the same width. Touch layouts always stack.

## Adding entries

Notes, todos, and plans add through `KnowledgeComposer`: one growing field,
Enter to add, and a worded Add button. On desktop notes, Shift+Enter starts a new
line; on mobile, Return starts a new line and Add submits. Todos and plan titles
are single-line with pasted line breaks collapsed to spaces. The length counter
appears at `>= 80%` of `maxLength`.

The field clears immediately on submit and stays enabled during the save so the
next entry can be typed right away; a failed add restores the text only if the
draft is still empty.

### Stored draft persistence

Each composer stores its unsaved text in `lib/chatDraftPersistence` per runtime,
project, and section under `knowledge:<note|todo|plan>`. Drafts flush after a
500 ms typing pause and on unmount, pagehide, or unload; adding an entry clears
the draft.

Plans are created from a title and open directly in the editor; file import is
an action inside the same composer.

## Row actions

Every row exposes at most one direct control (pin for notes and plans, send for
todos) plus a menu (`share`, `delete`, etc.). On mouse hover or keyboard focus,
the direct control reveals; right-click or Shift+F10 opens
`KnowledgeRowContextMenu`. Touch layouts always show the direct control and a
`⋯` button. Opened entries keep `⋯` in their toolbar.

Pinning attaches a note or plan to the current session's context (`oc-tile` tone
for notes, flat rows for todos and plans). A plan row yields its date behind the
hover actions (`useKnowledgeYieldClass`) with pointer events active only while
visible, so clicking the date opens the plan.

## Editing a todo

Clicking a todo's text edits it inline: Enter or blur saves, Escape reverts, and
an empty field cancels rather than deleting. Edit is also in the row menu for
touch. Edits patch that single item (`ProjectTodoChange` `edit`).

Clear completed lives in the menu of a completed todo. Todos filed under a plan
(`planId`) link to that plan at the end of the row; blocked todos (`dependsOn`)
show a lock with their prerequisite titles in a tooltip. Plan todos also appear
with checkboxes under the open plan (`PlanTodos`).

## Delete with undo

Deleting a note or plan hides it immediately and shows a toast with Undo. The
delete request runs only after the 5000 ms module timer in
`pendingKnowledgeDeletes.ts` expires (not the toast's own timer, which Sonner
pauses on hover). Expiration dismisses the toast so Undo never outlives the
request. Keeping `pendingKeys` in module state ensures pending deletes still
execute if the panel unmounts, while closing the app before the deadline leaves
the entry intact. A failed delete restores the row with an error toast.

## Lists never move; entries open in place

List cards stay fixed-height. In a narrow panel, clicking an entry replaces the
list with the entry view and a back button in its toolbar so the header tabs
never shift (`PlanView` for plans, `KnowledgeEntryView` for notes).
`ProjectNotesTodoPanel` owns `openEntry`; switching sections or projects closes
it, and Escape goes back.

A note card shows a title header (first non-empty line with Markdown markers
stripped) with row actions, a clamped Markdown preview with clickable links, and
a footer with its source (`From chat` link), date, and pin state.

An open note renders in lazily loaded `NoteEditor` (CodeMirror), which stays
editable and hides Markdown syntax markers (`#`, `**`, backticks, link targets)
outside active cursor lines while storing plain Markdown. Escape exits the note.

An entry deleted elsewhere while open closes; deleting from an open entry's menu
closes it before showing the undo toast.

## Plans open in place

`PlanView` (lazily imported) opens on the rendered preview without duplicating
the `# Title` line already in the toolbar, or opens in the editor when the body
is empty. The toolbar provides title, progress, `Implement` (new session or
worktree), preview toggle, and `⋯` (`Improve`, `Read aloud`, `Copy`, pin,
linked session, `Delete`).

Moving a plan between personal and shared folders lives on the list row rather
than inside the open view because a move can change the plan's id
(`shared:<file>`). The move holds all open views for that plan (`openPlanViews`),
turns the editor read-only, flushes unsaved typing, and reopens the view under
the new plan only if the save succeeds and the panel still shows that project
and plan.

`useSessionKnowledgePins` tracks pins per session with a toggle counter so
in-flight reads started before a toggle are dropped and toggles that finish
after a session switch land on their own session.

`PlanView` scrolls itself while the content column pauses scrolling so scrollbars
do not nest. Mobile hosts pass `onOpenPlan` to open their fullscreen plan
surface.

`useUIStore.openProjectKnowledgePlan` switches the panel to Plans, opens the
Project knowledge surface, and sets `projectKnowledgePlanRequest` for the
matching project's panel; another project's panel holds the request until that
project is shown.

When an agent edits a saved plan via the knowledge tool or directly on disk, an
open view without unsaved edits adopts API updates immediately and file edits
within 2 seconds (`fileContentPoller`). Unsaved typing is preserved and overwrites
the external edit on the next save; editor echoes of loaded text are ignored.

### Progress and plan-session links

Plan rows and open titles show ticked step counts from `## Steps` (or a check
when all steps are complete), computed server-side (`project-context`). Because
agents tick steps via file tools, `PlansSection` polls the plan list (counts
only) every 10 seconds while mounted and visible.

`Implement` and `Improve` in `PlanView` record the created session via
`linkPlanSession` so row and open menus can jump to that session; link failures
never block sending.

`ProjectNotesTodoPanel` passes `savedProjectPlan={{ projectRef, planId }}` so
load and autosave target the authoritative project owner (including `openchamber:chats`
and worktrees) without re-deriving it from the active directory.

## Pins belong to one session

Pinning a note or plan writes its id to session metadata or to an open
new-session draft (transferred when the first message creates the session).
Other sessions in the project do not inherit pins.

## Data flow

Storage is server-owned (`packages/web/server/lib/project-context/DOCUMENTATION.md`).
The panel never touches `/api/fs/*` or plan file paths; plans are addressed by id.

```
useProjectContextStore  ->  ProjectNotesTodoPanel  ->  sections
      (server cache)          (load + shared write)
```

Writers mutate `useProjectContextStore` directly and readers re-render from it.
Remote changes arrive via `lib/projectContextSync.ts`, which listens on the
control stream for the active owner and refreshes the store. Reopening the
panel, returning to foreground/online, and stream reconnects also refresh that
owner, coalescing bursts with at most one trailing read. Hidden or offline
documents admit no new reads.

Passing `visible={false}` (desktop rail and mobile keep-alive drawer) stops
observation without unmounting local note drafts.

## Where writes live

Notes, todos, and plans use separate routes so mutations never clobber sibling
state. `NotesSection` and `PlansSection` call the store directly; todos route
through the container only because it holds the sorted display list.

Single-item todo mutations (`add`, `toggle`, `edit`, `delete`) send
`ProjectTodoChange` deltas so concurrent agent additions are preserved;
reordering and `clearCompleted` send the full list.

## One scroller

Tabs keep one scroller on the section body. The host (`RightSidebarTabs`) sets
`overflow-hidden` so scrollbars do not nest. The active section persists in
`useUIStore`.

## Search

One query in the container filters every section, and the tabs double as result
counts. When the query changes and the active tab has no matches while another
tab does, the panel switches to the matching tab.

Filtering is display-only: mutations act on the full list so reordering or
clearing completed todos cannot drop hidden items. Changing projects resets the
query.

## Invariants

- An unmounted add field writes no draft after a newer field takes ownership.
  Failed-add restoration targets only an empty draft of the same project and
  section.
- Note editor views are built once per mounted note and read current callbacks.
  External bodies arrive only after local edits save. Leaving the note flushes
  pending keystrokes before the debounce can discard them.
- Formatting hides markers only outside selected lines. Code and fences keep
  their typed content, ordered lists keep their numbers, and stored text remains
  unchanged Markdown.
- Returning from an entry restores its section's scroll position and focuses the
  card or plan button that opened it. Switching sections drops that position.
- Search follows matches only when the query changes, so a manually chosen empty
  tab stays chosen. Match counts exclude pending deletions and use the same
  matching rules as the displayed lists.
- Plan creation and moves recheck the visible project and entry after awaiting so
  a completed operation cannot open over a different entry or another project's
  plan with the same id. Show-plan requests run after section resets.
- A move hold belongs to the plan across every open view, including a view opened
  while the move runs. Reusing a view for another plan resets its hold state.
- Pending-delete entries stay hidden until the store drops them, preventing a
  flash between the deadline and refreshed data.
- Imported plans split their title and body with the server's rule to preserve
  the author's heading. Todo send prompts belong to the todo's project even when
  the destination is a new worktree.
- **An open note keeps a local, debounced draft.** The body-save callback stays
  stable across owner refreshes so peer updates cannot restart the autosave timer.
- **An external note change is adopted only while the open note is untouched**
  since its last save.
- **A save echo leaves the open draft's whitespace intact.** The editor compares
  the stored body with the trimmed last-saved draft before treating it as an
  external change.
- **List cards never change height.**
- **A blanked note body is never persisted.** The server rejects it, so the row
  restores its last saved text on blur; deletion is an explicit action.
- **A load failure never blanks the panel.** The store keeps the last good
  snapshot; the panel toasts once only when nothing has loaded yet.
- **Completed todos sink to the bottom** in display and item writes; drag
  reordering stores the dragged order.
- **Plan creation is not optimistic.** Wait for the server-assigned id and
  filename before opening.

## Why list rows share one tooltip

The lists are not virtualized and every row keeps its buttons mounted. Controls
carry `data-row-tooltip`, and `DelegatedTooltip` (`ui/row-tooltip.tsx`) anchors
one tooltip on the panel (and open-entry toolbars) for mouse and keyboard; touch
receives no tooltip.

## Pinned context

The pin toggle on a note or plan attaches it to the current session or draft.
Assembly and delivery live in `packages/web/server/lib/session-knowledge`.

## Related

- Store: `packages/ui/src/stores/useProjectContextStore.ts`
- HTTP client: `packages/ui/src/lib/projectContextApi.ts`
- Plan viewer/editor: `packages/ui/src/components/views/PlanView.tsx`
- User docs: `packages/docs/content/docs/notes-todos-plans.mdx`

## Dictation

The note and todo composers carry `InlineDictationButton` when dictation is
enabled and capture is supported. Transcripts append to the field's text rather
than submitting so misheard words can be edited first. It ignores
`toggle_dictation` (owned by the chat composer). Transcripts append to the draft
that started the recording (`hooks/useKnowledgeDraft.ts`), updating the mounted
field when active or the saved draft otherwise, and cross-window writes merge
appended text into unsaved typing.
