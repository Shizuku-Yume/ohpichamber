# Chat message preparation

## Ownership

This module owns display records and prompt previews shared by the chat
timeline and its navigators, running-work context, streaming text boundaries,
and the visual kit shared by generated pages and UI blocks. Turn projection
belongs to [turns](turns/DOCUMENTATION.md); viewport behavior belongs to
[scroll](scroll/DOCUMENTATION.md). Transport and authoritative message state
belong to the Canonical Client and sync modules.
## Invariants

- Composer context belongs only to the prompt sent with it. A contiguous
  synthetic run before that prompt supplies its attachments; context just after
  the optimistic prompt also belongs to it when its ID precedes the prompt's.
  Minted IDs preserve attachment ownership and order while echoes arrive individually.
- Synthetic messages without user context stay hidden unless they are a
  background report or session notice. Notices remain visible to turn splitting
  even when their role renders nothing; composer-visible agent and model
  changes produce no duplicate transcript row.
- Notices arriving during a step stay with that step after completion,
  including when another prompt queues behind it. Outcomes without an end time
  count as finished so old history does not absorb later notices. Notices
  awaiting the first step stay in the prompt's turn until it arrives; notices
  after an answer sit between turns unless they open the next step's turn.
- Background reports and compactions open turns so the agent's reaction appears
  below them. The last skipped notice between an answer ending with `stop` and
  the next assistant message separates their turns; notices between `tool-calls`
  steps leave the run together.
- Prompt previews use the same folded context as user bubbles so attachment-only
  prompts keep a label; a lone empty text part supplies no visible prompt.
  Change requests without a provider default to the GitHub pull-request
  caption, and React preview callers include the provider descriptor in memo
  inputs so newly loaded provider metadata updates wording. Rail previews read
  context captions without depending on link-chip labels.
- Unchanged normalized messages, folded user and assistant entries, and preview
  parts keep object identity so turn reuse and rail memoization do not invalidate
  unchanged rows.
- Display normalization places each tool result immediately after its matching
  call in the same message while keeping canonical arrays and part identities
  unchanged; orphan results keep their position. Live-tail and history
  preparation share this normalization.
- Running-action notes accompany user sends and record delivery per target
  session. Delivery memory lives for the app lifetime: reloading can repeat a
  note, and a run that starts and stops between sends emits none.
- Background subagent activity comes from busy child-session status because a
  background command has no parent transcript entry until its report arrives.
  The running-run list excludes runs already owned by tool-call rows, delivered
  reports, or workflow cards.
- Generated pages and UI blocks share visual-kit variables and CSS. Pages supply
  the app's rem via `--oc-rem` and compute tile tones independently of the app
  stylesheet, using smaller dark-theme mixes near black.

## Decisions

### Why pending background records wait for the user's answer

While a page or secret card waits, background records stay out of the displayed
timeline so they do not start a new turn above the waiting question. When
nothing is held back, the original array identity is preserved.

### Why streaming reveals completed blocks rather than individual tokens

Revealing completed blocks prevents word rewrapping on the last line during
streaming. A heading or bold-only title waits for its following block so it
never appears alone; the start of a new block finishes its predecessor.

### Why long streaming tails have a boundary fallback

Once a held tail (such as a long fence or unbroken paragraph) exceeds the
threshold, complete lines and then sentence or word boundaries release text
while the incomplete word stays held.

### Why chart series use a separate palette from syntax colors

Syntax colors can place similar hues beside the theme accent. The shared chart
palette keeps adjacent series distinct, starts with the app accent, and uses
darker hues on light backgrounds.
