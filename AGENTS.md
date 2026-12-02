# OhPiChamber agent guide

## Purpose

OhPiChamber is an OpenChamber hard fork running on Oh My Pi (OMP) only. v1.0.0 is released across Web/PWA, Electron, hosted and Capacitor mobile, and the Guest SDK; OpenCode and the VS Code extension are removed.

This file holds always-on repository rules and routing. Workflows and module contracts live in skills and module documentation.
<!-- workflow:start -->
# Project workflow

Read `.workflow/standards.md` once per session before non-trivial edits. Open `.workflow/CONVENTIONS.md` or `.workflow/STYLE.md` only for the section you need. Unsure where to start: run `flow-start`.

Precedence: user instruction → `standards.md` and repo conventions → `CONVENTIONS.md` → `STYLE.md`.

## Sizing work (CONVENTIONS §3)
- **Question:** answer directly from code, tests, or docs.
- **Small change or bugfix:** edit, run tests and real path, commit. No task file, no `flow-verify`.
- **1–3 clear tasks:** `flow-break` → `flow-implement`. No spec, no `flow-close`.
- **Multi-task or boundary change:** `flow-spec` → `flow-break` → `flow-implement` → `flow-close`.
- **Unclear scope or trade-offs:** run `flow-grill` first, then follow the matching path.

## Rules
1. Check the repo before asking. Ask only about choices the user owns; pick defaults for reversible details (CONVENTIONS §1).
2. Work is done when verified on the real path. Skip redundant reruns when inputs haven't changed, never the task's `Check` or real entry-point run. If the user waives the `Check`, record `Check waived: <reason; who; date>` in `## Progress`.
3. When a plan assumption breaks, fix the plan with `flow-break` amend instead of working around it in code.
4. Leave pre-existing dirty files alone unless asked. Give parallel tasks separate worktrees under the `Worktrees:` root in `.workflow/standards.md` (CONVENTIONS §7).
5. Reuse before writing: repo → stdlib → platform → installed dependency. No guards for impossible cases, no unrequested wrappers (CONVENTIONS §8). Deliverables carry no trial-and-error notes or AI signatures (`STYLE.md`).
<!-- workflow:end -->

## Conversation entrypoint

At conversation start or after lost context, load `flow-start` and run `.workflow/bin/workflow next --no-color` to recover any active task. Classify even trivial work through that entrypoint without creating a task file; during an ongoing task, continue its earliest incomplete step.

Read-only investigations may run in parallel in one tree; parallel implementation requires separate worktrees and explicit Git authorization. Landing mode never authorizes Git commands by itself.

## Fork rules

- Build agent execution around the Canonical API at `/api/agent/v1`, backed by the OMP SDK in a separate Bun Agent Service. Keep SDK objects private to the service and its workers.
- **OMP TUI parity:** match what the user can do and see (status, tool intent, live streaming, tool summaries, todo, modes, goals, subagents) in OpenChamber's UI idioms rather than OMP's terminal data model. Settings expose only GUI-actionable controls—no terminal-presentation knobs, internal tuning, or duplicates of existing OpenChamber controls ("open config.yml" covers the rest), with one control surface per concept.
- **Keep OpenChamber workbench UX:** never discard or degrade a useful UI/Host feature merely because the standalone OMP CLI lacks a 1:1 field; remove only OpenCode-specific workarounds, adapters, and duplicate runtime authorities.
- **Hard fork & upstream sync:** forked from OpenChamber v2.8.0 (`30c70496a5`); upstream is never merged again. At each sync, port every fitting feature and fix whose surface exists in the fork without asking item by item (skip OpenCode-only, VS Code extension, unreleased isolated spaces, and deleted surfaces), rewrite against the fork, and add a `Ported-from: openchamber/openchamber@<sha>` commit trailer. OMP follows its newest release at each sync; fork behavior inside the OMP SDK lives in fork-owned files, with only hook calls in OMP's own modules.
- **UI standards:** new or modified UI and Settings surfaces must follow `packages/ui/src/components/sections/PATTERNS.md` and `packages/ui/src/lib/theme/STYLING.md`; never ship bespoke test-only forms.
- **Host boundaries:** preserve Host services and security boundaries; keep host-owned capabilities behind the Host Gateway.
- **No OpenCode residue:** never add OpenCode-shaped adapters, configuration readers, dual-engine selectors, or fallback engines.
- **Retained desktop/theme workflows:** retiring the VS Code extension does not retire external editor launching or VS Code theme import.
- **Isolated spaces:** remain unreleased behind `ISOLATED_SPACES_RELEASED = false`.

### Design reading

`.workflow/` is local-only (gitignored; tracked public docs must not link into it). Before planning or editing, read `.workflow/design/README.md` (which owns `## Document hierarchy` precedence) and the doc for the affected boundary:

