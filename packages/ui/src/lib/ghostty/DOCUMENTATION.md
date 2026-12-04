# libghostty-vt Terminal Adapter

## Ownership

This directory is OhPiChamber's browser adapter for the official `libghostty-vt` C ABI, adapted from T3 Code (see `LICENSE-T3CODE`). Emulator, renderer, and input layer all live here.

- `runtime.ts`: single shared WebAssembly instance per page, C struct layouts from `ghostty_type_json`, allocation helpers, and the 121-byte PTY write trampoline (`../../../scripts/ghostty-write-pty.zig`).
- `core.ts`: per-terminal Ghostty handles (VT writes, resize, theme/256-color palette, selection, key/mouse/paste encoding, `GhosttySnapshot`).
- `renderer.ts`: Canvas 2D painter (background runs, text runs, decorations, cursor) measuring cells from rendered faces.
- `surface.ts`: DOM layer (canvas, hidden textarea for keyboard/IME/clipboard, composed-text overlay, scrollbar, pointer selection, link hover/activation, mouse reporting, wheel, cursor blink, DPR changes, fit/PTY resize).
- `boxDrawing.ts`: procedural cell-snapped drawing for Box Drawing (U+2500–U+257F), Block Elements (U+2580–U+259F), and Powerline arrows (U+E0B0–U+E0B3).
- `keyCodes.ts`: `GhosttyKey` enum mirror and `ghosttyConsumedMods`. `terminalLinks.ts`: URL matching across soft-wrapped rows. `fonts.ts`: canvas font-list normalization and monospace advance probing.
- `vendor/`: reproducible `ghostty-vt.wasm`, pinned commit (`VERSION`), Ghostty license. `fonts/`: symbols-only Nerd Font (MIT) for offline prompt glyphs.

`components/terminal/TerminalViewport.tsx` is the only React consumer; React stays outside the frame loop. It owns the desktop Copy/Paste context menu (triggered only by `surface.onContextMenu` so mouse-reporting TUIs keep right clicks unless Shift overrides), snapshots selection on menu open, routes Paste through `surface.pasteFromClipboard`, invalidates pending clipboard reads on session change/hide/unmount, and shows a translated keyboard-paste fallback on failure.

On Linux Electron only, selection changes publish to PRIMARY via the local `clipboard.selection` bridge (one in-flight write, replacing pending text during drags; clearing selection leaves PRIMARY unchanged). Plain middle clicks read PRIMARY when no TUI tracks the mouse (Shift bypasses tracking), and Chromium's follow-up paste is suppressed on bridge-owned paths (timestamped on pointerdown/pointerup and cleared by keyboard shortcuts or pointer cancel). Ctrl/Meta middle clicks and bridge-less hosts keep native browser paste.

Touch viewports (`handleTouchPointer: false`) own scroll/long-press gestures via `scrollLines`, `selectWordAt`, and `extendSelectionTo`, ignoring touch pointers and compatibility mouse events so taps do not open the soft keyboard. `TerminalView` puts Paste beside Copy in the toolbar (`TerminalController.pasteClipboard`, bracketed-paste encoded, no shortcut in error toast) and calls `readClipboardText` (`lib/clipboard.ts`) inside the click (iOS Paste bubble; Android `ClipboardText` plugin per `packages/mobile/README.md`).

## Invariants

- **Android soft-keyboard input:** On Android the hidden textarea rests at one space with the caret after it (empty elsewhere). Keydowns first return the caret past the space (Gboard space-bar swipe moves it silently). Every deletion fires `input` (`deleteContentBackward`), sending one Backspace (plus Kitty report-all release) and restoring the space; typed/composed text strips the space. Deletion is handled on `input`, never `beforeinput`, and empty keyCode 229 pairs are ignored (Gboard sends them before Enter).
- **IME composition:** `compositionupdate` text renders in a dedicated one-line underlined overlay at the cursor's cell (even when hidden; omitted when scrolled off-screen; shifted left at right edge; showing tail when wider; `pointer-events: none` and hidden from AT) in terminal colors. `compositionend` clears it and sends text once to the PTY. Safari IME-opening keydowns (`keyCode === 229`) return untouched.
- **Clipboard copy and paste:**
  - Every native paste event is prevented so HTML/unencoded text never bypasses bracketed-paste encoding. `TerminalPasteArbiter` allows one delivery per action: Chromium fires native paste first (cancelling the async read), WebKit resolves the read first (swallowing matching native paste within 1 s), empty native paste falls back to the read, and host reads (context menu/middle click) claim the token first so middle-click native paste is swallowed while shortcuts supersede them.
  - Explicit Copy parks Ghostty selection in the hidden textarea (never during composition, clearing only while unchanged), keeps the native copy event alive (Shift+Ctrl+C synthesizes `execCommand("copy")`), and defers `clipboard.writeText` fallback so native copy wins when it writes. Plain Ctrl+C on Linux/Windows clears selection after copy; Cmd+C and Shift variants keep it.
