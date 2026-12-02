# Sidebar works

The desktop, web, and phone sidebars list works. This folder owns work identity,
ordering, and work-specific rows; layout and projection rules live in `../DOCUMENTATION.md`.

- `sidebarWorks.ts`: maps listed sessions to works (`buildSidebarWorkIndex`), orders
  works by their first session in lifecycle order (`orderSidebarWorks`,
  `orderInWorkWorks` for In work where sessions must resolve to a registered project
  work), and anchors worktrees by their archived sessions (`buildWorktreeArchiveAnchors`)
  so archiving does not move a worktree. Project and custom time sections (`anchors`)
  use gaps between root sessions, keeping project order within a gap; the list by time
  (`timelineAnchors`) uses gaps between top-level rows (counting top-level orphan
  subagents, excluding nested ones) and orders worktrees in the same gap newest
  archived session first. A work is a linked worktree or isolated space group
  (`isGroupWork`: non-main, non-archive) with all of its sessions, or a project-root
  session with its nested subtree. Work keys are `<projectId>:<groupId>` (shared with
  collapse state) and `session:<id>`; `worktreeFolderMemberId` formats a worktree or
  space member ID in a root folder.
- `workActions.ts`: click target selection (`pickWorkSessionToOpen`: skips past
  reviews, forks, and promoted `/btw` sessions when possible, newest first), Track,
  Done on a worktree (`finishWorktreeWork`: marks sessions done, leaves the work, and
  optionally archives the worktree) or space (`finishSpaceWork`: marks sessions done,
  leaves the work, and stops the space unless an agent is still working in it; the
  space remains), and bulk Mark done (`markSessionsDone`, `selectFinishedWorks`,
  `finishBulkDoneWork`).
- `useWorktreeWork.ts`, `useSessionDraftRow.ts`: shared state and actions for
  worktree/space work rows and draft rows across desktop and `apps/mobileSidebar/MobileWorkRows.tsx`.
- `WorktreeWorkRow.tsx`: desktop worktree or space work row (project, folder, or `mixed`
  zone); space status and actions come from `components/session/spaces` (`SpaceStatus.tsx`,
  `SpaceActions.tsx`).
- `SessionDraftRow.tsx`, `openSessionDraft.ts`: desktop saved-draft row and composer
  reopening.

## Invariants

- Draft restoration cites every attachment in its text because sending includes only
  cited files. Server attachments downloaded later apply only while that same draft is
  still open; a failed download leaves other files usable.
- A session or worktree displays under a folder only when that folder belongs to its
  resolved project. Adding a nested directory as a project hides prior stored
  membership under the former project without deleting it.
- Bulk Done captures finished works before writes remove them from In work. A runtime
  change stops queued writes and suppresses results for the new runtime; a failed
  session never blocks unrelated successes.
- Done leaves a work before optional worktree archival because archival cannot remove
  the checkout still on screen. Busy or unreadable activity keeps the worktree after
  its sessions leave In work.
- Display lineage belongs to `lib/sessionWorkLineage.ts`. Archive, delete, and restore
  follow `parentSessionId` plus linked reviews (`stores/sessionLineage.ts`). Forks and
  promoted `/btw` conversations remain independent; move carries the rendered tree.
- Folder decides before origin: a session never nests under a session of another folder,
  so every session in a worktree belongs to that worktree's work.
- A subagent's work state never puts a work in work and is not counted on a folded row.
