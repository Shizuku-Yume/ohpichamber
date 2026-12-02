# Chat Message Parts: Rendering Architecture

This folder owns renderers for chat message parts (text, tools, reasoning, placeholders) and shared tool presentation helpers.

## High-level flow

- `MessageBody.tsx` composes `body/` (`useAssistantRenderedParts.tsx` draws assistant rows).
- Tool rendering splits into two paths:
  - **Static grouped tools** -> `StaticToolRow` in `ProgressiveGroup.tsx`
  - **Expandable tools** -> `ToolPart.tsx`
- Shared tool icon mapping lives in `toolPresentation.tsx` (`getToolIcon`).

## File responsibilities

- `SecretRequestCard.tsx`
  - Reads `{ action, input }` arguments from the canonical tool part via `pageRenderView` (flat and `parameters` forms remain supported).
  - Renders the memory-only `secret.run` form from canonical calls in `ShownToolCard`. Host field lookup supplies inputs and remembered-field labels; lookup failures remain visible and retryable. Only submitted field values and remembered field names reach the Host answer route, never chat history or browser storage.
  - Completion, decline, expiry, unmount, and runtime switching clear inputs. Transport errors show generic localized messages without echoing response bodies. File-mode `secret.request` is refusal-only and collects no value.
  - Web/PWA, Electron, hosted mobile, and Capacitor use authenticated `runtimeFetch` against their connected Host; mobile executes no commands locally.

- `ProgressiveGroup.tsx`
  - Renders grouped Activity rows (`TurnActivity`) and `StaticToolRow`, including `getToolShortDescription` and compact `read` call navigation. Results always retain an expandable body.

