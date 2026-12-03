# Reference picker

Picker for a project's issues, change requests, and discussions on its source-control provider and each served tracker's work items (Linear issues). The composer attaches any number of items together; New Worktree attaches one item, which names the branch. The Source Board (`components/sourceBoard`) lists the same items on a full page. Extensions draw their own search in an iframe and attach through `host.attach`; the `+` menu lists the repository's provider, each tracker, and each extension as separate rows.

## Invariants

- A close, reopen, or merge through the app ends the item's label hold immediately so state changes can drop it from the list. A label hold restores a dropped item only in a label-filtered list; a drop from an unfiltered list is authoritative.
- Repository cache keys include the binding revision and resolved read context. An in-flight answer for an earlier binding fills only its earlier key.
- A forced value read waits for any read already running before asking again, so a pre-write answer cannot replace its follow-up.
- A batch read supplies an outcome for every requested key; omitted keys become errors so they cannot stay pending.
- The label panel reads once per opening even when the binding changes its reader's identity.
- Comment edits preserve leading whitespace for indented Markdown code blocks.
- A thread write stays guarded until the preview reads the thread again.
- An absent stack means the relation chain is unreadable or unknown, not that the item belongs to no stack.
- List-backed change-request size requires changed-file diffs, and pipeline totals require CI jobs; detail reads without those inputs leave totals unknown.
- A followed tracker state can retain its id when its name changes; a transition to another state does not supply that state's id here.
- Unsaved comment drafts include the writing account's provider, instance, and account id in their scope (empty account marker while unknown). Switching that scope closes the current editor. Comment and item draft stores each retain at most 20 drafts, dropping the oldest.
- Closing or unmounting the image viewer restores application shortcuts, including when its preview disappears while open.
- A replacement scroll element owns a separate saved offset; crossing the phone layout threshold or retrying a boundary must not restore an earlier element's offset into it.

## Decisions

### Why the picker remounts on open instead of resetting in effects

Each opening starts with the remembered tab and an empty search. Remounting establishes both before the first paint; effect-based resets briefly show the previous opening's state.

### Why host text uses the composer editor without prompt tokens

Host text is Markdown source, where `@` mentions name host users and file paths remain literal text. Prompt token resolution changes that meaning, and pasted-image uploads have no destination in a source-control text write.

### Why PR statuses subscribe through the store instead of an effect

React re-checks the store version after subscribing, catching answers that arrive between rendering a cached list and subscribing.

## Files

| File | Owns |
| --- | --- |
| `useReferenceBrowser.ts` | Shared picker/board state: tab, filter, provider descriptor/term, search, highlight, previewed item and detail, arrow and `Ctrl+N`/`P` navigation. |
| `ReferenceBrowser.tsx` | Shared tabs, search + 32 px filter menu (with labels checklist), and list loading/error/empty/disconnected states. |
| `referenceFilterPanel.tsx` | Shared filter menu trigger, radio groups, label section, Clear filters row, and phone sheet. |
| `useRepositoryLabelReader.ts` | Reading filter label choices on panel open from the project binding or primary remote path. |
| `labelWrites.ts` | Two-minute hold on app-written label sets over lagging list reads. |
| `ReferencePickerDialog.tsx` | Picker shell: checked items, diff switch, Enter/Shift+Enter, confirm; side-by-side preview on desktop, in-place preview on mobile. |
| `usePreviewReturnScroll.ts` | Preserves list scroll offset across the phone's in-place preview and starts each preview at the top. |
| `ReferencePickerRow.tsx`, `ReferencePreview.tsx`, `ReferenceMetaEditors.tsx` | Row, preview layout, meta row, assignee row, and load-error line; state colors use `lib/source-control/prVisualState.ts`. |
| `useReferenceImagePreview.tsx` | Opens preview images in the chat image viewer. |
| `referenceSources.ts` | Selects read context, list/preview read path from provider features, cache, and cache key. |
| `listBackedReferences.ts` | Paging, lookups, and previews via neutral list reads for providers without reference search. |
| `acrossRepositories.ts` | Folder partitioning and skip accounting for multi-repository lists. |
| `projectUploads.ts` | Rewrites project upload attachments for authenticated display. |
| `referenceCache.ts` | Stale-while-revalidate list and value caches. |
| `liveReferences.ts` | Overlays server-followed live item and PR status over listed rows. |
| `PullStackRows.tsx` | Stack layer map in a PR preview. |
| `referenceTimeline.ts` | Groups commits and orders PR activity timeline entries. |
| `referenceLinks.ts`, `useCopyReferenceLink.ts` | Repository link context and copy-link action with toast feedback. |
| `trackerCollapsibles.ts` | Converts `+++ Title` … `+++` blocks into closed `<details>` sections. |
| `referenceTextDrafts.ts`, `referenceCommentDrafts.ts` | Bounded (20-entry) draft stores for in-place item and comment edits. |
| `resolveComposerReferences.ts`, `useAttachReferences.ts` | Resolves confirmed items into composer chips with full context. |
| `referencePickerItems.ts` | Item union (`source: 'repository'` or `'tracker'`), keys, number labels, state looks, and filters. |

