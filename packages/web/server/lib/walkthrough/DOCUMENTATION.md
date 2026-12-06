# Walkthrough

Generates a guided, ordered reading path through a diff: the small model groups related hunks into stops and chapters and explains each group, and the UI interleaves those stops with the code. Generation is **always user-initiated** — nothing runs on timers, file changes, or panel opens.

## Route failures

`/api/walkthrough*` failures answer the Host problem shape (`application/problem+json`: `type`, `title`, `status`, `detail`, `code`, `retryable`). The error `code` the service raised rides in `details.reason` (`file-too-large`, `context-too-small`, `no-model`, `INVALID_SOURCE_CONTROL_READ_CONTEXT`, `UNSUPPORTED_SOURCE_CONTROL_REPOSITORY`, `UNSUPPORTED_WALKTHROUGH_PROVIDER`, ...), `detail` carries the message, and the model and character budgets keep their names inside `details` (`model`, `requiredChars`, `availableChars`).

## Files

- `hunks.ts` — unified diff parsing and stable hunk IDs.
- `generated.ts` — filename-based exclusion of tool-produced files from model input.
- `sources.ts` — turns a source descriptor into diff sections.
- `digest.ts` — builds the model-facing digest and alias-to-ID mapping.
- `prompt.ts` — system prompt, size guidance, and previous-walkthrough section.
- `schema.ts` — response schema, normalization, and tolerant JSON parsing.
- `store.ts` — content-addressed cache entries and mutable pointers.
- `pull-request.ts` — change-request diffs and per-file contents via injected `source-control` readers (`readChangeRequestPatch`/`File`) for providers with `capabilities.changeRequestPatch`.
- `languages.ts` — accepted output prose languages.
- `index.ts` — orchestration.
- `routes.ts` — `/api/walkthrough*`.

## What a walkthrough says

A walkthrough provides a reading order across files, per-stop explanations of what changed, and rare `observations`: `decision`, `cost`, `limitation`, `asymmetry`, or `unproven`. Observations state non-verdict facts rather than review checklists (bug-finding belongs to the Review action), so most stops keep `observations` empty; the normalizer drops unknown kinds and empty notes and caps them at 2 per stop and `MAX_OBSERVATIONS` total (legacy entries without the array read as none).

The focus line derives from code, strings, docs, and tests rather than PR descriptions (which can be stale or absent locally). `critical` marks the stop or two the change rests on; size guidance caps both critical stops and observations.

User preferences come from `walkthrough.instructions` via `readWalkthroughInstructions` (project override over global; no built-in default), injected inside `<preferences>` up to 4,000 characters to shape tone and emphasis without changing format, anchoring, or factual observations. Unreadable preferences fail generation with `instructions-unreadable` (readiness checks report unreadability without failing reads). Neither preferences nor thinking level enter the cache key.

The Host resolves the directory to an authorized workspace before reading or generating. For a validated PR repository nested under a registered project or worktree, the owning workspace supplies model discovery, selection, and completion while the validated repository directory supplies the patch and preferences; an unavailable owner is refused rather than falling back to another workspace's credentials.

## Hunk identity

`hunks.ts` is the sole hunk-ID owner (`<scope>:<path>:<sha1(header + body)[:8]>`, plus `-2`, `-3`, ... for duplicate hunks within one file); the client matches server-supplied IDs directly without recomputing hashes. The model receives request-local aliases (`h1`, `h2`, ...) so it cannot invent real IDs, and the normalizer maps aliases back. Content-hashed IDs isolate edits to the affected stops (providing exact staleness without heuristics) and keep `staged` and unstaged `scope`s distinct.

## Sources

| Kind | Sections | Notes |
|---|---|---|
| `working-tree` (`all` \| `staged` \| `working`) | `staged`, `working` | Untracked files are fetched individually because `git diff` omits them |
| `branch` | `branch` | `getRangeDiff` (`includeWorkingTree: true`) compares merge base with current files |
| `commit` | `commit` | `getCommitDiff` compares full commit hash with first parent (empty tree for roots) |
| `pr` | `pr:<number>` | Committed change-request diff from bound provider without local working-tree changes |