- `ToolPart.tsx` & `toolRow/*`
  - `ToolPart.tsx` wraps `ToolPartErrorBoundary` and `toolRow/ToolPartContent`; expanded output, diffs, JSON trees, task rows (`TaskToolSessions`), and scrollable sections live under `toolRow/`.
  - Renders canonical `tool_call` and `tool_result` rows, headers, reported diff counts, errors, images, and output.
  - Uses `ToolPartDiffPreview.tsx` (`@pierre/diffs`, lazy loaded with Shiki themes, unified/split modes, line metrics) and falls back to `PlainDiffFallback.tsx` above `isToolDiffPreviewOversized`.
  - Opens `ToolOutputDialog.tsx` with decoded native output text/language, unified patch text (`isDiff`), or typed image/mermaid payloads (never inspecting legacy metadata, input aliases, or read-output envelopes). Generic JSON still opens `JsonTreeView`.
  - `TaskToolSessions` and collapsed `task` headers subscribe to `useSubagentsStore` slices matched by `toolCallId` (hydrating via `hydrateParent` when `details.async.state === 'running'` even while collapsed, falling back to `async_job_result` statuses and `details.progress` while empty); `TaskToolSessions` renders per-subagent rows with `OpenSubtaskButton`/`openSubagentsPanel` links and suppresses `Spawned N background agents … proc://` boilerplate when structured rows show. Failed child queries preserve known rows and expose retry.
  - Desktop opens a read-only context tab, pinned columns reuse `openSession`, and mobile selects the child in place.
  - `TurnActivity` and `ProgressiveGroup` pass session/directory through `MemoExpandableToolRow`, whose comparator includes both.
  - Calls and results keep separate `partId` keys and toggle states; results borrow input only from the exact matching `toolCallId` and tool name within the turn.
  - One-line descriptions come from `lib/toolPresentation` (`describeToolCall`/`describeResult` over `TOOL_PRESENTATIONS` in `presentations.ts`, composing `helpers.ts`, `vibePresentations.ts`, and `structuredPresentations.ts`). `toolDiffUtils.ts` owns native result paths and numbered edit/`ast_edit` diff conversion; call inputs never prove a performed change.
  - `input.i` tool intent surfaces via `normalizeIntent` (`lib/toolPresentation/intent.ts`) as a fallback/secondary label; `formatToolInput` strips `i` from raw JSON.
  - OMP `edit` inputs (`hashline` `[path#TAG]`, `apply_patch` `*** Add/Update/Delete File:`/`*** Move to:`, `sloppy` `*** Edit File:`) resolve target paths via `lib/toolPresentation/editInputPaths.ts` (`parseEditInputPaths`) so running edits show paths and quick-open immediately.
  - `bash` results show `details.async` and `details.service` badges in `bashSummary`; `find` output parses indented `path:start-end  score  snippet` lines via `findOutputParser.ts`; `ask` HTML `<form>` outcomes render `{ data, notes, timedOut }` via `askAnswers`; `tts` and autoresearch tools (`init_experiment`, `run_experiment`, `log_experiment`, `update_notes`) are registered in `TOOL_PRESENTATIONS`/`groups.ts` and pinned by `lib/toolPresentation/coverage.test.ts`.
  - `bash` call descriptions and `eval` first-line fallbacks keep up to 400 characters (cut safely before split surrogate pairs) for CSS truncation; `subagentActivity` trims previews to 100 characters (`PANEL_COMMAND_LENGTH`).
  - Structured tool cards:
    - `VibeToolCard.tsx` (`vibe_spawn`, `vibe_send`, `vibe_wait`, `vibe_kill`, `vibe_list`) Zod-parses `VibeToolDetails`, rendering composer headers/quotes, TV-wall `screens[]` with collapsible traces/output tails, `OpenSubtaskButton` + `SubagentsPanel` links, and op footers (`hooks/useVibeSpawnSubtask.ts` also surfaces `OpenSubtaskButton` on `vibe_spawn` headers).
    - `WaitToolCard.tsx` (`wait`) Zod-parses `CoordinationDetails` (`jobs[]`, `agents[]`, `cancelled[]`, `interrupted`).
    - `StructuredToolCards.tsx` dispatches `debug`, `github`, `goal`, `security_scan`, `checkpoint`, `rewind`, `yield`, `think`, `report_issue`, `resolve`, `reject`, and `propose` to `structuredCards/*` (`DebugAndGithubCards.tsx`, `GoalAndSecurityCards.tsx`, `WorkflowTextCards.tsx`, `SharedCardPrimitives.tsx`, `shared.ts`).
    - `ToolStructuredBody.tsx` wires `VibeToolCard`, `WaitToolCard`, `StructuredToolCard`, and `ToolScalarInputRows` into `ToolPart.tsx`; `StructuredToolInputs.tsx` renders inputs for `task`, `ast_edit`, `todo` (when `TodoCard` is absent), and `generate_image`. `isRawInputSuppressedTool` suppresses raw `formatToolInput` JSON for tools with structured cards/headers; flat-scalar generic/MCP inputs render `<dl>` rows via `flatScalarInputRows` (`toolDisplayContent.ts`), reserving JSON for nested payloads.
    - `preferredDisplayContent` and `preferToolDisplayContent` (`toolDisplayContent.ts`) prefer `details.displayContent` over model-facing hashline text for successful `read`, `grep`, and `ast_grep` results.

- `ReadToolGroup.tsx`
  - Groups consecutive `read` calls within a turn into a collapsible tree with line ranges, status icons, and non-interactive labels for internal URIs (`proc://`, `agent://`); preserves error outputs when expanded.

- `toolPresentation.tsx` & Guest tool presentations (`contributes.tools`)
  - `getToolIcon` maps tool names and optional guest rules (`icon` wins when present in the sprite).
  - The Guest SDK catalog loads on web/PWA and Electron embedded Node Host (`useGuestToolPresentation` / `resolveGuestToolPresentation`; exact matches beat suffix wildcards; no namespace stripping maps custom tools onto built-ins). Result headers can combine paired input and decoded output; `GuestToolTable.tsx` renders tabular JSON up to 200 rows. Hosted mobile and Capacitor mark the guest catalog unsupported while keeping built-in tool rendering unchanged.

- `toolRenderUtils.ts`
  - Defines `isStaticTool`, `isExpandableTool`, and `isStandaloneTool`.

