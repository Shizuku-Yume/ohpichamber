# Standards

## What this project is

OhPiChamber is an OpenChamber fork that runs on OMP instead of OpenCode, across Web/PWA, Electron and mobile, in English and Simplified Chinese, with GitHub as the only source-control provider (the Guest SDK, extension platform and other forges were cut in `scope-cut-1206`). v1.0.0 is released and every migration effort is closed. Open work lives in `specs/` and `tasks/` and shows in `.workflow/bin/workflow next`; [development.md](development.md) keeps the current state, known limits, lessons and effort history.

## Starting a conversation

Use `flow-start` and `.workflow/bin/workflow next --no-color` at conversation start or after lost context. Resume the active task; use the matching workflow skill for its next step. Read-only agents may investigate independent boundaries in parallel. One coordinator owns edits in a shared tree.


## Running it

```sh
bun install
bun run dev
bun run test
bun run type-check
bun run lint
```

After a merge or pull, run `bun install` before any check: its postinstall rebuilds the `dist/` of `packages/agent-contract` and `packages/agent-service`, which every other package imports.

Real-provider checks configure the provider through the app inside the isolated run, or use a read-only copy of `~/.omp/agent/models.yml` and `~/.omp/agent/agent.db` in `<isolated-HOME>/.omp/agent/`; never modify `~/.omp/agent`.

Data isolation: `~/.config/ohpichamber` (web/CLI host data) and `~/.config/OhPiChamber` (Electron userData) are the maintainer's real product data directories and must NEVER be touched by dev or test runs. Every real-path, dev or test run sets `HOME`, `OHPICHAMBER_DATA_DIR`, and `OHPICHAMBER_DESKTOP_USER_DATA_DIR` to a throwaway directory under `/tmp` or the task's evidence directory (the `OPENCHAMBER_*` spellings are inert; only the fresh `HOME` protected runs that used them); never run the Host on the default data directory.

Evidence: `/home/shizuku/Project/ohpichamber-omp-artifacts/`, outside the repository, one directory per task and date (for example `task78-2026-10-24/`). Never a temporary directory.
Gates: `bun run check`, `bun run type-check`, `bun run type-check:web` (server type-check, not covered by `check`), `bun run lint`.
Design: `packages/ui/src/styles/design-system.css` and `typography.css` (tokens), `.agents/skills/locale-ui-patterns`, and the neighbouring accepted screens in `packages/ui`.

## Layout

`packages/ui` - shared UI, state, sync, and runtime contracts.
`packages/web` - web surface, Host Gateway, and CLI.
`packages/electron` - native desktop shell and privileged boundary.
`packages/mobile` - Capacitor shell and mobile surface.
`.workflow/design` - system design: scope, architecture, Canonical API contract semantics, and the unreleased isolated-spaces design. `design/README.md` sets precedence.
`.workflow/development.md` - current state, known limits, lessons, effort history.
`.workflow/decisions.md` - decisions still in force; `done/<effort>/closeout.md` keeps each closed effort's record.
`.workflow/upstream-baseline.json` - the v2.8.0 fork point that `scripts/upstream-gaps.mjs` and `scripts/upstream-watch.mjs` compare against.
`packages/**/DOCUMENTATION.md` - module-owned contracts.
`docs/references` - brand and README images (no product guides; the docs site was removed 2026-12-06).

## How code is written here

Keep host-owned capabilities behind the Host Gateway and keep agent SDK objects private to the Agent Service.
Use package scripts as the command source of truth; validate the narrowest affected surface before broader checks.

## What we do not do

Do not add OMP compatibility layers, dual-engine selectors or fallback engines, or expand VS Code as a final supported surface. These are final migration constraints, not reasons to hold the prerequisite baseline update on OpenCode 1.x. Preserve fork-owned workflow and guidance rather than replacing them with upstream collaboration machinery.

## Branches and landing

Landing: local-merge

Local Git work follows the landing mode below. GitHub commands still require explicit user instruction under the root guide. Preserve unrelated worktree changes and use focused commits.

Tasks land on the main branch, or on the effort's integration branch when its spec header names one; that branch lands on main at `flow-close` (CONVENTIONS §7). Parallel implementation needs separate worktrees; parallel read-only research does not.

Worktrees: `/home/shizuku/Project/ohpichamber-worktrees/`, outside the repository, one per task; remove each after landing.
Docs: local
