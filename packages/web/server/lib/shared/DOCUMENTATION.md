# Shared server helpers

## Purpose

`guards.ts` re-exports the small value predicates and coercions shared across
server modules from `object-guards.ts`, which has no feature dependencies so any
runtime can depend on it safely. Only the dominant, behavior-defining spelling of
each guard belongs here; variants with different acceptance rules stay with
their owners.
## Public exports

- `isString(value)`: `typeof value === 'string'`. Rejects boxed `String` objects
  and objects with `Symbol.toStringTag` set to `'String'`.
- `isStrictString(value)`: `String(value) === value`. Same acceptance as
  `isString` (boxed strings and forged `Symbol.toStringTag` objects fail the
  identity comparison), but it invokes user `toString`/`valueOf` coercion and
  throws a `TypeError` on uncoercible input such as null-prototype objects.
  Use it only where the surrounding code already coerces with `String(...)`.
- `isPlainObject(value)`: true only for a plain `{}`-shaped object (`Object.getPrototypeOf(value) === Object.prototype`).
  Rejects `null`, arrays, boxed primitives, `Date`, `Map`, class instances,
  functions, and null-prototype objects (`Object.create(null)`).
- `isPlainOrNullPrototypeObject(value)`: like `isPlainObject` but also accepts
  null-prototype objects. Exists for input layers that deliberately digest
  data objects regardless of prototype (canonical JSON in mutation-executor).
- `isRecord(value)`: true for any non-null, non-array object (plain objects,
  class instances, `Date`, `Map`, boxed primitives, null-prototype objects).
  Callers needing the `isObjectRecord` name alias `isRecord` at import.
- `isNonNullObject(value)`: true for any non-null object, arrays included
  (plain objects, arrays, class instances, `Date`, `Map`, boxed primitives,
  null-prototype objects). Matches the UI guard of the same name.
- `isBoolean(value)`: true only for primitive `true` or `false` (rejects `'true'`,
  numbers, and boxed `Boolean`).
- `asNonEmptyString(value)`: trims primitive strings and returns the trimmed
  string, or `null` for non-strings and empty/whitespace-only strings.
- `isPresent(value)` and `hasProperties(value)`: `Boolean(value)` and `value != null`.
- `isTagString(value)`: `Object.prototype.toString.call(value) === '[object String]'`.
  Accepts boxed `String` objects (and forged `Symbol.toStringTag` strings), which
  `isString` rejects. Input layers validating provider/persisted payloads as one
  strict layer use this spelling deliberately.
- `isSafeInteger(value)`: `Number.isSafeInteger(value)`; `isFiniteNumber(value)`:
  `Number.isFinite(value)`. Both reject non-numbers without coercion.
- `hasErrorCode(value)`, `hasErrorMessage(value)`, `hasErrorName(value)`,
  `hasStatusCode(value)`: true when the value is a non-null object or function
  carrying the named property (any type). `hasStringCode(value)` narrows further
  to a string `code`; `hasNumericCode(value)` to a string-or-number `code`;
  `hasErrorCodeIn(value, codes)` true when `code` strictly equals a listed code.
- `isJsonObject(value)`: any non-null non-array object, array-excluding;
  `isJsonContainer(value)` also accepts arrays. Neither checks the prototype,
  unlike `isPlainObject`.
- `errorFieldsOf(value)`: the value itself when not null/undefined, else
  `undefined`, typed for optional-chaining reads of `code` and
  `managedSshRecordCommitted` off unknown caught errors. Distinct from
  `error-fields.ts`'s zod-parsing `errorFieldsOf(cause)`, which extracts
  validated string fields.
## Behavior matrix

| input | `isString` | `isStrictString` | `isPlainObject` | `isPlainOrNullPrototypeObject` | `isRecord` / `isObjectRecord` | `isNonNullObject` | `isBoolean` | `asNonEmptyString` |
|---|---|---|---|---|---|---|---|---|
| `'s'` | true | true | false | false | false | false | false | `'s'` |
| `''` | true | true | false | false | false | false | false | `null` |
| `'  s  '` | true | true | false | false | false | false | false | `'s'` |
| `'   '` | true | true | false | false | false | false | false | `null` |
| `true` / `false` | false | false | false | false | false | false | true | `null` |
| `new Boolean(true)` | false | false | false | false | true | true | false | `null` |
| `new String('s')` | false | false | false | false | true | true | false | `null` (not a primitive) |
| `42` / `NaN` | false | false | false | false | false | false | false | `null` |
| `null` / `undefined` | false | false | false | false | false | false | false | `null` |
| `{}` | false | false | true | true | true | true | false | `null` |
| `[]` | false | false | false | false | false | true | false | `null` |
| `new Foo()` (class) | false | false | false | false | true | true | false | `null` |
| `new Date()` | false | false | false | false | true | true | false | `null` |
| `new Map()` | false | false | false | false | true | true | false | `null` |
| `Object.create(null)` | false | throws | false | true | true | true | false | `null` |

