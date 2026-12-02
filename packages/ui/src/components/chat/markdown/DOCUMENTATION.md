# Shared Markdown rendering

## Ownership

Owns shared Markdown parsing, sanitization, presentation, code highlighting, media lifetimes, selection copy, and document windowing. Runtime adapters own filesystem access and authorization.

## Invariants

### Links, policy, and structure

- Scheme parsing skips URL construction for ordinary identifiers and paths; malformed `href` escapes keep their literal spelling; unsafe or unsupported links stay inert.
- App-owned tracker, repository, and commit routes outrank extension claims via click-time registry reads (no per-link registry subscription).
- Authored HTML cannot inject navigation metadata (`data-oc-guest-link` is stripped by `rehypeMarkdownPolicy`) or arbitrary utility classes; only approved language classes survive on code, and surviving inputs are disabled checkboxes. Validated generated links can restore their app URL after hardening alters custom schemes.
- Direction annotation runs after sanitization removes authored `dir`: prose blocks resolve independently (excluding code and nested containers, with adjacent raw HTML blocks acting as word boundaries); uniform lists inherit item direction for markers and gutters, while mixed lists keep surrounding direction.
- Math preserves CommonMark code and link destinations: bracket math takes its own container-relative line so escaped bracket prose stays prose; single-dollar candidates stop at link boundaries before parsing consumes link punctuation; interval brackets and comparisons remain valid math, and URL labels stay readable URLs.
- Disclosure scanning reparses summary and body with the same CommonMark parser (including nested disclosures and container-relative quote markers); heading tags in summaries become heading nodes without attributes.
- Static rendering drops only invisible top-level blocks, preserves inline joiners, shares the on-screen parser, policy, and components for offline export, and awaits diagram loading before synchronous rendering.

### Code highlighting and Mermaid

- Highlights import failure leaves code plain for that runtime (WASM requires SIMD). ANSI display strips escapes and plain-lexes because ANSI tokens merge text and break source offsets; copying retains the original fence source.
- Highlight colors use Markdown CSS variables so cached results stay valid across theme changes; syntax-variable resolution stays independent of highlighter registration.
- Highlight-cache keys include kind, language, length, and two 32-bit hashes (avoiding large keys and single-hash collisions). Byte estimates record once at insertion via UTF-16 lengths; reads/eviction never rescan, and one oversized entry stays cacheable after evicting others.
- Unchanged streaming code rows retain identity; edits or context changes start a new lineage that cannot reuse abandoned output even if text reverts, while plain hits still honor export and line-budget policy.
- Highlight style objects share identity by color and font style; merged leading whitespace inherits foreground color only. Superseded streaming results retain only a small recent set.
- Mermaid geometry survives row remounts and fullscreen previews in the shared 100-entry cache using CSS palette variables; unrelated toolbar or context changes keep the viewer-mutated SVG subtree intact.
- Mermaid exports resolve known palette references against the original uncropped geometry rather than serializing the panned DOM.
- Mermaid fitting reads all sizes before writing any `viewBox`, waits for a 2-frame settle, never reads bounds from the user `viewBox`, retries hidden or zero-size containers on resize before reveal, and falls back to native SVG on unrecognized bounds.
- Mermaid primary-pointer starts clear stale gesture state after a lost `pointerup`; a remaining finger after pinch cannot pan until a new gesture; hiding toolbar buttons keeps drag, pinch, and modified-wheel zoom enabled. Controls sit in their own row or the surrounding header so they never cover or shift the diagram.

### Media and galleries

- Media `src` stays HTTP(S) or relative; local files use validated source metadata, and only `projectUploads.ts` upload routes carry relay credentials.
- Proximity uses a vertically overflowing ancestor (ignoring horizontal-scroll tables whose computed `overflow-y` is `auto`); `<picture>` is observed for its box because `<source>` has none. Placeholders hold layout until an address arrives; source media queries gate reads, and data URLs skip viewer reads.
- Only assistant message parts join the message gallery and equal-height rows; tool output, reasoning, and user text keep plain media behavior, and bare clip URLs become players on document surfaces.
- Image grants issue and consume on the directory-owning server; runtime switches abort pending saves, and grant prep sends render call identity for the page weight budget. Opaque-origin pages receive validated bytes as data URLs so asset URLs do not leak tokens.
- Gallery entries stay shared only while mounted and loaded (without storing resolved URLs); dropped tunnel reads retry on next open, and remote images are not fetched for saves.
- Media ownership keys on runtime and settled assistant text (preserving loaded assets across theme, callback, and streaming updates); hidden providers reconcile missed endpoint events (including same-key renewal) before child passive effects resolve sources. Media nodes register in effects before viewport callbacks/microtasks batch requests so embedded images share one cap of 12 distinct sources per message (`Message media limit`); only assistant media uses message grants.