- **Keyboard shortcuts and encoding:**
  - Primary screen without Kitty keyboard flags or IME: on macOS, unshifted Option+Left/Right sends ESC+b/f, Option+Backspace sends Ctrl+W (`core.encodeMacWordShortcut`), Cmd+Backspace sends Ctrl+U, Cmd+Left/Right sends Ctrl+A/E (`encodeMacLineShortcut`), and Cmd+Home/End/PageUp/PageDown (Shift+Home/End/PageUp/PageDown elsewhere) scroll the viewport (`terminalViewportScrollShortcut`). Alternate-screen and Kitty programs keep normal encoding (application cursor mode alone does not disable shell bindings).
  - Option characters composing ASCII symbols not on the base key (e.g. `Option+4` -> `$` on Swedish/German/Ukrainian) mark Alt (`1 << 2`) consumed via `ghostty_key_event_set_consumed_mods` (`ghosttyConsumedMods` uses `navigator.keyboard.getLayoutMap()` with US fallback); Option letters/digits and non-ASCII (`€`, `ą`) keep Meta encoding.
  - macOS Cmd without Ctrl bypasses the encoder and isn't `preventDefault`ed (`isTerminalMacAppShortcut`); Cmd+K has no terminal action (absent from pinned ABI). Windows/Linux Ctrl+=/-/0 without Alt/Shift bypasses for zoom (`isTerminalZoomShortcut`).
  - `beforeKey` claims, app/zoom bypasses, and translated word shortcuts record `suppressedKeyCodes` (persisting across blur) so matching keyups never reach Kitty report-event-types programs; keyups emit data only under Kitty report-event-types. Web, Electron, and external-keyboard mobile share these bindings.
- **Fonts, canvas, and rendering:**
  - Grid metrics load after `document.fonts.load` (all weights + bundled symbols font); later loads trigger `loadingdone`. `ui-monospace` and `system-ui` are stripped and multi-word families quoted before setting `context.font` so invalid shorthands do not silently no-op.
  - Monospace probe rejects proportional faces (absent faces or unrunnable probes pass so fallback chains resolve); text faces precede symbols-only fallbacks; failed bundled font load keeps system fallbacks. Overlapping `setFont` calls guard with an epoch; `loadingdone` pauses during explicit loads; metrics changes clear IME coordinates and refit.
  - Canvas uses `willReadFrequently: true` (pinning Gecko on macOS to software rasterization so CoreText smoothing is preserved; cf. `gfx.canvas.accelerated=false`), paints theme background before font/WASM ready, sizes its backing store at DPR before first paint (even at 300×150 default, because ResizeObserver runs pre-paint), and re-arms its DPR media query after each change.
  - `boxDrawing.ts` snaps cell-filling glyphs to whole CSS pixels (eliminating 1.35 em row seams), aligns odd strokes to pixel centers, extends single-weight arms to the thickest crossing band's far edge, and terminates/crosses double arms cleanly. Text runs do not split at selection edges (selection tints background only).