## What stays out

Adjacent predicates with different semantics stay local to their owners:

- The `[object String]` tag checks in `github/mappers.ts`, `github/repo/fork-detection.ts`, `tracked-items/items.ts` and `source-control/binding-contract.ts`: the tag check accepts boxed `String` objects, which `isString` rejects. Where a module needs the same acceptance as a shared export it uses `isTagString`; these modules validate provider/persisted payloads as one strict layer and keep the inline spelling deliberately.
- `guests/oauth.ts` aliases the shared `isJsonObject` as `isPlainObject` at import: the narrow is array-excluding and prototype-agnostic, unlike the shared `isPlainObject`.
- `appearance/provider-logo-routes.ts`, `gitlab/resources.ts`, `git/storage-process.fixture.ts`: `value != null` gates that accept primitives; they guard property access, not object shape.
- `gerrit/client.ts` and `gerrit/verify.ts` (`errorRecord`): accept functions alongside objects for error-property reads.
- `trackers/registry.ts` (`isFreezable`): `Array.isArray(value) || isPlainObject(value)`; deep-freeze must skip class instances, dates and maps whose methods depend on mutable internal state.
- `projects/project-config.ts`: uses shared guards from `object-guards.ts` and keeps its config normalization pipeline local.

## Re-exported public APIs

The modules below re-export shared functions under their existing entrypoints:

- `gitlab/validation.ts`: `isString`, `isPlainObject`, `isPresent`
- `quota/utils/transformers.ts`: `asNonEmptyString`
## Notes for contributors

- Add a predicate here only when two or more feature modules need identical behavior; keep divergent variants local.
- Keep this module free of domain dependencies.
- Update `guards.test.js` whenever a guard's behavior changes; the behavior matrix test is the contract.

## Bounded mapping

`map-limited.ts` owns the identical worker loop used by Gitea and Gerrit resource
reads. `mapLimited(items, limit, task)` runs at most `limit` tasks at once and
returns results in input order. Callers supply a positive integer limit. A task
receives only its item. A rejection stops that worker and rejects the returned
promise; other workers continue taking items. It adds no retries or cancellation.

Provider-specific limits and error handling stay in the resource modules.
`map-limited.test.js` covers ordering, concurrency, empty inputs and failures.

### Why task inputs include undefined

The worker reads every index, including holes in sparse arrays, and passes that
value to the task. Its input type includes `undefined` to preserve this behavior
without skipping holes or asserting that an indexed item exists. The helper
imports nothing and reads only the supplied items, limit and task.

## Typed guards and parsers

`object-guards.ts` owns the implementations and `guards.ts` re-exports them,
preserving `.js` import paths and function identity. Unknown inputs narrow to
`Record<string, unknown>` or `boolean`. Already-typed object inputs use a
boolean overload so existing shapes and discriminated unions stay intact.

The dictionary lint rule permits unknown field values inside a type predicate
result because the predicate proves only the container. Ordinary dictionary
parameters, return values and storage contracts still require a value contract.

### Why parsers accept unknown input

`asNonEmptyString(value: unknown): string | null` parses arbitrary external
input. Its primitive-string check keeps non-string inputs away from `.trim()`.
The `allowInParsers` option in `anti-slop/no-unknown-parameters` and
`anti-slop/no-runtime-typeof` admits this boundary alongside type predicates.
The configured path pattern covers TypeScript files directly in this
shared folder plus `../source-control/problem-fields.ts`, the source-control
module's own boundary parser for thrown operation errors. A parser must be
directly exported, take exactly one plain
`unknown` parameter and declare a union return containing `null`. Unknown and
any return branches, internal helpers, extra parameters and nested callbacks
do not receive the exception.

## Lenient zod payload parsers

Five modules parse external payloads with zod under one leniency contract: a
wrong-typed field behaves as a missing field, and a wrong-typed container
behaves as an empty container. Each optional field uses
`z.union([T, z.undefined()]).catch(undefined)` and each array uses
`.catch([])`, so malformed entries never reject the surrounding payload.
Schemas are `.loose()`, keeping unrecognized fields out of the verdict.

- `error-fields.ts`: `errorFieldsOf(cause)` reads `code` and `message` off a
  thrown cause. Unparseable input yields a fresh empty object, so callers never
  share a mutable singleton. `errorTextOf(cause)` coerces any caught value to
  loggable text — an `Error` contributes its `stderr`/`stdout`/`message` parts,
  anything else goes through `String()` — where every property read and the
  coercion itself sit inside `try/catch`, because zod propagates throwing
  getters and null-prototype or hostile-`toString` values must never throw out
  of a route's error handler. `errorCodeOf(cause)` answers the parsed string
  `code` or `null` under the same never-throw contract.
