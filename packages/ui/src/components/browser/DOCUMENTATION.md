# Browser panel

## Ownership

This module owns the rendered browser panel, its navigation lifecycle, agent-action integration, focus protection, viewport layout, server picker and annotation-to-composer handoff. Browser policies, transport and annotation protocols belong to [the browser client library](../../lib/browser/DOCUMENTATION.md). The Electron shell owns guest sessions, proxy setup and page input.

## Invariants

- `directory` identifies the panel and composer destination; `siteDirectory` identifies the browsed folder, history, and servers.
- Agent tabs keep their own persistent profile unless shared logins are enabled; links opened from an agent tab inherit its owner/profile and stay outside the user's tab strip.
- A webview's initial URL is captured once so prop updates cannot reset page-owned history.
- Effects attaching webview listeners depend on the mounted element in state, not a ref alone.
- Navigation status reflects main-frame results: terminal failures survive later stop-loading events, `about:blank` cannot mark an unattached/empty view ready, and crash-recovery state survives element reattachment.
- Desktop history records completed loads and page titles; the display-only iframe records requested addresses.
- Agent action callbacks read current viewport state through a ref; snapshots identify their viewport and carry a bounded per-document warning/error log.
- Only the current annotation run updates panel state or attaches its result; cancellation reaches overlays still starting, and leaving the tab clears overlays and live style overrides.
- Annotation dictation belongs to `components/dictation`. Closing the panel finishes into the overlay; navigating or closing the tab finishes it as an annotation without marks to the target chat (or a notice with Copy if no chat exists). Only Escape or the Annotate toggle discards it. The overlay takes text and ends recording atomically; a queued Attach owns the text (and a closing window waits for it), otherwise text posts to chat on its own. Model-download status shows while recording continues.
- Frame annotations capture only the visible area clipped by the window and scrolling ancestors after overlay teardown and repaint; hosts without desktop capture attach without an image.
- Pinned-chat pages attach comments and screenshots to that column's composer and return focus there; main chat and standalone panels use the published main composer address, including its expanded `/btw` panel.
- Iframe tunnel resolutions are generation-scoped so later navigation, return to discovery, or teardown invalidates older resolutions.

## Decisions

### Why a pinned chat's annotation reads the column's comment-composer scope

Pinned columns do not publish to the global composer address (`useComposerInlineContext` skips them), so a pinned-chat page reads its column's registered comment-composer scope at attach time and keys screenshots to that runtime, directory, and session. Read-only pinned chats have no scope and refuse annotation before the overlay starts.

### Why the iframe exposes fewer controls than the webview

Cross-origin iframe pages are opaque to the app; inspection, console, and page annotation require the Chromium host.

### Why the iframe's loading strip ends at the frame's `load`

`load` is the only loading signal a cross-origin frame exposes; it does not cover in-page navigation, dynamic imports, or top-level await. Because WebKit fires no `load` on connection errors, the blink times out to a dim static strip after `FRAME_WAIT_MS` on the shared clock (paused when a mobile preview is hidden) and stops listening to the clock.

### Why the webview mounts with its resolved source

Tunnel resolution runs before mount because background views can drop imperative initial navigations or source mutations; failed resolutions supply a blank source with an explicit error. Link-opened tabs are the exception: `src` cannot carry a referrer policy, so they mount at `about:blank` and navigate with the page's referrer after `dom-ready` ([why](../../lib/browser/DOCUMENTATION.md#why-a-tab-opened-from-a-link-loads-after-dom-ready)).

### Why opening waits for both loading and rendering

Agent answers wait for document readiness and bounded page quiet within the server action budget (with an app-side timer if page timers pause); a continuously loading stream returns `settled: false` without failing open.

### Why hidden actions reveal the stage through styles

Hidden, clipped, or off-window webviews can lack a composited surface and fail capture with `UnknownVizError`. A fixed transparent stage inside the window provides a drawable surface without moving the node (which would reload it); input actions also enable pointer events beneath app content so cross-origin clicks reach the page.

### Why frame waits distinguish a stopped compositor from a busy thread

Capture and input require 2 drawn frames; a timely interval with zero frames reports drawing unavailable, while partial progress or a late timer restarts the wait.

### Why agent input preserves user focus

