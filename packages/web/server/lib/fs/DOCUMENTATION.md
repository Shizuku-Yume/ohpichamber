# FS module documentation

## Purpose

Owns filesystem API behavior for the web server runtime, including
workspace-bound file operations, directory listing, reveal, HTML preview grants,
and command execution.

## Mutation containment

`workspace-target.ts` canonicalizes existing ancestors before write, delete, or
rename so a directory symlink cannot redirect a mutation outside its authorized
root. Deleting or renaming a final symlink operates on the link rather than its
target; writes follow and authorize the target. Missing write descendants
authorize their canonical parent. `POST /api/fs/mkdir` checks containment
against the resolved workspace and every configured managed root. Atomic
writes, outside-file grants, and `mustExist` conflict responses are Host-owned.

## Entrypoints and structure

- `routes.ts`: route registration and runtime-owned state for `/api/fs/*`.
- `search.ts`: fuzzy filesystem search for workspace supplements and project
  icon discovery.
- `canonical-path.ts`: resolves existing path aliases and missing descendants
  without creating folders, shared by filesystem authorization and
  chat-directory cleanup. Permission, symlink-loop, and non-directory failures
  propagate.
- `content-search.ts`: ripgrep-backed text/regex search (`GET /api/fs/find-in-files`).
- `ripgrep.ts`: resolves the `rg` binary.
- `folder-change-watch.ts`: signal-driven fingerprint/settle scheduling for
  extension packages and custom themes. Each root has one watcher, one 30-second
  safety interval, and at most one pending fast check. The initial fingerprint
  runs at creation; `stop` closes the watcher, cancels timers, and suppresses
  in-flight results.
- `exec-command.ts`: runs one command in a workspace directory for
  `POST /api/fs/exec`. Timeout always answers and closes both output pipes,
  signaling the POSIX process group or attempting a Windows tree kill with
  shell-only fallback.

### Why a timed-out command answers from the timer

A child started by the shell inherits stdout and can outlive the shell, so
`close` may never arrive. Answering from the timeout timer prevents the request
from hanging.

A timed-out result carries `success: false`, the timeout error, and output
captured up to the job limit, with no exit code or signal name.

### How the timeout stops the command's processes

On POSIX, the shell spawns `detached` as its own process-group leader so a
group kill reaches descendants (excluding processes that detach via `setsid`).
A missing, non-integer, `0`, or `1` PID signals only the shell so `kill(-0)` or
`kill(-1)` never hits the server or unrelated processes.

On Windows, cleanup runs `%SystemRoot%\System32\taskkill.exe /T /F` best-effort
and falls back to killing the shell if `taskkill.exe` fails to start or exits
nonzero; the HTTP response does not wait for cleanup.

Because `detached` isolates commands from signals to the server's process group,
`exec-command.ts` tracks active commands. Graceful shutdown
(`../server-frame/shutdown-runtime.ts`) closes command admission (answering
`Server is shutting down`), kills active commands, and waits up to 5 seconds for
Windows tree-kill completion. Hard kills bypass this cleanup.

### Why folder change checks retain a safety interval

The 30-second safety tick reopens the watcher before checking so deleted and
recreated folders recover on Linux and Windows even when the old watcher emits
no event. A failed or closed watcher uses the caller's fast cadence until a
safety tick restores it; healthy roots read files only on signals, settling
checks, and safety ticks.

## Public exports

- `runCommandInDirectory({ shell, shellFlag, command, resolvedCwd, maxOutputBytes, spawn, execEnv, commandTimeoutMs })`
  from `exec-command.ts`: runs one command and always settles, capturing at most
  `maxOutputBytes`.
- `stopActiveCommands()` from `exec-command.ts`: closes command admission, kills
  active commands, and resolves once kills finish (called during graceful
  shutdown).
- `killCommandTree(child, spawn, options)` from `exec-command.ts`: signals the
  POSIX process group or runs Windows `taskkill /T /F` with shell fallback
  (`platform`, `kill`, and `systemRoot` are injectable for tests) by delegating
  to `killProcessTree` in `../shared/kill-process-tree.js`, which owns the
  mechanism for every server call site.
