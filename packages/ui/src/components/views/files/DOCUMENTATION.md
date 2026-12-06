# File tree loading and visibility

## Ownership

This module owns shared file-tree behavior, file-editor handoffs and artifact previews. See [`view/DOCUMENTATION.md`](view/DOCUMENTATION.md) for `FilesView` composition and hook order, [`lib/codemirror/DOCUMENTATION.md`](../../../lib/codemirror/DOCUMENTATION.md) for text-editor aids, and `packages/web/server/lib/fs/DOCUMENTATION.md` for server filesystem, search and preview routes.

`view/useFileClosing` registers the context panel's close and selection guards from `view/fileViewTypes`: a dirty selected file blocks a matching close or selection until saved or discarded, and failed saves keep the action pending. Both guard refs release on unmount.

## Invariants

- Folder disclosure releases pinned rows even when loading fails or yields no rows; closing ghosts keep their clipped end state until removed.
- Content-search callers debounce queries before calling the hook. Search-result paths keep left-to-right embedding marks inside folder labels so a leading dot stays next to its name.
- Git baseline resolution preserves trailing filename whitespace. Change batches preserve the caller's root spelling, including Windows drive-letter case.
- `fileViewPaths.normalizePath` is the single directory-key normalizer shared by the tree and `stores/ui/contextTabs.ts`. It preserves filesystem roots (`/` and `C:/`) so root-scoped stores key consistently.
- Folder badges count files by Git status letter rather than diff-style `+`/`-` labels.

## Directory snapshots

`FilesView` and `SidebarFilesTree` hold directory snapshots in component state. `DirectoryRequests` deduplicates in-flight reads per path, allows explicit mutation refreshes to supersede them, and clears on scope change or unmount; callers also verify runtime identity on completion.

Directory arrays keep reference identity when rendered fields and order match. `fileTreeStatus.ts` indexes paths and ancestors once per Git snapshot, while open-file membership uses its own set so tab switches do not rebuild Git indexes.

`SidebarFilesTree`, `FilesView` and `MobileFilesSurface` pass `respectGitignore` unless "Show gitignored files" is enabled, delegating filtering to server `git check-ignore` inside repositories and falling back to hiding `node_modules` outside repositories.

## Searching and open-file lifecycle

`MobileFilesSurface` keeps the name query on request failure for retry, reports empty results only after a successful search, and isolates folder-listing errors from name search.

Where the runtime exposes `files.searchContents` (web and desktop; mobile keeps name search), the sidebar search icon toggles to content search (`useFileContentSearch`) with a regex `.*` toggle. It sends debounced queries with hidden/gitignore settings, aborts superseded requests (cancelling server ripgrep) and discards stale responses. Single-click opens a preview tab (`openContextFileAtLine` with `preview`); double-click pins it; cards drag into chat. Truncation ("Showing the first N matches"), server deadlines, invalid regex reasons, missing ripgrep and request failures render explicitly rather than as empty results.

`FilesView` has no tab strip and skips loading a tree on desktop. Closing a file from the editor (`Cmd/Ctrl+W` via `ohpichamber:close-tab` in `lib/closeTabTarget.ts` or the unsaved prompt) routes through `onCloseFile` to `closeContextFile`. On mobile, opening a file replaces the tree in the same scroller (`memoryKey` per workspace root) and restores its scroll offset before repaint; loading, failed, stale or superseded lists do not overwrite the active list.

Context panels pass actual visibility (panel open, active tab, editor toggle) to each file surface:

- Hidden surfaces keep drafts, loaded content and scroll state, pause polling (expanded directories every 8s, visible open file every 2s; document-hidden pauses both), and re-check freshness once when shown. Autosave runs regardless of visibility.
- Background polling never supersedes an in-flight directory read; explicit post-mutation refreshes do. Directory failures stay local and keep prior snapshots.
- Outside-workspace files read directly through the active runtime without native file grants. Server-backed text reads and metadata stats enforce a 30s deadline, including body reads.
- Unreadable or missing files stay selected with their error so the editor never falls back to another tab; `openFilePollStep` keeps polling missing files (reloading on return) while preserving unsaved edits and never auto-reloading existing unreadable files.
- `fileStatSnapshotForRequestedPath` keys baselines by the requested path rather than `/api/fs/stat`'s symlink-resolved path so symlinked files reload normally after external writes. `removeUnselectedOpenPath` never prunes the active path.
- `pendingFileNavigationStep` drops if the user switches tabs mid-load or no editor mounts. Read-only text files still run line jumps in the code editor because selection reset precedes the read-only mode switch.

