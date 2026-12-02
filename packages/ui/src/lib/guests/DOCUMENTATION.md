# Extensions (guests)

## Ownership

Client half of installed extensions: catalog parsing, the shared activity gate, rail surfaces (and inactive phone equivalents), actions, commands, items/links, sidebar marks, tool presentations, extension frames (direct, relay, shared-surface socket), install/update/uninstall, device storage, microphone capture, and workspace/shell projections. Server owns installation, approval records, frame grants, the guest service proxy, and `packages/sdk` wire schemas.

## Invariants

- Session, model, and context projections read Canonical records and captured selection; token totals remain unknown until the complete authoritative message window loads. Live message updates notify workspace observers without replacing the global sidebar list. Frame readers take the Canonical snapshot explicitly (missing snapshot → unknown).
- Markdown claims come from the approved catalog and revalidate on click; built-in tracker/repo links win. Attachments append to pending composer input; Host owns context capture and delivery. Authored HTML cannot supply claim markers.
- `isGuestActive` (unpaused + all requested capabilities approved) gates every surface and matches server checks.
- Unreadable catalog rows land in `unreadable` without failing other rows (only a missing `guests` array fails); unknown field values drop only that field.
- Ties resolve by catalog order (first wins for file editors and provider logos). Guest command names never shadow local, agent, skill, or earlier guest commands (each dropped name warns once).
- Rail surfaces are active guests with a page or host-drawn shared surface in catalog order (rail and digit shortcuts share this list); background-only and tools-only guests get none.
- `loadGuestCatalog` (`load-catalog.ts`) marks the guest catalog `unsupported` whenever `isMobileSurfaceRuntime()` is true (hosted mobile web and Capacitor), so mobile does not load extensions. Phone opt-in rules (`panel.mobile`, `page.mobile`, `mayGuestShowOnPhone`, `phoneGuestPanelModes`, `guestPanelOpensHere`: panel, live-screen dock, attach window/dialog, and full-screen page requiring opt-in, while host-drawn data/Work Status/blocks/file editors need none, and drawer following chat folder) exist in code and remain inactive while that catalog gate stands.
- Only `PluginPane` (`surface="panel"`) reads the item hand-off slot (dialog panes take `item` as a prop; blocks, file editors, pages, status sections, and popovers never read it).
- `host.openSurface` only opens (no-op if open; empty result hides afterwards).
- Each background-action click owns one temporary frame and completion, revalidated against the captured manifest (runtime, version, revision, entry, action declaration, active, entitled, and inactive phone check `mayGuestShowOnPhone`). Repeated clicks on the same target collapse into one (keyed without payload).
- Failed conversation loads report errors (never empty lists). Failed mention searches keep file suggestions intact; failed mention resolves drop the chip.
- Only model replies read as `assistant` (synthetic messages stay user-side); `system` and empty records are omitted. Omitted `records` means unrequested vs `[]` real empty; exceeding the session cap drops oldest messages and sets `truncated`.
- Row marks resolve first non-empty list in catalog order across `session` → `branch` → `directory` (unknown-project branch marks stay hidden). Failed reads preserve prior marks. Reads serialize per server with one pending follow-up; failure retries run at 1 s, 5 s, and 20 s (timer-driven only). Structural identity is preserved for unchanged marks, compiled tool/link rules, provider-logo map, and catalog array.
- Exact tool rules beat wildcards, then catalog/rule order. Tool templates do plain text substitution only (missing → `""`, roots outside `input`/`output`/`metadata` literal, own properties only; header title falls back to `name`, then `null`). Cards render only non-blank strings, numbers, and booleans; card links validate `https`, no credentials, length cap, and return parser `href`.
- Frame representations never carry runtime bearer tokens; icons fetch with current runtime credentials (not expiring CSS URL tokens). Secrets stay on server (status returns boolean/ids only; install diagnostics carry routes/codes only).
- Active session frames receive derived context fill and cumulative token counters only (never conversation text) via `ready.session` / `onSession` (context unknown after compaction; counters cumulative; `limit` comes from the measured step's model in the frame's session directory catalog, compared numerically, `null` if missing). Usage-only updates send `session` without replaying `ready`/directory/connection/settings/item. Workspace projection uses `withDeferredGlobalUpdate` to track Context view totals during turns while sidebar waits for idle; fields are nullable/optional for older hosts.
- `sessions` guests see all session links, never another guest's opaque `data`; tool targets stay relative to the session folder.
- Live tools clear at turn end; `inWork` matches sidebar rules; pending forms and `awaitAnswer` pages/secret cards map to `waiting-question` (`openchamber:page-waiting`/`page-settled` → `sync/global-blocking-requests.ts` `pages`, cleared only on settle or session removal; `answerLater` excluded).
- Global session records own membership including archives; subfolders run inside worktree subfolders. Shells read from the local store (project root + worktrees, per-directory eviction cap; stopped keeps none).
- Device-local preferences are removed only after confirmed uninstall (cleanup failure does not undo removal; retired installation id isolates old keys). Badges live in memory only, clearing on panel open and runtime switch.
- Late `generate` outcomes deliver once per window to matching `(runtime, installation, surface, project)` (revoked only by a loaded catalog of the same runtime).
- Status sections keep row/control identity when unchanged; polling is non-overlapping, paused when `document.hidden`, drops post-`stop` answers, and `refresh` resolves after a fresh read. Status frames cap at 20 updates/s; toasts cap at 5 per 10 s; toast buttons own their data. Service connections read disconnected until status answers.
- Folder-scoped guests (`folders`) participate in rail, pages, inactive phone tabs, Work Status sections, actions, commands, and attach rows only when the open directory, its project, or its space's project matches (`guestsInScope`, `useGuestScopeSync` in `GuestHosts`, `useGuestScopeStore`; no folders = everywhere; no open directory = active project). Off-session surfaces pass target scope (`useGuestScopeOf`, `keepGuestItemsInScope` including pending searches); dirty file editors stay mounted until another file opens (`findScopedGuestFileEditor`). Folder matching uses `isFilePathWithinDirectory` (case-insensitive Windows/UNC); folder changes close known out-of-scope tabs (`isGuestTabHidden`, `useGuestTabsInScope`). Services, tools, logos, quota, links, existing message blocks, and Settings ignore folders (mention search queries all; composer drops out-of-scope rows).
- Add dialog submits `useInstallFolders` (empty list included; `withPendingFolder` rejects relative pending paths); reopening an installed source pre-fills stored folders once; dialog reinstalls overwrite folders while external installs preserve them.