## Providers

Behavior comes from the provider's descriptor (`lib/source-control/providers`), never hardcoded provider ids:

- `useRepositoryReadContext`, `useRepositoryHost`, and `useRepositoryReferenceProvider` pick the lowest-`order` matching provider. Remotes match each provider's default instance (`defaultSourceControlIdentities` in `lib/source-control/identity.ts`) and connected accounts' instances.
- `features.referenceSearch`: pages come from `sourceControl.references`; otherwise from `issuesList` / `changeRequestsList` (`listBackedReferences.ts`). Without reference search, `#12` / `!12` or a matching provider URL reads the item directly rather than searching.
- `features.referenceDetail`: detail comes from `referenceDetail`; otherwise from `issueComments` / `changeRequestContext`.
- `features.listStatuses`: open PR checks load via `changeRequestListStatuses`; otherwise only from followed live state.
- `features.projectUploads`: rewrites attachment URLs (`projectUploads.ts`); `features.absoluteProjectUploads` marks providers serving attachments at absolute host URLs (GitHub).
- Labels, icons, and number prefixes (`#12`, `!12`) come from the descriptor's term (`pullRequest` or `mergeRequest`), label, `ProviderIcon`, and `referenceNumberLabel`.

The web adapter (`packages/web/src/api/repository-references.ts`) stamps items with the read context's provider; list-backed items inherit the neutral item's provider and read closed issues without a close reason as done.

### Why the read context waits for the provider list on a first visit

Because cache keys do not include the read path, reading before the provider registry loads would fall back to list-backed reads and cache them over real descriptors. `useRepositoryReadContext` stays loading while the registry is empty and uninitialized; a failed fetch with no cached list falls back rather than blocking.

### Why item keys carry the kind on every provider

`referencePickerItemKey` prefixes issues with `#` and change requests with `!` in memory regardless of `sharedNumberSpace`, keeping keys unique without threading descriptors into every selection caller.

## Discussions

Providers with `features.discussions` (GitHub) add a **Discussions** tab in the picker, board, and New Worktree; elsewhere the tab is absent and a remembered Discussions tab falls back to Issues once the host is known. Discussions require `referenceSearch` and `referenceDetail` with `kind: 'discussion'` (list-backed reads reject them) and load only when their tab is active.