Sidebar root/runtime changes remount the tree with a bounded module cache; collapsing paths cancels queued batches while runtime switches and unmount invalidate active reads. The sidebar virtualizes flattened expanded rows via `@tanstack/react-virtual` (`fileTreeRows.ts`, load errors inline below their folder), keeping dragged and focused rows mounted and sizing rows explicitly so font changes re-measure.

## Row look

`SidebarFilesTree`, `FilesView` and `DiffView` share `FileTreeRowParts.tsx` (12px indent/level, ancestor guides, folder chevrons, colored Git letters, blue open-tab dot). `components/ui/JsonTreeViewer.tsx` mirrors the indent, guides and chevron and must stay visually aligned.

Rows never truncate: trees scroll horizontally to their widest row. `FileTreeRowEnd` (`oc-file-tree-row-end` in `index.css`) pins Git marks and hover menus at the pane end over a 1rem fade that collapses at the scroll end, using a single composed solid background under a mask so translucent hover/selection fills do not darken mid-fade. Error rows stay pinned at `100cqw`. Non-virtual trees use `w-max`; the virtualized sidebar tracks seen widths by path. `FilesView` shares one `DelegatedTooltip` (`ui/row-tooltip.tsx` via `data-row-tooltip`) across its mounted rows instead of one tooltip per row.

## Opening and closing a folder

`useFileTreeDisclosure` animates folder toggles via `lib/motion/rowDisclosure.ts` (200ms ease-out) using `data-tree-disclosure-path` (error rows carry `folder/`), including delayed async loads. Reduced motion, Collapse all, search and auto-expand skip animation. Closing updates tree state immediately and animates inert row clones while preserving list height so the virtualizer can mount newly revealed rows below; opening pins `slidingRowPaths` in the virtual tree so rows sliding out of the virtual range stay visible until settled.

## Refreshing after file changes

`lib/fileTreeChanges.ts` drives re-lists without watchers or idle timers from `sync-context` transitions: finished `isWriteTool` calls invalidate the parent folder (`fileTreeChanges.toolTransition`), other mutating tools invalidate at `fileTreeChanges.runCompleted`, and sequence gaps, user shell commands or reverts call `unknownChange`.

`useFileTreeChanges` batches changes for 2s after the first event and pauses while hidden. Folders exceeding `AUTO_RELIST_MAX_ENTRIES` (1000) never auto-relist. The sidebar drops updates while its tab is hidden (reopening refreshes), whereas `MobileFilesSurface` holds them until the drawer re-shows the folder (keeping old rows if reload fails). On screen, matching folders force-refresh, off-screen cached folders invalidate, new folders refresh their nearest loaded ancestor, and `unknownChange` refreshes the root and visible expanded folders. External edits require manual refresh or reopening; desktop `FilesView` keeps an 8s expanded-directory poll.

## Artifact previews

`view/useArtifactPreview` routes non-text files through `previews/`: `ImageArtifact`, `PdfArtifact`, `MediaArtifact`, `FontArtifact`, `TableArtifact`, `OfficeArtifact`, `ArchiveArtifact`, `DataFileArtifact`, `NotebookArtifact` and `BinaryArtifact`.

- `validateContextFileOpen` checks `MAX_OPEN_FILE_BYTES` and `MAX_OPEN_FILE_LINES` before opening; failures call `toastContextFileOpenFailure` with the limit/size or server reason.
- Unrenderable/failed files show `ContentState` (`components/ui/content-state.tsx`) with Retry (`reloadSelectedFile`); `ContentLoadingState` delays the spinner by 200ms.
- `ImageArtifact` supports fit (never upscaling) and 10%–1600% zoom (`imageZoom.ts`) via buttons, `Ctrl/Cmd`+wheel/pinch (flushing render before the next measurement, with capped wheel deltas), Safari gestures, two-finger touch pinch (suppressing simultaneous Safari gesture events) and drag panning. Viewers remount by source key (preventing SVG data-URL dimension races), keep the decoding `<img>` mounted invisibly and the outer viewer measurable on error, and record `failedFilePath` without clearing the loaded path.
- SVG, Mermaid (`.mmd`) and delimited tables default to preview per path regardless of the text-first setting.

