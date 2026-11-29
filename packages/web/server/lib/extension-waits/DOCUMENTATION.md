# Extension waits

## Ownership

Owns agents waiting on what an extension's service follows
(`contributes.waits`, contract in `packages/sdk/src/waits.ts`). The agent calls
the `openchamber` tool's `wait.start` with a source (`<extension id>/<wait id>`)
and arguments, then ends its turn: the call only subscribes. This module keeps
the wait, asks the service at `/waits/check` on the type's interval whether it
fired, and wakes the session with one synthetic message when it did. One wake
ends the wait. `wait.stop` ends one or every wait of the calling session,
`wait.list` names the session's waits and every source it may start one on.

It also owns two built-in sources that are not extensions: the built-in `timer`
(`wait.start` with `source: "timer"`, `args: { minutes }`) and the built-in
`script` (`wait.start` with `source: "script"`, `args: { code, minutes, hours? }`).
The host keeps them and fires them without an extension, a service or an
approval behind them, and delivers their wake like any other. The timer fires
on the clock; the script runs every `minutes` in a sandboxed worker and fires
when the script returns a wake. The script source is off until the user turns
it on (see the security model below): `wait.start` refuses it with 403 while
the setting is off, `wait.list` does not offer it, and a script whose wait
outlives the setting never runs while the setting is off — it is looked at
again each minute and resumes when the user turns it back on.

Wiring: created in `server/index.js` after `../pr-watch`, handed to the
control service as `extensionWaits` (`../openchamber-control/service.js`,
actions `wait.list`, `wait.start`, `wait.stop`, always for the calling
session), reconciled on every extension activation and deactivation
(`onExtensionWaitsChanged` in `server-frame/feature-routes-runtime.js`), stopped
by `server-frame/shutdown-runtime.js` in the same tick as guest admission closes.

The extension's service is reached through `../guests/service.js`
(`proxyGuestServiceRequest`), with the guest proxy's own grant, pause and
idle-stop rules. The proxy stops a service after ten minutes without a
request, and each wait request carries that same idle stop.

## Invariants

- An extension's wait exists only after its service took it. `wait.start`
  checks the arguments against the declared params (`waitArgsSchema`), then
  posts `/waits/start`; a refusal, an unexpected answer or an unreachable
  service fails the agent's call with the reason, and nothing is stored. A
  timer is checked against its own params, then `minutes` must be a whole
  number from 1 to 1440; anything else is refused and nothing is stored.
  The bare source name `timer` cannot collide with an extension's, whose
  source always holds a slash.
- Starting a timer reads no catalog, and no catalog change or failed
  catalog read ends a timer or postpones its check: a due check marks every
  due timer fired before it reads the catalog, and `reconcile` leaves timers
  out. The wake is saved and handed to delivery when that check pass ends,
  after its catalog read and extension checks, and a timer that comes due
  while a pass runs waits for a later pass. So a slow catalog read or
  extension service makes a timer late by as long as the pass takes; it does
  not end it. `wait.list` still answers 503 when the catalog cannot be read,
  timer included, since an unreadable catalog is not an empty one.
- Only a catalog row that is enabled, fully approved, and holds both
  `service` and `wake` may start or keep a wait (`isWaitProvider`). `wake` is
  approved for the declared wait ids (`../guests/grant-scope.js`), so a
  version that adds one is unapproved until the dialog runs again.
- A wait never ends silently while the agent may still count on it, and never
  hangs forever. These end it with a wake whose `outcome` is `ended` and says
  why: a paused or removed extension, a withdrawn approval, a type the package
  no longer declares, a check entry for it that does not parse, and six hours
  in which every check of it failed. Six hours separates a service that is
  down for a while from one that is broken. `wait.stop`, `session.deleted` and an
  archived session end it without one. A full store refuses `wait.start`
  (409) and never evicts a wait: an evicted wait would end without telling its
  agent. A `wait.start` racing its session's deletion is refused (404): the
  deleted id is remembered while the session's waits are dropped, and the
  entry leaves the set the moment the session's last wait is gone, so the
  guard never needs an eviction that could drop it inside the race window and
  the set never grows without a bound.
