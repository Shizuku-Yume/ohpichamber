# Worktrees

## Ownership

Owns worktree topology, creation/bootstrap, archive recovery, removal, and session relocation via runtime APIs. Sidebar (and the topology refresh helper for surfaces without raw topology) publishes discovery to session stores. Runtime Git implementations own filesystem operations and archive snapshots.

## Invariants

- Instance ownership and topology revisions stay separate: a worktree list or root-branch lookup belongs to the starting instance and stops before any further request, cache write, store write, refresh, or rollback if the instance changes (including switching away and back). Same-instance topology invalidations retry within the convergence limit (`WORKTREE_LIST_MAX_CONVERGENCE_ATTEMPTS` = 3). Failed or retired lists reject rather than posing as an empty list.
- `integrateCheckout` rows (open integrations) never enter worktree lists; `integrateCheckouts.ts` tracks them per runtime in `localStorage` (`oc.integrateCheckouts.v1`, zod-validated, max 8 runtimes) to place and admit sessions under their project root, republishing topology on change (clearing stale entries for other projects in the same repo when publishing empty for one). Resolver drafts pin their directory (unpinned falls back to project); on finish/abort the server stops and relocates checkout sessions through the Canonical session service.
- Prunable worktrees stay in topology as `missing` for sidebar grouping and relocation. Repository topology belongs to its configured primary checkout (or first configured checkout); configured checkouts and checkouts containing configured project folders stay non-removable.
- Discovery equality compares metadata values (branch, task title, pin, status). Repository refreshes replace all repo buckets together; failed project listings retain prior topology without blocking other projects. Client-tracked `pending` and `invalid` statuses survive Git `ready` reports.
- Creation and removal invalidate root caches, retiring in-flight root entries so they cannot reseed; recency updates keep original expiry. Known branches answer root-branch lookups only when the project directory is the primary root.
- New session project ownership requires an exact registered root or known worktree (mere containment triggers full discovery). External nested checkouts (`nestedSessionAssociation.ts`) require the repo's own Git worktree list (unpruned primary row matching the repo + session's exact directory as a non-prunable linked checkout); failed reads grant nothing new while preserving confirmed associations, omitting listings remove them, and placement stays read-only.

### Creation and directories

- Checkout roots are identities for Git, bootstrap, removal, and moves. Folder validation waits for checkout population and resolves symlinks for containment (falling back to checkout root with warning). Failed population removes the newly created checkout and local branch while preserving the original error.
- Checkout uses the server gate's deadline; setup waits for server completion/failure while bootstrap subscriptions hide transient files.
- Source defaults prefer the bound remote's default branch and fresher tracking ref (an explicit branch-on-top action prefers the local branch). Generated branch names preserve generated prefixes (including issue numbers); change-request titles seed task titles until agent naming; moves into new worktrees seed from session title (`workTitle.by: 'user'` keeps user ownership; other titles stay agent-owned for `work.name`). `keep`-resolved requests retain destinations for unsubmitted drafts.
- Normalized path containment (`worktreePaths.ts`, kept free of store/runtime imports to avoid import cycles; failed-start cleanup imports the manager dynamically): nested checkout = longest containing checkout; project = longest project in that checkout, then matching folder in primary checkout. Session moves preserve each session's project folder.

### Removal and session moves

- Removal state is client-local and clears on endpoint changes; pending removals block concurrent cleanup and repeated actions until Git answers. Drafts in a removing checkout skip speculative preparation (even post-archive); refused deletions restore sessions archived by that attempt before reporting errors.
- Session membership spans subdirectories and live-store sessions absent from the global list (global record wins; retries include newly created sessions). Activity checks read the host directly, then local state across all child stores after the host responds (unknown reads block auto-cleanup and moves).
- Tree moves group by source folder, move descendants before roots, recheck idleness before each move, and roll back completed members on failure while on the same runtime (reporting unrolled destination sessions). Ambiguous transport failures keep newly created destinations and refresh both directories; best-effort refresh failures preserve the direct action's outcome.
- Keeping sessions on delete (`moveSessionsThenRemoveWorktree`, wired in `moveWorktreeSessionsThenRemove` via `canonicalClient.relocateSession`): the dialog and mobile sheet enable Keep from the same read (`readSessionsInWorktree`, global + live stores) so live-only sessions are included. Rejects missing source folders or destinations inside the removing checkout; completed trees stay in their projects if another tree fails; post-move deletion blocks only on newly added session IDs. Removal waits up to 10s (`WORKTREE_SESSION_READ_TIMEOUT_MS`) for session reads placing every moved session's `workspaceId` in its project (keeping the worktree on timeout or instance switch). Failed removal (including stopped teardown) leaves moved sessions in the project (moving back would add another "moved" note, and Git may already have removed the folder).
- Skipping destructive deletion confirmation requires verified safe files/commits (unknown never-pushed base requires confirmation). Branch deletion requires verified non-remote-default and unheld-elsewhere status (failed reads disable it).
- Teardown runs once before session archival (archive snapshot captures post-teardown state; failed-bootstrap skips teardown; contributor forks skip project commands until checkout trust passes; auto-removal rejects untrusted shared commands). Remote deletion checks remote readiness before teardown, then runs teardown before deleting the remote branch; bypassing teardown requires the explicit failure-toast action.

### Archives and recovery

- Archive listings reload on mount/mutation, keep prior entries while loading/failing, and accept only the newest request per runtime.
- Worktree archival delegates capture, archival, and rollback to the Host before checkout removal (clients must not pre-archive so Host restores only originally active chats) and awaits authoritative session discovery before settling; partial filesystem removal with a retained server archive keeps sessions archived and reports failure. Non-archived deletion retains client-managed archival.
- Concurrent restores of one archive join one operation; failed snapshot restoration removes newly created checkouts and newly created branches (preserving pre-existing branches). Restore awaits authoritative discovery on the initiating runtime (including conflict/partial errors; pre-checkout cancellation skips refresh; discovery failures keep prior snapshot and global error).
- Archive deletion deletes still-archived sessions first and stops on failure (excluding active sessions and sessions held by another archive).
- Restoring a merged worktree marks its current change request handled (subsequent CRs re-qualify). Cleanup rechecks removal state after activity reads; one archive failure leaves other candidates eligible; absent merged heads fall back to upstream ahead status (both absent → unknown).
- Restored sessions relocate only after server confirmation that their admitted workspace directory is missing (relative display paths are never filesystem authority; unregistered/unknown availability leaves the session in place; existing checkouts skip relocation).

## Decisions

- **Branch search**: ranks local and remote candidates together by match quality (exact/prefix first); pinned remote defaults lead untyped lists only.
- **Benchmarks (`worktreeManager.bench.ts`)**: dynamically import the manager once before timing, run warmup, and consume results via stringify to prevent dead-code elimination.
