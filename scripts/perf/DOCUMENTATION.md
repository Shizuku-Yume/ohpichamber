# Performance Measurement Tooling

Owns the unattended performance capture commands and shared Chrome DevTools Protocol (CDP) plumbing. The methodology rules come from `.agents/skills/performance-engineering/SKILL.md`.

## Commands

| Command | Answers |
|---|---|
| `bun run profile:idle` | What the app does while idle (no input delivered). |
| `bun run profile:soak` | Multi-minute idle cost on the installed desktop app with the user's own profile (per-process CPU, memory, bytes, spawned processes, requests per second). |
| `bun run profile:session` | Cost of receiving and rendering a live assistant response. |
| `bun run profile:animation` | Isolated CSS/composited animation cost. |
| `bun run profile:switch` | Cold and warm session-switch latency from the sidebar. |
| `bun run profile:startup` | Startup time to usable mount for packaged Desktop (from spawn) or web `--url` (from navigation start). |
| `bun run profile:browser` | Manually driven CDP capture for non-scripted interactions. |
| `bun run profile:heap` | Retained JS heap and DOM nodes after hovering and opening N sessions. |
| `bun run profile:composer` | Style recalculation cost per new composer line. |
| `bun run profile:toggle` | Per-toggle cost of opening/closing the left sidebar and right context panel. |
| `bun run profile:ios` | iOS app on a real iPhone via WebKit inspector (`pymobiledevice3` setup in `.agents/skills/performance-engineering/references/ios-webkit.md`). |
| `bun run profile:compare` | Paired before/after comparison table across two commits or working tree vs `HEAD`. |
| `bun run profile:omp` | R8, new-chat (`POST /sessions` ≤ 400 ms p50, first `part.delta` ≤ 600 ms), prompt dispatch (≤ 150 ms warm/new delta), repeated catalog reads (≤ 20 ms), stream cadence (33 ± 5 ms), and OMP Settings tab switch (≤ 100 ms). |
| `bun run profile:serve` | Isolated server (`:4799`) with the fixture provider for manual runs. |
| `bun run profile:analyze` | Attribution report from a run's artifacts (functions, source files, components, long tasks, renders). |
| `bun run build:web:diag` | Diagnostic unminified build with source maps and store-notification hooks. |

All captures except `profile:ios` drive a browser over CDP; pass `--help` to any command for full options. Use `profile:compare` to verify whether a change helped, and `build:web:diag` + `--render-probe` + `profile:analyze` to find where time goes.

## Before Measuring Anything

**Measure a production build.** Development builds do not represent production rendering or bundle performance.

- **Agent inside packaged Desktop:** explicitly set `OPENCHAMBER_DIST_DIR` to the checkout's `packages/web/dist` (otherwise the inherited env can point at the installed app's `web-dist`), and verify the loaded module script URL matches the checkout's built `index.html` bypassing service worker and HTTP cache.
- **Fixture verification control:** `startFixture` disables request-observation controls by default; tests opt in with `verifyControl: true`, enabling `/__verify/active` for `x-openchamber-fixture-session-id` + prompt fragment checks (fixture-only, not a runtime API).
- **Authenticated / heap isolation:** use an isolated `HOME`, `OPENCHAMBER_DATA_DIR`, generated `OPENCHAMBER_UI_PASSWORD` (passed via CDP input without logging), and a fresh Chrome profile per heap run (closing prior pages so bfcache does not inflate heap); compare the same selected session and label JS heap separately from process RSS.

```bash
bun run build:web
bun run profile:serve        # isolated server on :4799 with fixture provider
```

`build:web` compiles the UI (`build:ui` only type-checks). `profile:serve` stores state under `tmp/perf-serve` (`--root`), refuses busy ports, verifies the served main chunk, and cleans up its server, agent worker, and fixture provider on Ctrl-C. Pass `--dir tmp/perf-serve/project` to session commands. Every capture except `profile:animation` and `profile:startup` (without `--url`) needs a running server.

## Running An Isolated Copy

