# OhPiChamber server

## Ownership

`index.js` enables Node source maps before dynamically importing `runtime.ts`
(through its `.js` specifier) so Node collects maps for the full runtime graph;
in a source checkout it also loads `register-server-sources.mjs` and widens
the thread pool (`widenThreadPool()`). `runtime.ts` composes the HTTP server,
Host Gateway, Agent Service integration, and feature runtimes for Web/PWA,
Electron, and mobile clients. Each feature owns its contract in
`lib/<feature>/DOCUMENTATION.md`, and process-wide helpers live in
`lib/DOCUMENTATION.md`.

## Invariants

- Installed server and CLI code runs from `build/server` and `build/bin`.
  Sibling assets retain their relative locations. The server enables Node source
  maps so emitted stack traces identify the original source and line.
  Retained JavaScript/MJS modules and hand-written declarations that TypeScript
  does not emit are copied alongside the output. A declaration sibling can hide
  a JavaScript implementation from the compiler's import graph; the runtime
  must still ship. Copying never replaces compiler output or its source maps.
  Tests, fixtures and live-test support stay excluded. Electron builds this
  same backend through Web's build and loads its `ohpichamber` package exports.
  The post-build closure check requires every production server/bin module,
  including Host modules imported externally by Electron, rather than only the
  compiler's reachable subset. Missing or escaping module outputs fail the
  build before a package can be produced.
  The exported standalone loader resolves its owning manifest through the
  package's self-reference, keeping Agent resources relative to the package
  rather than the emitted `build/scripts` directory.
- Source CLI commands resolve their sibling server directly, so checkout
  development does not depend on generated output or the package's published
  entry fields.

- Package-owned paths come from `lib/web-package-paths.ts`, which locates the
  ancestor manifest named `ohpichamber` and caches the resolved paths. Server
  and CLI entries follow that manifest (`main` and `bin.ohpichamber`); UI assets
  remain in package-root `dist`, with `OHPICHAMBER_DIST_DIR` taking precedence.
- Host events use `broadcastGlobalUiEvent` and `broadcastOhPiChamberUiEvent`
  across SSE clients and WebSocket fan-out. `laterPagesRuntime` seeds waiting
  page state before clients reconnect.
- Metadata writes (`updateSessionMetadataWith`, `persistSessionMetadataPatch`)
  broadcast `ohpichamber:session-metadata` when `changed` is true and leave
  goal/assist/work hooks consistent with persisted revisions.
- Runtime host-tool toggles (`onSettingsUpdated`) push tool flags to the Agent
  Service at `/internal/workers/host-tools` so settings changes take effect
  without restarting workers.
- `onListenerReady` publishes Git's repository credential-helper endpoint after
  the listener port is known and before `startAgentService()` starts the Agent
  Service and its shells.
- Pairing LAN candidates (`resolvePairingTransports`, `resolveDirectLanUrls`)
  derive from the active bind host (and `OHPICHAMBER_LAN_URL` if set to a valid
  origin). A loopback-only bind advertises no LAN path; wildcard binds prefer
  the request's reached IPv4 address over interface scanning.
- A data directory has one relay identity and one hosting owner. Electron dev
  instances (`OHPICHAMBER_ELECTRON_DEV=1`) suppress passive relay hosting unless
  `OHPICHAMBER_RELAY_HOST=on`; `hasRelayDemand` checks both pairing sessions and
  relay clients, any affirmative answer wins, and a rejected store read aborts
  the reconciliation instead of stopping hosting on masked errors.
- Space dispatch (`spaceArchive.guard`, `spacesHost.middleware`, and
  `spacesHost.upgradeHandler`) precedes directory routes and `attachRealtimeProxy`.
  When `ISOLATED_SPACES_RELEASED` is false, `spacesHost` stays null and no space
  containers run.
- Every OhPiChamber-owned user folder follows `OHPICHAMBER_DATA_DIR`.
  `migrateLegacyUserDirs` copies `projects`, `themes`, and `speech-models` only
  into absent destinations, removing partial copies on failure while startup
  continues. `ensureChatsDir` prepares `OHPICHAMBER_CHATS_DIR` before routes
  serve workspace reads.
- Environment, proxy, TLS, and session-lineage helper invariants live in
  `lib/DOCUMENTATION.md`.
- `getUpdateIdleStatus` (`collectDesktopUpdateIdle`) answers whether a desktop
  update may restart this process. It loads message-queue and auto-review
  catalogs first, requires `agentService.phase === 'ready'`, then checks
  in-memory session activity, running terminals, running/queued scheduled tasks,
  and live workflow/queue/review work. Unfinished or failed reads return
  `unknown`; future scheduled tasks that are not due do not block updates.

## Enterprise policy invariants

- The machine policy and server environment can each enable enterprise mode.
  An unreadable or invalid existing policy enables protection, pins nothing
  and allows nothing. Policy is read at use time and watched for managed-config
  changes, so a policy change applies to a running instance.