### Selection, windowing, tables, and diffs

- Selection serialization reads semantic metadata before stripping chrome: KaTeX emits TeX once, file references emit plain paths, images use authored sources (never loaded URLs), and layout-only word joiners are dropped.
- Plain copy emits visible labels and tab-separated table rows with TeX; code-row newline placeholders emit one empty line, and emphasis markers hug text. Rich clipboard HTML strips loaded media URLs/srcsets, action wrappers, and media controls.
- Cross-block selections restore ancestor shells omitted by `cloneContents`, while single-block selections omit list/table markers; code-only selections keep row/language shells up to the code card, check coverage on boundary ancestor chains only, and skip full-source copy on partial shells. Cross-row copy joins roots only within one answer in transcript order.
- Windowed placeholders keep measured height and collapsing edge margins; resize observation adjusts for surrounding layout shifts, and hidden scrollers keep their mounted set until geometry returns.
- Whole-document readers (find, heading nav) and cross-placeholder selections hold affected blocks mounted; detaching releases selection holds, and synchronous holds apply only from event handlers after attachment. User-toggled disclosures (tracked by summary clicks, not insertion `toggle` events) and playing media stay mounted.
- Tables measure only after streaming settles; capped-column flags/maps update only on content or cap changes; table copy keeps already-escaped links.
- Only settled, top-level assistant tables in the main transcript can expand: each tracks its own toggle, measures the nearest containing chat scroller, widens only its scroll area inside message gutters anchored to the chat panel regardless of direction, and records message-width column widths so live-DOM exports draw it collapsed without fades. Nested tables, prose, sibling tables, exports, and other surfaces keep message width; settled chat tables show inline-edge fades while columns are hidden.
- Header measurement preserves cell styles and longest unbroken word; short columns keep natural width while horizontal-scroll tables avoid squeezing long text to height-bloating minimum widths.
- Diff parsing loads only for settled, bounded patches (headerless snippets get parser-only coordinates; copy keeps original source). Suggestion fences use review context and excerpt (showing additions without an excerpt, staying code outside review comments, and naming the preceding line for empty hunk sides).

## Decisions