- A check answer whose envelope does not parse is a failed check: no wait
  fires and no state moves, and the type is asked again after its interval
  doubled per consecutive failure, up to ten minutes. Inside a good envelope
  each entry is read on its own, so one malformed entry ends only its wait.
  A catalog that cannot be read is never an empty catalog. One check timer
  serves the earliest due wait, and a type has at most one check in flight: a
  wait being checked is left out of the timer and reschedules when its answer
  is in. A run marks the waits it will check before its first await, so a run
  that a stop, a start or a wake schedules meanwhile cannot check them twice.
- The extension's text sits inside an `<openchamber-wait source="…">`
  envelope that names the extension and says the words are its own; `<` and
  `>` are removed from the summary, the label and the title, and the SDK caps
  the summary at `WAIT_SUMMARY_MAX`.
- Delivery uses the Host canonical session service: a wake is sent as soon as
  it fires via `send`, and into a running turn too (when `send` refuses with
  `RUN_ACTIVE`, the Host immediately steers it via `steer` under a derived
  command key so the running turn reads it at its next step). A 404 from
  `send` (or a non-`RUN_NOT_FOUND` 404 from `steer`) ends the session's waits,
  and eight failed attempts give up. A wake that comes due while an attempt is
  in flight is tried at that attempt's end. Attempts are spaced by `QUIET_MS`
  (500 ms). The key (stored as `wake.messageID`) is saved before the send so a
  retry can reuse the same admission rather than creating a duplicate turn.

## Persistence

`<data-dir>/extension-waits.json`, written atomically, owner-readable only:
`{ id, sessionID, directory, guestId, type, title, label, args, state,
startedAt, nextCheckAt, failingSince, wake }` per wait. `state` is the opaque
JSON the service handed back, posted again on the next check; `failingSince`
survives a restart, so the six hours count across it. A timer has `guestId`
`null` and its due time as `nextCheckAt`, so one that came due while the
server was down fires on the next start. A malformed file is moved aside, one
unreadable wait is dropped alone, a failed read keeps writes off until a load
succeeds. Writes run one at a time.

A start, a removal (stop, delivered wake, deleted or archived session) and a
wake's message id count only once they are on disk: a write that fails undoes
the change in memory and broadcasts the list as it was, with the revision
raised again so a snapshot that showed the change is replaced. So a failed
start leaves no wait, a failed stop keeps the wait running, and a restart
restores what the caller was told. A removal or message id that could not be
saved during delivery is retried like a failed delivery, and no message goes
out under an id that is not saved. A removal that fails also reschedules the
checks and a pending wake, since a check or wake that came due while the write
was pending saw the waits gone. A fired or ended check stays in memory when
its write fails; the next write catches the file up.

At most 200 waits, 20 per session, refused with 409 and never evicted. A start
holds its place under both caps from the check until the wait is in or
refused, so starts racing past the service request cannot exceed them.
Timers, failure counts, reservations and the in-flight set are memory only:
after a restart every due wait is checked on the next tick.

## Message

The Host calls `sessionService.send` with synthetic prompt context and the
session's current model options. The agent receives an `<openchamber-wait>`
envelope with the wait id, source, outcome and summary. A timer's text is the
Host's own (`Timer (10 min) fired: 10 minutes passed.`), not quoted as an
extension's words. The canonical prompt contract does not carry OpenCode
notice metadata.

## Routes and events

| Route | Purpose |
|---|---|
| `GET /api/extension-waits` | `{ revision, waits[] }`: `waitId`, `sessionID`, `directory`, `source`, `extension` (its name when the wait started), `title`, `label`, `args`, `startedAt`, `status` (`waiting`, or `waking` once it fired or ended and its message is on the way) |
| `DELETE /api/extension-waits/sessions/:sessionID` | The user's stop, of the wait at `?waitId=` or of every one: what it stops does not wake the session |

The revision starts from the clock at load, so it keeps rising across a
restart even when the file is behind the last run (a write that failed, a
corrupt file moved aside); clients drop anything older than what they
applied. Every change a client can see (a start, a stop, a wait turning
`waking`, a wake delivered) bumps the revision and broadcasts
`openchamber:extension-waits.updated` `{ revision, sessionID, waits[] }` on
the control stream, `waits` being the session's whole list. Saving a wake's
message id or a new `state` is not such a change. The UI projection is
`packages/ui/src/sync/extension-waits.ts`.

## Runtime parity