### Folder image navigation and fullscreen

`FilesView` lists the image's folder (respecting hidden/gitignore settings) and keeps prior arrows while refreshing; `imageNeighbors.ts` wraps across images (including SVG) and opens neighbors via `openContextFile` with `preview`. Document-level arrow keys work only when focus is inside the active panel (outside inputs/arrow controls) or on the page after a click in that panel, and ignore hidden viewers.

Non-phone layouts offer a fullscreen `Dialog` (`useFileImageFullscreen`, `renderFileImageFullscreen`, `renderImageArtifact`, `data-image-fullscreen`) sharing the docked `src` and `oc-dialog-open` (disabling titlebar drag and composer redirects without a global open flag). It closes on Escape, `Ctrl/Cmd+W` (desktop close-tab event), panel/drawer hide (`MobileFilesSurface` passes drawer visibility) or non-image selection, and ignores brief empty selections or SVG source toggles. Header/cutout clearance uses `--oc-titlebar-start-inset`, `--oc-titlebar-end-inset`, `header-safe-area`, `oc-side-safe-area` and `DialogContent` `fullWindow`; closing returns focus to the docked toggle.

### Raw assets and PDFs

`useRawAssetUrl` loads PDF, audio, video and fonts via `getRuntimeUrlResolver().authenticatedAsset('/api/fs/raw', …)`:

- On Capacitor with active proxy headers or any runtime in relay mode, `useRawAssetUrl` buffers via `runtimeFetch` into an object URL (10 MiB limit, 30s deadline) so proxy credentials stay out of browser URLs and relay tunnels; failures never fall back to unauthenticated URLs.
- Elsewhere it holds one scoped-token URL per file/revision/runtime (supporting byte-range seeking) across token rotations so playback and page positions stay intact. When a late range request hits 401, `MediaArtifact` calls `renew` (at most once per 10s), resuming position/rate/play state or showing "cannot be played".
- `PdfArtifact` renders in a native frame except where `navigator.pdfViewerEnabled === false` (Android WebView/Chrome), where it lazily imports the bundled legacy `pdf.js` build (single GET, no CDN, no pinch zoom; PDFs requiring external CMap/standard font/wasm data may omit text/images).

### Office documents and exports

`OfficeArtifact` reads via `runtimeFetch` and lazily loads `officeDocument.ts` (matching guest binary editors still win): `docx` uses `docx-preview`, `pptx` uses `@jvmr/pptx-to-html`, `xlsx`/`ods` use `readWorkbook` (`sync/document-attachments.ts`), `odt`/`odp` show extracted text/images, and legacy `doc`/`xls`/`ppt`, files over `MAX_OFFICE_PREVIEW_BYTES` or unparseable/encrypted files fall back to `BinaryArtifact`. (External viewers like Office Online are excluded to keep documents on-host; bundled open-source renderers trade some layout fidelity for self-contained execution.)

`officeFrameDocument` renders HTML previews inside the app rather than shipping parsers over `postMessage`: frames run with `sandbox` (no `allow-same-origin`) and `color-scheme: normal`, a nonce CSP blocking network access (`data:` images/fonts only), escaped closing `</style>` tags on untrusted embedded styles, and `cleanDocumentHtml` stripping scripts, handlers, active elements and external links; macros never run. The host opens only allowed document links after verifying the message source frame, sending its parent origin to the opaque-origin frame (falling back to wildcard target only on originless hosts while keeping the sender check). `xl/styles.xml` formats dates, times, elapsed hours, percents and decimals without currency/grouping symbols; charts are not drawn.

### Tables, formulas and workers

`TableGrid` backs CSV, TSV, XLSX and ODS with per-profile widths in `lib/columnWidthMemory.ts` (an empty trailing column absorbs extra width so browser stretching does not skew drag resize). All-text first rows stay pinned at the top of sorts; frozen columns and filters are view-only and unsaved. `resolveDelimiter` (`previews/tableDelimiter.ts`) sniffs comma/semicolon/tab once per loaded revision in `view/useTableDelimiter` (`.tsv` stays tab) using candidates present in the file, preferring RFC 4180-valid quoting, then steadiest column count, then widest table, then comma.

