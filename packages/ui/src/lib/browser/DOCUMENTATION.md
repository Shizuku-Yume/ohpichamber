# Browser surface client

## Ownership

This folder is the UI half of the in-app browser and agent browser control. The server transport lives in `packages/web/server/lib/browser-control`, and the desktop page driver lives in `packages/electron/browser-panel-driver.mjs`.

- `contract.ts`: navigation status, annotation payloads, and boundary guards for untrusted page data.
- `controlClient.ts`: agent control routing, client claims, and panel opener/closer registration.
- `pageDriver.ts` / `pageActions.ts`: action composition and self-contained scripts evaluated in page frames.
- `annotationOverlay.ts`, `annotationSession.ts`, `annotationPrompt.ts`, `annotationScreenshot.ts`, `overlayTheme.ts`, `previewFrameHost.ts`: page-injected overlay, session lifecycle, English prompt formatting, capture drawing, probe-element theming, and preview-frame bridge. `annotationScreenshotStore.ts` and `hooks/useAnnotationScreenshots.ts` persist annotation captures across windows and reloads.
- `devServers.ts`, `announcedServers.ts`, `hiddenDevServers.ts`, `devServerWait.ts`, `devTunnel.ts`, `mobileDevTunnel.ts`: dev-server discovery/announcements, startup wait/retry, and remote loopback tunnelling.
- `crashRecovery.ts`, `liveTabs.ts`, `history.ts`, `url.ts`, `viewport.ts`, `uploads.ts`, `hostCapability.ts`: single-policy modules.

## Invariants

- **Single surface vocabulary:** code here does not branch on `<webview>` vs iframe. Only Electron drives pages; web, hosted mobile, and Capacitor render display-only iframes. `browser.open` reports drive capability so agents learn display-only status before acting.
- **Navigation and driver boundaries:** `loading` and `failed` statuses carry their URL so superseded late events are discarded. Every desktop driver and page-script response is parsed at the boundary before callers read it; dropped control results report an explicit failure instead of hitting the 20-second timeout.
- **Annotation safety and lifecycle:**
  - `isBrowserAnnotationPayload` validates every dereferenced field at the boundary.
  - The overlay runs inside one closed shadow root on a single host element, imports nothing, reads no OpenChamber CSS variable, never mutates the underlying document, and tears down plus waits for a repaint before screenshot capture.
  - Colors and labels are pre-resolved: `overlayTheme.ts` resolves tokens in any color space via a probe element (`getComputedStyle`), and translucent fills are resolved by the caller rather than appending hex alpha suffixes.
  - Dictation uses `ANNOTATION_BINDING`, exposed by the desktop shell only to the overlay's isolated world; without it, the overlay opens without a microphone.
  - `previewFrameHost.ts` posts overlay code with a wildcard target origin because preview frames have an opaque origin, and disables frame plugins on older Android WebViews. Preview URL grants are stripped from prompts so only paths reach the agent.
- **Page actions and snapshots:**
  - Scripts are self-contained expressions evaluated in page frames, receiving inputs only via `JSON.stringify` and resolving `{ ok, ... }` without throwing. Elements are indexed on `window` (isolated world on desktop; page world otherwise).
  - Snapshots number visible interactive elements (plus hidden file inputs for uploads) within caps, report truncation, and support subtree scoping. Numbers belong to one document and one snapshot; navigation or a newer snapshot invalidates them.
  - Clicks refuse when another element covers the target point. Scrolls wait until position changes (`scroll-behavior: smooth`) and report limits. Quiet-page waits track DOM/text changes and running animations while ignoring attribute-only mutations. HTML drags synthesize `dragstart`/`dragenter`/`dragover`/`drop`/`dragend` with one `DataTransfer` to avoid starting an OS drag session.
  - A JavaScript dialog blocks the page: the action that opened it returns it, and subsequent actions refuse until `browser.dialog` answers it.
- **Control claims and tab lifecycle:**
  - Only the client holding the server's claim acts; losing a claim race or non-holder refusal is normal. Non-holders pause briefly before answering "no such tab" so a holder can claim first. `browser.open` runs without an attached view so the newly mounted view executes subsequent actions in the same request.
  - Without `tabId`, actions target the calling session's tab or the user's visible tab in that project (never another session's tab, and background actions never switch the user's tab). `browser.open` without `tabId` opens a new background tab and returns its id.
  - `browser.close` goes through the panel's registered closer and removes only tabs opened by the calling session (null sessions own none).
  - Session-to-tab memory is module-scoped (reload falls back to the newest registered tab). Restored tabs register as sleeping and wake on demand after claim.
  - Agent tabs sit outside the user's live-tab LRU limit and sleep after idle timeout so unthrottled Chromium processes do not linger.