- Filters: open, unanswered, closed, all; anyone's or the user's own (persisted per repository and kind).
- `discussionStateLook`: open uses open color (checked when answered), resolved uses merged color, outdated/duplicate use closed color. Rows include category emoji/name and upvotes; previews add answer status and lock notes.
- Comments nest replies under their root. On surfaces passing `threadActions` (board, Tracker), replies use `replyTo`, and categories with answers show Mark/Unmark as answer when permitted; the chosen comment shows an Answer badge. Reply boxes are omitted on locked discussions the account cannot comment on. The state pill closes open discussions as resolved, outdated, or duplicate, or reopens closed ones when `canChangeReferenceState` allows; labels edit as one set.
- Where `commentActions` is passed (board, Tracker, branch PR tab; not picker) and the provider declares `features.commentEdit`, non-linked comments with an `id` and no diff line or review verdict expose a hover `...` menu (always visible on coarse pointers) for Edit (`ReferenceMarkdownEditor`, `Mod+Enter` saves, `Escape` cancels) and Delete (with confirmation). `canUpdate: false` hides Edit; `canDelete: false` hides Delete. `sourceBoard/updateItemComment.ts` dispatches `changeRequestCommentUpdate`/`Delete`, `issueCommentUpdate`/`Delete`, or `discussionCommentUpdate`/`Delete` and refreshes the item. One write per comment runs at a time; failed saves keep the editor open and half-typed drafts persist in `referenceCommentDrafts.ts` keyed by runtime, directory, account, item URL, and comment id.
- Attached discussions become `repository-discussion` chips (`Source control discussion context (JSON)`) and persist on sessions as `external` links via `buildLinkedDiscussion` so sidebar and work-status views render them among issues. New Worktree creates branches named `discussion-<number>-<slug>`.

## Lists and the cache

- Lists cache by `[runtime, account or tracker+account, project, kind, filter, search text]` with a 40-entry soft limit (subscribed keys are never evicted). Cached entries older than 60 s stay visible while refreshing in the background; `revalidateReferences` re-checks all mounted lists, previews, and PR statuses.
- Background refreshes re-fetch page 1 only: single-page lists are replaced; multi-page lists prepend fresh page 1 and keep previously shown items absent from page 1 in order with their page `ReadStamp`, deduplicated by item key (`url` + directory for across-repo, `id` for trackers). Forced reads (Retry, board refresh, post-mutation refresh) restart from page 1 and bump the key's generation so older responses are ignored.
- Initial load failures enter `error` with Retry; refresh failures keep shown items and show the error above them.
- `labelWrites.ts` holds app-written label sets for 2 minutes over list reads so lagging search indexes cannot revert them, and keeps/drops items in label-filtered lists to match.
- Infinite scroll keeps requesting the next page while the sentinel remains visible whenever a host filter drops all rows on a page; empty text waits until `hasMore` is false.
- Repository pages use `GET /api/source-control/<provider>/references` with `useRepositoryReadContext`. Tracker lists call `trackers.list(provider, …)` with state (`descriptor.stateFilters`), people (`me`/`created`), and priority when supported; picking keeps the menu open and filters persist per tracker for the app session.
- On phones the filter opens in a bottom sheet (`MobileOverlayPanel`) without auto-focusing search until tapped.
- Label filtering (`ReferenceBrowser.tsx` / `referenceFilterPanel.tsx`) loads repository labels on panel open via `sourceControl.referenceLabels` (never on mount), handles up to 20 selected labels, keeps chosen labels even if no longer listed, and is omitted on discussions, trackers, and across-repository lists. Search input keystrokes and arrow keys stay scoped to the input inside `Command`, while `Escape` closes the panel.
- Repository filters persist in `localStorage` under `ohpichamber.repositoryFilters.v1` (capped at 500 entries) keyed by provider, instance, normalized `owner/repo` (`repositoryFilterKey`), and kind. Initial reads wait for `filterPending` before fetching.
- On providers with `descriptor.features.advancedSearch` (GitHub), typed qualifiers (`is:closed`, `state:`, `assignee:`, `author:`, `mentions:`, `review-requested:`, `reviewed-by:`) mark and disable the corresponding filter menu control; typed `label:` qualifiers combine with the checklist without duplication.
- Open PRs turn orange on failed checks or conflicts; running checks stay in the open color. After a list renders on providers with `features.listStatuses`, `useRepositoryPullStatuses` fetches statuses in batches of 10 PRs and caches them per PR and head commit. Until statuses arrive or on failure, rows read as open; preview details also carry head checks (`statusCheckRollup` / GitLab pipeline).

### Why a background refresh merges page one instead of re-reading all pages

Re-reading every loaded page on every window return or minute tick would multiply search requests (30 rows per page on GitHub). Merging fresh page 1 preserves loaded pages and the open preview; items that left the filter clear on the next forced read, while live item tracking updates followed rows in place.

### Why a written label set holds for a fixed two minutes

