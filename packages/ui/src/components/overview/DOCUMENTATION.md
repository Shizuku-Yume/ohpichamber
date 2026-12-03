# Overview

## Ownership

Overview is a single status view across every registered project answering four
questions in order: what waits on the user, what is running, what looks done,
and which linked worktrees can be cleaned up. It is not a kanban board or a
second Issues and PRs board. It opens from the sidebar's Pages section and the
command palette on desktop and web, and from the sessions drawer's More menu on
mobile (`OverviewPage layout="mobile"`).

- `lib/overview/overviewModel.ts`: pure membership and classification rules.
- `useOverviewData.ts`: gathers facts from live stores while the page is open.
- `useWorktreeChangeRequests.ts`: reads each worktree branch's change request.
- `overviewActions.ts`: runs Mark done and Clean up.
- `OverviewView.tsx`: renders the page.

The page reads state without owning it. In-work flags live in
`lib/sessionWorkMetadata.ts`, unread state in `sync/session-unread.ts`, branch
PRs in `useGitHubPrStatusStore`, and linked items in `useTrackedItemsStore`
(`getLinkedSidebarChanges`, `getLinkedSidebarIssues`,
`useRepositoryUrlMatcher()`).

## Current limits

- Project rows under In work count sessions only, without per-project PR or
  tracker completion counts.
- Running rows show the turn timer only, without live tool or file details from
  message records.
- Only PRs on session branches and linked PRs are tracked (not all open PRs
  across projects).
- Cross-project review requests use the first provider in registry order with
  `features.referencesAcross` (`github` only; GitLab, Gitea, and Gerrit are
  excluded).

## Invariants

- The page exists only while the server reports `overviewFeatureAvailable`
  (`OHPICHAMBER_OVERVIEW_ENABLED`, `packages/web/server/lib/overview/feature-flag.ts`).
  Without it there is no UI entry and `setOverviewOpen` does not open it.
- Rows represent top-level sessions. A subagent's running state and blocking
  requests roll up to its top-level session; `/btw` side questions have no row.
- The empty state waits for the session list to load so an unfinished read does
  not report nothing to show.
- Subagent ancestry traversal uses the status index's 8-level bound.
- Any session's permission or question request shows under Waiting. Other states
  follow `isOverviewFollowed`: sessions in work when In work is enabled, or
  sessions touched within the last 14 days (`OVERVIEW_UNTRACKED_WINDOW_MS`)
  when In work is disabled. Outside that set, a session shows only while running
  or when a scheduled run's last turn failed.
- A blocked PR (orange) reads as failed checks when checks failed without a
  branch conflict, and as a conflict otherwise.
- An unread session stays under Waiting even when it looks done; it moves to
  Looks done once read.
- Done signals rank in order: a merged PR (branch or linked) while no PR of the
  session is open or pending, then all linked issues closed with none open or
  unknown (`issueClosed` if any completed, `issueDropped` if all were dropped or
  canceled), then the server-done suggestion `suggestDoneAt`. A closed unmerged PR counts neither way.
  A failed last turn, a current assist suggestion, or uncommitted files in the
  session's own worktree veto any signal; the row stays under In work and shows
  the veto. The page makes no classification calls of its own.
- Stalled sessions are in work, idle, not done, and untouched for 3 days
  (`OVERVIEW_STALLED_AFTER_MS`).
- The page reads every project's worktree list (`listProjectWorktrees`) on open
  and window return, and reads each worktree branch's change request
  (`useWorktreeChangeRequests`) through the shared status store under the
  sidebar's keys. A fresh worktree list overrides the sidebar's map; a failed
  read or non-repository project keeps the sidebar's known entries. Explicit
  non-ready statuses exclude a worktree. A branch without a connected account or
  with a failed read stays unknown and is never offered for cleanup.
- A failed git read leaves a worktree unknown and excludes it from Clean up.
- A merged change request's head commit anchors the loss check so commits after
  that head still count as work to lose.
- Space sessions belong to the project the space was created from once the space
  list identifies it.
- Clean up offers only linked worktrees of registered projects: never the
  primary checkout, never one in use (running session, open session, or active
  directory), never one holding a session in work (that session's row offers
  it), and only when merged or inactive for 14 days
  (`OVERVIEW_STALE_WORKTREE_AFTER_MS`) with no open PR.
- A Looks done row offers Clean up only when it is the last session in work in
  that worktree.
- Clean up re-checks eligibility at action time: it stops if the worktree or a
  session there is on screen, a background command runs there,
  `getActiveSessionStatuses` reports a running session or fails, or git reports
  losses beyond what the user confirmed (nothing for clean worktrees, confirmed
  losses otherwise). It re-checks running state after the git read, marks in-work
  sessions done, archives all sessions there, and removes the worktree with its
  local branch. A failed archive stops before removal; a failed removal leaves
  sessions archived and offers "Delete without teardown" in the failure toast.
- Marking sessions done isolates failures per session and returns failed
  sessions to the caller.
- Bulk Mark all done covers Looks done including suggestion-only rows. Bulk Clean up
  all covers only worktrees with no losses (`isNothingLost`). Confirmations list
  affected items and, folded, excluded items with reasons.
- Bulk Clean up marks all selected rows pending before starting the removal loop
  so a second click cannot race it.
- While open, the page follows linked items and branch PRs (`useTrackedItems`)
  and reads git for linked worktrees on open, set changes, window return, and
  after actions. When closed, it runs no work.

## Decisions

### Why bulk Done lives here and not in the sidebar

The sidebar's In work block avoids bulk dismissal because it shows no evidence.
Overview shows each row's done signal and lists every affected session in the
confirmation dialog.

### Why suggestion-only rows join bulk Done but not bulk Clean up

Done removes nothing and reopens on the next message, whereas Clean up deletes a
worktree and branch and therefore requires host and git facts only.

### Why Mark done and Clean up are separate actions

Mark done only removes a session from In work; Clean up also archives sessions
and deletes the worktree and branch, so it stays behind its own label and
appears only when nothing is lost.

### Why review requests render as one folded line

Repositories with broad `CODEOWNERS` rules return large open review queues that
would crowd the Waiting section. Overview shows one line with the count from a
single search page (`30+` past one page) that expands into the list on click.

### Why rows carry inline actions in one column

Each row displays its state mark, colored state reason, optional second-line
recap or question, and quiet inline actions in one column using the sidebar's
activity and request marks. Opening a row uses a dedicated button over the text
so adjacent action buttons stay independent. In work groups by project when
multiple projects exist, listing stalled rows last within each project.