- **Link-opened tabs and referrers:**
  - A link-opened tab sends the opener's `httpReferrer` and policy on first load. The referrer stays in memory until mount; revealing an existing blank or failed tab reloads it with the link's referrer without storing it, while live/restored tabs do not reload and never receive one. Opening the address any other way clears any unmounted referrer; legacy shell events without a referrer open normally.
  - Its first main-frame `did-navigate` or non-`ERR_ABORTED` `did-fail-load` collapses the initial blank history entry to one entry and arms dev-server wait.
- **Dev servers, waits, and tunnels:**
  - Discovery (`packages/web/server/lib/dev-servers`) decides which ports listen; in-memory announcements supply base paths (and stand alone when discovery returns nothing). Without an announcement, an active project action's terminal address (read from the terminal tab while active, on the same network: host folders share ports, each space has its own) replaces `http://localhost:<port>/`. Hidden ports persist per runtime; ports returning non-web content (`netstat` on Windows lacks folders) move behind "show hidden ports" unless unprobed, too old to probe, or announced, and lists sort the panel's folder first.
  - Dev-server wait keys include directory (since `browser:<url>` repeats across projects). It retries only loopback addresses on connection errors or a 404/5xx answer, never retries restored tabs (opening-address marker drops on mount), pauses unwatched tabs without background loads, grows retry delay with elapsed time, and continues briefly after a project action stops. Retry accepts `.localhost` subdomains; tunnels check an exact hostname list.
  - Remote web instances mark only loopback URLs unreachable; named hosts like `http://dev-host:3101/` remain clickable, and `isRemoteWebLoopbackUrl` treats isolated spaces as remote.
  - Tunnel failures (discovery errors, unoffered ports, rejected auth) are authoritative refusals and never fall back to the raw loopback URL. Loopback navigations inside a tunnelled page retarget through tunnels (ignoring existing tunnel ports), loaded tunnel URLs map back to the requested address, and cached tunnels clear on runtime switch.
  - Mobile tunnel listeners drop gracefully on iOS socket reclamation using a generation counter and flush queued bytes before closing.
- **Uploads, URLs, history, viewport, crash recovery:**
  - File uploads validate paths server-side under a one-time token; the client fetches bytes and the desktop shell writes them for file inputs.
  - Schemeless addresses default to `https:` except loopback (`http:`, e.g. `localhost:5173`). Dotted names, IPs, loopback names, or `host:port` parse as URLs; bare words or spaces run a Google search (`igu=1` in iframe mode); other schemes load blank.
  - History is per project, deduplicating revisits and keeping prior titles until a new title arrives.
  - Viewport presets stay minimal (rotating a preset switches to custom); viewport fitting scales by CSS transform without enlarging small viewports.
  - `crashRecovery.ts` is pure over state and time: it allows bounded exponentially backed-off reloads within a window and resets the window after a quiet gap.

## Decisions

### Why annotation chrome, captures, and storage work this way

- **Two-piece overlay chrome:** tools stay at the top while the comment box tracks the marked element instead of covering one edge of the target area.
- **English body with localized intro:** `formatBrowserAnnotationPrompt` keeps prompt body text in English for the agent while localizing the composer echo line; `readBrowserAnnotationPrompt` and `withoutBrowserAnnotationComment` read or strip `Comment:` blocks when moving comments into drafts.
- **Full-viewport screenshot scaled by measured ratio:** showing the full visible page with drawn marks preserves surrounding context, and dividing capture size by CSS layout size stays accurate under browser zoom where `devicePixelRatio` does not.
- **IndexedDB storage keyed by draft id:** inline-comment drafts sync across windows (such as detached context panels), whereas `File` objects do not; IndexedDB shares captures without `localStorage` `storage` event churn, hydrates/persists per composer, deletes on draft removal, and prunes orphans older than one minute at startup.

### Why waiting for a view polls instead of subscribing

Registration is a plain assignment in `registerBrowserController`, avoiding listener lifecycle management across every mounting pane for one waiter.

### Why a tab opened from a link loads after `dom-ready`

Other tabs receive their URL in `src` because hidden views drop imperative loads and changing `src` is unreliable, but `src` cannot carry a referrer policy and a view without `src` never attaches. `hooks/useBrowserTabReferrer.ts` mounts link-opened tabs at `about:blank` and calls `loadURL` with `httpReferrer` on `dom-ready` (Chromium still sends `Sec-Fetch-Site: none`).

`openWithBrowserTabLinkReferrer` identifies newly opened tabs by comparing directory tab ids synchronously around void open actions. The blank history entry clears on first main-frame `did-navigate` or non-`ERR_ABORTED` `did-fail-load` using capture listeners so history settles to one entry before navigation hooks read it. `ERR_ABORTED` yields to the superseding navigation; downloads stop loading without committing or clearing history/rearming wait. Because Electron fires `did-stop-loading` before `render-process-gone`, the hook checks `isCrashed()` on stop so handed-off downloads are not re-requested on a later idle crash, while first-page crashes reload blank and retry on `dom-ready`.