- A file enabling enterprise mode is the sole authority for endpoint and
  network allowances. Otherwise file values take precedence and environment
  values fill missing fields. Fixed policy paths precede Windows ProgramData
  lookup, so user-controlled environment changes cannot hide installed policy.
- `hideBuiltinSkillCatalogs` is a file-only policy control even outside
  enterprise mode.
- In enterprise mode, Host boundaries (`lib/host/canonical-routes.ts`) refuse
  provider credential entry and provider OAuth `start`/`input`/`commit`,
  web-search credential writes, `/credentials/preflight`, MCP OAuth `start` and
  `/mcp/oauth/callback`, image generation, and native plugin package/marketplace
  egress. Cancelling connections and removing existing credentials remain
  allowed.
- Jev requires an administrator-pinned endpoint. Private relay hosting and
  outgoing or received shared pages require the pinned self-hosted relay;
  external tunnels are refused, speech stays on this machine, and push omits
  conversation content.
- In enterprise mode, `lib/host/agent-runtime.ts` omits directory environment
  overlays (`env: {}`) and forces `web_search.enabled: false` and
  `memory.backend: 'off'` in `ompSettings`. Enterprise mode does not impose a
  per-session provider/model allowlist on configured credentials.
- Network binds require explicit allowance (`allowNetworkAccess`). A policy
  change cannot rebind a running listener, so nonlocal connections are dropped
  at socket admission until restart.
- Conversation-capable extensions require an administrator-approved Git
  repository or an allowed local folder; `allowScriptWaits` gates script waits
  even when user settings enable them.
- Allowed extension notification channels receive generic titles only;
  trackers receive searches, ids, and fixed-label session links; usage providers
  receive only approved providers' credentials.
- Browser-only disclosures are gated in the UI: draw.io opens as XML, public
  CDN fonts use system fallbacks without erasing the choice, and the built-in
  integrations catalog and Claude Code install card stay hidden.

## TypeScript and JavaScript runtime layout

Every implementation module under `server/` and `bin/` is TypeScript, except the
six entries in `JAVASCRIPT_ENTRIES` (`packages/web/scripts/check-server-types.mjs`)
that Node, Git, or child processes invoke directly by filename: `bin/cli.js`,
`server/index.js`, `server/lib/dictation/local/worker-process.js`,
`server/lib/git/credential-helper.js`,
`server/lib/git/repository-credential-helper.js`, and
`server/lib/git/ssh-wrapper.js`. Each bootstrap imports its typed runtime.

- Relative imports and re-exports keep `.js` specifiers. Bun and Vitest resolve
  `.js` imports to `.ts` files directly; plain Node source consumers preload
  `scripts/register-server-sources.mjs` and use the `ohpichamber-source` export
  condition.
- Keep server and bin implementation imports inside `packages/web` (shared
  workspace packages supply built declarations). Both `type-check:server` and
  `build:server` fail before emit if an external implementation source enters
  the program.
- `tsconfig.server-check.json` checks all `.ts` modules under `server/` and
  `bin/` with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `noImplicitOverride`, and `erasableSyntaxOnly`. `type-check:server` rejects
  paired `.d.ts` files and unconverted `.js` implementations; `lint:server` runs
  oxlint and anti-slop rules across all server/CLI `.ts` files.

## Decisions

### Why the entry loads the runtime dynamically

Node collects maps while loading modules. Enabling maps inside the full static
import graph misses that graph, and dependencies under `node_modules` also need
explicit inclusion. The small entry enables both before loading the runtime,
while keeping the same exports and CLI entry identity.

### Why package discovery follows the manifest

Server files can run at different depths in a checkout or an installed package.
The named ancestor manifest establishes ownership without counting parent folders.
Checkout-only tools and the registry user agent recognize `ohpichamber-monorepo`
only when it owns this package at `packages/web`. An npm install has no local
tools checkout and keeps the registry user agent's `dev` fallback.

### Why streaming paths bypass compression

Compression filters run before handlers set `Content-Type`, and clients can omit
`Accept`. Explicit SSE paths and `text/event-stream` responses bypass compression
in `shouldSkipCompression` so events keep streaming.

### Why security headers and CORS account for embedded and proxy clients

`trust proxy` trusts loopback, link-local, and unique-local hops. CORS caches
preflights and lists custom client headers so packaged origins do not repeat
preflights per request, while `X-Robots-Tag: noindex, nofollow` and `/robots.txt`
exclude the app shell from search indexing even before authentication.

### Why user folders copy and not move during data-root migration

A default-root instance can coexist with a custom-root instance. Moving its
projects would remove the other instance's files.

### Why an unfinished idle read stays unknown

The message queue and review catalogs keep an empty catalog until `load()`
finishes. Reading an unloaded catalog early would report `idle` while work is
still on disk, and a thrown read is likewise reported as `unknown` so desktop
updates wait.

### Why a running interactive terminal blocks a desktop update

A restart would close the shell, and nothing on the terminal shows whether it is
idle at a prompt. A future scheduled task that is not yet due does not block.