| Boundary | Document |
|---|---|
| Product scope, retained surfaces, feature ownership | `.workflow/design/scope.md` |
| Runtime topology, process boundaries, ADRs | `.workflow/design/architecture.md` |
| Canonical Agent API v1 schemas, events, transitions | `.workflow/design/contracts.md` |
| Isolated-space design, stages, testing, lessons | `.workflow/design/isolated-spaces/` |

## Development memory

- Update this guide when direction, rules, or entrypoints change; keep task logs and detailed designs out of `AGENTS.md`.
- Read `.workflow/development.md` (current state, known limits, lessons, effort history) before implementation and update it after meaningful work.
- Keep one authoritative record per fact: `.workflow/decisions.md` holds settled decisions in force (remove superseded entries); `.workflow/design/` holds system design; `.workflow/done/<effort>/closeout.md` holds effort history; `.workflow/technical-debt.md` holds actionable debt; `.workflow/glossary.md` holds vocabulary.
- Product/operational guides stay in `docs/` or `packages/docs/`; module contracts stay beside code (`DOCUMENTATION.md`). Keep documentation focused on implementation, debugging, operation, and recovery.

## Instruction Order

Before editing, you **MUST**:

1. Run the conversation entrypoint above and read `.workflow/standards.md` and `.workflow/STYLE.md` before non-trivial work.
2. Read the design docs above for the affected boundary, resolving conflicts via `.workflow/design/README.md` (`## Document hierarchy`).
3. Load every matching project skill and every required reference it names.
4. Read the nearest `DOCUMENTATION.md` and package `README.md` when present.
5. Follow local code and test precedent.

## Runtime boundaries

- `packages/ui`: shared React UI, state, sync, and runtime contracts.
- `packages/web`: web surfaces, Host Gateway server, and CLI.
- `packages/agent-contract`: Canonical Agent API v1 schemas and types.
- `packages/agent-service`: standalone Bun Agent Service and OMP SDK worker host.
- `packages/electron`: native desktop shell and privileged Electron boundary.
- `packages/mobile`: Capacitor iOS/Android shell connecting to an OpenChamber host.
- `packages/docs`: product documentation (not a Bun workspace).
- `packages/sdk`: Guest panel contract (`connectHost`, manifest parse, iframe envelope); import from here rather than copying types into `packages/ui`.
- `packages/extensions`: app-owned SDK extensions and build registry (not a Bun workspace; see its `DOCUMENTATION.md`).

UI uses `canonicalClient` through the Host Gateway `/api/agent/v1` and keeps host-owned capabilities on `RuntimeAPIs`, `runtimeFetch`, and shared browser/realtime helpers (`packages/sdk` stays the Guest contract). Electron embeds the Node.js Host Gateway in-process while the Bun Agent Service and SDK workers run as separate processes; dev loads loopback/HMR UI and packaged builds load `openchamber-ui://` with the loopback host as API entrypoint. Mobile connects to a host and runs no local Agent Service or Guest services. Shared contracts must define intentional behavior for every retained surface.

## Always-On Constraints

- Do not modify `../opencode`; it is a separate repository.
- Do not run GitHub commands unless the user explicitly asks.
- Do not add dependencies unless explicitly requested.
- Never add or log secrets, bearer tokens, pairing credentials, or sensitive user data.
- Keep changes minimal and preserve unrelated worktree changes.
- Release notes belong to explicit maintainer requests: write only `changelog/unreleased.md`, treat the rest of `changelog/` as read-only, never edit or regenerate `changelog/index.json` or `CHANGELOG.md`, and preserve historical extension release sections without restoring an extension output.
- Enforce security and correctness in core/runtime logic, not only UI visibility or prompts.
- Keep entrypoints and bridges thin; place domain logic in focused owning modules.
- Update owning documentation when module ownership, contracts, or invariants change.

## Correctness Invariants

- Prefer authoritative state over heuristics.
- Derive live activity from live channels, not persisted history.
- Scope temporary fallbacks narrowly and clear them when authoritative state arrives.
- Never let fetch failure masquerade as authoritative empty success.
- Make partial results, rollback, cleanup, and stale-data behavior explicit.
- One failed entity must not erase or block unrelated complete entities.
- Runtime-specific differences must be intentional and visible in code.

## Communication

Talk like a trusted colleague, not a report generator: plain words, short sentences, mechanisms explained through user experience, conclusion first. Answer in the maintainer's language; keep code, comments, and docs in English.

## Documentation Discovery

Before changing a module, check its nearest `DOCUMENTATION.md`; before package-level work, read its `README.md`.

High-value anchors:

- Sync: `packages/ui/src/sync/DOCUMENTATION.md`
- Stores: `packages/ui/src/stores/DOCUMENTATION.md`
- CLI: `packages/web/bin/lib/DOCUMENTATION.md`
- Performance tooling: `scripts/perf/DOCUMENTATION.md`
- Electron: `packages/electron/README.md`
- Mobile: `packages/mobile/README.md`
- SDK: `packages/sdk/DOCUMENTATION.md`

