# Application roots

## Ownership

`MobileShell` in `MobileApp` owns phone and tablet surfaces, including Settings.

`mobileNativeChrome` delegates Android status-bar contrast/insets to
`WindowLayoutPlugin` (rechecking on theme changes and resume without writing
deprecated API 35+ background colors); iOS, web, hosted mobile, and Electron do
not invoke it.

`mobileConnections` owns saved mobile instances and connect/password/reconnect
flows (`MobileConnectionsView` backs both welcome and Instances). HTTP auth
lives in `lib/runtime-auth` and `lib/runtime-fetch`.

`ElectronMiniChatApp` owns the desktop mini-chat renderer. `AppEffects` runs
shared application effects. `deepLinks` defines the URL vocabulary and
`deepLinkNavigation` dispatches parsed intents to shell navigation. Widget
snapshots are built here; native rendering and persistence live in
`packages/mobile`.

## Invariants

- Mobile custom headers bind to the entered normalized address (health check,
  password login, session check, and runtime HTTP only — never other candidates
  or the private relay). `Authorization` stays reserved for the client token, and
  requests with custom headers refuse redirects so credentials cannot forward to
  another origin or path.
- Native header values live in secure storage behind an opaque metadata
  reference (browser mode stores parsed headers inline). Unreadable native
  entries fail the operation rather than overwriting saved headers with empty.
- Header edits write a new secure-storage entry before committing the metadata
  reference and delete replaced entries afterward; bridge calls are bounded by
  the secure-storage timeout.
- Native mobile with custom headers uses the fetch-based event stream reader
  and native WebSocket adapter behind `openRuntimeWebSocket`, bounded runtime
  HTTP reads for Files media previews, and validated data-URL loaders for chat
  images (HTML previews and inline Markdown video stay browser-owned without
  proxy headers).
- Leaving the welcome header editor empty preserves existing connection headers
  (explicit clearing uses the prefilled Instances edit form); cancelling a
  password prompt preserves existing credentials.
- Capacitor opens `ohpichamber://connect` offers in a confirmation dialog
  showing only proposed label and origins (never the pairing secret), even before
  a Host is connected; invalid/expired links or pairing QRs show the pairing-
  rejected toast without network requests or active-session changes. Both URL
  parsers and builders share `ohpichamber://connect`, with a string fallback when
  Android WebView mishandles custom-scheme authorities. Pairing confirmation
  raises dialog and backdrop layers above mobile overlays while preserving any
  open address-form draft underneath.
- On mobile, `setSettingsDialogOpen` navigates the fullscreen Settings surface
  (landing on the requested page on phones or the page list) and clears the
  dialog flag so callers need no mobile branch.