- `registerFsRoutes(app, dependencies)` from `routes.ts`:
  - `GET /api/fs/home`
  - `POST /api/fs/mkdir` — creates directories recursively. Authorizes targets
    within the active project or configured managed roots independently when no
    project is active (never falling back to the home directory). Canonicalizes
    once via `canonicalDirectoryPath`, verifies containment against
    `[resolved.base, ...managedRoots]`, and rejects symlink escapes or
    unmanaged targets with `400`.
  - `GET /api/fs/read`
  - `GET /api/fs/raw`
  - `GET /api/fs/stat`
  - `GET /api/fs/directory-stat`
  - `POST /api/fs/directory-stats` — batched `directory-stat` returning
    `{ results: [{ path, isDirectory, reason?, realPath? }] }`, isolating
    per-path failures and resolving `realPath` via `realpath` so symlinks to an
    added project match its stored path.
  - `GET /api/fs/find-by-name`
  - `GET /api/fs/search` — returns hits (`name`, `path`, `relativePath`,
    `extension`) in the requested directory's path space. Accepts `directory`,
    `query`, `limit` (default 60, clamped `1..500`), `type=directory`,
    `includeHidden=true`, and `respectGitignore=false`.
  - `GET /api/fs/find-in-files`
  - `POST /api/fs/preview`
  - `GET /api/fs/preview/:grant/*` (`/^\/api\/fs\/preview\/([^/]+)\/(.+)$/`)
  - `POST /api/fs/write` — accepts `{ path, content, mustExist? }`. Editor
    saves pass `mustExist: true` (returning `409` if missing); creation omits it.
    Conditional writes check existence at resolution and after writing the
    temporary file before atomic replacement (removing the temp file on
    refusal).
  - `POST /api/fs/upload`
  - `POST /api/fs/delete`
  - `POST /api/fs/rename` — renames/moves within one workspace root without
    replacing an existing destination (`409`, `reason: 'already-exists'`, except
    case-only renames where destination is source). Moving a folder into itself
    or a descendant returns `400`; missing source returns `404`
    (`reason: 'not-found'`).
  - `POST /api/fs/reveal`
  - `POST /api/fs/clone`
  - `POST /api/fs/exec`
  - `GET /api/fs/exec/:jobId`
  - `GET /api/fs/list`
  - `GET /api/fs/git-dirs` — breadth-first `readdir` walk capped at depth 3
    and 100 visited directories. `.git` directories, files, or symlinks mark
    repository boundaries (descending past the root's `.git` to report
    submodules and nested checkouts). Junk directories are skipped; symlinked
    directories are followed once per real directory and reported under the link
    path.
  - `POST /api/fs/exec` returns completed results synchronously and retains
    recent results for `GET /api/fs/exec/:jobId`; background execution is
    refused. Exec commands run with the terminal's `PATH` plus user and project
    environment variables (`environmentRuntime`, `../environment`).
  - Workspace boundary checks accept active project + worktree fallbacks.
  - Directory-scoped requests pass `directory` in the query string before any
    last-directory fallback; the `x-opencode-directory` header remains accepted
    for SDK and legacy clients.
  - When an active project root is a symlink, workspace resolution retries
    against `requestedDirectory` before worktree fallbacks, while write/exec
    routes still verify canonical containment against the resolved base.
- `createFsSearchRuntime({ fsPromises, path, spawn, resolveGitBinaryForSpawn })`
  from `search.ts`:
  - Returns `{ searchFilesystemFiles(rootPath, options) }` with fuzzy matching,
    hidden-file handling, and optional Git ignore filtering.
  - An empty query stops at `limit` candidates. A non-empty query walks until
    exhausted or 10,000 files are visited (`FILE_SEARCH_MAX_VISITED_FILES`).

### Why workspace search walks the whole tree

`GET /api/fs/search` walks the live filesystem without a stale index. Git
ignore reads use NUL-delimited output (`-z`) to preserve Unicode, whitespace,
and newlines.

`workspaceSearch: true` includes generated directories such as `build` and
`dist`, excludes only `.git` and `node_modules`, and lifts the 10,000-file
ceiling. A 30-second deadline fails the search instead of returning an unmarked
partial result. Default icon discovery keeps its bounds.

