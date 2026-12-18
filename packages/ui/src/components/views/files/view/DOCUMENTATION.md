# Files view composition

## Ownership

File mutation and export errors preserve the caught Host or Canonical cause via
`problemMessage`; translated fallbacks apply only to failures without a cause.

`FilesView.tsx` composes the file surface from this folder. Runtime adapters,
the tab store, shared editor helpers and artifact implementations remain owned
by their existing modules.

Each operation owns its state. Directory listing owns its request coordinator
and snapshots; file operations own create, rename and delete dialogs and
mutations; comments own selection and comment UI; tabs own selection and their
overflow observer. Saving, preview modes, editor configuration and navigation each
declare their state in their owning module. The loaded
document model holds the read baseline shared by opening, saving and freshness.

`FilesView` passes named domain dependencies explicitly. A consumer takes only
the part of each domain it uses, with no combined surface-state object.
File-kind derivation performs no reads, navigation or editor-panel effects.
Image-folder navigation owns its own listing, and pending navigation owns its
editor mask. Mobile keyboard clearance and editor shortcuts are independent
of pending line navigation.

The toolbar composes mode actions, source tools, clipboard feedback, speech,
open-in-app items and save status. The viewer composes rendered slots;
Markdown, HTML, source editing and the discard dialog have their own render
functions.

## Invariants

- Position memory retains coordinates only, without editor instances or file
  contents. Editor positions are read before DOM teardown collapses offsets;
  preview cleanup keeps the last scroll event's coordinates.
- Local open-in-app actions exist only for paths on this machine. Remote hosts,
  including WSL, cannot hand their paths to this machine's default application.
- The unavailable-HTML action changes only the current file's mode. It cannot
  persist a code-first preference that follows the user to a direct connection.
- Markdown preview containers accept programmatic focus without entering the
  tab order, so their scoped find shortcut works after opening or clicking them.
  The find controls mount with the row even when their trigger moves into More.
- Mobile line comments collapse native text selection while the comment bar is
  open because the system copy/paste toolbar would cover it. The line-range
  decoration preserves the selected range; desktop keeps native selection.
- Git gutters accept an empty baseline only for a status-listed new file.
  Ignored and untracked-by-HEAD files can also return an empty original and must
  not appear wholly added. Refetch keys include the file's own status and branch,
  so unrelated status refreshes do not reload the baseline.
- Shiki token colors replace Lezer colors when enabled, while Lezer's language
  remains for indentation and folding. Competing highlighters cannot both color
  the same source.
- Phone search clears match options unavailable in its compact find bar, so a
  desktop option cannot silently narrow results without a way to change it.
- A file's freshness baseline advances only after an observed read. Unsaved
  text or draw.io edits and failed reads leave it pending. Text that becomes
  binary takes the full reload path so binary guards run before rendering.
- A rename or move of the open file commits synchronously: the move listener
  records the pending document move and the tab store rebases the selection in
  the same task, so one render carries both. In it freshness polling already
  stops, because the loaded document still sits at the pre-move path while the
  tab shows the destination, and it resumes on the destination once the
  document path follows. A stat error resolving in the commit-to-flush window
  reads the pending move ref at error time, so a rename never surfaces as a
  missing file; the same ref guards the in-flight window before the commit.
- The pending move is a ref for synchronous reads within one commit plus a
  mirrored React state (`pendingPathMoveTo`) written by the same setter;
  effects that decide from the move depend on the state, since a ref member
  expression in a dependency array would only re-evaluate on an unrelated
  render. The comment reset treats a selection the move lands on as the same
  file and never resets it; extra runs from the move state alone settle
  without resetting because the path itself did not change.
- Known binaries never load as UTF-8 because a later autosave could corrupt
  them.
- Virtualized code-preview keys include worker readiness and row height. The
  worker becoming ready or metrics changing must remount the file because Pierre
  reads those inputs at mount; pending highlights cannot stay on the main thread.
- The unsaved-change prompt stays modal without a separate Cancel action.
  Guarded save or discard permits one navigation without reopening the prompt.
- Hooks run unconditionally in the order shown in `FilesView`, including mode
  defaults before pending navigation.
- State, refs, effect dependencies, editor keys and lazy preview lifetimes stay
  stable across renders.
- The viewer only shows the loaded file. A tab switch or close can select the next
  file one render before its load starts. Show the loading state instead of parsing
  the old buffer with the new renderer (a 2 MB JSON line took minutes to render as
  Markdown). A rename keeps the document visible.
- The viewer's render functions return their element trees directly.
- The file position cache remains module-scoped and bounded to 100 entries.
- Runtime and directory guards belong to the operation performing the read or
  write.

## Decisions

### Why the viewer waits for the loaded path

The tree, tab strip, close and restore all update the selection through the tab
store. Only the tree handler clears the old content. Checking at the renderer
covers every selection path, including ones added later.

### Why render functions preserve the element tree

The viewer and the phone's tree panel are render functions.
Adding component boundaries would change the editor's position in React's
tree and could remount it during a file or mode switch.

### Why state declarations precede the operations that use them

Opening, saving and freshness share the loaded document and draft. Their state
declarations run before those operations, in the module that owns each state,
preserving that lifecycle without introducing a surface-wide state container.

### Why the keybind reads Markdown mode through a callback

The keybind registration precedes file-kind and preview-mode derivation.
Its callback reads those values only when a key is pressed, evaluating them at
press time without moving the registration.

### Why lazy artifacts have a separate module

Lazy component identities are created once per module load. Keeping them out
of the preview hook preserves their lifetime and React Fast Refresh's
component-only module boundary.
