# Chat turn projection

## Ownership

This module projects prepared message records into turns, activity summaries, and virtualized transcript rows. [Message preparation](../DOCUMENTATION.md) owns context folding and notice classification. [Chat scroll](../scroll/DOCUMENTATION.md) owns the viewport contract, including row identity, answer chunk spacing, and height estimates.

## Invariants

- Ordered messages establish turn ownership. Replies before an opening message stay ungrouped. Windowed projection follows the full projection's opening rules so turn IDs agree; a skipped notice that opens an earlier turn requires the full pass.
- Re-projecting a single turn keeps its first non-assistant record as its opener, even when that record is a notice whose preceding answer lies outside the input. Full ordered records retain hidden user prompts merged into the turn (`mergeHiddenUserTurns`), so their replies keep ownership.
- Live-tail resolution (`streamingTailEntry.ts`) reads live parts for every assistant message in the turn so earlier steps whose base records lag the stream do not drop completed tool parts. An empty live array does not erase populated record parts, and attached notice rows keep their placement around live parts.
- Unchanged message/live-parts pairs, history entries, and timeline rows retain object identity; unchanged row arrays retain theirs for memoization. Earlier assistant text is cached by its settled parts array (`earlierAssistantText.ts`), and the last assistant record carries it for whole-reply copy and export.
- Projection cache entries (`turnProjectionCache.ts`) hold weak references so evicted transcripts are not retained. Cache versions key on each message's info reference and parts-array reference; store updates replace rather than mutate these objects in place.
- A queued user prompt alone does not retire the preceding live turn (`getTurnsWithLaterAssistant`). Final-answer lookup (`getLiveFinalMessage`) skips trailing `system` records and requires an assistant message with non-empty text and no `tool_call` parts.
- Turns containing only subagent calls or session notices keep those rows visible without an Activity fold. Hoisted pages (`getShownPages`), proposed workflow runs, and earlier text carrying a non-literal `openui-lang` fence stay visible in chronological order; `openui-lang literal` fences stay code samples.
- Grouped mode (`activityRenderMode: 'grouped'`, the default) cuts visible parts into phase segments (`activityGroups.ts`: `explore`, `edit`, `run`, `other`): consecutive calls of one phase fold behind a phase line with counts and file changes, thoughts join following work, and up to five `explore` calls (`MAX_ABSORBED_LOOKUPS`) before an `edit` or after an `edit`/`run` absorb into that phase. Standalone calls (`task`, `question`, background jobs, in-place pages/cards) and text break a group and draw in order; a `tool_result` shares its call's row. A closed group draws only the live tail (`LIVE_ACTIVITY_VISIBLE_ROWS = 7`) while running and the piece the turn ends on; opening a group indents its rows (`NestedRow`) and keys expansion on the group's first `partId`.
- With no message in the viewport (a stuck prompt or a message mounted below it does not count), hoisted text is the scroll anchor (`MessageViewportAnchor.kept` naming row and `partId`). Restoring finds the part in its current row without opening the surrounding fold.
- Answered forms fold in collapsed Activity, except a settled form after retained text keeps its summary line (`SettledAskLine`). Settled secret cards fold without a summary.
- File change extraction (`toolDiffUtils.ts`) reads Zod-validated `details` on successful `edit`, `apply_patch`, `write`, and `ast_edit` results (falling back to `call.editPreview.files`, or non-URI `call.input.path` for `write` when `resolvedPath` is absent), rejects `[workspace]/` path traversals, and preserves first-touch order across renames (`liveActivitySummary.ts`).
- Activity holds its fold open and freezes its live row window while a selection menu or inline comment editor is active (`useLiveActivityHold`), returning to the turn's current state on the last release. When the final answer lands and moves hoisted content (`pagesShown`), open menus remeasure; when a quoted step becomes the final answer, comment drafts transfer via `selectionCommentHandoff.ts`.
- Answer chunk offsets (`answerChunks.ts`) apply only when parsed Markdown blocks reconstruct the source exactly. Row cutting (`timelineRows.ts`) and size estimation (`rowSizeEstimate.ts`) match what `MessageBody` renders (including hoisted pages and settled forms). Only visible user prompts supply sticky headers (`turnHeaderCanStick`).

## Decisions

### Why turn details are lazy and not eager

`summary`, `summaryText`, `diffStats`, `changedFiles`, `activityParts`, `activitySegments`, `hasTools`, `hasReasoning`, and `stream` compute on first read via `Object.defineProperties` because long transcripts mount only a few rows. Hydrated turn inputs are fixed per record, and changed-file patch parsing waits for `getLiveFinalMessage` so diffs are not parsed while streaming.

### Why file pills open the turn diff and not a tool-only diff

File pills (`TurnChangedFilePills.tsx`) derive their list and fallback counts from the turn's own `edit`, `write`, `apply_patch`, and `ast_edit` calls, and open the canonical per-turn diff (`useOpenTurnDiff` / `useCanonicalTurnDiff`), which replays OMP's journaled writes and includes `write` results and delegated subagent edits absent from parent call patches.

### Why Grouped folds runs of calls behind one phase line

Phase kinds classify what calls do (`explore`, `edit`, `run`) rather than raw tool names, keeping earlier prose in chronological order instead of hoisting it out of context. A lone settled call draws inline without a group line to avoid an extra click to reveal one row.

### Why Activity yields while the reader acts on it

Settled folds unmount their body rows, and the live window trims older rows. Holding the fold keeps the inline comment editor and text selections mounted until the user finishes, while freezing the window avoids shifting dropped rows back into view under the pointer.