- **Fixed renderer identity per mount**: uses synchronously loaded implementations when present (avoiding Suspense flash) and stays fixed per mount so switching components never remounts content or reloads media.
- **Settled live block tree**: settlement keeps mounted blocks and media; completed history uses static rendering directly (skipping Streamdown's block splitter), and windowed docs split blocks unless footnotes or link definitions need the whole source.
- **Stable-ref block arrival**: capturing arrival metadata on block mount prevents stream updates from re-rendering existing blocks; initial blocks skip reveal, and later commits stagger across settlement.
- **Parser switches over escaping**: disabling HTML and character references preserves literal prose, code, and formulas without breaking them.
- **Lazy renderers (Mermaid, UI/command blocks, KaTeX)**: Mermaid (ELK + ~1.6 MB), UI blocks, and command blocks (session-sync dep) load on first use with code fallbacks and retry on later failures. KaTeX (~260 KB) typesets in the render layer via `katexRender.tsx` (`remark-math` emits `language-math` code elements; Vite drops it from `modulePreload.resolveDependencies`), showing raw TeX until ready.
- **Synchronous highlighting**: runs on the main thread (~1 ms per 100 KB, content-addressed cache) so synchronous consumers paint highlighted code on frame 1.
- **Heading-based table identity**: persisted widths key on headings because earlier table insertions shift ordinals.
- **Table expansion widens the scroller only**: preserves toolbar, prose, and sibling-table widths; RTL frames grow leftward from their start edge and remeasure on direction change.
- **Document windowing**: a 340 KB document costs 470 ms unwindowed, so windowing bounds layout/accessibility nodes while painting the first 24 blocks before viewport attachment.
- **Opt-in diagram viewer (`hostsDiagramPreview`)**: read-only previews without a message `ToolOutputDialog` opt into `SimpleMarkdownRenderer`'s viewer (`onShowPopup` always wins; form, reasoning, subagent, and standalone `.mmd` clicks stay inert). Loads via `useOnDemandComponent` so failed loads clear the preview and `isImagePreviewOpen` without tripping the error boundary; registers with `usePreviewDismissLayer` / `mobileBackLayers` and capture-phase Escape above sheets and dialogs; `useMarkdownRendererToolPopup` clears the flag on unmount.
- **Multiline bracket math (`mathBlocks.ts`)**: a micromark flow construct preserves blank lines and Markdown-like formulas until a standalone or trailing `\]` (interrupting paragraphs only across blank lines so inline code precedence holds), while `parseMarkdownBlocksWithMath` rejoins Streamdown chunks split across top-level equations (skipping fences, lists, blockquotes, and indented code).

# Markdown file references

## Ownership

Classifies and confirms local references before opening them in the active runtime's viewer or editor. Filesystem access and authorization stay with runtime adapters.

## Invariants

- Shared file-reference caches store lexical matches only; resolution, existence checks, and code-path annotations stay bound to the active runtime and directory. Plugin lookups are synchronous; pending confirmations coalesce, and negative results expire so newly created files can resolve.
- Probes exclude emails, handles, and digit-leading suffixes while permitting `@scope/pkg` paths; click classification stays broader so file-like links never fall through to `target="_blank"`.
- Extension identifiers (`remarkGuestLinks` setting `data-oc-guest-link` without `href`, stripped from authored HTML by `rehypeMarkdownPolicy`) draw before file, anchor, or browser branches, copy as plain text, revert to text if the extension disappears, and show an explanatory toast when a phone panel or project is unavailable while leaving ordinary URLs usable (installing a linked extension folder still requires capability approval; claimed HTTPS links check app link readers in `guestLinkClick.ts`; see `packages/sdk/DOCUMENTATION.md`, *Links in messages*). Reference parsing skips authored inline anchors and code to avoid nesting anchors.
- Explicit local hrefs bypass prose filters, reject external and protocol-relative schemes before decoding, parse reference suffixes (`#L12` vs `%23L12`) before single-pass percent-decoding, and preserve encoded edge spaces; inline code, fenced code, and path-like link labels stay literal paths (distinguishing literal `50%25off.md` from href `50%25off.md` -> `50%off.md`). Confirmation and click paths share the same input kind and retain file-URL, classification, and containment checks.
- Code file references (`activateMarkdownFile`, `releaseFileReferenceTabStop`) keep no chip padding, drop `tabindex` on pointer-down (restoring on the next task) so Chromium starts text selection instead of swallowing drags while link elements keep their native `href` drag behavior, ignore clicks ending a drag or pointer move without selection, keep `detail === 0` (`element.click()` / keyboard) activation, and focus before opening.
- Mobile file taps keep text selection and inline-code sizing (no `role="button"`), retain nested link/button/disclosure clicks, verify session and directory match before opening the Files drawer, skip the stat cache so failed lookups do not mask newly created files, and keep ambiguous matches distinct from missing files. System reveal follows Files tree runtime restrictions (unavailable in browsers).

# Commands run from a reply

A `bash`, `sh`, `shell`, or `zsh` fence in a finished assistant reply lazy-loads `ReplyCommand.tsx` from `MarkdownCode` and starts a command-mode Host terminal via `RuntimeAPIs.terminal` in the reply's directory without synthesizing transcript messages or continuing the agent. Web, Electron, hosted mobile, and Capacitor share this operation; Mini Chat and peek surfaces omit it. Shell-tagged fences select that shell and `shell` uses the configured shell; unsupported shells fail rather than falling back.

Commands normalize like project actions and skip empty inputs. The server creates the session before the client publishes its tab (using session ID as tab ID to dedupe listings), closes/removes non-command-mode returns, publishes nothing on failure, and drops stale publications or closes after a runtime switch (the previous Host retains accepted commands). Opens mobile workspace or desktop context panel only while the original conversation stays selected; tabs never auto-close or expose Restart.

# SVG fences in chat and document previews

## Ownership

A closed `svg` fence in an assistant reply or the Files Markdown preview renders as an image (`MarkdownSvg`) when the surface opts into `svgFences`; open fences, reasoning, tool output, and copies stay code.

## Invariants

- Loaded only as `<img src="data:image/svg+xml;…">` so scripts, event handlers, and external loads never run (`svg` stays in `streamdownPlugins.ts`'s strip list so inline `<svg>` is dropped), avoiding an inline SVG sanitizer allowlist at the cost of not inheriting page fonts or `currentColor`.
- Sources containing `<script` or inline `on…=` stay ordinary code blocks before `MarkdownSvg` mounts.
- The image renders on a white surface (`bg-white`) so dark-page black strokes remain visible (Safari ignores `prefers-color-scheme` inside `<img>`).
- Browser `error` events fall back to the code block via `MarkdownSvgFailureContext` (`MarkdownPresentationContext.tsx`), and `MarkdownCode` caches the failed source until it changes.
- `data-streamdown="svg-block"` carries `data-oc-svg-source` so `selectionMarkdown.ts` copies the `svg` fence instead of a data URL.