Web and desktop with an OpenChamber server run it, and show the composer row
and the session as waiting. VS Code has no server, so no agent there has the
tool and the UI reads no waits. The server inside an isolated space refuses
`wait.start`, timer included, and `wait.list` offers no source there: it runs
no extensions, and it stops itself after a time with no working session
(`../spaces/idle-stop.ts`), so a timer could be stopped before it fires. Both
mobile clients show the composer row, the waiting session and the wake row
through the server they are connected to.

## Decisions

### Why in-memory arguments follow the schema output

`WaitArgs` is the inferred output of the SDK's `waitArgsSchema`. An optional
argument explicitly supplied as `undefined` stays an own property in memory.
JSON serialization omits it from service requests and the stored file, whose
unchanged `argsSchema` accepts only strings, numbers and booleans. The message
helper uses the in-memory contract too. Claiming `GuestWaitArgs` at the parser
would promise more than the schema checks.

Arguments may arrive as JSON text from the agent. Parsing that text before
the argument schema preserves the same validation for object and text inputs.

### Why provider admission does not promise a service contribution

`isWaitProvider` checks enablement, wait declarations and approval. It does not
check `service`, so its narrowed type keeps that field optional, matching
`GuestRecord`. The injected proxy request describes exactly what the runtime
passes, including a potentially absent service; the service implementation owns
that request's failure. The SDK wire argument types and the guest proxy's
required service parameter remain unchanged.

### Why the host checks and the service answers

The service would otherwise need its own timers, its own storage, and
`service.keepRunning` to outlive the idle stop and every restart. With the host keeping
the waits and posting each one's `state` back, a service is a pure function of
the request and can stop between checks. `../pr-watch` makes the same choice
by riding the tracked-items refresh instead of a poller of its own. A push
callback for services that hear about events themselves (webhooks) is the
next step, not a replacement.

### Why a wait and not `sessionControl`

A service with `sessionControl` can already send to any session, whenever and
whatever it likes. A wait asks for less and shows the user more: the agent
chooses to wait and names on what, OpenChamber writes one message to that
session only, once, when the service says the wait fired, and meanwhile the
session reads as waiting with a Stop in the composer. So `wake` is its own
capability: approving waits never lets a service write into a session the agent
did not hand it.

### Why a wait that can no longer fire wakes the agent

An agent that started a wait ended its turn believing a message will come.
`../pr-watch` documents the agent that kept waiting on a watch that had been
replaced. Ending with a wake that says why lets the agent decide what to do
instead of waiting forever.

### Why the delivery is a copy of pr-watch's for now

`../dispatch-results`, `../pr-watch` and this module share the same delivery
rules. Moving them into one module changes two shipped runtimes, so it is its
own change; until then this copy follows pr-watch line for line.

### Why the timer is a source of this runtime and not an extension or a runtime of its own

An agent needs a timed wake of its own session without a registered project
or an extension. Shipping the `wait-kit` example as a built-in extension
would need an approval, a service process and a check every ten seconds for
something the host's clock already knows. A runtime of its own, like
`../pr-watch`, would be a third copy of the delivery, with its own file,
routes and UI projection, and `wait.list` and `wait.stop` would have to merge
two stores. As one host-owned source here it reuses the store, the caps, the
check timer, the delivery, both routes and the composer row. Its record
carries `guestId: null` rather than a reserved extension id, because no
extension id is reserved and a real extension could carry it.

### Why a timer is whole minutes up to a day

Minutes are the unit an agent waits in on background work; one day bounds
how long a forgotten timer can outlive the attention it was for, and stays
far below the delay at which a Node timer overflows (about 24.9 days), so the
one check timer needs no special case.

### Why a session may hold several timers

Extension waits already allow several per session, up to the 20-wait cap, and
each one shows in `wait.list` and the composer row with a Stop. Replacing the
session's running timer, as watching the same pull request again replaces
its watch, would end a wait the agent still counts on without a wake.

### Why the script runs in a worker thread with a vm context and not as an OpenCode automation

Upstream OpenChamber ran script waits as OpenCode 2.4 code automations, but
this fork runs on OMP, which has no automation runtime. The fork-native runner
in `script-wait.ts` executes each pass of the agent's script in a
`node:worker_threads` Worker (`eval: true`). The worker is terminated on
timeout or settle (even a loop that never yields), its heap is capped at
128 MB, and its environment is empty: no host secrets, tokens or credentials
reach the script.