Selections display numeric summaries, open `QuoteCommentMenu` (`file-quote`), and clear external-change marks (`cellTraces.ts`) on selection. Search and value-hide filters exclude pinned `thead` rows (`viewRows` vs `bodyRows`). `TableEditing.structure` shifts CSV bytes (`shiftDelimitedRow`, `shiftDelimitedColumn`) or rewrites/restores workbook bytes (`WorkbookSession.restructure`, `shiftSheetReferences`), subject to `canRestructure` refusals (tables, conditional formats, validations, drawings, `extLst`, protection, array/matrix formulas, ODS named/db ranges).

Workbook writes go through `WorkbookSession` under these rules: a write changes only the cells it names (the archive keeps every other entry; `xlsxDocument`/`odsDocument` patch XML rather than rebuilding parts), and `prove` reopens the written bytes and compares every changed cell, returning the session to the last good bytes on a mismatch. The file is re-read before each write; when it differs from what the view loaded, the edit is dropped with a changed-on-disk toast and the view reloads. Merged-area parts, array formulas, table headings and locked cells of protected sheets stay read-only. XLSX writes drop `calcChain.xml` and set `fullCalcOnLoad` so Excel recalculates instead of offering a repair. Undo restores the earlier bytes rather than an inverse change. External-change marks (`cellTraces.ts`) live at module level so they survive preview remounts, and the user's own edits move the baseline without marking.

`documentExport.ts` exports Markdown to docx or a printable page and tables to xlsx. The file lands beside its source under the next free name (`stem 2`, `stem 3`, …) with `overwrite: false`; a runtime without `uploadFile` downloads instead. PDF export is the system print dialog on a hidden frame and is off on phones.

`documentHost.ts` (`documentProtocol.ts`) runs in `document.worker.ts` (falling back to the main thread when `Worker` is absent or in Bun tests, using synchronous `fflate` in Bun where Blob workers fail). It streams `CHUNK_ROWS`, returns targeted `CellPatch` updates, caps traces at `MAX_TRACED_CELLS`, windows columns from `COLUMN_WINDOW_MIN` (splitting `colspan` at <= 1,000), reads column filter values on submenu mount, and caps grids at `DEFAULT_TABLE_ROW_CAP` rows (reading oversized text tables read-only above `MAX_OPEN_FILE_BYTES`).

Additional preview invariants: SQLite reads preserve integers above `2^53` via `BigInt`; PDF parse/password failures do not trigger Retry while transport/token errors do; `FontArtifact` registers a throwaway `FontFace` family removed on tab close.

### HTML and Markdown previews

`useHtmlPreviewUrl` requests a server grant (`POST /api/fs/preview`, with `allowOutsideWorkspace` when needed) and loads `/api/fs/preview/<grant>/<path>` in a `sandbox` iframe without `allow-same-origin`; `applyLoadedTextContent` bumps the revision for a fresh grant. The server injects an in-memory `localStorage`/`sessionStorage`/`cookie` shim (except on UTF-16 pages) so scripts run without origin access. Relay connections disable HTML preview and annotation because browser iframe fetches bypass the tunnel and `srcDoc` breaks relative URLs.

On web and desktop, "Annotate page" (`useHtmlPreviewAnnotation`, `components/browser/useFrameAnnotation.ts`, `lib/browser/previewFrameHost.ts`) probes the server-injected bridge (`AnnotationHost`) so one engine serves both runtimes without `<webview>`. `runAnnotationSession` attaches via `useAnnotationAttach` with the file path (never the grant URL); desktop adds a screenshot (`visibleFrameArea`, `desktop_capture_page_rect`). Navigation, reload or CSP script blocking aborts/toasts.

Markdown previews use `SimpleMarkdownRenderer allowRawHtml` (`chat/markdown/streamdownPlugins.ts`, `frontmatter="properties"` vs `"hide"` in skills). `useMarkdownLocalAssets` and `MarkdownMediaContext` resolve relative assets/links from the file's directory (`useUIStore.openContextFile` and `prefers-color-scheme` sources), loading images (and all `srcset` candidates, watching `<picture>` as a whole and deferring inactive `media` sources) within one scroller height (`useNearMedia`) and retaining/revoking object URLs until change or unmount. `windowed` (`chat/markdown/markdownWindow.ts`) mounts blocks near the viewport (whole-document rendering stays active for footnotes, find, wide selections, open disclosures/video, scroll restoration via `useFilePreviewScrollPosition`, and `MarkdownPreviewOutline` via `readPreviewHeadings` on `[data-markdown-content]`; the Outline button stays present in source mode, where it opens Editor Symbols).