A single agreeing list read does not guarantee search index consistency across pages or filters; a fixed 2-minute hold covers typical index lag while allowing external host edits to appear afterward without altering mutation contracts.

## Live state of listed items

While a surface is visible, open listed items are followed via tracked items (`liveReferences.ts`, `lib/trackedItems`) so server updates push state transitions (PR state, draft, title, head commit, checks, mergeability; issue state/title; tracker item state/title; GitLab pipeline color).

- Followed items carry the read context's `accountId` so sidebar and board share one server entry.
- List pages and PR statuses stamp `read.at - 30_000` (`SERVER_CACHE_MS`) to match `provider-read-cache`; forced reads (`ReadStamp.forced`) stamp arrival time so recent user writes are never overwritten by older live snapshots.
- Each surface declares at most the first 50 open items (`FOLLOW_LIMIT`); the client caps total declared tracked items across surfaces at 300 (`MAX_ITEMS`). Hidden/background tabs do not follow items.
- Items entering or leaving a list wait for list revalidation (on open, window return, or agent turn end after 60 s).

### Why followed items instead of polling lists on a timer

Timer polling of search pages and 10-PR status batches wastes host quota and metered relay bandwidth when nothing changes; sharing the server's state-based tracked-item loop pushes only changes and keeps sidebar, board, and Tracker consistent.

## Preview and attach