- `session-linked-issues.ts`: `parseSessionLinkedIssueList(metadata)` reaches
  `metadata.ohpichamber.linked_issues` (wrong-typed or absent container →
  empty list, non-object metadata → `null`), and
  `parseSessionLinkedIssueEntry(value)` keeps entries whose `id`, `kind` and
  `url` are non-empty strings; `provider`, `identifier` and `number` are
  optional under the leniency contract.
- `omp-ask.ts`: `parseOmpAskSchema(schema)` accepts the `omp.ask` envelope
  with a `questions` array, and `parseOmpAskControl(value)` reads one control
  (`id` required; `question`, `header`, `context` and the boolean flags
  optional), dropping malformed options individually.
- `approval-details.ts`: `parseApprovalDetails(details)` reads optional
  `command`, `path` and `reason` strings plus an `options` array off an
  approval request, returning `null` for non-object input.
- `git-error-text.ts`: `parseGitErrorText(cause)` reads optional `stderr`,
  `stdout` and `message` strings off a thrown Git failure, joining the
  non-contained chunks into one error text and returning `null` when nothing
  textual is present.

These modules live in this folder because the anti-slop `allowInParsers` path
pattern (see `oxlint.anti-slop.config.ts`) covers only TypeScript files
directly in `shared/`, admitting the `unknown` parameters and narrowing a
parser boundary needs. Helpers not imported anywhere stay unexported.

### Why the entry has only re-exports

`guards.ts` re-exports the original functions, so callers keep their `.js`
import paths and function identity. The standalone Node fixture in
`fs/routes.test.js` compiles `object-guards.ts` and copies `guards.ts` as
`guards.js`. The entry has no type syntax, so the copy runs as JavaScript
without the source resolver.

## Host problem responses