## Decisions

### Why folders hide surfaces and leave the service running

Folders scope UI visibility, not permissions or background processes; keeping services alive across directory switches avoids losing state and respawning. Project paths match because worktrees live outside the project root; layout-effect sync prevents stale-project flashes. First catalog load closes no tabs while worktrees resolve; subsequent folder changes close known out-of-scope tabs.

### Why the catalog is parsed row by row and field by field

Every optional contribution uses `.catch(undefined)` and unreadable rows fall back to minimal metadata for Settings removal; only a non-catalog response fails the load.

### Why the client stores categories and not HTML

Frames resolve package paths at display time via direct grant URLs (preserving relative fetches without proxy sessions; falling back to short-lived scoped query tokens on older servers) or authenticated HTTP `srcDoc` documents over relay (first `<meta>` CSP, approved origins only).

### Why relay documents are cached by characters as well as by count

Repeated chat blocks and scrollback would re-fetch tens of megabytes over tunnels; caching enforces a byte/char cap, coalesces concurrent reads, and cancels only when the last waiter unmounts.

### Why a relay read is retried once

Tunnel reconnects drop streams; since reads are idempotent `GET`s, one retry plus a 60 s frame load timeout absorbs transient drops.

### Why the guard around unresolved relative URLs is a `<base>` element

Prepending `<base>` to the package URL (preserving original `<base target>`) keeps relative links from resolving against the host UI.

### Why the host waits for an ack before the next frame

Shared surfaces pair a `frame` text message with a binary image and wait for a post-paint ack, creating backpressure so slow panes skip frames instead of queueing.

### Why a loaded frame document is kept

Internal frame navigations keep their resolved `srcDoc`; URLs and scoped auth renew only on a fresh frame start.

### Why the CSS rewriter consumes comments and strings

Matching comments and standalone strings before `url()`/`@import` prevents fake URLs inside CSS strings/comments from triggering network rewrites.

### Why link rules are plain data with no regular expressions

Streamdown caches Markdown plugins by JSON-serialized options (`RegExp` breaks caching); keeping array identity stable avoids re-parsing messages until content changes.

### Why the UI runs compiled link patterns and never compiles them

The server compiles `contributes.links` into literal keys and anchored patterns so client and server matching never drift.

### Why a claimed URL keeps only its path and the template's own query parameter

Stripping tracking/unrelated parameters and comparing exact origin + port (no `www.` folding) delivers only what the manifest declared.

### Why a claimed identifier must be a whole word

Prevents false claims inside paths, versions, or hyphenated tokens (`a/DEMO-1`, `DEMO-1-old`, `DEMO-1.5`); `attach` claims without a link stay plain text.