- **Isolated env & data:** use scratch `OPENCHAMBER_DATA_DIR` and `HOME` (copy `settings.json` minus `desktopUiPassword` if saved projects/hosts are needed) and point `PI_CONFIG_DIR` at a scratch agent config dir. Shells inside the Desktop app inherit `OPENCHAMBER_*` and agent credentials: strip them (`env -i HOME USER PATH SHELL TMPDIR ...`) before starting a copy.
- **Dev server:** `OPENCHAMBER_DATA_DIR=<scratch>/oc-data OPENCHAMBER_HMR_UI_PORT=5391 OPENCHAMBER_HMR_API_PORT=3991 bun run dev` (serves `http://127.0.0.1:5391/`, runs React `StrictMode`).
- **Packaged-UI Electron:** `bun run --cwd packages/electron build:web-assets`, then from `packages/electron`: `env -i ... OPENCHAMBER_ELECTRON_DEV=1 OPENCHAMBER_ELECTRON_USE_BUNDLED_UI=1 OPENCHAMBER_DISABLE_PWA_DEV=1 OPENCHAMBER_DATA_DIR=<scratch>/oc-data OPENCHAMBER_DESKTOP_USER_DATA_DIR=<scratch>/electron-userdata bun x electron ./entry.mjs --remote-debugging-port=9339` (the userData override avoids the installed app's single-instance lock; logs still mix into `~/Library/Logs/OhPiChamber/main.log`).
- **Probes:** drive via `cdp.mjs` (`http://127.0.0.1:<port>/json/list`), wait ~10 s after load before clicking, and keep temporary scripts in gitignored `tmp/`. For chat scroll probes, sample `scrollTop`/`scrollHeight` every frame against `fixture-provider.mjs` (`perf/stream-300cps`) with the project outside `/tmp` (avoiding `/private/tmp` symlink differences), repeating 4–6 times. Never measure from the in-app browser panel or occluded tabs (~1 frame per 500 ms).
- **Concurrency & cleanup:** run at most one heavy job (type-check, build, dev stack, headless Chrome) at a time. Record launched PIDs and kill only those process trees (never `pkill -f vite` or `pkill -f "cli.js serve"`); report any orphaned headless Chromes or stray `omp` processes before heavy runs.

## When An Accessibility Client Is On

Chrome builds an accessibility tree only when a client requests one (screen readers, or macOS tools listed under System Settings > Privacy & Security > Accessibility). Once active, every frame changing exposed accessibility state runs `SerializeLifecycleStage` inside `Commit`. Headless Chrome has no client by default, so `chrome://accessibility` ("Native accessibility API support") differs between machines and modes.

`profile:toggle`, `profile:switch`, and `profile:session` record `accessibility: on` (with native client call details or `forced`) vs `off`, reporting `accessibility ms` per toggle, switch, or session stream. (`Sidebar.tsx` toggles `inert` only on its own content to avoid re-serializing the transcript.) Pass `--force-accessibility` (including on `profile:compare`) to launch Chrome with `--force-renderer-accessibility`; otherwise `compare-runs.mjs` flags mismatched sides (`ACCESSIBILITY DIFFERS`).

## profile:idle

Loads the app, settles, and records an input-free window. Reports per second: compositor frames drawn (`viz` `Display::DrawAndSwap` via `frame-count.mjs`; still app ≈ 0 fps, 1 s waiting tick ≈ 1 fps), main-thread busy/script/style/layout time and counts, DOM node/document/frame/listener growth, least-squares heap growth rate, CPU self-time profile, and scheduled timer/rAF/observer call-site attribution.

```bash
bun run profile:idle -- --url http://127.0.0.1:4599 --output artifacts/before
bun run profile:idle -- --url http://127.0.0.1:4599 --baseline artifacts/before --budget-cpu 5
# Positive control (must fail --budget-frames 3):
bun run profile:idle -- --url http://127.0.0.1:4799 --budget-frames 3 --inject-script scripts/perf/controls/pulse-dot.js
```

Target mounted states via `--session`, `--tab`, `--panel <mode>`, `--expand-projects`, `--expand-sessions`, and `--then-tab` (navigate away after settle). `--render-probe` identifies re-rendering components; `--inject-script` runs ablations.

## profile:soak

Observes the installed desktop app with the user's real profile for `--minutes` (default 15) without synthetic input, clicks, or sends (cloning the user data dir is unsafe because it duplicates relay identity, message queues, scheduled tasks, and worktree cleanup). Relaunch with `--remote-debugging-port` when no agent turns are active:

```bash
osascript -e 'quit app "OpenChamber"'; sleep 5
open -a OpenChamber --args --remote-debugging-port=9339
sudo sh scripts/perf/soak-capture.sh tmp/soak/run1 15 &
bun run profile:soak -- --minutes 15 --delay 0 --cdp-port 9339 --output tmp/soak/run1
```

Captures:
- `ps` (250 ms): per-process CPU by role (excludes its own shell subtree and `--exclude-pid`).
- `footprint` (30 s): physical footprint categories per long-lived process.
- `nettop` (5 s): loopback (counted on both ends) and external bytes per process.
- CDP (`--cdp-port`): window requests with call stacks and folder counts, realtime frames, main-thread time, heap/DOM/mutations (`--reload` reloads once before `--delay` so already-open sockets are captured).
- Attribution (adds load; quote CPU from uninstrumented runs): `--cpu-profile` for window JS; `--inspect-port` for the main/server process (`--inspect=<port>`).
- `soak-capture.sh` (sudo): loopback HTTP lines to server/agent worker, connections/DNS lookups, and `eslogger exec` (requires Full Disk Access).

`soak-analyze.mjs <dir>` is rerunnable on saved data and writes `summary.md` and `timeline.jsonl` (totals/hour, CPU spike windows, and per-event CPU associations).

## profile:session

Creates a session, dispatches one prompt via `openchamber session`, and records until idle, leading with long-task distribution, timeline breakdown, animations, stream counters, and output-normalised metrics.

```bash
bun run profile:session -- --url http://127.0.0.1:4599 --dir <project directory>
# Measure an idle session while another session streams:
bun run profile:session -- --view-session <idle session id> --expand-projects --expand-sessions
```

### Process CPU and instrumentation overhead

Main-thread busy time excludes compositor, raster, GC workers, and the GPU process. Quote process CPU from `--process-cpu-only --headed` (no in-page samplers/trace, real GPU split); use instrumented runs (`--thread-breakdown`, `--save-trace`) only for attribution. `--timing` cannot combine with `--process-cpu-only`, `--render-probe`, `--heap-sampling`, or `--save-trace`; `--process-cpu-only` cannot combine with `--render-probe` or `--heap-sampling`; `--budget-long-tasks`/`--budget-longest` read the trace, so they cannot combine with `--timing` or `--process-cpu-only`. `--force-accessibility` launches Chrome itself and therefore cannot combine with `--attach`.

### Deterministic stimulus

`fixture-provider.mjs` streams a fixed document at the model-name rate while running the real Agent Service and server event stream:

```bash
bun run profile:serve
bun run profile:session -- --url http://127.0.0.1:4799 --dir tmp/perf-serve/project --model perf/stream-300cps
node scripts/perf/aggregate-runs.mjs <run directories…>
```

| Model | Behavior |
|---|---|
| `perf/stream-100cps` … `stream-1200cps` | Fixed prose stream at N chars/s. |
| `perf/code-300cps`, `code-1200cps` | One 240-line fenced code block. |
| `perf/unicode-300cps`, `unicode-1200cps` | Cyrillic prose + 150-line TypeScript fence (exercises 2-byte V8 strings). |
| `perf/showcase-20000cps` | One of every Markdown/math/Mermaid/HTML construct for visual diffs (not timing). |
| `perf/think-30s` | Silent for 30 s then 1 word (measures working-state idle cost). |
| `perf/agent-20tools-300cps`, `agent-40tools-300cps` | Sequential line + real `glob` tool calls, then streamed reply. |
| `perf/agent-20reads-300cps` | Reads 1,500-line `perf-read/` files seeded by `isolated-server.mjs`. |
| `perf/agent-100tools-x5-300cps` | 20 steps × 5 tool parts each (tests mounted tool-part cost). |
| `perf/agent-20tools-wait3000ms-300cps` | 20 tool calls, each silent 3 s before its first token, then 300 chars/s (measures working-state cost between tool steps). |
| `*-20000cps` (`stream`, `code`, `unicode`, `agent-*`) | Fast seeding models for `seed-long-session.mjs`. |

```bash
node scripts/perf/seed-long-session.mjs --port 4599 --dir <project directory> --turns 120 --title "perf: long 120"
```

Seeded sessions open with only the last 10 turns mounted (`cold-navigation` window). `--grow <turns>` (default `--grow-model agent-20tools-20000cps`, scrolling after each turn) builds held in-memory history before recording (`historyRecordsBefore`/`After`); `--cpu-throttle <rate>` applies `Emulation.setCPUThrottlingRate`.

`--inject-css` and `--inject-script` mark runs as modified (attribution only). A script defining `globalThis.__perfInjected.snapshot()` writes `injected-probe.json` after the tail (read layout inside `ResizeObserver` callbacks to avoid forcing layout). `rAF callbacks/sec` counts JS callbacks; frames drawn come from `--save-trace` (`frames submitted/s`).

### Quiet floor, attribution, and frame budget

- `--quiet <seconds>`: records without sending a prompt (stream checks marked N/A; baseline for active streaming on `--session`).
- `--heap-sampling`: writes `heap.heapprofile` (attribution only; adds overhead).
- `--extra-categories <list>`: e.g. `disabled-by-default-devtools.timeline.invalidationTracking` with `--save-trace`.
- `--render-probe`: per-component render counts.
- Frame budget: counts `CrRendererMain` tasks > 50 ms (long tasks), > 16.7 ms (60 Hz), and > 8.33 ms (120 Hz); warns if `CrRendererMain` is missing.
- `finalizeLongestTaskMs`: longest main-thread task within 1,000 ms after the session's first idle realtime WebSocket frame following a busy frame (`openchamber:session-status`, or legacy-named `session.status`/`session.idle`) after `perf:stream-start`. Missing/out-of-bounds edges report missing with a warning, never 0; keep `--tail` ≥ 1 s.

### Measuring the desktop shell

`--attach <port>` attaches to a packaged desktop build launched with `--remote-debugging-port=<port>` (pass `--url` matching `desktopLocalPort` and `OPENCHAMBER_DATA_DIR` pointing at its data dir). For an isolated desktop shell, put `HOME`, `XDG_*`, `OPENCHAMBER_DATA_DIR`, and `OPENCHAMBER_DESKTOP_USER_DATA_DIR` under one temp dir, strip `OPENCHAMBER_*`, `PI_*`, `OMP_*`, `OPENCODE_*`, and `ELECTRON_*` from env, seed `settings.json` + unused `desktopLocalPort`, and configure `PI_CONFIG_DIR` for the fixture provider. Check frame liveness on Electron/macOS because hidden/minimized windows keep `document.visibilityState === 'visible'` and rAF ticking while the GPU process stops drawing.

## profile:animation

Measures isolated animation variants in `animation-fixture.html` (add new variants there):

```bash
bun run profile:animation
bun run profile:animation -- --variant border-color --count 8
```

| Animated property | Style recalcs/sec | Layouts/sec |
|---|---|---|
| none, `transform`, `transform` + `steps(30)`, `opacity`, `filter` | 0 | 0 |
| `rotate` (individual property), `background-position`, `border-color`, `box-shadow` | 60 | 0 |
| `width` | 60 | 60 |

Animate `transform` and `opacity` only (`rotate: 360deg` triggers style recalc unlike `transform: rotate(360deg)`). Stepped CSS animations still wake the compositor every vsync (costing more than slow 1 s / 600 ms JS timers such as `blink-timer` or `caret-timer`), and infinite composited animations keep the compositor and GPU process drawing (`busy-dots` vs aligned `busy-dots-steps-aligned`) unless stopped or given a bounded lifetime. Use `--headed` to include process CPU.

## profile:switch

Clicks sidebar session rows with real mouse input and measures per switch:

- `ack`: clicked row highlights active.
- `content`: new messages render in DOM (even while `data-timeline-reveal="pending"` holds opacity 0).
- `visible`: every viewport-intersecting new message reaches effective opacity `1` (`revealCleared`, `revealStates`).
- Layout shift after `visible` for `--shift-window` ms (default 1500): `shift.maxPx` tracks max viewport offset of revealed anchor messages alongside browser `layout-shift`. `--budget-shift <px>` fails the run when any switch shifts visible messages beyond it. Positive control: `--inject-script scripts/perf/controls/shift-60px.js` must read `maxPx` 60 on every switch.
- Longest main-thread task and per-switch encoded/decoded bytes grouped by endpoint pattern (`:id`, `/assets/*.js`).

Each session is visited twice per cycle: cold (first visit after page load) then warm (in-memory store), with separate budgets. Use `--title <text>` (repeatable) or `--sessions a,b,c`; `--cold-reload --repeat <n>` reloads parked on `--park` (`?session=`) before every cycle; `--profile-dir` reuses a Chrome profile instead of wiping a temp profile; `--render-probe` counts renders after the last load. Skips active-row clicks with a warning and fails if a target row is missing.

```bash
bun run profile:switch -- --url http://127.0.0.1:4599 --output artifacts/switch-before
bun run profile:switch -- --url http://127.0.0.1:4599 --baseline artifacts/switch-before --budget-ack 32 --budget-content 100
bun run profile:switch -- --url http://127.0.0.1:4599 --title "perf: long 120" --title "perf: short A" --title "perf: short B" --cold-reload --repeat 5 --headless
```

## profile:startup

Measures packaged Desktop launches from spawn (logging `[startup-performance]` marks) or web `--url` launches from navigation start (plus bytes until `usable`) using `startup-probe.mjs`:

- `reactMounted` (`#root` child with React fiber expando, distinct from `#initial-loading` HTML splash), `splashGone`, `overlayGone` (`AppStartupOverlay`; `overlaySeen: false` means stale selector), `composerHittable`, `composerEditable`, `usable` (all in one frame), `modelPickerReady` (`ModelControls:ready`), `trace:<name>` (`OPENCHAMBER_STARTUP_TRACE` enabled), `rendererIdle` (`--settle-ms`).

Reports median, p95, and min…max. Exits non-zero if any launch (including `--warmup` to absorb Gatekeeper scans) exits early, fails to mount, or misses `--timeout-ms`. `--fresh` wipes the isolated `--home` temp dir before each run (uses `OPENCHAMBER_DESKTOP_USER_DATA_DIR` on macOS, strips `OPENCHAMBER_*`, `OPENCODE_*`, `ELECTRON_*`, `NODE_OPTIONS`). `--shell-delay-ms <ms>` slows the isolated home's login shell (a rc file that sleeps) to reproduce slow shell startup, because the app probes the login shell for PATH before starting the backend. `--compare` alternates two builds; `--screen` (macOS with `--window-at`, requires Screen Recording permission) samples visible screen pixels. (Legacy `--opencode` in `profile-startup.mjs` targets the removed OpenCode CLI and is unused on OMP builds.)

```bash
bun run profile:startup -- --url http://127.0.0.1:4599 --runs 10 --warmup 1 --cache cold
bun run electron:build
bun run profile:startup -- --runs 5 --warmup 1 --window-at 1400,100
bun run profile:startup -- --app dist-a/OpenChamber.app --compare dist-b/OpenChamber.app
```

## Browser layout regression tests

All three tests run on loopback in isolated Vite fixtures, clean up their processes, skip if Chrome is absent, and fail on an invalid `OPENCHAMBER_TEST_CHROME`:

- `json-tree-view.browser.test.mjs`: checks the 200-row virtualization boundary, 26,000 entries, tail reachability, collapse/expand, resize, hide/show, toolbar focus, and chat height caps.
- `chat-quote-popover.browser.test.mjs`: checks `ChatQuoteMarkPopover` across left/right edges, 320/390/1024 px widths, both text directions, and two saves within a 12 px viewport margin.
- `html-render-page-fit.browser.test.mjs`: runs the real `buildHtmlRenderDocument` in a browser and checks bordered pictures and bare embedded frames cannot scroll the frame sideways, while a deliberately wide page still scrolls.

```bash
node --test scripts/perf/json-tree-view.browser.test.mjs
OPENCHAMBER_TEST_CHROME=/path/to/chrome node --test scripts/perf/chat-quote-popover.browser.test.mjs
```

## profile:heap, profile:composer, profile:toggle

- **`profile:heap`**: measures JS heap, DOM nodes, and listeners after two forced GCs at load, after hovering the first `--count` sidebar rows (600 ms each), and after opening each (2 s each) in a fresh disposable Chrome profile. Compare only matching server state and `rows` count (`heap-summary.json`).
  `bun run profile:heap -- --url http://127.0.0.1:4799 --count 20`
- **`profile:composer`**: types `--lines` lines with `Shift+Enter` into an open session (`--session`) and records style recalc counts/elements/invalidations in each 700 ms post-key window, clearing the draft afterwards. Deterministic element counts are the comparison figure; fails if no editable composer exists and warns if line count did not grow.
  `bun run profile:composer -- --url http://127.0.0.1:4799 --session <long session id>`
- **`profile:toggle`**: opens a session (`--title`, default `perf: long 120`) and runs `sidebar`, `panel`, and `sidebar-with-panel` phases (`--warmup` default 1 unpooled, `--count` default 5). `--method click` targets `[data-sidebar-toggle]` / `[data-context-surface]`, reading `[data-left-sidebar]` and `[data-right-slot]` (`data-context-panel-open` distinguishes open panel from work-status card); `--surface file` (`--open-file <name>`) or `--surface context`; `--method key` uses `mod+b` and `mod+alt+<digit>` (`--mod <meta|ctrl>` picks the modifier, default meta on macOS). Records `input to next frame`, `input task`, Event Timing (> 16 ms), frame pacing (`--pre`, `worst frame`, `dropped frames`, long animation frames > 50 ms), trace style/layout + forced style/layout JS stacks, `observed transition` (`ResizeObserver` widths, no forced layout), and `--render-probe`. Invalid toggles (unchanged open/width, missing transition without `--reduced-motion`, `< 2` frames, throttled, hidden, missing main thread) fail and are excluded by `compare-runs.mjs`. Headed runs are required for real frame pacing; positive control `--inject-script scripts/perf/controls/toggle-jank.js` must trigger dropped frames, ≥ 25 ms worst frame, and forced layouts under `forceLayoutOnTransitionFrame`. Hiding `CodeMirrorEditor` in place (`aria-hidden`, `inert`, `display: none`, `content-visibility`) triggers costly accessibility serialization; detaching it avoids that cost.
  `bun run profile:toggle -- --url http://127.0.0.1:4799 --output tmp/toggle/before`

## Comparing Two Builds

`profile:compare` compares two builds (`--before`, default `HEAD`, vs `--after` or working tree diff + untracked files) under identical scenarios and server state:

```bash
bun run profile:compare -- --scenarios stream
bun run profile:compare -- --before <commit> --after HEAD --scenarios switch,idle
bun run profile:compare -- --before <tag> --after HEAD --scenarios release   # stream,code,agent,switch,idle
bun run profile:compare -- --before HEAD --after HEAD --scenarios stream     # A/A noise floor check
bun run profile:compare -- --scenarios stream --dry-run
```

| Change touches | Scenarios |
|---|---|
| Markdown, code blocks, text rendering | `stream`, `code`, `unicode` |
| Message list, tool parts, activity | `agent`, `long` |
| Sync, event handling, stores | `stream`, `long`, `quiet` |
| Sidebar, header, chat container, session open | `switch` |
| Timers, polling, indicators, animation | `idle`, `cpu` |
| Bundle, code splitting, boot | `startup-cold`, `startup-warm` |
| Composer, panels, retained data | `composer`, `toggle`, `toggle-short`, `toggle-context`, `heap` |

Pipeline: creates/verifies byte-identical git worktrees under `<root>/worktrees` (`tmp/perf-compare`; remove with `git worktree remove --force`), runs `bun install` + build (`--build diag` for diagnostic) under `nice`, seeds `<root>/seed` (`perf: long 120`, `perf: short A/B/C`), runs alternating before/after blocks (`--pairs auto` checks Pocock looks at 8, 12, 18, 26, 40 pairs up to `--max-minutes`), runs one instrumented `--why` pair for moved primaries, and writes `comparison.md`, `timing.json`, `sources.json` (guards resume), and `bundle-check.json`.

**Scenario notes:** `grow` / `grow-short` (`--grow 100` / `10` with `agent-20reads`, `--cpu-throttle 4`) take ~10 min/run (use `--pairs 6`); `cpu` and `toggle*` run headed; `heap` sees sessions added by earlier scenarios in the same block so keep scenario lists identical across compares.

**Table verdicts:** primary metric (bold) governs the stop rule; `< 6` pairs cannot reach a 95% confidence interval (`No verdict` never means zero change). `better`/`WORSE` = CI excludes zero; `same` = CI within ±5% of before; `exact` = zero-variance count difference; secondary metrics apply Holm's correction when the primary has a verdict; `WORKLOAD DIFFERS` invalidates incomparable runs. Re-compare saved `<scenario>-<n>` directories (e.g. ablations) with `node scripts/perf/compare-runs.mjs <before dir> <after dir>` (pass `--confidence 0.9842` after `--pairs auto`).

**Design invariants:** alternating pairs + Pocock looks cancel drift while bounding false positives (~5%); `--timing` omits the CPU sampler and `RunTask` trace so process CPU/wakeups stay uninflated; `settlePage` waits a 7 s floor then 1.5 s quiet (`PERF_FIXED_SETTLE=1` restores fixed wait) so deferred 4 s startup work lands before measurement; measured Chrome processes never run under `nice`; ±5% `same` bound matches typical laptop spread without needing 60+ pairs.

## Attribution, Ablations, and Results

- **Diagnostic build:** `bun run build:web:diag` builds `tmp/web-dist-diag` (outside `packages/web` so Electron ASAR packaging ignores it) using `packages/web/vite.diag.config.ts` (unminified, source maps, zustand store hook — fails build if zustand source shape changes). Serve via `bun run profile:serve -- --dist tmp/web-dist-diag` or `profile:compare --build diag`. Never quote timings from diag builds.
- **Render probe (`--render-probe`, `--render-probe-hook <Component:index>`):** installs `render-probe.mjs` before app code to write `render-probe.json` (per-component renders/s, `no DOM` wasted renders, causes `parent`/`parentSameProps`/`state`/`store`/`context`, cascade origins, diag-only store notifications, DOM mutations by region).
- **Analyze:** `bun run profile:analyze -- <run dir> --dist <checkout>/tmp/web-dist-diag [--callers 'setProperty'] [--tasks-over <ms>] [--recalcs-over <n>]` prints CPU self/inclusive time, source-mapped component render times, scheduled timers, pipeline/s, tasks, large style recalcs, and render probe data.
- **Ablations & controls:** `scripts/perf/ablations/` (`instant-web-animations.js`, `instant-smooth-scroll.js`, `no-css-animations.js`) and `--inject-css` disable single mechanisms without altering app correctness; `scripts/perf/controls/` (`pulse-dot.js`, `shift-60px.js`, `toggle-jank.js`) validate detectors.
- **Outputs (gitignored; may contain local paths/endpoints):** `*-summary.json`, `cpu-profile.cpuprofile`, `render-probe.json`, `heap.heapprofile`, `trace.json` (cached as `trace-pipeline.json`), `comparison.md`, `timing.json`, `sources.json`, `bundle-check.json`. Use `--baseline <dir>` for delta tables and `--budget-*` for non-zero exit gates.

## Validity Guarantees

Scripts fail loudly or flag runs rather than silently reporting zero:

1. **Unthrottled live rendering:** launch flags disable background throttling and runs verify frame liveness.
2. **Trace completeness:** missing `RunTask` or `CrRendererMain` threads are reported explicitly, never as zero long tasks.
3. **Active streaming:** `profile:session` checks rendered text growth (handling virtualized unmounts), render counters, and an assistant reply, and verifies the session's directory matches the browser's active project (cross-directory URL opens re-render the full timeline per flush).
4. **Startup & switch visibility:** `profile:startup` requires React mount (not `#initial-loading`) and `usable` within timeout; `profile:switch` checks computed opacity (`visible`), not DOM presence alone.
5. **Clock & build integrity:** finalize window edges validate against monotonic marks/trace bounds; `profile:serve` and `profile:compare` verify the served main chunk against `index.html`, byte-identical worktrees, matching workload rows, and attached render/store hooks.

## Module Layout

| File | Responsibility |
|---|---|
| `cdp.mjs` | Chrome launch, anti-throttling flags, target discovery, minimal CDP client, `resolveProfileDir` cleanup of dead `openchamber-perf-*` `SingletonLock` dirs (`profile:browser` keeps a reusable profile). |
| `metrics.mjs` | Growth rates, percentiles, long-task, frame-budget, windowed longest-task, and trace/thread summaries. |
| `process-cpu.mjs` | Browser `SystemInfo`, server/child `ps` CPU, and macOS `top` context switches/wakeups (missing reported as missing, never 0). |
| `fixture-provider.mjs` | Deterministic OpenAI-compatible SSE fixture provider. |
| `seed-long-session.mjs` | Multi-turn session seeder via `openchamber session` CLI and fixture `*-20000cps` models. |
| `aggregate-runs.mjs` | Aggregates repeated single runs, excluding invalid runs. |
| `network.mjs` | CDP Network request/byte accounting grouped by endpoint pattern. |
| `startup-probe.mjs` | Page-side startup milestone and `markStartupTrace` observer. |
| `cpu-profile.mjs` | Aggregates `Profiler.stop()` self-time samples. |
| `idle-probe.mjs` | Pre-app timer/rAF/observer call-site attribution. |
| `scenario.mjs` | Sidebar expansion and `settlePage` quiet wait before measurement. |
| `animation-fixture.html` | Isolated animation fixture for `profile:animation`. |
| `isolated-server.mjs` | `profile:serve` and `profile:compare` server/fixture/seed/bundle-check lifecycle (strips `OPENCHAMBER_*`, `PI_*`, `OMP_*`, `ELECTRON_*`). |
| `render-probe.mjs` | Pre-app React commit hook, store probe, and DOM mutation observer. |
| `run-summary.mjs` | Summary reader and invalid/modified run classification. |
| `compare-runs.mjs` | Paired comparison table, primary metrics, and verdict formatting. |
| `paired-stats.mjs` | Pure signed-rank, Hodges-Lehmann, Walsh CI, Pocock looks, and Holm correction. |
| `page-signals.mjs` | Low-overhead Long Tasks, layout shift, and request observers for `--timing` runs. |
| `analyze-run.mjs` | `profile:analyze` report generator. |
| `accessibility.mjs` | Accessibility serialization trace inspection and `--force-accessibility`. |
| `trace-analysis.mjs` | Saved-trace pipeline, task classification, and large style recalc parser. |
| `toggle-analysis.mjs` | `profile:toggle` frame pacing, window trace/render parsing, and toggle stats. |
| `source-map.mjs` | Dependency-free source-map resolver (`createSourceMapper`). |
| `soak-system.mjs`, `soak-cdp.mjs`, `soak-capture.sh`, `soak-analyze.mjs` | `profile:soak` OS samplers, CDP recorder, sudo packet/exec capture, and incremental JSONL/text analysis. |
| `ablations/`, `controls/` | Injected ablation snippets and positive-control detectors. |