`http-problem.ts` owns the single error-response shape for Host-owned routes.
`problem(res, status, code, detail, options?)` answers
`application/problem+json` with `Cache-Control: no-store`, validated against
`HostProblemDetailsSchema` from `@ohpichamber/agent-contract`. The body carries
`type` (`urn:ohpichamber:problem:<code>`), `title`, `status`, `detail`, `code`,
and `retryable` (`true` for 5xx). `title` is one of two fixed literals:
`Host request failed` (default) or `Host operation failed`; neither is
client-display copy. `detail` is a fixed category sentence written at the call
site — never raw error text, stderr, or exception messages, which belong in the
server log so paths and credentials cannot leak to clients. `options.details`
merges a JSON object of machine-readable context (for example the failing input
path). `code` is a `HostProblemCode`: the small generic Host-only set
(`FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `UNPROCESSABLE_CONTENT`,
`OPERATION_FAILED`) unioned with the canonical `ProblemCode` set, because
`/api/agent/v1` proxy routes legitimately emit canonical-coded problems. New
Host routes use the generic codes and the canonical generic codes
(`INVALID_REQUEST`, `UNAUTHORIZED`, `UNSUPPORTED_MEDIA_TYPE`,
`PAYLOAD_TOO_LARGE`, `SERVICE_UNAVAILABLE`, `INTERNAL_ERROR`).

`controlErrorProblem(res, cause, fallback, options?)` resolves a thrown control
cause to a problem response: `statusCode`/`status` clamped into 400–599 (or
`options.typeErrorStatus` for a `TypeError`), defaulting to 500. When the
resolved status is below 500 the control error's own non-empty message is the
`detail`, because control errors carry intentional user-facing text. When the
resolved status is 500 or above the `detail` is always the fixed `fallback`
sentence — never the caught message, which can embed upstream URLs,
credentials, or paths — and the raw cause is logged server-side through
`redactGitText` with the fallback as its label, so exactly one redacted log
line is written per answered failure. Because the helper owns that logging,
route callers must not log the same cause again.

`parseBody(schema, req, res)` and `parseQuery(schema, req, res)` validate
`req.body` / `req.query` with one zod schema. On success they return the parsed
data. On failure they answer a `400` `INVALID_REQUEST` problem whose
`details.path` is the dotted zod path of the first issue (`details` is omitted
when the failure is at the root) and whose `detail` is the first issue message,
then return `undefined`. Callers bail out in one line:
`const body = parseBody(schema, req, res); if (!body) return;`. The schema is
the single source of validation truth: routes do not hand-check types after
parsing.

## Bounded response reads

`bounded-response.ts` owns `readBoundedResponseText(response, maxBytes)`, the
shared cap enforcement for upstream HTTP answers. A declared `content-length`
over the cap cancels the body without reading it; otherwise the body streams in
chunks and cancels the moment the running size crosses the cap, answering
`{ tooLarge: true }` either way. A body with no reader (already consumed or
absent) reads as empty. The name stays guest-free because core callers — TTS
voice listing (`../tts/voices.ts`), source-control outbound reads
(`../source-control/outbound-handles.ts`) — depend on it alongside the guest
request paths (`../guests/request.ts`, `../guests/service.ts`) it was moved
out of.

## HTTP and WebSocket contracts

`json-values.ts` describes decoded JSON and in-memory JSON documents that may
omit a property with explicit undefined. Settings and activity declarations use
that syntax-level vocabulary without claiming any field has been validated.
Markdown frontmatter remains unknown because YAML can decode other values;
the markdown writer accepts an enumerable metadata object and delegates value
serialization to YAML.

`http-contracts.ts` owns the shared structural Express contracts. The installed
Express package has no bundled declarations and `@types/express` is absent.
`express.d.ts` types its existing default factory, JSON middleware and router
without replacing the runtime import. Folder workers import request, response,
handler and app types from `http-contracts.js`. Requests expose unchecked JSON
and parsed query values; these contracts perform no validation.

`websocket-contracts.ts` owns the installed `ws` constructors, upgrade callback,
raw frame union and socket/server events. `ws.d.ts` connects the bare import to
those type-only contracts. Runtime constructors still import from `ws`.
Protocol arrays retain unchecked elements because `ws` validates
them itself. These declarations do not alter authentication, origins or transport.

`contracts.test.ts` exercises Express over HTTP and a WebSocket upgrade and
frames. The compiler includes ES2023 array declarations while retaining the
existing ES2022 emit target and browser web API types. Native fetch's explicit
undefined body and the DOM/Node `Readable.fromWeb` type mismatch remain separate
platform declaration boundaries.

## Process-tree kill

`kill-process-tree.ts` owns the single process-tree kill implementation shared
by `run-command.ts`, `fs/exec-command.ts`, `git/status.ts`,
`git/worktree-start-command.ts`, and `git/network-operations.ts` (previously
four copies with subtly different guards).

### Why one module with per-call-site options

The mechanism — signal the POSIX process group (`kill(-pid)`) or run Windows
`taskkill` — is identical at every site; only the policy differs. The options
express each site's documented semantics instead of forking the mechanism:

- `killProcessTree(child, options)` kills one tree and resolves whether a
  signal was sent. Options:
  - `signal` (default `SIGKILL`) and `escalationMs`: when escalation is set and
    the signal is `SIGKILL`, the first pass is `SIGTERM` and `SIGKILL` follows
    after `escalationMs` (git network operations, 1 s by default).
  - `posixGroupKill` (default true): POSIX signals the negative pid process
    group, falling back to `child.kill` when the group signal fails. The fs
    exec route and worktree start commands spawn detached shells and need the
    group kill to reach descendants; the untracked-listing `git ls-files`
    launcher passes `posixGroupKill: false` because its child is not spawned
    detached, so it shares the server's own process group and a group kill
    would hit the server itself (on Windows killing `git.exe` likewise lets
    the underlying git finish, so no tree kill is wanted).
  - Windows: `forceTaskkill` picks `/T /F /PID` over `/t /pid`;
    `windowsBackground` fires the taskkill without awaiting it (worktree start
    commands, network operation escalation, untracked listing) instead of
    waiting up to `waitMs` (default 5 s) like the fs exec shutdown path;
    `bareTaskkill` resolves `taskkill` from `PATH` instead of
    `%SystemRoot%\System32\taskkill.exe` for sites that always did so;
    `fallbackOnTaskkillExit` kills the shell when taskkill exits non-zero
    (fs exec semantics; `run-command.ts` treats any taskkill completion as
    done, matching its previous copy).
  - `skipIfExited` skips signalling when the child already exited, and cancels
    a pending escalation on `close` (network operation cancellation).
  - `unref` unrefs escalation timers and background taskkill spawns so they
    never hold the server open.
  - `invalidPid`: `'fallback'` (default) kills only the child when the pid is
    unusable; `'ignore'` signals nothing.
- `killLiveTrees({ children, ... })` synchronously kills every valid tree —
  used for `process.on('exit')` cleanup where async work is impossible — and
  returns how many were signalled.
- `isValidPid(value)` is the shared guard: only a safe integer greater than 1
  and different from the server's own pid may be signalled. `0`, `1`,
  non-integers, `NaN` and negative pids are rejected so `kill(-0)` or
  `kill(-1)` can never hit the server's own process group or every process it
  may signal.

`kill-process-tree.test.js` covers the invalid-pid guard (no signal is ever
sent), POSIX group kill of a detached child with a grandchild, escalation,
Windows taskkill shapes and the live-tree sweep.
