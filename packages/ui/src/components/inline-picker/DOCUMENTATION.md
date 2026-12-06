# Inline pickers

## Ownership

This folder owns inline suggestion pickers triggered while typing in text fields
and shared caret-popup placement (`placement.ts`):

- `placement.ts`: `placeCaretPopup` and off-screen `textareaCaretCoords`
  measurement.
- `useInlinePicker.tsx`: host for fields reporting their own text and caret
  (such as CodeMirror comment editors).
- `useTextareaInlinePicker.tsx`: native-listener host for plain `<textarea>`
  elements (`Textarea` primitive and `useEmojiPicker`).

Each picker is an `InlinePicker` (match rule + list component exposing
`handleKeyDown` and optional `hasResults`). Emoji lives in `components/emoji/`,
comment snippets in `components/comments/`. The chat composer keeps its own
trigger resolver (`chat/composer/language/triggers.ts`) and uses
`placeCaretPopup` via `useAutocompletePosition`.

## Adding a picker

Implement the list component and `InlinePicker` descriptor, then add it to
`COMMENT_PICKERS`, a textarea's picker array for `useTextareaInlinePicker`, or a
composer trigger kind.

## Invariants

- Popups open above the typed line starting at the trigger within field bounds,
  dropping below only when space above is shorter than preferred height and
  less than space below (accounting for `--oc-keyboard-inset` on mobile).
- Anchored at the trigger so the popup stays put as the query grows.
- Lists share consistent styling: 420px wide (560px for `@`/`/` in the
  composer, 280px for emoji; full composer width on mobile), 4px inset, nested
  row radius, muted one-line description, trailing scope.
- Key interception runs only once results exist (`hasResults` or omitted),
  handling arrows, Ctrl+N/P, Enter, Tab, and Escape, and never during IME
  composition.
- `typedOnly` pickers open only on typed input; pastes, drops, and caret moves
  update or close an open list.
- Selection replaces the matched trigger + query only if the field text still
  matches what was open; replacement places the caret after inserted text.
- In `placement.ts`, `top` for above-line placement denotes the popup's bottom
  edge; below-line placement uses the caret line bottom. Query changes
  remeasure to account for line wrapping.
- Picker array order resolves overlapping matches. Pressing inside a popup keeps
  field focus and stays inside the enclosing host's interaction boundary.
- Textarea listeners track `fieldRef.current` across remounts.

## Decisions

### Why at the caret and not the field edge

Anchoring at the trigger keeps suggestions where the user is looking rather than
at a distant field corner.

### Why native listeners on textareas

Attaching native listeners (`input`, `keyup`, `click`, `blur`, plus window
capture-phase `keydown` filtered to the active field) avoids changing
`Textarea` props and ensures Enter/Escape are intercepted before React send or
close handlers run.

### Why `execCommand('insertText')` for replacement

Inserting via `execCommand('insertText')` triggers React `onChange` and
preserves browser undo history, falling back to the native value setter +
`input` event only when unavailable.

### Why portals and fixed placement rules

Pickers portal out of glass/overflow containers (and into the enclosing modal
dialog when inside one so modal outside-click rules do not treat them as
outside). Fixed placement sets `right: 'auto'` so the computed left edge alone positions
the popup, respects `--oc-keyboard-inset` (`lib/mobileKeyboardInsets.ts`), and includes
the rest of the current word in `textareaCaretCoords` mirror measurement so line
wrapping matches the visible textarea.