- Desktop previews pin the header above a divider and the action footer below the scroll region; metadata, description, and comments scroll together. Mobile keeps one flow and starts each in-place preview at the top (`usePreviewReturnScroll`).
- Detail fetches (`references/detail` with `includeTimeline` on GitLab; `trackers.get`) debounce 250 ms after highlight stops moving and populate value caches for instant revisit and attachment. `pull.reviewerStates` displays before any unstated entries in `reviewers`.
- Where `onSaveText` is passed (board, Tracker, branch PR tab; not picker), non-linked items with matching provider edit capabilities (`issueEdit`, `changeRequestEdit`, `discussions`), write access, and non-truncated bodies (list bodies truncated at 20,000 chars require full detail) support in-place title + `ReferenceMarkdownEditor` editing. Save/Cancel sit on the title row (and below the description on coarse pointers); Enter in title saves, `Mod+Enter` saves from either field, `Escape` cancels, and unsaved edits persist per item/runtime in `referenceTextDrafts.ts`. Edits are bound to the item they started on so switching rows never cancels or misroutes an in-flight save.
- `referenceTimeline.ts` orders PR comments, review verdicts, and grouped commit rows by time (comments before commits on ties).
- `previewDisplayMenu.tsx` exposes two global preferences in `stores/useReferencePreviewDisplayStore.ts`: **Newest first** and **Collapse description** (default off; caps descriptions to ~9 lines via `oc-row-clip` and fade mask in `CollapsedBody.tsx`, keeping clipped controls out of tab order until Expand without remounting or turning touch regions into nested scrollers).
- When `useReferenceBrowser({ crossReferences: true })` is enabled (Source Board only; `includeReferences`), cross-reference `references` entries join the timeline ordered by `createdAt`, opening via `useOpenChatLink` (modifier-click opens browser). Omitted or malformed cross-references never fail the item detail.
- Descriptions and comments render with `allowRawHtml` and `singleTilde` strikethrough through `chat/markdown/streamdownPlugins.ts`, lazy `gemoji` shortcode conversion (`lib/emoji/shortcodes.ts`), `remarkRepositoryReferences.ts` (`#12`, `owner/repo#12`, `!12`, `@user`, commit hex with digit+letter), `MarkdownMedia.tsx` video handling, and ```` ```suggestion ```` / `suggestion:-0+2` diff blocks. Clicking non-linked images opens the lazy-loaded chat image viewer (`useReferenceImagePreview.tsx`); `Escape` closes only the viewer.
- PR review threads render root comments with nested replies (`ReferenceCommentItem.thread`): resolved threads fold to `"Resolved · N replies"`, outdated threads carry an `Outdated` marker, and `threadsUnavailable` renders a warning while dropping/hiding the Resolved/Unresolved filter. Thread reply/resolve controls gate on `reviewThreads` capabilities and `canReply`/`canResolve`; `features.startThread` (GitLab) allows starting a thread from the reply box.
- Tracker bodies/comments expand `+++ Title` … `+++` blocks into closed `<details>` sections (`trackerCollapsibles.ts`, ignoring code blocks and unclosed fences).
- Linked items outside the project's fork network carry `linked: true` across reads and omit write/review/editor actions.
- `features.projectUploads` rewrites relative `/uploads/<secret>/<name>` (GitLab) and eligible same-repo GitHub raster image URLs in displayed Markdown/media to `GET /api/source-control/<provider>/uploads/:secret/:filename` with read context and URL token (keeping video files/external URLs as host links on relay or where byte ranges are needed; agent attachments keep original host paths).
- Tracker capabilities (`children`, `labels`, `priority`) gate parent/sub-issue counts (`2/5`, `20+`), parent/sub-issue navigation via `openItem`, labels, and priority rows.
- Attaching resolves each item independently via `issueGet`/`issueComments`, `changeRequestContext` (diff included only when checked), or `lib/trackers/itemContext.ts` into `repository-issue`, `change-request`, `repository-discussion`, or `tracker-item` composer chips (`chat/composer/composerReferences.ts`), replacing duplicates in place. Failed items stay checked with their error reason.
- Attached items carry no canned instruction prompt: starting from an item (picker, board, New Worktree, failed checks, PR comments) opens a composer draft with the chip attached and sends nothing automatically. Explicit action buttons (commit/PR generation, conflict resolution, plan flows) keep their prompts.

### Why the display switches are global preferences

**Newest first** and **Collapse description** apply to how the reader inspects all items across board, Tracker, and picker. Their store tracks the host they were read from and resets both switches off when switching hosts so absent settings keys never inherit another host's state.

### Why newest first mirrors the grouped timeline

`buildReferenceTimeline` groups adjacent commits ascending; `newestFirstTimeline` reverses timestamp runs while keeping comment-before-commit tie order within a timestamp and reversing each commit group internally. Undated entries (time 0) sit first ascending and last when newest-first; tracker comments preserve array order off and sort descending by `createdAt` (undated last) when on.

## Changes on review hosts

When `features.revisions` is present and a change has multiple revisions, the Changes row shows a revision picker (defaulting to latest) that reloads files/diff for that revision and passes `{ kind: 'pr', …, revision }` to Changes and Walkthrough links while keeping latest votes and submit requirements from the latest detail. `features.branchHeads: false` shows only the target branch.

On the board, `SourceBoardVotes` applies only to the latest revision; Submit blocks on unmet requirements, non-mergeable status, or unreadable requirements (`sourceBoard/mergeChoice.ts`) and reports open lower layers (`landsWithIt`) when submitting a relation chain.

## Stacked pull requests

PRs in a stack (`pull.stack`) render a Stack section above the description (`3 of 3`, top layer first, base branch last), linking layers into the surface preview and offering **Rebase stack** on GitHub. Merging a stacked PR reports lower open layers that land with it; **New branch on top** creates a worktree from open in-repo PR branches (never fork branches) with the PR's branch recorded as parent.

## Keyboard

Arrows and `Ctrl+N`/`P` move the list highlight from the search input. `Enter` attaches checked items (or the highlighted item if none are checked); `Shift+Enter` toggles the highlighted item. Double-click attaches a row.

## Board

The full-page board, scope/repository pickers, item focus, link opening, and board mutation actions live in `components/sourceBoard/` (`../sourceBoard/DOCUMENTATION.md`) and the branch PR preview lives in `components/views/git/` (`../views/git/DOCUMENTATION.md`).

## Two label sections in one filter panel

`referenceFilterPanel.tsx` renders labels in two modes: `provider` mode (board, picker dialog) fetches repository labels on panel open in a list capped at 12 rem; `labels` mode (pull request picker in `components/views/DOCUMENTATION.md`) derives choices from already-loaded rows and starts collapsed as selected-label chips, expanding to a list capped at seven rows (14 rem, 19.25 rem on touch).