`file.open` broadcasts `ohpichamber:file-open-request`, handled by `ContextPanel` (`openContextFile`) and `MobileApp`. Phones auto-open the files drawer only for the active session, its subagents/`/btw` chats, or no session; other sessions show an "Open session" toast instead of overwriting `pendingFileFocusPath`.

## Editor aids

`FilesView` assembles the CodeMirror aids owned by [`lib/codemirror/DOCUMENTATION.md`](../../../lib/codemirror/DOCUMENTATION.md) without a language server. For files inside a repository selected in Changes, Git gutter baselines come from that repository even when the project root is not a repo, while the file tab stays keyed to the project.

## Canvas editors

An extension's `contributes.fileEditors` (`packages/sdk/DOCUMENTATION.md`) claims matching files (`useGuestFileEditor`, `lib/guests/file-editors.ts`) ahead of built-in previews. Extension editors run only where the guest catalog is supported (`loadGuestCatalog` in `lib/guests/load-catalog.ts` marks the catalog `unsupported` when `isMobileSurfaceRuntime()` is true, so hosted mobile web and Capacitor do not load extensions).

- `GuestFileEditor.tsx` mounts one `PluginPane surface="file"` (`lib/guests/file-editor-channel.ts`), handing over the draft/bytes (`loadCanvasBytes` via `/api/fs/raw`) at mount, enforcing `GUEST_REQUEST_TIMEOUT_MS` and `GUEST_FILE_EDITOR_CONTENT_MAX`, and falling back to source view on `file-unsupported`.
- `FileCanvasHandle` (`fileCanvas.ts`) exposes `getContent(purpose)` returning `FileCanvasRead` (`null` or failure never falls back to stale text drafts). External writes, loads, discard and source-to-preview toggles bump `canvasRemountNonce` to remount; canvas saves adopt content without remounting.
- Text edits require CodeMirror `isUserEvent` transactions and `shouldScheduleFileAutosave` (`!fileLoading && loadedFilePath === selectedFilePath`). Canvas edits track `canvasDirty`, route `file-save` to `saveNow`, clear dirty only on `file-saved` acknowledgement (or extension removal), and debounce autosave on `edited`.
- Binary editors (`content: "binary"`, `binaryCanvasRef`) bypass text-binary guards, write via `files.uploadFile(..., { overwrite: true })`, clear the stat baseline, and omit source toggles.
- Draw.io edits sync to the text draft while keeping the iframe XML stable mid-edit. Tab-close confirmation pauses autosave, waits for in-flight saves, and keeps failed autosaves open for manual retry.

## Excalidraw drawings

`.excalidraw` and `.excalidraw.md` files (`isExcalidrawFile`, excluded from `isMarkdownFile`) open in `github.com/openchamber/openchamber-excalidraw` (`components/sections/integrations/CatalogExtensionsSection.tsx`). Where the guest catalog is supported and the extension is not installed, `FilesView` shows text under an Install notice linking to that card.

## Moving, renaming and uploads

Desktop tree drag-and-drop (`SidebarFilesTree`, `components/layout/fileTreeMoveDrag.ts`) shares chat attachment drags, ignoring touch-only devices, self/descendant/same-parent targets and click-slop drops, and confirming unless `confirmFileTreeMove` is off. `moveWorkspacePath` updates `useFilesViewTabsStore` via `moveContextFilePaths` (preserving tab IDs and draft-space folder scoping) while `lib/filePathMoves.ts` blocks saves under the source path during flight and adopts the new path without remounting or triggering missing-file errors. Only an `already-exists` refusal reduces to the `'conflict'` result; any other rename failure rethrows so the dialog or drop handler toasts the Host problem detail instead of a status-only "Operation failed". Create, rename and delete dialog submissions show the failure's own sentence through `lib/problemMessage.ts`, falling back to the translated generic toast only when the failure carries no cause.

`useFileTreeUpload` handles drag-and-drop and picker uploads across `FilesView`, `SidebarFilesTree` and `MobileFilesSurface` (uploading into the visible mobile folder) when `files.uploadFile` exists, running serially in batches of 3 and queuing collisions in a replace dialog cleared on workspace/runtime switches. `uploadFailureOf` maps `FilesystemError` `reason` and `maxBytes` per file (reporting up to 3 rows plus a remainder count) and never infers cause from HTTP status alone.