- `ReasoningPart.tsx`, `JustificationBlock.tsx`, `reasoningText.ts`
  - Renders thinking/justification blocks (`ReasoningTimelineBlock`); duration is hidden in `sorted` mode.
  - Reasoning streaming derives strictly from `streamPhase === 'streaming'` (in `live` mode); cached parts outside that phase render complete.
  - Live reasoning displays 100 ms throttled partial paragraphs; collapsed headers keep up to 400 characters in the DOM for CSS truncation without per-row `ResizeObserver` churn.
  - `TimelineNoticeCard.tsx` renders `async_job_result` delivery cards with links to open the child session or `SubagentsPanel`; compaction notices render separately as `CompactionDivider` (`../../SessionRecapSpacer.tsx`) with method, token counts, summary, and warning.
  - `reasoningText.ts` (`cleanReasoningText`) normalizes CRLF/CR, preserves `\n\n` paragraph breaks, keeps empty lines (collapsing runs to one and converting invisible-only lines to empty lines), strips leading `> ` markers, and drops only whole-line `<!-- -->` sentinels (and trailing unterminated `<!--` while streaming) outside fenced code blocks. Single newlines render as line breaks only in `variant='reasoning'` (`remarkLineBreaks`).

- `components/LiveTurnActivity.tsx` (relative to `chat/`)
  - Owns the optional live-mode turn fold enabled when Activity Default is Collapsed (`LiveActivityCollapse.tsx`, `liveActivityContext.ts`, `lib/turns/liveActivity.ts`, `lib/turns/liveActivitySummary.ts`).

## Behavior invariants

### Live history disclosure and changed-file pills

- Activity Default is shared across modes. In `live` mode, Expanded (`summary`) keeps the timeline flat; Collapsed adds one Activity header after turn completion or interruption without nested subgroups, side lines, height caps, or inner scrollers.
- Active turns stay open without an Activity header. A turn settles into a fold once `getLiveFinalMessage` finds a trailing assistant message with non-empty text and no `tool_call` parts (skipping trailing `system` records) or once a later visible turn has an assistant response (`getTurnsWithLaterAssistant`; queued user prompts alone do not settle it). Hidden user continuations keep the mapping from `projectTurnRecords`.
- Manual expansion persists across metadata updates and virtualization within the session. `LiveActivityCollapse` runs a finite 180 ms height transition (respecting reduced motion), delegates end-pinning to the timeline, skips mounting collapsed history bodies, and avoids animating initial history loads. Layout-effect replays settle requested targets and ignore callbacks from cancelled animations.
- The fold header keeps its summary when expanded, uses `-` for diff deletions, and reports five categories: changed files, codebase exploration, commands, web research, and subagents (narrow columns show file changes only; exploration and research are boolean flags; subagents count distinct child IDs; commands count calls).
- File statistics (`summarizeLiveActivity` in `lib/turns/liveActivitySummary.ts`) come exclusively from successful `edit`, `write`, `apply_patch`, and `ast_edit` tool results (`toolDiffUtils.ts`), deduplicated by call key and canonicalized path with rename tracking. Per-file results take precedence over whole-call counts, incomplete/unparsed edits set `hasCompleteDiff = false` (suppressing partial line totals), and `write` input content never supplies added-line counts.
- Completed-turn file pills (`TurnChangedFilePills.tsx`, `showTurnChangedFiles`) show `projectTurnChangedFiles` in first-touch order once `getLiveFinalMessage` settles (omitting line counts when unrecoverable). Files modified only inside delegated `task` subagents are absent from the pill list; clicking any pill opens `useOpenTurnDiff` (`useCanonicalTurnDiff`) for the full canonical turn diff.

### Why a `write` row prefers a reported diff to its input preview

Native `write` calls report no diff, so the row renders call content as a diff preview; plugins that replace file tools can return a reported diff (which also includes deletions on overwrite and supplies `resolveToolQuickOpenTarget` line numbers). `ToolPart` gates the input preview by whether the result actually draws a valid patch (`ToolPart.write-row-diff.test.tsx`), falling back to the input preview when an extension overrides the output or the diff field holds unusable text/diagnostics.

### Message parts, media, and attachments

