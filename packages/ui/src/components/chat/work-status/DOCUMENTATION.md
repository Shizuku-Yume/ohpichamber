# Work-status panel

Card rendered to the right of the transcript inside `ChatContainer` reporting
current session, repository, quota, telemetry, subagent, task, workflow, MCP,
pinned message, context source, and extension readouts.

## Ownership

This module owns work-status readouts, section composition, and the shared row
controls used by the desktop card and mobile Status tab. Stores and sync
modules own fetching and reconciliation; the layout's right slot owns column
width.

## Invariants

- Turn telemetry reads canonical message usage and step timing while
  authoritatively idle (`status === 'idle'`). Busy/waiting states retain at most
  the last committed result for the same `(runtimeKey, directory, sessionId)`
  scope and clear when invalidated or on scope change.
- Subagent identities, token counts, and costs come from canonical `Subagent`
  records (`useSubagentsStore.byParent`) merged with child `Session`s by
  `childSessionId`. Warning-only activity uses `SubagentLive` and active-run
  turn membership so historical transcripts cannot trigger silent-agent warnings
  in a new run.
- Subagent activity reads inline parts only for nonterminal turns in the
  active run, pairing call/result IDs before rendering and surfacing native
  retry notices without inventing deadlines or per-tool start times.
- The Checks dot owns its `useWaitingBlink` subscription so ticks redraw only
  the dot.
- Session knowledge reads its server summary via `fetchSessionKnowledgeSummary`
  independently of the notes panel store, keyed on directory, session, and
  `useProjectContextStore` entries.
- Linked-item summaries stay indexed by list position because the same
  repository thread can be linked from multiple instances; links stay observed
  even when the sidebar row is absent.
- Context-source headings prioritize attached threads and pinned knowledge over
  ambient counts; MCP counts include connected servers only. Linked rows use kind
  icons (`git-pull-request`, tracker icon, or `record-circle`), keeping
  identifiers and states unshrunk while titles truncate.
- Pinned-message selectors read only pinned text strings rather than subscribing
  to the entire parts map. Unresolved pinned message IDs page through
  `client.getHistory` directly.
- Repository readouts use `useNestedGitDirectory` (matching the Git tab) while
  navigation stays keyed to the project root. Project ownership uses the
  worktree-aware `resolveProjectForSessionDirectory`.
- Changed-file rows stay hidden through worktree bootstrap
  (`useWorktreeBootstrapPending`) and one forced fresh status fetch afterward so
  transient setup files do not flash.
- Cost formatting keeps 4 decimal places for budget comparisons and drops
  trailing zeros. Recursive cost walks (`readSessionCostTree` in
  `sync/session-cost-tree.ts`) guard against parent-link cycles, sum
  `Message.usage.cost.total` across mounted directory stores plus subagent
  spend (`useSubagentsStore`) and descendant child sessions without double
  counting, and derive own cost from total minus child costs.
- With session cost alerts enabled, the cost next to context percentage turns
  yellow/red at warning/critical thresholds (`lib/settings/DOCUMENTATION.md`)
  independently of context-percentage color. A subagent cost split caption shows
  only when subagents exist with `subagentCost > 0`.
- Context fill uses the latest reporting assistant turn (`findLatestContextFill`
  in `stores/utils/tokenUtils.ts`) rather than summing across turns, falling
  back to the store's default limit when a model exposes none. Display
  percentages stay unrounded; color thresholds use `Math.round(percent)`.
- Row values keep their width while labels truncate. Authored names/titles use
  `dir="auto"`, branches/paths use LTR, and numeric values keep their own
  direction in RTL.
- Row actions sit above a stretched row button (`WorkStatusRow`) so controls
  never nest buttons and disabled controls keep tooltips reachable. Dense rows
  avoid hover fills and open tooltips to the left (`side="left"`).
- Context meters keep a dot-sized minimum visible fill when nonzero; explanatory
  captions align with the meter and icon edge.
- Task ordering sorts by status (`in_progress`, `pending`, `completed`,
  `abandoned`), preserves agent order within each rank, and retains completed/
  abandoned items as a session record. Mobile task labels wrap instead of
  relying on hover tooltips.
- Confirmed absence of quota providers creates no ongoing refresh demand after
  discovery until credential changes invalidate it.
- Quota loading waits for the instance to report itself initialized
  (`useQuotaStore.ensureLoadedForRuntime`): asking earlier gets an
  honest-looking "not configured" for every provider, which would then cache as
  the answer. The instance is marked loaded only once a fetch actually answered,
  so a cold or briefly unreachable instance is retried rather than left empty
  until the next three-minute refresh (`QUOTA_REFRESH_INTERVAL_MS`).