Changes, mobile Changes, and walkthrough resolve the branch base via `packages/ui/src/hooks/useBranchComparisonBase.ts` (`resolveBranchComparisonBase` in `packages/ui/src/components/views/git/baseBranch.ts`) in order: explicit choice -> open PR base from the status store (outranking reflog across rebases) -> reflog -> default branch. `qualifyBaseRef` resolves bare names to the bound remote (`origin/main`) and falls back to local only when missing; explicit `refs/heads/` stays local, and off-remote, unresolved, or self-referencing candidates advance to the next. `BranchComparisonSelector.tsx` Automatic clears the choice; walkthrough waits for a valid base before loading/generating and stays synced with Changes base/head selections.

Commit mode (`CommitComparisonSelector`) lists the latest 50 reachable commits (refreshed on picker open; selecting changes comparison, not checkout). The server accepts full commit hashes, keys cache/jobs as `commit:<hash>`, and skips working-tree freshness checks and auto-generation.

The Git module owns exact-ref and working-tree comparison semantics. Checking out another branch requires resolving the source for the new branch; successful status refreshes invalidate visible branch comparisons and update the hunk index while visible without auto-regenerating (the cache still reuses matching hunks).

PR mode loads its searchable, paginated selector only while visible (selection/handoff in `packages/ui/src/stores/DOCUMENTATION.md`). PR sources may pass `sourceRepo: { owner, repo }` (`owner` follows the provider's project-path shape: a single segment on `owner/name` hosts, nested segments where the descriptor allows them, or empty for top-level projects on `repositoryPath: 'path'` hosts), keying cache/jobs as `pr:<owner>/<repo>:<number>` vs `pr:<number>` for the bound primary remote. Named repositories must belong to the bound repository's fork network; outside names without `linked: true` fail with `409 PULL_REQUEST_REPOSITORY_MISMATCH` before any provider request. Owner segments permit repo-name characters with internal dots only (no `.` or `..`) and are never used as filesystem paths.

- `GET /api/walkthrough/pr-diff`: takes `directory`, PR `source`, and bound read-context fields; returns the published patch (unified diff format depends on the provider, current or named `revision` where `capabilities.revisions` allows) with no model readiness/generation. Empty patches return 200 (generation refuses empty diffs); auth and provider errors still fail.
- `GET /api/walkthrough/pr-file`: takes the same fields plus `path`, optional `previousPath`, `status`, and `binary`; returns `{ original, modified }` from the bound provider (merge base vs PR head) without local working-tree reads. Files over 5 MB return `413` (`code: 'file-too-large'`).

## No truncation and generated files

Digests are never clipped: oversized diffs fail with `409` (`code: 'context-too-small'`). Readiness and generation share the `small-model` budget/token cap; provider-side context refusals return the same `409` without triggering schema fallback or negative model memory.

`generated.ts` excludes lockfiles, minified bundles, codegen, and snapshots by conservative filename matching (never size, so `src/lock.ts` and `src/generator.ts` stay included). Excluded files still parse and appear in the uncovered tail without hunk aliases; generated-only diffs fail with `code: 'only-generated'`.

## Model selection and output language

Walkthrough resolves its model via `describeSmallModel(..., { role: 'slow' })` (Settings -> Sessions -> Changes walkthrough model), falling back to the default role so commit-message small-model choices stay independent. No Host-side copy exists; effort rides in `provider/model:effort`. Missing/unavailable configured models return `null` (readiness `no-model`; generation `404` `no-model`).

Per-review `model` (`overrideModel` on `GET`/`POST`) outranks settings without persisting (composer provider acts as a preference when no model is set); reopening resolves *explicit choice -> cached entry model -> settings*. Pickers only show authenticated providers with `structured_output !== false`. A configured model whose provider has no usable login resolves with `hasLogin: false`: readiness reports `no-provider-login` and omits the model so the panel cannot present it as selected, and generation fails the same way with HTTP 401.

Output prose `language` on `GET`/`POST` is also non-persisted request state; reopening resolves *explicit choice -> cached entry language -> interface locale*. Only prose is translated (`icon`, `importance`, and aliases stay English), language names go into the prompt in English (omitted for default English), and `languages.ts` normalizes case/separators, maps every Chinese regional tag to `zh-CN`, matches UI `Locale` (verified against `i18n/runtime.ts` by `languages.test.js`), and falls back to English for unknown values.

Language is part of the cache key: `GET` checks the exact diff + model + language entry first (updating the pointer if found) before falling back to the pointer and showing a settled mismatch banner. Attached jobs ignore a second request's language.

## Structured output and output budget

`structured_output: false` blocks generation upfront; missing capability does not block. Runtime schema refusals (`400`, `422`, `structured-output-invalid`, `unsupported-capability`) trigger one retry with the schema in the prompt and tolerant parsing; failing that returns `structured-output-unsupported`. Successful fallback caches `provider/model` for the process lifetime to skip the schema attempt on future runs; rate limits, auth failures, content filters, and `context-too-small` fail immediately without caching. The prompt explicitly states `"respond with a single JSON object"`.

Output budget (`describeSmallModel`) asks for `min(96k, max(24k, context / 4))` capped by `limit.output` and reserves that same amount from the input allowance so reasoning models neither starve nor exceed context. Exhaustion returns `code: 'output-exhausted'`.

## Caching, staleness, and hygiene

- **Entries** (`entries/<sha256>.json`): immutable, content-addressed by walkthrough version, prompt version, repo root, source, provider, model, output language, and every file's path, status, and hunk IDs. PR keys add validated provider, normalized instance, immutable account ID, repository ID, binding revision, directory, trusted primary remote, and PR number; `capabilities.revisions` providers also support full-SHA `revision` (`pr:<…>:<number>@<revision>`), while other providers reject `revision` with `400 INVALID_SOURCE_CONTROL_READ_CONTEXT`.
- **Pointers** (`pointers/<sha256(repoRoot + source)>.json`): fallback `{ cacheKey, generatedAt, repoRoot, sourceKey }` used when no exact entry exists; missing/evicted targets read as none.
- **Manual regeneration**: includes prior prose (anchors stripped) only for the same model and language so model or language switches start fresh.
- **Hygiene**: entries evict LRU above 200 entries or 50 MB using tmp+rename writes (write errors never fail a completed response) and size/version-checked reads. Pointers are never size-evicted and are pruned asynchronously off the request path (deferred from lazy module load so Electron main-process IPC never stalls) only on `ENOENT`, leaving unreachable shares intact.

## Coverage and read cost

`uncoveredHunkIds` renders as a collapsed tail; each hunk belongs to at most one stop (later duplicate anchors are dropped), and each left-out non-generated digest file receives one `routine` note. Opening the panel runs one `GET /api/walkthrough` using `listUntrackedPaths` (`ls-files`) and `getUntrackedDiffs` (single repo resolution, bounded concurrency) plus readiness on that parsed diff.

## Jobs, progress, and routes

Module-level jobs keyed by repository + source survive socket disconnects; duplicate `generate` calls attach to the running job, and only `POST /api/walkthrough/cancel` aborts. Timeout scales at `120s + 1s/hunk` capped at 15 minutes (up to 2x with schema retry).

Stages are `collecting`, `asking`, `retrying` (folded into `asking` on client), and `assembling`. The client paces step reveals above a brief floor and polls `GET /api/walkthrough/progress` once per second (memory-only, no git/network).

Routes (lazy-registered in `../server-frame/feature-routes-runtime.ts`; `/api/walkthrough` in JSON body-parser allowlist in `../server-frame/core-routes.ts`; no delete route):

- `GET /api/walkthrough?directory&source&model&language` — returns cached/pointer walkthrough, hunk index, staleness, `generating` (whether a job is running for this source, so a returning client can re-attach and show progress), and `readiness` (never generates). `language` matters here because readiness is measured against the prompt that would be sent, and the language instruction is part of it.
- `POST /api/walkthrough/generate` — `{ directory, source, force, model, language }`; survives disconnects and joins concurrent runs.
- `GET /api/walkthrough/progress?directory&source` — current stage or `null`.
- `POST /api/walkthrough/cancel` — `{ directory, source }`; aborts running generation.

Disconnect checks inspect the response socket (`writableEnded`/`destroyed`), never `req.destroyed` (always true after body parsing).

PR sources on all four routes require flat `provider`, `instance`, `accountId`, `repositoryId`, `bindingRevision`, and `primaryRemote` fields (no nested object), validated upfront by the source-control binding service. Only providers with `capabilities.changeRequestPatch` are accepted (`422 UNSUPPORTED_WALKTHROUGH_PROVIDER` otherwise); responses echo the trusted `readContext`. An exact-account `401` reconciles via the binding service before invalidating credentials; `403` and network errors keep account and binding intact.

## Older servers and runtime availability

Non-JSON 2xx or 404 responses map to `server-unsupported`; non-JSON 5xx keep their error. Web, desktop, and hosted mobile reach these routes. On desktop the rail surface hides below `WALKTHROUGH_MIN_WIDTH` (768 px); mobile uses its own full-screen walkthrough screen.