- Assistant Markdown treats raw HTML as inert text and sanitizes generated HTML (forbidding `script` and `style`). Safe custom app links (including `vscode://`) use app-link confirmation; session links open in place. Mobile disables file-reference annotation and stat probes; web and Electron keep directory-scoped file navigation.
- User text parts carry typed session mention identities captured at send and sniff legacy `<terminal_context>`, `GitHub issue context (JSON)`, and `Linear issue context (JSON)` blocks into `UserContextPart` cards (`lib/messages/contextParts.ts`). `code-comment` and `file-quote` cards include a source-open button (`components/comments/useOpenCommentSource.ts`). Raw context-sidebar rows share `rawMessagePreview.ts`, and token extraction reads `Message.usage.totalTokens` only.
- Assistant Markdown loads embedded and workspace-local PNG/JPEG/GIF/WebP images lazily near the viewport (≤ 10 MiB, validated by magic bytes, at most 12 distinct sources per message) and draws them inline in equal-height rows; before load they show an icon-plus-filename label. Remote HTTP(S) images stay external links and never load inline. Clicking an assistant image opens the attachment preview overlay as a gallery of the message's images. Local reads use message-scoped grants and the authenticated `/api/fs/raw` route (or path-bound `outsideFileGrant` for verified temp-dir files). Details: `../../markdown/DOCUMENTATION.md`.
- Native `read` calls render via `StaticToolRow` with separate expandable result rows. Every other native or custom tool renders via `ToolPart`; unknown tools show full structured input and output.
- Native SDK results have `{ content, details }`. Text blocks (`toolRenderers.unwrapTextBlocks` unwraps up to four nested serialized `{type:"text",text}` envelopes) and supported raster images render directly; unknown blocks stay visible as JSON. Collapsed JSON rows defer parsing/highlighting.
- Native `edit` diffs use compact numbered lines (`+12|`, `-12|`, ` 12|`) converted to unified patches by `toolDiffUtils.getToolDiffs`. Native `bash` final output normalizes ANSI sequences with a bounded synthetic-cell budget.
- Streamed assistant and reasoning text holds back only an incomplete GFM table row (`lib/streamTextCommit.ts`); all other blocks append immediately while the event pipeline flushes at 33 ms.
- Canonical projection places `tool_result` at `<call-part>:result` in the calling message and streams partial output via `part.updated`; the live tail overlays live parts without moving parts between messages.
- `MessageFilesDisplay` accepts native `Part[]` and a session-derived `workspaceId`, rendering `attachment` parts across web, Electron, hosted mobile, and Capacitor via `canonicalClient.readAttachment` (never guessed Host paths or legacy data URLs). Object URLs are owned and revoked on replace/unmount/workspace switch, errors remain visible, and stale async reads cannot reopen popups.

## Changing native tool descriptions

1. Update input/output descriptions in `lib/toolPresentation/presentations.ts` (`TOOL_PRESENTATIONS` `describeCall`/`describeResult`).
2. Keep compact `read` navigation and path display in `ProgressiveGroup.tsx`.
3. Keep expandable output/error/attachment behavior in `ToolPart.tsx` and decoding in `../toolRenderers.tsx`.
4. Keep icons in `toolPresentation.tsx` and native reported diffs in `toolDiffUtils.ts`.

Descriptions must not invent protocol metadata or infer mutations from call input alone.

## Safe editing checklist

- Static vs expandable classification lives in `toolRenderUtils.ts` over `isStaticTool` in `lib/toolPresentation/index.ts` (compact today: tools grouping as `read`, plus `skill`; only rows with a direct in-app navigation destination stay compact). Validate both `sorted` and `live` render modes when changing tool rows.
- Keep icon logic in `toolPresentation.tsx`, static copy in `ProgressiveGroup.tsx`, and expanded rows in `toolRow/ToolPartContent.tsx` and `toolRow/ToolExpandedContent.tsx`.
- After edits run `bun run type-check`, `bun run lint`, and `bun run build`.

## File map

- Text: `AssistantTextPart.tsx`, `UserTextPart.tsx`, `UserContextPart.tsx`, `assistantTextVisibility.ts`
- Tools: `ToolPart.tsx`, `ToolStructuredBody.tsx`, `VibeToolCard.tsx`, `WaitToolCard.tsx`, `StructuredToolCards.tsx`, `structuredCards/*`, `toolDisplayContent.ts`, `findOutputParser.ts`, `ProgressiveGroup.tsx`, `ReadToolGroup.tsx`, `toolPresentation.tsx`, `toolRenderUtils.ts`, `ToolRevealOnMount.tsx`, `GuestToolTable.tsx`, `ShownToolCard.tsx`, `SecretRequestCard.tsx`, `HtmlRenderFrame.tsx`, `UiPageFrame.tsx`
- Reasoning/justification: `ReasoningPart.tsx`, `JustificationBlock.tsx`, `reasoningText.ts`
- Status/placeholders: `WorkingPlaceholder.tsx`, `BusyDots.tsx`
- Utility: `MinDurationShineText.tsx`
