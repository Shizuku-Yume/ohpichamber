# Subagents panel

## Ownership

The context panel's Subagents surface shows every subagent of the active session, its live activity, pending approvals or questions, full report, and assigned task. Each row reuses `SubagentStatusRow` fed by `useSubagentRows`, keeping the panel and the work-status section consistent; in the panel, clicking a row toggles its details card instead of opening the chat, and the row includes the current tool call (`showActivity`). Workflow agents remain in the Workflows panel.

Children come from live directory stores, `useParentSubagents`, and the global session list (`useSessionsWithListedChildren`, indexed via `structure.activeChildrenByParentId` rather than scanning the full list on every `noteDeferredSessionUpdate`). A child started in a separate directory (such as a worktree without a mounted store) still appears with its model from the list record; the parent's cost rollup reads the same membership via `readSessionCostTree`. Permission and question state comes from the cross-folder request index, and opening a child session passes its own directory.

## Invariants

- The surface is `has-content`: its rail icon shows while a Subagents tab is open, and the tab opens from the work-status section's heading. The rail and digit shortcuts count it from the same tab state.
- A subagent with a pending permission request or question starts expanded with the request cards above its tile; user toggles flip that default per subagent.
- Child blocking requests are attributed to the root session: the Agent Service stamps `subagentId` and `childSessionId` on the canonical approval (and on questions when linked), and `SubagentsPanel` resolves them from the root's `permission` and `form` buckets (falling back to matching `activeToolCallId` when unstamped) plus any requests on the child's own key. Answering posts through the same card components (`FormCard`, `PermissionCard`) as the timeline.
- The report is the newest report projected for that subagent in the parent (`useSubagentReports`): the `async_job_result` notice part's matching `jobs[]` entry for a background run (keyed by `subagentId`/`childSessionId`/`jobId`), or the foreground `task` tool call's result (a `<task-result>` block when wrapped, else raw output; a bare async-spawn acknowledgement is not a report). Later rounds replace earlier reports.
- The details card holds only what the row above omits: pending request cards, report, task, and actions. Agent identity, duration, and cost stay in the row.
- The task (`findSubagentTask` in `subagentTask.ts`) resolves from the parent's matching `task` (`{ task | prompt | steps }` or batch `{ context, tasks[] }`), `vibe_spawn`, or `vibe_send` call; else `subagent.task` or `subagent.solutionSpace`; else the child's first user message, read when the card is rendered. When none is loaded, the Task section is omitted.
- Running subagents expose inline Steer and Cancel through `canonicalClient` (`steerSubagent` / `cancelSubagent`); finished rows keep only Open session.
- The panel body mounts only while open (`useOpenUntilSettled` in `ContextPanel`) so hidden tabs do not keep row store selectors subscribed.
- The panel exists on web and desktop; mobile has no context panel and renders the same second-line status in work-status rows.

## Decisions

### Why a context panel surface and not a dialog

A dialog covers the active chat and closes when the user switches focus. A panel stays beside the chat while subagents run, yielding to other context surfaces in the same zone.
