# UI blocks

## Ownership

An assistant reply can carry fenced `openui-lang` blocks. This module owns the component catalog (`catalog.ts`), block parsing and rendering (`UiBlock.tsx`), reply submission (`replyAnswer.ts`), and the built-in guidance text (`guidance.ts`). The Markdown renderer decides where a block draws (`MarkdownCode`, `MarkdownUiBlock`). The Agent Service delivers the generated guidance inside the native `ohpichamber_render` tool description.

## Invariants

- Only an assistant reply on screen draws interactive blocks (`MarkdownRenderer` sets `uiBlocks` for the `assistant` variant). Copies keep the source; image exports draw built-in blocks with the captured Markdown theme and keep unavailable extension source. Export roots do not mount a theme service. User messages, reasoning, tool output, and document previews show the fence as code.
- `catalog.ts` is the single source for the parser, validation, and agent component signatures. Extension components (`contributes.blocks`) cannot claim a built-in name or one already claimed by an earlier extension. After changing the catalog, run `bun run --cwd packages/ui ui-blocks:generate`; `guidance.test.ts` fails while the worker copy is stale.
- A finished block with any parser error, undefined or unused name, `$state`/query/mutation, or no `Stack` root draws only its source and diagnostic reasons, except a reply block with no fields, Buttons, or expressions (and not cut short) renders its sound parts with the lost-part notice beneath it. A block never drops parts silently.
- While streaming, a node renders the last props that parsed against its schema; nodes that have never parsed draw nothing.
- Fields and Buttons are active only once a block is finished inside a settled assistant reply or a waiting `ohpichamber_render` page; elsewhere they render disabled.
- A waiting page takes one answer: pressing a button submits immediately and freezes the block.
- In a reply block, presses select choices rather than sending immediately. Each card with a unique title is one decision named by that title; elsewhere buttons sharing a `value` form a decision (buttons without a `value` form one group). Each decision takes a button, the card's note alone, or both. Once every decision has an answer, or the user presses "Send chosen", all answers submit together and the block freezes. Answered cards without fields fold with their answer and a Change toggle; narrow cards put the title on its own row.
- A reply block with fields and no Button gets a "Send" button and Sent / Not sent status line; it stays disabled until a field has a value and disappears after send. On a failed send, clearing every field disables Send and hides "Not sent" until a value is entered (blocks with an answering extension frame keep the line). Blocks with any Button send through those buttons alone.
- A primary button marks the agent's recommendation and stays tinted until its decision is answered, when only the chosen button carries the tint and check.
- `@openuidev/lang-core` is a dependency of `packages/ui` only and must stay out of `packages/web`'s dependencies.
- `UiBlock` also runs standalone inside shared pages (`../../../share-document/DOCUMENTATION.md`) where stores, runtime APIs, and Markdown rendering are replaced by shims; new imports under `uiBlocks/` enter shared-page bundles and may require shims there.
- Finished trees must pass runtime schemas even when accepted by the parser: object-literal elements, partial nodes, and chart series whose value count differs from labels remain invalid.
- Submissions are claimed synchronously before React state updates so extension frames cannot double-submit within one render; only a failed send releases the claim, and answers arriving via session sync freeze the mounted block.
- Card notes sit outside button `Row`s so the row moves as one unit. A `Tabs` content container stays mounted even without a selected tab so an injected Send remains reachable.
- Missing chart points break lines and omit bars; isolated points still draw a dot. Chart focus and pinned labels clear when streaming edits or tab changes shrink data, and pointer exit debounces briefly to prevent hover flicker across lines.
- Kit theme variables apply at the root before paint and update with theme changes.
- Choice controls own keyboard focus and stop click propagation to the option row; disabling a date field disables its time inputs and menu.

## Decisions

### Why image exports draw an inert block