- Telemetry (`telemetry.ts`) reads `Message.timing` and `Message.usage` across
  the latest completed run's turns (or fallback user-to-assistant span):
  `totalLlmDurationMs` sums `(completedAt - startedAt)` per step,
  `totalToolDurationMs` sums gaps `(next.startedAt - prev.completedAt)` between
  steps, `avgTtftMs` averages `(firstTokenAt - startedAt)` for steps with
  `firstTokenAt`, `tokensPerSecond` divides `outputTokens` by
  `totalLlmDurationMs`, and `responseTokensPerSecond` divides the final step's
  output tokens by `(completedAt - firstTokenAt)` when the final step has no
  `tool_call` parts. Rates above 5,000 tok/s (`MAX_PLAUSIBLE_TOKENS_PER_SECOND`)
  are reported as `null` (omitted), and waits below 50ms format as `<0.1s`.
- Quota provider ID resolution (`usageHeadline.ts`) maps `modelProviderId`
  through `useQuotaStore.nativeToLogical`.
- OpenRouter compact usage summaries prefer cap rows (`openRouterSpendSelection`),
  falling back to `monthly_total` when uncapped or to a readable counter under
  its own label when the total is unknown; other providers use shortest-window
  selection even when a window is named `monthly_total`.
- Built-in section IDs (`WORK_STATUS_SECTION_IDS`) remain stable for saved
  order and visibility; hidden-state checks test against available sections so
  stale IDs do not inflate counts.
- Subagent permission/question requests keep the row flagged blocked whether
  bucketed on the child session or stamped on the root session via
  `subagentId`/`childSessionId` or matching `activeToolCallId`.
- Section presence reports clear on unmount; hidden retained cards set
  `inert` and `aria-hidden`. Overlay dismissal listeners mount only when
  visible (pausing while the sections dialog is open) and ignore clicks on
  `[data-work-status-toggle]` and `[data-work-status-popup]`.
- The card clips internal scroll shadows (`ScrollableOverlay`), hides scrollbars,
  separates `oc-glass-panel` onto an inner wrapper away from the outer shadow
  to prevent Chromium backdrop-filter artifacts, and keeps overlays out of flex
  flow.

## Structure

Every readout is a labelled row (`WorkStatusRow`: icon/leading slot, truncating
label, fixed trailing value) grouped into named sections separated by
`:not(:first-child)` CSS borders. Empty sections return `null` so the panel
collapses upward (Turn stats keeps its heading whenever a session is selected so
its collapsed state stays toggleable).

It is not a context-panel surface (`lib/surfaces/registry.ts`): it has no rail
icon, tab, persisted width, or resizer.

## Placement and visibility

`ChatContainer` renders the chat column (`flex-1 min-w-0`) alongside
`WorkStatusPanel` (`shrink-0`). `useWorkStatusVisibility` hides the inline card
when disabled (`workStatusPanelEnabled`), on mobile, when the right context
panel is open for the effective directory (`useEffectiveDirectory` +
`normalizeContextPanelDirectoryKey`), or when the chat area cannot fit
`WORK_STATUS_MIN_CHAT_WIDTH` (560) + `WORK_STATUS_PANEL_WIDTH` (300) + gutters
(24). `ChatContainer` also hides it in mini-chat and expanded-input mode, while
keeping it available on new-session drafts (without falling back to an unrelated
project directory on managed Chat drafts).

`rowRef` is a callback ref so late-attaching rows trigger measurement immediately.
Visibility measures the outer `data-chat-area` container (plus
`sidebarPendingWidth()`) rather than the chat column so toggling the card or
animating the context panel/sidebar cannot oscillate or settle twice.

## Data sources

Sections read from warm stores without an aggregated panel endpoint:

| Block | Source | Notes |
|---|---|---|
| Context + cost | `contextUsage.ts` over `useSessionMessages`; cost via `useSubagentCostRollup` | Latest reporting turn for fill; recursive cycle-safe subtree for cost |
| Branch, ahead/behind, attention | `useGitStore` directory state | Warmed via `runBackgroundNetworkTask(ensureStatus)` and `sessionEvents.onGitRefreshHint` |
| Changed files | `useGitStore` `files` + `diffStats` | Working tree state, gated during worktree bootstrap |
| PR + checks | `useFreshestSourceControlVisualSummaryForBranch` | Read-only: the panel never calls `startWatching` (the background tracker owns PR watching, and per-session watches would fan out fetches); it follows the freshest remote-keyed entry for the branch |
| Subagents | `useSubagentRows` (`useSubagentsStore.byParent` + child `Session`s) | Cost prefers `treeCost`/`cost`, else `perChildCost` |
| Subagent blockers | Directory `permission` / `question` maps | Covers child buckets and parent-attributed stamps |
| Usage | `useUsageProviderGroups` over `useQuotaStore` | Compact values in rows; full values and reset times in tooltips |
| Linked threads | `lib/linkedIssues.ts` over session metadata | Snapshot (`openchamber.linked_issues`); live status via `useTrackedItems` |
| Turn stats | `telemetry.ts` over `useSessionMessageRecords` | Computed only while expanded and idle |
| Goal | `useSessionGoal` | Respects Settings toggle |
| MCP | `useMcpStore` | Connects/disconnects via `useMcpStore` actions |
| Pinned messages | `getContextObligatoryMessages` + `state.message` / `client.getHistory` | Unresolved IDs page history directly |
| Todos | Canonical `snapshot.todos` via `useSessionTodos` | Scoped live state |
| Guest status sections | `WorkStatusExtensionSection` via `PluginPane` (`surface="status"`) | Web/PWA and Electron only |