When the client closes the response, the walk stops at its next batch, starts no
new Git reads, kills any running Git child, and sends nothing.

### Why a stopped walk kills Git without `taskkill /T`

On Windows, killing `git.exe` (Git for Windows' launcher) lets the underlying
`git` finish its current read (~250 ms in a 20,000-file checkout) without
spawning an extra `taskkill` per aborted keystroke. The Git service's longer
untracked listing still uses `taskkill`.

### Why workspace search reads ignored paths per repository

Workspace search runs `git ls-files --others --ignored --exclude-standard --directory -z`
once per repository per query instead of per-directory `check-ignore` processes.
This preserves tracked files inside ignored directories, applies nested ignore
and negation rules, and prunes wholly ignored directories (with `./` excluding a
wholly ignored search root). Nested `.git` entries start a separate read in that
repository. Results live only for that query. Icon discovery keeps bounded
per-directory `check-ignore`.

### Find in files

`GET /api/fs/find-in-files?query=…&regex=true|false&limit=…&includeHidden=true&respectGitignore=false`
searches the active workspace via ripgrep (`content-search.ts`). `.gitignore`
rules apply unless `respectGitignore=false`, hidden entries are excluded unless
`includeHidden=true`, binary files are skipped, and `.git` and `node_modules`
are excluded. Lowercase queries match case-insensitively (`--smart-case`);
user ripgrep config is ignored (`--no-config`).

Response shape: `{ matches, stopped }`, sorted by path then line. Each match has
`{ path, relativePath, line, column, text, ranges, cutStart }` where `column` is
1-based on the original line, `text` strips leading indentation and caps at 200
characters (trimming with 24 leading characters and `cutStart: true` when a match
starts past column 48), and `ranges` are `[start, end)` UTF-16 offsets into
`text`. Paths use `requestedDirectory` so symlinked project trees match the
file tree.

`limit` defaults to 200 and caps at 500 (`stopped: 'limit'`); a 30-second
timeout returns matches collected so far with `stopped: 'deadline'`. Aborted
client responses kill the child and send nothing. Invalid regexes return `400`
(`reason: 'invalid-pattern'`), missing ripgrep returns `501`
(`reason: 'search-unavailable'`), and other failures return `500`
(`reason: 'search-failed'`). Ripgrep exit code `2` with matches counts as
success.

`ripgrep.ts` resolves the binary in order: `Resources/ripgrep` in packaged
desktop builds (`packages/electron/scripts/prepare-ripgrep.mjs`),
`@vscode/ripgrep`, then `rg` on user `PATH`. Found binaries are cached for the
process lifetime; misses retry on the next search.

Both search and directory listing discard Git ignore-read `stderr` at spawn so
diagnostics never fill an unread pipe and deadlock the child, and kill
`check-ignore` / `ls-files` children after
`OHPICHAMBER_GIT_CHECK_IGNORE_TIMEOUT_MS` (default `2500` ms, `0` disables),
continuing with no ignored names (`git-process.test.js`).

## Error contract

Every `/api/fs/*` error response is `application/problem+json` in the shared
Host problem shape (`../shared/http-problem.ts`, built on the agent-contract
`HostProblemDetails`): `{ type, title, status, detail, code, retryable,
details? }`. Route bodies and queries are validated with zod schemas through
`parseBody`/`parseQuery`; a validation failure answers `400 INVALID_REQUEST`
with the first zod issue message in `detail` and the dotted issue path in
`details.path`. Domain failures map to a small code set: `400 INVALID_REQUEST`,
`403 FORBIDDEN`, `404 NOT_FOUND`, `409 CONFLICT`, `413 PAYLOAD_TOO_LARGE`,
`415 UNSUPPORTED_MEDIA_TYPE`, `500 INTERNAL_ERROR` (unexpected filesystem
failures) or `500 OPERATION_FAILED` (an operation that ran and failed, such as
clone, exec, or content search), `501 NOT_IMPLEMENTED`.

Machine-readable markers the UI consumes travel in `details` rather than as
top-level fields: `details.reason` (`os-permission`, `not-found`,
`not-directory`, `already-exists`, `outside-workspace`, `too-large`,
`invalid-pattern`, `search-unavailable`, `search-failed`), `details.maxBytes`
for upload size limits, and `details.reason: 'GIT_NETWORK_OPERATION_REQUIRED'`
for the legacy-clone confirmation conflict.

500 responses carry a fixed category sentence in `detail` (for example
`Failed to write file.`); raw error text never enters the response. The server
log line for an unexpected failure passes the caught error through
`redactGitText`, which strips credentials embedded in URLs, bearer tokens, and
`token=`/`password=` patterns before writing.

## Composition contract with `feature-routes-runtime.ts`

- `../server-frame/feature-routes-runtime.ts` supplies composition-time
  dependencies (platform primitives, `resolveProjectDirectory`,
  `normalizeDirectoryPath`, `buildAugmentedPath`, and the Git service's
  `cloneRepository` adapter).
- The FS module does not construct or spawn Git for clone.

## Invariants

- Missing chat roots retain the existing ancestor's disk casing so directory
  creation and later chat sessions resolve the same root.
- Watch signals trigger fingerprint checks; a changed fingerprint is reported
  only after 2 consecutive equal checks.
- An aborted workspace search never publishes results; a killed Git ignore read
  never publishes an unfiltered walk.
- Repository discovery skips unreadable descendants while root failures surface
  through shared route error mapping.
- An exec job captures at most 1 MiB of raw output across stdout, stderr, and all
  commands, reporting `outputTruncated: true` in both `POST` and `GET` without
  altering exit status.
- Completed exec results expire after 30 idle minutes. The store keeps at most
  64 results and 16 MiB of encoded response bodies (counting wire JSON bytes
  once), evicting least-recently-completed or read entries first. A response
  exceeding the store cap returns from `POST` only.

## Decisions

### Why canonicalization stops at the parent

Write, delete, rename, and mkdir canonicalize the parent directory via
`canonicalDirectoryPath` before checking containment against the canonical
workspace base; write also canonicalizes an existing target. Running `realpath`
on a delete or rename leaf would target the symlink destination outside the
workspace instead of the link itself. `mkdir` of an aliased base follows the
base link so the base remains creatable. Concurrent link swaps between check and
operation remain possible without dirfd-relative syscalls.

### Why only a chat's session folder falls back to the chats root

A project such as the home directory can lexically contain a chats root whose
real folder lives behind a symlink. When a workspace containment check refuses a
delete under `<chats root>/<YYYY-MM-DD>/session-<id>`, `containedChatSessionFolder`
in `workspace-target.ts` repeats the canonical containment check against the
chats root. Checking the workspace first preserves project-internal symlinks,
and `mkdir` already authorizes `[resolved.base, ...managedRoots]`.

### Why download filenames retain an ASCII fallback

RFC 5987 clients receive the encoded name in `filename*`, while older clients
receive the name stripped of non-ASCII characters in `filename`.

### Why folder watchers share a timer contract with their test clock

`folder-change-watch.ts` keeps the timer handle type supplied by its injected
clock so production timers and deterministic test clocks share one cancellation
contract.

### Why bare Node imports constrain dependencies

`routes.ts` and the sibling modules it imports use Node built-ins,
`../shared/guards.ts`, and `../shared/http-problem.ts` so `routes.test.js` can
load copies in a bare Node process. `http-problem.ts` imports `zod` and
`@ohpichamber/agent-contract`, which the test stages into the copy's
`node_modules` exactly as the packaged install does. Any new sibling module
imported by `routes.ts` must be added to that test's copy list.

### Why project discovery uses JavaScript realpath and not native realpath

Project probes use JavaScript `fs.realpath` to match settings storage; native
`realpath` resolves Windows `subst` and mapped drives, breaking recognition of
already-added projects.

### Why `/api/fs/exec` never caches command results

`POST /api/fs/exec` runs user-typed shell commands and always executes them:
no result is ever served from a cache. A synchronous exec API that answers
from a cache returns stale output indistinguishable from a fresh run (a script
running `git commit … && git rev-parse HEAD` in one batch could read its own
pre-commit output). Internal Git operations use the Git service directly, so
the endpoint has no server-internal read consumer to optimize.

### Why exec keeps draining output after the capture limit

Leaving stdout/stderr unread blocks child processes on pipe writes. The runner
discards bytes past the 1 MiB cap while preserving each stream's valid UTF-8
prefix, and ends capture when the command settles.

### Why exec result reads also check wall time

Because host sleep can delay expiry timers past wall-clock deadlines, `GET`
checks wall-clock expiration before refreshing an entry.

### Why repeated Git reads reuse environment state and not refresh commands

Automatic Git path queries reuse the directory's cached environment without
rerunning environment refresh commands; explicit exec commands may refresh it
while retaining the terminal's augmented `PATH`.

### Why raw responses serve single ranges and not multipart bodies

Media viewers request single spans, so `GET /api/fs/raw` answers single
`Range: bytes=…` headers with `206`, `Content-Range`, and a disk stream
(`byte-range.ts`), and streams whole files for non-range or multi-range headers
without buffering large PDFs or recordings in memory. Empty files bypass range
streams, files open before span headers commit, and response closure destroys
the stream so paused sources never leak file handles. `FILE_MIME_MAP` is shared
with `/api/fs/preview`.

### Why file writes publish completed temporary files and not direct truncation

Text writes rename a completed temporary file so concurrent readers avoid empty
`O_TRUNC` windows (reads also retry an unexpected empty read after a non-empty
stat). Uploads publish a flushed same-directory temporary file via a no-replace
hard link.

### Why content search consumes chunks incrementally and not repeated growing buffers

Pending chunks join once per complete line, byte offsets advance across newly
decoded bytes only, and `stderr` drains past the retained diagnostic cap so
minified multi-megabyte lines cannot OOM or block ripgrep.

### Why search errors select a diagnostic line and not the whole stderr preamble

Ripgrep invalid-pattern errors emit the pattern and caret before the `error:`
line; search failures report the `error:` line when present or the first
diagnostic line.

### Why preview grants and bridge injection work this way

`POST /api/fs/preview` (normal API auth, body `{ path }`) mints
`{ grant, expiresAt }` for a page (with `allowOutsideWorkspace=true` for files
outside the workspace). Grants expire after 10 idle minutes, extend on each
served file, and are capped at `PREVIEW_GRANT_MAX_ENTRIES` (`256`), evicting
the oldest first. `GET /api/fs/preview/<grant>/<absolute path>` bypasses API auth in
`../server-frame/core-routes.ts` so relative page URLs resolve without exposing
session tokens, and validates the grant itself (`403` on unknown/expired).

Responses set `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and
`Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads`
(opaque origin `null`, no `allow-same-origin` in the Files view frame).
`Access-Control-Allow-Origin: null` is sent only inside `grant.readRoot` (the
page's project, or the page's own directory when inside a managed root), keeping
sibling files under `~/.config/ohpichamber` unreadable to scripts.

HTML responses inject `preview-bridge.js` after `<head>`, `<html>`, or the
doctype (never before the doctype, preserving standards mode; UTF-16 pages go
out unchanged). Before searching for the anchor, comments, scripts, and raw-text
elements (`style`, `textarea`, `title`, `template`, `noscript`) are blanked in a
latin1 view so byte offsets stay intact and literal `<head>` strings inside
them do not capture injection. The bridge evaluates parent-posted annotation
commands inside the page sandbox and installs in-memory `localStorage` /
`sessionStorage` and empty-cookie shims only where the opaque origin throws.

### Why desktop ripgrep uses a staged binary and not the build host's package

Cross-built desktop apps require the target architecture's staged binary under
`Resources/ripgrep` rather than the build host's optional npm package. Failed
lookups remain uncached so installing ripgrep works without restarting.

### Why bare-name lookups share a workspace listing and not one Git process per name

`GET /api/fs/find-by-name` shares a short-lived bounded workspace listing with a
deadline and output-size cap across concurrent requests instead of spawning one
Git process per name; Git failure or non-repository directories yield no match.

### Why Windows folder reveal uses the default handler and environment variables

`windows-shell-open.ts` opens folders via PowerShell `Start-Process` (respecting
replacement file managers) and passes file selection to Explorer. The path is
passed via `$env:` rather than command text because PowerShell terminates
single-quoted strings on `'` and typographic quotes `U+2018`–`U+201B`, which
would break or inject commands on paths containing those characters.

## Legacy clone route

`POST /api/fs/clone` remains for existing callers alongside the planned clone
intent. It requires `unverifiedConfirmed: true`, `remoteUrl`, `destinationPath`,
and optional `gitIdentityId` (returning `409 GIT_NETWORK_OPERATION_REQUIRED`
without confirmation). Existing directories or trailing-separator paths append
the repo name inferred from `remoteUrl`; exact targets reject existing
directories with `409`.

It delegates to the Git network service (`../git/DOCUMENTATION.md`) and returns
`{ success: true, path, output }` (`output` is redacted to `""`) or HTTP `200`
with `{ success: false, state: 'partial', setupRequired: true, path, operationId, error }`
if binding/cleanup fails. Raw Git output, credential URLs, and private paths are
redacted from errors.

## Notes for contributors

- Keep filesystem policy (workspace checks, error mapping, exec timeout) in this
  module, and Git transport/credential/clone-cleanup policy in the Git network
  service.
- Workspace checks admit the active workspace, its worktrees, and **managed
  roots**: the OhPiChamber config root and `managedChatsRoot`
  (`OHPICHAMBER_CHATS_DIR`, default `<config root>/chats`). When no project is
  resolved, only `managedChatsRoot` and `<config root>/chats` (and their
  canonical paths) are admitted, never falling back to the home directory.
- `GET /api/fs/home` returns `{ home, chatsRoot, canonicalChatsRoot, canonicalLegacyChatsRoot }`,
  resolving missing roots via their nearest existing ancestor without creating
  directories. Errors resolving the configured root fail the request; failed
  legacy lookup warns and omits only that field. Clients use `chatsRoot` as
  returned rather than joining `home`.
- Startup (`ensureChatsDir` in `lib/data-dir-migration.ts`) creates the managed
  chats root so fresh installs without a project can open a first chat
  immediately; creation failures log a warning.
- Canonical lookup runs only when lexical workspace/managed-root checks fail,
  and one failed managed-root lookup never rejects an independently authorized
  root or worktree. Path comparisons are case-sensitive on POSIX.
- Filesystem `EPERM`/`EACCES` failures carry `reason: "os-permission"`;
  workspace-boundary denials never use that marker.
- `GET /api/fs/directory-stat?path=...` runs one `stat` under the same directory
  policy as `/api/fs/list`, returning `{ isDirectory: true }`, `not-found`
  (`ENOENT`), or `not-directory` (`ENOTDIR`/file).
- File `read`, `raw`, and `stat` accept `allowOutsideWorkspace=true` under
  normal server auth and OS permissions without a separate file grant (legacy
  grant query params are ignored), and preserve whitespace in absolute file
  targets.
- `GET /api/fs/stat?optional=true` returns `{ path, exists: false }` without
  error logging for `ENOENT`, `ENOTDIR`, `EINVAL`, and `ENAMETOOLONG` (keeping
  `403` for OS permissions and `500` for unexpected errors like `EIO`/`EMFILE`).
- `GET /api/fs/list` may resolve symlinks to read contents, while response `path`
  and entry `path` values stay in the caller's requested path space
  (`path.join(requestedPath, name)`).
- `POST /api/fs/upload` accepts `application/octet-stream` with `path` and
  optional `overwrite=true`, streaming into a same-directory temp file capped at
  100 MiB (`OHPICHAMBER_FS_UPLOAD_MAX_BYTES`), cleaning up temp files on failure
  or overflow (`413`, `reason: 'too-large'`, `maxBytes`), resolving the parent
  before writing (`403`, `reason: 'outside-workspace'`), rejecting directories,
  and committing new files via a no-replace hard link (`409` if existing unless
  `overwrite=true`).
- Add new `/api/fs/*` endpoints in `routes.ts` and document them here.
