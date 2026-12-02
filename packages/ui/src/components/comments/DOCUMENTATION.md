# Comments

## Ownership

This module owns comment fields, cards, selection placement, the controller
connecting file/diff comments to composer drafts, and reopening comment sources
(`useOpenCommentSource`). Draft persistence belongs to the stores; prompt
editing and submission belong to [composer](../chat/composer/DOCUMENTATION.md);
review state and submission belong to [review](../review/DOCUMENTATION.md).

## Invariants

- Attaching a comment adds composer context without sending a message. Review
  actions appear only where the host accepts that comment kind.
- Failed saves keep the comment field and text open; review fields close only
  after the host accepts the comment.
- Saving captures the selected range and stops propagation so parent selection
  clearing cannot alter the comment's target.
- Drafts match both diff origin and path because working-tree and comparison
  lines can differ at the same path.
- Comparison comments reopen in their diff via `CommentLocationRequest`
  (`lib/commentLocation.ts`), never the file on disk: commit, branch, and
  change-request origins route to the git tab (`openCommentLocation`) or mobile
  Changes; working-tree comments open the file; turn comments open the turn
  diff. Runtimes that cannot display the target omit the opener.
- `lineSource` returns a stable object reference for unchanged content and `null`
  when lines are unavailable or a range has no single line source;
  `contentVersion` increments on content changes. Effects read latest host
  callbacks.
- Reanchoring updates stored line numbers across cards, composer context, and
  agent context. Open fields retain their initial code anchor across edits, and
  saving an edit replaces neighboring context and clears the changed-code mark
  even when replacement context is unavailable.
- Whole-file comments use start and end `0`. Switching files cancels an open
  whole-file editor.
- Comment shortcuts wait for IME composition to end. Mobile submission follows
  the Return-key setting; desktop keeps the field's Enter preference.
- Picker hosts report text and caret changes, mark pastes and caret moves as
  untyped, give the picker first refusal on keydown, leave the caret after
  inserted text, use viewport coordinates, and constrain width to the field
  wrapper. Snippet expansion runs on message send; agents, commands, and file
  mentions do not resolve inside comment fields.
- Pasted images stay local until attached; only images still referenced in the
  saved text become composer attachments. Clipboard file and file-item entries
  for the same image are deduplicated.
- Gutter drags track pointer events on `window` so selection survives leaving
  the editor, with stable gutter config identity. Edge scrolling starts only
  after the range grows. The `mouseup`-task click after a drag counts as the
  drag release so hosts do not treat it as an outside click.
- Code-editor selections offer Comment only for a single non-empty range in an
  active editor. Quotes use current editor text (including unsaved edits and
  whitespace); a range ending at column 0 of a line ends on the preceding line.
  Edits update highlight placement; whole-document refreshes re-locate the
  nearest copy of the quoted text, keeping the last position with no highlight
  if the text disappears. Changing files or host scope closes the menu.
- Pressing the suggestion list or editor scrollbar keeps an open comment field
  open; other outside presses close it.
- Selections with both ends off-screen anchor the Comment popup at the top edge;
  open comment fields position against their own measured size within the
  window.

## Decisions

### Why embedded fields use a textarea and not the composer editor

Diff annotation slots and file-editor block widgets nest inside another
editor's DOM, where CodeMirror caret ownership causes line-start jumps.
Ordinary page DOM uses the composer editor for consistent prompt syntax.

### Why rendered previews use partial source anchors

Markdown markers interrupt exact rendered-text matches, so preview mapping tries
shorter anchors and omits multiline ranges when either end fails to match.

### Why code selections read the editor state

Editor state holds exact offsets for repeated fragments and off-viewport lines,
whereas browser DOM selection misses off-viewport lines and custom-drawn
selections.

### Why the code selection menu reads a store

Drag selection fires frequently; subscribing only the menu to a scoped store
avoids re-rendering the files view on every selection change, and unsubscribing
closes the store and document listeners when unmounted.

### Why only touch editors get a highlight overlay

Desktop editors keep their selection painted when focus enters the comment
field; touch editors clear native selection on blur, so the menu highlights the
quoted text itself.

### Why several selections get no Comment

Joining disjoint ranges would either include unselected lines or drop fragments.

### Why mobile highlights share the popup layer

The mobile files panel is a `z-50` overlay that covers a body-level highlight.
Keeping the highlight inside the popup layer while the field tracks the keyboard
keeps the quoted text visible.

### Why comment bands use selected-row fill

Using `--selected-row` variables rather than hover fill excludes transient
hover tint left from clicking the plus button.

### Why mobile actions use words and not tooltip-only icons

Touch devices lack hover tooltips, so labels appear inline; when suggestion,
review, and attach share one row, attach falls back to its paperclip icon to
fit.

### Why the whole-file label stays fixed

Keeping the short whole-file label unshrunk lets longer file paths truncate
cleanly in narrow cards.

### Why the whole-file editor lives in the sticky header

Placing the editor below the sticky header keeps it reachable while scrolled
down without shifting saved cards or diffs underneath.

### Why soft Send drops deferred Shift

iOS autocapitalization can report phantom Shift on the soft Send key; deferred
Shift is ignored only for mobile Return-key sending without a hardware keyboard.

### Why the open annotation comes last

Pierre keys annotations by index, so appending the transient field after saved
annotations avoids rebuilding existing ones.

### Why comparison comments reopen in their diff

Commit, branch, and change-request comments reference historical or published
lines that may differ from disk. Passing the comparison target in
`CommentLocationRequest` lets a detached desktop panel window or mobile Changes
view open the matching diff directly without modifying the saved branch base.
Turn comments route through their turn diff.

### Why the surface decides whether the opener exists

`canOpen` evaluates the `(comment, current runtime)` pair—for instance,
requiring the matching branch to be checked out for branch diffs and hiding
openers in mini chat.