### On-demand references

Read only the topic needed for the affected branch:

| Affected branch | Document entrypoint |
|---|---|
| Styling, tokens, shared buttons, keyboard navigation, animation; icons or themes via linked topic | [UI styling](packages/ui/src/lib/theme/STYLING.md) |
| Settings composition or save feedback; layout, controls, search via linked topic | [Settings patterns](packages/ui/src/components/sections/PATTERNS.md) |
| iOS Simulator build/launch, preview, accessibility, or interaction | [Mobile simulator workflow](packages/mobile/README.md#ios-simulator-control-and-streaming) |
| Explicit maintainer request to update release notes | [Release notes authoring](.workflow/references/release-notes.md) |
| Optional help structuring/pruning skills, agent guidance, or context pointers | [Writing for agents](.workflow/references/writing-for-agents.md) |

## Project Skills

Skills live under `.agents/skills/*/SKILL.md`. Load every matching skill and its required references before editing.

| Trigger | Required skill |
|---|---|
| Source/dependency changes, exports or package contracts, build/generated assets, or module ownership | `openchamber-change-discipline` |
| CLI commands, prompts, terminal output, non-TTY, `--quiet`, or `--json` behavior | `clack-cli-patterns` |
| Shared UI data access, Canonical Client, server routes, `RuntimeAPIs`, runtime auth/URLs, bridges, or runtime switching | `ui-api-decoupling` |
| Electron main/preload, IPC, native UI, updater, deep links, SSH/tunnels, packaging, or child processes | `desktop-shell` |
| Session sync, bootstrap/reconnect, reducers, polling, optimistic state, queues, live status, reconciliation, or directory-scoped caches | `sync-state-invariants` |
| Isolated-space trust boundaries: hardening, networks and gatekeeper policy, exec and lifecycle, grants and credentials, code transfer and apply, dispatcher isolation, preview content, or protection tests | `isolated-space-boundary` |
| Render/store/event hot paths, large lists, caches/indexes, or reported lag, freezes, CPU/memory, startup, or performance regressions | `performance-engineering` |
| WebSocket, SSE, streaming transport, runtime transport internals, or private relay | `relay-transport` |
| External conversation-data transfer, non-loopback listeners/tunnels/relay/pairing/share links, provider keys/endpoints, usage reporting, or enterprise policy / `enterprise-mode.ts` | `enterprise-boundary` |
| User-facing or accessible UI text, labels, aria, toasts, dialogs, or navigation copy | `locale-ui-patterns` |
| Sortable or drag-to-reorder behavior, especially `@dnd-kit` and touch/wrapping layouts | `drag-to-reorder` |

Pure code-reading or explanation does not require implementation skills unless needed to interpret a specialized subsystem.

### Skill Ownership

Keep each cross-cutting rule with one canonical owner; companion skills add only a pointer and their local consequence.

| Concern | Canonical skill |
|---|---|
| Change scope, abstraction discipline, and validation risk | `openchamber-change-discipline` |
| State authority, reconciliation, optimistic state, and lifecycle correctness | `sync-state-invariants` |
| Isolated-space trust boundaries and evidence | `isolated-space-boundary` |
| Measurement, hot-path cost, caching performance, and optimization evidence | `performance-engineering` |
| Shared UI API and runtime boundaries | `ui-api-decoupling` |
| WebSocket/SSE and private relay mechanics | `relay-transport` |
| Electron native ownership and privilege boundary | `desktop-shell` |
| Enterprise egress, exposure, provider entry, and telemetry policy | `enterprise-boundary` |
| User-facing text and localization | `locale-ui-patterns` |

Module documents own styling and Settings composition/search; the optional authoring reference owns document-structure advice. Route affected branches through the on-demand table rather than copying contracts into skills.

## Validation

- Use `package.json` scripts as the command source of truth.
- Prefer focused tests and package-scoped type-check/lint for executable source changes; use workspace-wide checks for cross-workspace contracts, tooling, dependencies, or shared generated assets.
- Run `bun run dead-code` when source files are added/deleted/renamed or exports, types, entrypoints, or import shape change; inspect its non-blocking report.
- Run `bunx oxlint <changed-paths>` on TypeScript/JavaScript files you created or substantially rewrote (`anti-slop` rejects unjustified type assertions, `unknown`/`object`/`Record<string, unknown>` contracts, ad hoc `typeof` narrowing, and module mocking). Fix findings in code you authored; do not mass-fix pre-existing findings or silence rules.
- Static TS/lint checks do not cover server/CLI JS, Electron helpers, or native behavior; run focused tests, syntax checks, builds, or runtime validation for the touched surface.
- For docs-only or isolated config changes, run the narrowest relevant validation.
- Report exactly what was and was not validated. Static checks alone do not prove runtime, relay, performance, or platform correctness.