The sandbox is built so nothing of the worker's realm is reachable from the
script. The vm context is created from a null-prototype object holding no host
values (`vm.createContext(Object.create(null))`), the state enters as a JSON
string and is parsed inside the vm, so the object the script reads was created
in the vm realm, and the outcome crosses back as a JSON string parsed in the
worker. No host-realm object ever enters the context in either direction, so a
constructor chain (`globalThis.constructor.constructor`,
`state.constructor.constructor`, `(function(){}).constructor`, or
`Error.prepareStackTrace` frames) reaches only the vm realm's own `Function`,
where neither `process` nor `require` exists. Contextifying a host-realm
object literal — or structured-cloning the state in — leaks the worker realm's
`Function` constructor through the prototype chain and is a full escape into
the host server process (`require('child_process')`); the regression tests in
`script-wait.test.js` run every one of these vectors through real workers on a
first run and after a state roundtrip and assert they cannot reach `process`
or `require`. The vm context keeps modules, timers, network and the host's
filesystem entirely out of the script's reach. This is not a boundary against
the agent, which already has a shell; it keeps a script from reading the
server's secrets or stalling the server.

### Why script waits are opt-in

A script is code the agent writes that runs on this machine every few minutes
without a model and without a user present, it survives restarts, and it needs
no approval at creation time. Even with a correct sandbox, the sandbox is the
only barrier, so the feature is off until the user turns it on:
`agentScriptWaitsEnabled` (instance scope, default off, in **Settings →
General → OpenChamber Tools**) is read on every `wait.start` — a script start
is refused with 403 naming the setting — and before every check pass. A script
whose wait already exists never runs while the setting is off; the wait is
kept and looked at again each minute, so turning the setting back on resumes
it where it was, and `wait.list` does not offer the script source while it is
off. In enterprise mode the pin is harder: script waits stay off even when the
setting is on, unless the administrator allows them with `"allowScriptWaits":
true` in the policy file (or `OPENCHAMBER_ALLOW_SCRIPT_WAITS=1` where the
environment turns the mode on), because model-written code execution on
employee machines is a capability admins expect to control. The setting is
read through a one-refresh-per-pass cache because the check pass cannot await
a settings read per script without stalling timers behind it; the refresh
runs at the start of every pass and on every start or list call, so a change
reaches running scripts within one pass.

### Script resource caps

Beyond the per-wait caps every wait shares, scripts carry their own: at most
`SCRIPT_RUN_CONCURRENCY` (2) workers run at once across every check pass —
the rest wait for a slot, so a fleet of due scripts cannot spawn a worker
thread per wait (200 due scripts at 128 MB each would be a worst-case
transient of tens of gigabytes). A run has a hard 30-second timeout. The wake
text is capped at the SDK's `WAIT_SUMMARY_MAX` (2000 characters) before it is
persisted, broadcast or written into the session's prompt. Script state
between runs is JSON-serialized and capped at 8 KiB; what cannot be serialized
within the cap is dropped. The script is wrapped (`wrapScript`) so the agent
writes a plain async function body: its own `return` ends a run, a non-empty
string or `{ wake }` becomes the wake text, `{ state }` is kept for the next
run, and a throw ends the wait with its error because the next run would fail
the same way and the agent can fix the script.

### Why the script has no fetch and no tools

Upstream let scripts call `tools.<ns>.<tool>(...)` and `fetch` through OpenCode's
Code Mode permission system. OMP has no equivalent permission-mediated tool
bus, and exposing raw network `fetch` would bypass the enterprise boundary
without any way to gate it. So the vm context exposes neither: the script is
pure computation over its `state`. An agent that needs to check an external
condition can do so itself with its own tools and start a plain timer or an
extension wait instead. If a future OMP capability offers a gated fetch or
tool bridge, it can be added behind the existing enterprise policy then.

### Why there is no orphan cleanup

Upstream's automations were external resources in OpenCode that could be left
behind by a crash or a failed delete, requiring orphan collection. Here the
script's worker is a child thread of the host process: it dies with the server
and leaves nothing behind. A stopped or deleted wait simply stops being
checked; there is no external resource to leak.