- **Resize, replay, visibility, cursor, links, and mouse:**
  - `onResize` is the sole PTY resize channel, debounced 150 ms per fit (first fit always notifies; `dispose` flushes pending resize). Alternate screen maps wheel motion to arrow keys; primary scrolls viewport.
  - `resetAndWrite` detaches the PTY writer and replays at caller-supplied PTY dimensions for accurate wrapping; `RIS` resets cursor steady, so embedder blink default (option 23) reapplies before replay.
  - `setVisible(false)` keeps parsing/VT queries with no frames, cursor timer, or scrollbar work; reveal repaints full (`visible` option is read post-load via host getter). `refresh()` redraws to invalidate compositor caches after container transitions.
  - Cursor blinks (option 23 default; DECSCUSR `CSI 0 q` / DEC mode 12 override) only when focused, program-enabled, visible, and reduced motion off; unfocused draws hollow; write/replay/focus/reveal restarts visible phase; reduced-motion toggle wakes idle cursors.
  - Grid sits at top until scrollback exists, then anchors to bottom (changing origin only on full repaint so dirty-row draws stay aligned).
  - Link hit-testing inspects viewport snapshot rows via soft-wrap flags and rejects URLs cut off above or below the viewport.
  - Word/line selection tracks screen coordinates (unaffected by streaming output), edge-drag scrolls, and selection changes force full render.
  - Hover motion reports only in any-event tracking; tracking changes without pointer motion clear prior motion state; sent drags never trigger link activation. Hidden textarea tracks the cursor cell with preedit left edge floored to whole pixels.
- **WASM and ABI:**
  - `ghostty-vt.wasm` resolves via `new URL(..., import.meta.url)` (Vite asset in web/mobile/Electron, file URL in bun tests). Embedded 121-byte PTY trampoline grows the table then calls `table.set` (avoiding WebKit's `grow(1, fn)` `call_indirect` trap). Log imports read memory through a holder; opaque slots zero before `*_new` for safe partial cleanup. The trampoline bytes embed the host import name (`ohpichamber_write_pty`) verbatim, so renaming it in the Zig source or the JS import object requires regenerating and re-embedding the bytes from `build-libghostty-wasm.sh` output — a text rename alone leaves the stale import name in the bytes and instantiation fails with `LinkError`.
  - Grapheme codepoints decode in 4096-unit chunks via `DataView`; styles are read after allocations/ABI calls that may grow memory. Option 14 sets the 256-color table (`NULL` restores defaults, keeping OSC 4 overrides). Grid tags are 1 (viewport) and 2 (screen); `ghosttyKeyboardCodes` matches pinned `GhosttyKey`; missing layout data reports unshifted codepoint 0. `dispose()` frees per-terminal handles while keeping the shared WASM instance.

## Decisions

- **Separate composed-text overlay vs textarea/canvas:** keeps the parked-copy textarea invisible, avoids engine-colored underlines and Android's resting space, and avoids adding uncommitted text to snapshot-driven canvas rendering.
- **Android resting space and `input` vs `beforeinput`:** on Android 15 (Gboard 14.2, Chrome 124 / Chromium 158), empty fields emit unmapped Backspace keydowns or indistinguishable empty 229 pairs (also emitted before Enter), and Chromium 158 ignores `beforeinput.preventDefault`; keeping one space and reading finished `input` edits gives one authoritative Backspace per deletion.
- **Consumed modifiers vs `macos_option_as_alt`:** `wasm32-freestanding` ignores `GHOSTTY_KEY_ENCODER_OPT_MACOS_OPTION_AS_ALT` (option id 6), so `ghosttyConsumedMods` marks Alt consumed for layout-composed ASCII symbols while keeping Meta for other Option keys.
- **Native Linux PRIMARY bridge with single pending write:** canvas selections aren't DOM selections, so only local Electron bridges `clipboard.selection` (coalescing rapid drag updates into one in-flight write that middle-click reads await).

## Updating libghostty-vt

1. Put the new upstream commit hash in `vendor/VERSION`.
2. Run `bun run --cwd packages/ui build:ghostty-wasm` (downloads Zig 0.15.2 into `~/.cache/ohpichamber-ghostty`, builds `wasm32-freestanding`, updates `vendor/ghostty-vt.wasm`, prints trampoline bytes if Zig changed; on macOS 27 with Xcode 26+ SDKs, shims `xcrun`/patched SDK for `libSystem.tbd`).
3. Reconcile ABI offsets/ids in `core.ts` (`RENDER_DATA`, `ROW_DATA`, `CELL_DATA`, `SELECTION_FORMAT_OPTIONS_SIZE`, `setTheme`, `ghostty_terminal_get`) and `keyCodes.ts`.
4. `runtime.test.ts` fails if build metadata disagrees with `VERSION`.

## Verification

```sh
bun test packages/ui/src/lib/ghostty packages/ui/src/components/terminal
bun run --cwd packages/ui type-check
```