Detached exports use `UiBlock` without a session provider; nested Markdown inherits the `image` purpose, theme, and syntax highlighting. Animations pause so progress bars render at full size. Extension frames have no offscreen snapshot, so exports keep their source and notice beside sound built-in parts; failed chunks fall back to source and retry without page reloads ([on-demand imports](../../../lib/DOCUMENTATION.md#on-demand-imports)).

### Why an extension's component is a frame in the block

Active extensions add components to `parseUiBlock` (`contributes.blocks`), and the server formats their signatures into `ohpichamber.extensions` so `lang-core` stays out of `packages/web`. `ExtensionBlockFrame` mounts each call inside the extension's sandboxed frame once the block is finished and first scrolled into view (`IntersectionObserver`); once mounted it stays mounted, and remembered heights restore the frame's geometry across virtualization remounts. When an extension is absent, its component is unknown and the reply renders remaining sound parts with an unavailability notice. Mobile surfaces (hosted mobile web and Capacitor) mark the guest catalog unsupported, so extension components never resolve there and draw as unknown.

### Why OpenUI's language and only `lang-core`

`lang-core` streams prefix-by-prefix so blocks grow live and diagnostics identify component, argument, and signature. `@openuidev/react-lang` and `@openuidev/react-ui` bundle competing UI/icon stacks and override styling; rendering the evaluated tree with OhPiChamber components preserves theme consistency and bundle size.

### Why the worker gets generated text and not the catalog

Exporting a generated signature string keeps the catalog, parser, and browser dependencies out of the Agent Service worker.

### Why a reply's answer sends synthetic context first and records metadata after acceptance

`sendUiBlockReplyAnswer` (`replyAnswer.ts`) hands the choices to the agent as `context: [{ kind: 'synthetic', text }]` using the session's last model selection (`resolveReplyOptions`) so the agent continues without a visible user bubble, then writes the answer into `session.metadata.ohpichamber.uiBlockAnswers` via `patchSessionMetadata` so every client renders the block as answered after reload. Sending per-press user messages would trigger a turn per card instead of collecting all decisions together. A waiting `ohpichamber_render` call submits through `/api/ohpichamber/render/answer` instead.

The record lands only after delivery is accepted because the merge patch cannot delete one `uiBlockAnswers` entry (record values are never null), so a record written before delivery could never be rolled back when the send failed — the original data-loss bug, where an answered card hid choices the agent never saw. Delivery picks its mode from authoritative live activity but lets the server's refusal decide: a fresh `run` when idle, a `follow-up` when busy (the answer lands as the next turn rather than steering a run mid-task — unlike the Host's waiting-page answers, nothing in the active run is waiting on a reply block). `RUN_ACTIVE` switches to follow-up, `RUN_NOT_FOUND` back to a run, and a session crossing a run boundary can refuse both in a row, so attempts alternate until an 8 s deadline. Transport breaks after the request left are decided by the admission receipt (`RUN_ACTIVE`/`RUN_NOT_FOUND` rejections alternate too; acceptance succeeds; anything else fails) instead of risking a duplicate retry or a silent loss. A definite failure leaves no record and the block stays answerable with its choices intact; a metadata failure after acceptance is only logged, because the agent already has the answer and reporting failure would invite a duplicate.

### Why unsent reply choices stay in `sessionStorage`

`ReplyUiBlock.tsx` persists unsent drafts in `sessionStorage` keyed by `[runtimeKey, directory, sessionId, messageId, blockKey]` so thread switches and reloads preserve partial selections, clearing the draft on send or recorded answer. Waiting pages and exports do not persist drafts.

### Why Table draws as a Markdown table

`Table` renders a GFM table string through the chat's Markdown renderer so column fitting, copy, and download match reply Markdown tables without a second table implementation. Cells escape `|` and preserve backslashes.

### Why text with a block stays out of a collapsed Activity

`getShownPages` includes non-final assistant text containing an interactive `openui-lang` fence so collapsed Activity keeps earlier blocks visible in place (`../message/parts/DOCUMENTATION.md`).

### Why blocks and HTML pages share one visual kit

Chart series colors, badge tones, legend dots, bars, and boxes share `../lib/visualKit.ts` (`kitVariables`, `chartSeriesColors`, `KIT_SHARED_CSS`) across UI blocks and generated HTML pages (`../message/parts/htmlRender.ts`). Pages alias `--chart-N` and status variables so custom page CSS recolors the kit consistently.

### Why components follow app idioms

- **Charts:** Single-series `LineChart` uses an area spanning its own values with latest value and delta; multi-series lines start from zero with hover/tap legend focus, crosshair, and tooltip. `BarChart` renders a ranked list with unit suffixes; totals and shares render only when `whole` is set, avoiding invalid sums on percentages or averages.
- **Stat and Progress:** `Stat` tiles sit in equal-column grids; `Progress` displays counts (unless max is `100`) and turns green with a check at completion.
- **Steps:** Connected marks avoid continuous pulse animations (long-lived blocks would keep the compositor busy); unstarted steps render at normal contrast unless marked `todo`.
- **Forms and controls:** `Choice` uses app Radio/Checkbox controls with no hover row fill; text fields use app `Input`/`Textarea`; `DateInput` reuses `components/ui/date-time.tsx` (inheriting 12/24h and week-start preferences); `Slider` reuses the voice slider snapped to valid steps; `Details` keeps closed field values mounted; `Callout` reserves tinted boxes for warnings/errors; `KeyValue` uses dotted leaders with wrapped values inside the column; `Tabs` wrap content in a card tile; `Table` inside a card/tab spans cleanly without a second border.

### Why a waiting form always offers a note and Send

Waiting `ohpichamber_render` forms always include an "Add a note" slot before their trailing button row (`noteSlot` -> `data.note`) and append a "Send" button when no `Button` is present, ensuring users can qualify or submit choices even if the agent omitted them. Reply blocks with fields and no `Button` get the same Send button (requiring at least one non-empty value) and remove it after send; per-card note toggles sit at the end of card button rows and reveal "Answer with the note only".

### Why a waiting form steps through Tabs

On a waiting `ohpichamber_render` page, `Tabs` renders Next on every tab except the last (and moves the note/Send to the last tab when no trailing buttons exist). Next focuses the opened tab (`preventScroll`) and emits `ohpichamber:tab-step` (`../lib/scroll/DOCUMENTATION.md`) so the timeline scrolls the tab start into view while keeping host controls (such as Decline) below the block.

### Why a titled card is one decision

Agents often assign distinct values to each option button on a card (`Card` per item). Keying the decision on a unique card title groups those buttons into one foldable decision while leaving duplicate-title cards and waiting pages (which submit on first press via `data.value`) keyed by `value`. Answered cards fold with a Change control so remaining undecided cards stay prominent.

### Why `<openui-lang>` tags and `openui` fences draw as blocks

`taggedBlocks.ts` normalizes line-leading `<openui-lang>...</openui-lang>` wrappers and `openui` code fences (outside existing fences) into `openui-lang` fences before rendering so valid model output still renders despite fence-label drift.

### Why broken blocks show reasons and fold source

Blocks with errors show parser reasons with a collapsed "Source" disclosure instead of dumping the full program inline. In a reply (where the agent has finished), non-form display blocks render their sound parts and list errors below; forms and waiting pages fail atomically so partial questions cannot take ambiguous answers, and waiting pages return the errors to the agent to retry.

### Why named arguments and stray quotes have dedicated errors

- **Named arguments:** Positional signatures like `label: string` lead agents to write `label: "Pick"`, shifting all following positional arguments. When a finished block reports excess arguments or undefined names, a tokenizer scan surfaces one named-argument error instead of cascading positional errors.
- **Stray quotes:** Unescaped `"` inside strings splits expressions with misleading token errors. `escapeStrayQuotes` (`strayQuote.ts`) speculatively escapes glued string breaks that keep balanced brackets and compares parser diagnostics; if errors drop without cutting the block short, `STRAY_QUOTE_ERROR` precedes remaining errors (never rendering the repaired source). Known gap: stray quotes inside object-literal values (e.g. `Steps([{title: "Run "build" first"}])`) are not flagged by `lang-core` and render truncated.

### Why OpenUI state, bindings, and actions are disallowed

`$state`, field bindings, and action mutations require reactive stores and separate security review; finished blocks declaring state, queries, or mutations are rejected.

### Why `Card` requires a title and guidance shares vocabulary

Positional binding requires a first argument on `Card` (pass `""` for untitled cards). Guidance states child-list and tone rules once and uses only valid block examples so agents learn the exact grammar `lang-core` accepts.

### Why loaded renderers, parsers, and frame heights stay cached

`UiBlock` and `ExtensionBlockFrame` load lazily on first use, and extension parsers cache by catalog across streaming re-parses. Remembered frame heights restore virtualized frame geometry before load, with zero inline padding overriding `.oc-box`. Blocks resolve their directory independently because they also render on pages without reply Markdown context, and embedded rules keep card tables unframed and badges fixed-width inside flex columns.

### Why numeric rendering, axes, charts, and answer summaries behave consistently

Tables and stats use narrow-space grouping regardless of UI locale so agent numbers stay readable. `Progress` multiplies before dividing and slider starts snap to step precision to avoid float drift; `axisTicks.ts` rounds per indexed step and caps generation near `Number.MAX_VALUE`. HTML chart dots stay circular when SVG stretches, charts stay LTR, and `Steps` wrap to columns when narrow. Source edits clear errors in place without remounting tabs. Answer summaries omit lone Send controls while retaining full `data.values`.