- Mobile Settings exposes Projects (with project-scoped chat defaults and Add
  project opening `MobileSessionsSheet`'s picker above Settings); the main-window
  worktrees shortcut is omitted.
- Mobile web Back walks Android's layer-close ladder one layer per press and then
  resumes browser history; native Android also falls back to parent sessions
  after the ladder (`useMobileWebBackButton`, `lib/router/backGuard.ts`). Forward
  navigations skip the ladder.
- Route writes while a layer is open must go through `pushRouteEntry` or
  `updateBrowserURL` so entries stay beneath the back guard. Settings stages in
  the mobile shell mutate state without writing history.
- On Android and hosted mobile, visible Files viewers (dirty editor prompts
  before leaving; clean returns to folder, then closes workspace) and rendered
  Git Changes details (diffs → Changes; walkthrough steps → contents → Changes;
  empty file lists reset walkthrough routes while failed reads preserve them)
  register/release Back ownership at the workspace step without leaving stale
  handlers across tab/runtime switches.
- When the Android soft keyboard leaves a short terminal viewport,
  `MobileWorkspaceDrawer` hides its two tab bars and trims vertical padding
  while keeping the terminal and quick keys mounted.
- A sessions-sheet row clips with `oc-row-clip` (`overflow: clip`) rather than
  creating a nested scroll container so vertical drags scroll the list.

### Boot, runtime changes and mini chat

- Mobile surface markers and device classes apply before first paint; font
  variables update in a layout effect for passive-effect embedded pages.
- The splash screen waits for appearance init (releasing on error too) and the
  selected UI font (with an offline timeout), then paints one frame before
  revealing content.
- Renderers preload Markdown; mini chat starts reading its URL-selected session
  during boot, runs shortcuts beneath `SyncProvider`, yields initial URL
  selection to user selections, and reads only the newest session page for its
  switcher.
- Web, desktop, and mobile delegate queued delivery to the server; worktree
  auto-archive runs only in the main window. Repository control events refresh
  affected projects, keeping the project-root fallback on failed worktree
  discovery.
- Same-device LAN/relay swaps keep the runtime key and `SyncProvider` mounted
  (preserving pagination, selection, and editor state); switching to a different
  runtime resets instance-owned stores. Web and desktop subscribe to runtime
  switches above auth/compatibility gates; same-runtime credential updates keep
  terminal tabs intact.
- Native bootstrap requires an explicit endpoint (ignoring persisted
  `isConnected`) because Capacitor's static origin answers API paths with HTML.
  Native connection state keeps one component tree across transient drops and
  reconnects; only initial connection or instance switches show the connecting
  screen.
- Launch restore opens the remembered session before paged snapshots finish
  unless the user already picked another; a bounded logo overlay hides the
  intermediate draft, and failed reads stay retryable.
- Source-control auth reads wait for a reachable connection; mobile session
  deletion reconciliation requires complete active and archived snapshots.

### Mobile connection ownership and recovery

- Native tokens live in secure storage keyed by relay identity, then server
  identity, then URL, persisted before switching endpoints, with a stable
  installation ID deduplicating server device records. Browser-hosted mobile
  stores tokens inline via `SessionAuthGate`.
- Direct health probes carry no bearer token and reject explicit server-identity
  mismatches before sending secrets; bearer validation excludes cookies. Relay
  and authenticated direct connections require a token; transient secure-storage
  read failures on resume must not force login.
- Connection probes borrow a matching live runtime tunnel (to avoid displacing
  the device's relay leg), close only tunnels they open without transferring,
  and transfer winning open tunnels before switching endpoints. Direct probes
  race while preserving candidate priority; relay starts after a brief direct
  head start (or immediately if last used). Explicit token rejections stop the
  search across transports.
- Relay probes verify host identity via the encrypted handshake and auth via
  `/auth/session`; idempotent requests may await reconnect within budget, while
  single-use pairing redemption runs once.
- Resume recovery probes higher-priority candidates, then live transport, then
  lower-priority candidates, also firing debounced on `online` with sequence
  guards superseding older attempts. Cold-launch failure releases splash with
  one background retry; live recovery backs off via a grace ladder (skipping
  immediate retries on relay-limit refusals). Removing the active instance
  suppresses auto-reconnect until manual connect or relaunch.
- After bootstrap settles on relay-paired devices (with confirmed server
  identity), background candidate refresh replaces stale HTTP LAN addresses while
  keeping HTTPS tunnels and relay (preserving existing candidates if LAN
  discovery returns empty). Editing retains hidden candidates and moves stored
  tokens when keys change.
- Connection diagnostics stay in memory per launch with masked secrets and
  query-stripped paths; the debug panel snapshots on open. Connection forms
  populate on tap and disable keyboard autocorrection.

### Navigation, focus and panel lifetime

- Deep-link parsing is pure (supporting authority and authority-less custom
  schemes, returning `null` for unknown routes); native link listeners register
  before connection so cold-launch intents survive remounts (keeping newest
  intent until a shell handler consumes it).
- URL deep links, notifications, and widget taps only navigate (never start the
  mic). Dictate/Siri/Shortcuts intents use `nativeShortcutRequests.ts`, calling
  `showChat`, opening a new-session draft (carrying any first message, or leaving
  it unsent in the default draft if its project is unknown), and triggering
  recording on Dictate.
- App shares open a new-session draft in the active project (or first project,
  falling back to Chat only when no projects exist).
- Agent file requests stage navigation only for the visible session or its
  verified lineage (stopping at unreadable sessions and cycles).
- Workspace panes keep tree position across keyboard resizes and folding; closing
  preserves pending Changes requests. Tablet panels animate via compositor
  transforms over a single width change (releasing immediately on size-class
  change or displacement), with resize handles layered above full-cover editors
  and RTL-mirrored sides.
- Shell insets publish the chat column so body-portaled header popovers anchor
  relative to chat rather than double-counting sidebar offsets and re-anchor on
  column resize.
- Fullscreen surfaces defer heavy children until enter settles (with reduced-
  motion fallback) and drop transforms once settled; full-cover drawers lock
  page scroll and retain inert trees when closed. Focus and key handlers read
  latest callbacks via refs so parent renders never steal focus; WebKit header
  taps explicitly focus their button before opening drawers so close restores
  focus.
- Sessions drawer stays mounted while hidden, wakes list rendering after the
  enter slide starts, uses flex remaining height for header/footer hosts,
  refreshes on open/reconnect, scrolls to the current row once on open, keeps
  renamed rows mounted, clears swipe/rename state on filter/removal, suppresses
  touch clicks after long-press menus, keeps opaque row backgrounds under
  selection shadows, and uses passive edge listeners (yielding to horizontal
  scrollers and text selection, clearing Android's system Back strip).
- Session-family actions aggregate active descendants across directories;
  compaction and drafts report unknown context-gauge fill rather than zero.

### Changes and files

- Changes waits for its requested repository before applying commit scope;
  explicit commit navigation clears PR board overrides, and repository changes
  clear PR selections.
- Changed-file requests check Last turn then working-tree status, settle only for
  the current session, and keep Retry on failed reads.
- Diff expansion keys on exact path, range, and retry entry. Branch/commit
  views fetch full Git context; PR views reconstruct full contents from GitHub
  file versions; renames show destination basename plus directory/rename source
  without hunks when pure. Hidden panes defer visibility-scoped reads until
  shown, retain prior lists during revisits/failed refreshes, and report loading
  during render when entering a comparison scope.
- Mobile reverts bound concurrency (server serializes per repository). Local
  branch creation never implicitly pushes; failed publishes leave the committed
  branch active; pull conflicts leave merge-in-progress. Trusting system Git
  requires repository config confirmation.
- Worktree teardown handles subfolder sessions, rolls back archiving on failure,
  or moves kept sessions to the project first, preserving worktrees on failed
  remote-branch deletion.
- Files navigation stays rooted for parent traversal while explicit chat tool
  targets can open outside-workspace files; image preview Back returns to the
  browsed folder, and uploads reload only the currently displayed folder.
- Phone file listings, file search results, and each change mode maintain
  separate scroll memory (`memoryKey`) without inheriting parent offsets or
  letting loading placeholders overwrite saved offsets.

### Native chrome, notifications and snapshots

- Android OS version comes from native code; Android native resize owns keyboard
  height while iOS uses manual insets (and pre-Android-15 disables CSS status-bar
  insets only after native inset success). Status-bar overlay state reapplies on
  startup/activation and theme changes.
- iOS keyboard motion reserves transcript geometry once, animates movers via
  WAAPI on the shared curve, hides native caret painting during transitions, and
  exchanges transforms for layout at settle. Shell fields vs surface fields track
  keyboard focus independently; terminal inputs get no extra scroll room while
  editable documents measure caret position.
- Native lifecycle deduplicates resume per inactive-to-active transition, resets
  heartbeat clocks on restart, and gives each ping its own abort signal.
- Native push is the active notification channel (in-app delivery is disabled on
  native), registering/unregistering by preference with platform, APNs
  environment (defaulting to production), and the native sealing key (falling
  back to plain text when absent).
- Widgets read display-only snapshots (`packages/mobile` handles rendering and
  Android sync only when widgets are placed): unloaded stores and failures never
  overwrite valid snapshots, queued refresh taps acknowledge only after fetch,
  ordering/unread/project ownership match the sidebar, iOS returns a JSON string
  or null, and quotas reuse Usage preferences and theme colors without copying
  credentials.

## Decisions

### Why mobile push registers with every saved instance

The relay stores one binding per `(token, server)` pair, so the app registers its
push token with every saved server in any order, allowing any saved server to
push to the phone.

### Why a notification switch holds the tap until ready

Switching instances resets the shell and clears `ready`; stashing the intent
until `ready` prevents opening the session against the previous server's stores.

### Why a direct connection learns `pushServerId` from `/health`

Manually added instances lack a relay identity; storing the server's reported ID
separately from the token key lets push notifications match and switch to the
instance without re-pairing.

### Why visited extension tabs keep their frames while live screens unmount

Keeping one mounted frame per visited extension tab preserves scroll, partial
forms, and handed items across tab switches (unmounting only if removed from the
catalog), while live screen streams mount only when visible to avoid holding
background sockets.

### Why mobile proxy headers bind to one entered address

Binding custom headers to the user-entered address prevents proxy credentials
from leaking to LAN or relay fallback candidates.

### Why secure header writes allocate new references

Because secure storage and `localStorage` cannot commit atomically, writing a
new reference first preserves old credentials if metadata commit fails.

### Why navigation carries intent rather than source stores

Each webview owns its own stores, so passing small parsed intents preserves
target context without overwriting independent tab state.

### Why mobile web uses one back guard instead of per-layer history entries

Popups, sheets, and Settings stages open without routing through the shell, so
per-layer entries would drift and leave dead Back presses. A single guard above
the stack handles every closable layer on `popstate` (pushing it drops any
Forward history).

### Why mobile listens to `setSettingsDialogOpen`

Intercepting the shared dialog flag in the shell lets all shared Settings entry
points work on phone without per-caller mobile branches or stuck shortcut-blocking
flags.

### Why Android uses Screen Wake Lock and iOS uses a native plugin

Android WebView grants `navigator.wakeLock` without a user gesture, whereas
WKWebView denies non-gesture wake locks (`KeepAwake.swift` toggles
`UIApplication.isIdleTimerDisabled`). "While working" tracks the session's run
and subagents, excluding long idle waits on PRs, extensions, or background
commands.

### Why mobile uses the shared Projects page for chat defaults

Mobile split-page navigation supports project selection inside the shared
Projects page, keeping defaults, search anchors, and persistence in one place.

### Why rows clip with `overflow: clip`

`styles/mobile.css` turns `.overflow-hidden` into `overflow-y: auto !important`
on touch layouts, turning rows with overflowing chevrons into nested scrollers
that swallow list drags; `overflow: clip` clips without creating a scroll box
(iOS 15 keeps `overflow: hidden` with flush row sizing).

### Why native secure storage calls internal plugin methods

Capacitor's lazy JS wrapper can stall loading platform code; calling native
internal methods directly with prefixed keys and bounded timeouts prevents a
stalled Keychain bridge from blocking startup.

### Why Android QR scanning uses CameraX `startScan`

`startScan` bundles its barcode model without Google Play Services (iOS uses its
native scanner), and a string-parser fallback handles pairing links that older
Android WebViews fail to parse with `URL`.

### Why the scanner hides top-level siblings

CameraX renders behind the WebView while portal roots can still cover it; making
each top-level sibling transparent with inline important backgrounds avoids
reduced-transparency overrides.

### Why tablet app pages use centered dialogs

Settings and Instances hold compact forms, so centered cards preserve chat
context (app dialogs center on the window; chat dialogs center on their column).