Focus emulation keeps page pickers and clipboard working without stealing app focus; when emulation is unavailable, real focus is held only during input and restored before navigation waits. `browser.type` and `browser.press` always hold real focus once the stage is drawn because Chromium routes keyboard input to the focused widget even under emulation; per-window keyboard actions serialize and restore prior focus on finish or deadline.

### Why keyboard input carries one deadline

`usePageDrawn` assigns one deadline passed to the page driver and checked on every key step (including `Delete`, text insertion, `Enter`, and key release), so a timed-out action running in the background cannot inject keys into a later action or the user's draft.

### Why the focus guard extends beyond the action

Action-triggered navigations can autofocus after the action returns; the guard captures the initial deep active element, checks window blur on the next task, and protects app focus through the settle window.

### Why HTTP authentication is separate from page dialogs

Only a visible, user-owned Electron tab accepts a challenge from the private local-frame bridge. The shared app dialog displays the canonical origin, authentication scheme and any plain HTTP warning outside the guest. A fresh, uncontrolled form belongs to one request; hiding, detaching, retrying or navigating clears it. Agent actions cannot run on that tab while the user answers, and an active agent action cannot trigger the prompt. JavaScript dialog handling, page capture, iframe previews and popup routing do not receive the answer.

### Why agent dialogs are enabled before document readiness

A dialog opened during load blocks `dom-ready`, so dialog handling attaches with the view, serializes tab actions, and rejects blocked non-snapshot actions before focus emulation.

### Why viewport changes wait before answering

Device bar opening, resizes, and input-triggered navigations wait briefly to settle before responding so the next snapshot reflects the resulting layout.

### Why fill-mode page width is pinned during layout motion

Resizing a webview waits on guest paint and would stall animations, so width pins before the first frame, takes the target width when growing, and steps only when spare width is needed (ignoring bottom-zone height).

### Why dragging catches up at short rests

Resize-dragging catches up after a short rest and publishes stage size when settled; explicit device viewports keep their layout dimensions and scale visually.

### Why gateway waiting has a separate short budget

Listening gateways can return 5xx while starting; a short HTTP-status wait applies only before the first successful load so real build errors surface quickly.

### Why error pages wait only while a project action runs

Local proxies (e.g. portless) can answer 404 until the app registers; `did-navigate` status covers `*.localhost`, retried only while the opening project action runs and capped at 2 minutes.

### Why gateway probes use the original host address

Probing runs on the server where client tunnel ports have no meaning.

### Why retry visibility preserves the waiting state

Watched (agent-owned/driven) tabs and paused retries during an active project action retain the waiting screen to prevent error flashes; restored-load classification persists across visibility changes until settled.

### Why redirect recovery has a per-address budget

Redirects already in flight recover through failure once per address (explicit user navigations reset the budget; automatic retries preserve it).

### Why the server picker polls only while shown

Port discovery polls only while visible, keeping discovery failure distinct from an authoritative empty list.

### Why announced servers bypass hidden-port filtering

User-started announced servers bypass hidden-port filters and clear their announcements once opened; servers outside known projects stay behind the hidden-list affordance.

### Why only the server list scrolls

Keeping surrounding controls fixed and scrolling only the server list prevents overflowing centered columns from clipping the top; unavailable rows use `aria-disabled` to preserve pointer tooltips.

### Why address suggestions select on pointer down

Selecting on pointer down runs before address-field blur closes the popup; the toolbar owns keyboard selection, resets on address/focus change, and cycles through unselected so typed input stays reachable.

### Why annotation images attach before prompt text

Uploading the screenshot first ensures prompts only reference images that landed; the screenshot stays on the annotation row, the comment stays in draft text, and completed drafts are accepted as written.

### Why frame annotations probe and tear down without waiting for a reply

Navigated or CSP-blocked frames never respond, so startup uses a bounded probe and cancellation posts teardown before disposing listeners; app-level Escape remains active when focus leaves the frame.

### Why microphone levels bypass the transcript queue

Levels overwrite into the next in-flight peak rather than queuing behind ordered transcript and state messages.

### Why overlay dictation matches single-chord physical keys

The overlay handles single-chord physical letter and digit shortcuts directly without the full app keybind engine.

### Why mobile Back uses a frame-history guard

Iframe history takes priority over closing the preview: stepping off the guard triggers iframe history without reading WebKit's stale `history.state` after full loads, and reload re-resolves the local tunnel listener after background suspension.