### Why the tool rules are compiled once per catalog array

Compiling on catalog array identity avoids recompiling per streaming tool part.

### Why card link values are percent-encoded and a `..` step is refused

Percent-encoding keeps placeholders inside one path segment or query value, and rejecting `..` prevents path traversal (host values keep dots, so placeholders span whole labels only).

### Why a `{settings.<id>}` cap is repeated here

`GUEST_TOOL_LINK_SETTING_MAX` matches the server auth store cap so the client never accepts values the server rejects.

### Why late answers are kept in the window and not on the server

Requests do not outlive their window; a per-window store delivers each outcome once to the next matching frame without server reconciliation.

### Why the phone opens a workspace tab instead of a rail

Phone layouts lack a rail, so phone-mode routing branches via `guestPanelOpensHere` / workspace tabs; these phone UI branches are currently inactive because `loadGuestCatalog` marks `isMobileSurfaceRuntime()` `unsupported`.

### Why `host.openUrl` treats loopback specially

Loopback addresses open beside the chat like project previews; external links follow the user's chat link setting.

### Why `host.openCommit` reads the commit itself

The host validates the hash, loads the commit from the open project like the Diff picker, and opens commit scope without passing untrusted input to git.

### Why a command or resolve mounts a hidden frame

Slash commands require a live frame (reusing the rail pane or mounting one hidden pane until settled; disconnected guests return `unavailable`, not `null`). Background actions cap at 8 concurrent hidden frames and add 15 s for stopped services.

### Why the host captures the microphone

Opaque-origin iframes cannot call `getUserMedia`. Host captures mono audio at the frame graph rate with echo cancellation and noise suppression, keeps `ScriptProcessor` alive via a muted gain, counts active captures per guest for rail indicators, and races `AudioContext.resume()` against 2 s to surface missing-gesture errors.

### Why host typography is read in a passive effect

Runs after `ThemeProvider` / `useAppFontEffects` layout effects so updated font metrics are on the root element; frame `1rem` equals app body text pixels rather than scaled root size.

### Why the device metrics come from probes

Mobile shells publish `--oc-safe-area-*` and `--oc-keyboard-inset` (vs mobile browser visual viewport or Android resize); values republish only on change so `ready` fires on rotation/keyboard toggles, not unrelated resizes.

### Why an expired frame URL is not retried as it is

Pre-open socket refusals usually indicate expired URL tokens, so the client mints a fresh URL on retry; server-initiated `ended` closes offer manual retry instead.

### Why a popover closes under a host dialog

A single document lease closes guest popovers whenever a host modal opens, ignoring hidden drawers (`aria-hidden`), the workspace drawer, and the popover sheet itself.

### Why install requests are dropped across servers

Install requests bind the originating runtime key and drop on runtime switch so local paths are never sent to the wrong server.

### Why an uploaded archive travels as a raw body

Sending `.zip` uploads as raw `application/octet-stream` over `runtimeFetch` preserves relay/tunnel compatibility and shares the `installGuest` result shape.

### Why device storage keys are a JSON tuple

Encoding `(runtime, guest, installation)` as a JSON tuple avoids delimiter collisions across ids.

### Why the instance storage request drops `scope`

Stripping `scope` before network dispatch preserves wire compatibility with older server routes; `device` scope stays local.

### Why every extension frame gets a viewer id

Shared-surface `serviceRequest` calls attach `x-surface-viewer` (validated against live viewers) so services know which viewer holds control.

### Why guest prompts to an open subagent classify their own record

Root and review sessions read composer selection; subagents read their own record (directory store → all stores → global cache) so parent composer state does not leak.

### Why a guest session passes a selection at creation

Passing model selection at creation avoids an extra switch message in the transcript; failed worktree checkouts report `bootstrap-failed` and keep the worktree (`packages/sdk/API.md`).

### Why the host answers the first-party Linear read itself

Host handles `GET /api/linear/issues/get` with host auth so Linear credentials never traverse the guest proxy.

### Why the install link parser is pure

`install-link.ts` has no DOM/runtime imports so the Markdown sanitizer can run it in workers; external `openchamber://extensions/install?url=…` links allow `?url=` only, while in-app chat links also allow `?path=…`.

### Why one extension can name a Remixicon but not a product mark

Guests may reference sprite Remixicons or package SVGs (fetched authenticated, masked in `currentColor`, theme-variant for provider logos), never host product marks in `scripts/generate-icon-sprite.mjs`.

### Why the provider-logo map is memoized on the catalog array

Builds once per catalog array change instead of per provider mark render; first matching guest in catalog order wins.