### Context usage computation

`contextUsage.ts` computes fill from subscribed session messages and model
limits rather than `useSessionUIStore.getContextUsage` or
`useConfigStore.getCurrentModel` (which read only the active directory or do not
trigger re-renders on switch). `findLatestContextFill` treats completed
compaction summaries (`summary: true`) as `compacted` (`—`) until a subsequent
assistant turn reports tokens; running or failed compactions keep the previous
reading. There is no cost-only fallback row.

### Turn stats

Starts collapsed. Its header summary shows `elapsed · cost` when `cost > 0`, or
`responseSpeed · elapsed` when cost is absent or zero. Only the header has an
icon; metric rows share a 750ms-delay tooltip explaining each measurement.
One component-owned retained result stabilizes the display across active turns
until scope changes or records clear.

## Section order and toggles

Default order (`WORK_STATUS_SECTION_IDS` in `sections.ts`): `session`,
`repository`, `usage`, `contextSources`, `telemetry`, `subagents`, `tasks`,
`workflows`, `mcp`, `pinned`, plus guest `ext:<guestId>` sections. The
sections dialog supports drag reordering and hiding (`workStatusSectionOrder`,
`workStatusHiddenSections`, `workStatusHiddenSectionsExplicit`). Duplicate and
obsolete IDs are stripped on sanitize; missing built-ins insert in default
order (with `tasks` placed after `subagents` via `PLACED_AFTER`). Every section
is enabled by default unless `workStatusHiddenSectionsExplicit` records a user
selection.

`workStatusPanelVisible` is transient frame state used by the header and git rail
to hide duplicate readouts while the panel is visible. When all available
sections are hidden by the user, the card stays visible with a localized empty
state and settings button so recovery remains reachable; when enabled sections
merely have no data, `WorkStatusPresenceProvider` collapses the card.

The Subagents section auto-expands on the `0 -> >0` transition and caps its
expanded scroll region (`max-h-[21rem]`). Tasks starts expanded and, when
collapsed, previews only the first `in_progress` task.

## Collapsed Usage headline

When collapsed, Usage displays the shortest positive-duration window for the
active composer provider (`pickUsageHeadline` in `usageHeadline.ts`), falling
back to the display-mode label when unmatched:

- Direct match via `resolveQuotaProviderId` (`useQuotaStore.nativeToLogical`)
  takes precedence over extension groups.
- Extension groups (`ext-*`) match only when declaring a single exact provider
  ID (no alias) and having at least one row with a measurable value.
- Provider-level rows take precedence over model-scoped (`subtitle`) rows, and
  positive-duration windows take precedence over durationless rows (balances,
  tool counters).

## Actions

| Row | Opens / Action |
|---|---|
| Context | Context overview (`openContextOverview`) |
| Changes | Working-tree diff (`openContextPanelTab`, `diffScope: 'working'`) |
| Branch | Git surface (`openContextSurface(dir, 'git')`) |
| Pull request, Checks | PR surface (`openContextSurface(dir, 'pr')`) |
| Subagent | Child session read-only context-panel chat (desktop/web) or in-place navigation (mobile) |
| Subagents heading button | Subagents panel (`openSubagentsPanel`) |
| Goal | `SessionGoalDialog` |
| MCP switch / failed status | Connects/disconnects or retries connection |
| Pinned (pin icon / text) | Unpins message / focuses message via `requestMessageFocus` |
| Linked GitHub / Linear row | Opens URL or Linear panel when connected on desktop/web |

## Section data ownership and runtime scoping

Quotas, MCP status, skills, session knowledge, and tracker logins are scoped
to the connected runtime instance and cleared on switch by
`apps/runtimeEndpointReset.ts` with generation guards per store. Each section
loads its own data when mounted (`useMcpStore.ensureFresh`,
`useSkillsStore.loadSkills` keyed on `directory` + `isConnected`,
`useQuotaAutoRefresh`, and `sessionEvents.onGitRefreshHint`) via the
background-network gate, without depending on header dropdowns or other
surfaces. Same-origin web pages and Electron dev proxies still resolve a
runtime identity (`local` or HTTP origin) even with an empty API base.

## Persisted panel state

`workStatusExpandedSections` and `workStatusScrollTop` persist in `useUIStore`.
Scroll position restores in the scroller callback ref via
`useUIStore.getState()` and resets on `sessionId` change, with scroll writes
coalesced to one per animation frame.

## Current limits

- Test/build/dev-server status and LSP diagnostics are not shown in this panel.
