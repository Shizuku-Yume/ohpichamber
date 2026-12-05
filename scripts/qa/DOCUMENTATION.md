# QA end-to-end checks

Owns black-box checks that run against the real built Host (`packages/web/dist` + `packages/web/bin/cli.js serve`) over HTTP, with isolated `HOME`/data directories. These scripts never touch the maintainer's data directories and never need a configured provider.

## Commands

| Command | Answers |
|---|---|
| `node scripts/qa/host-git-e2e.mjs [--port <n>] [--keep]` | Does the built Host's git API behave correctly end to end against a real temporary repository? |

`host-git-e2e.mjs` builds nothing itself: run `bun run build:web` first. It creates a temporary git repository, boots the built Host on the given port (default `5316`) with throwaway `HOME`/`OHPICHAMBER_DATA_DIR` state, waits for readiness by polling, then asserts one PASS/FAIL line per step:

1. `GET /api/git/status` reflects an untracked and a modified file.
2. A two-branch merge conflict reports the conflicted file through `POST /api/git/merge` (`conflictFiles`) and `GET /api/git/conflict-details` (`unmergedFiles`).
3. A commit and a checkout fired concurrently (`Promise.all`) both answer HTTP 200 with no `index.lock` text in either body, and the repository afterwards is consistent per real `git` (valid HEAD, clean working tree, commit reachable, `git fsck` clean, no `.git/index.lock` left behind) — either serialization order is accepted.
4. A checkout of a non-existent ref answers `application/problem+json` in the Canonical `ProblemDetails` shape (`type`/`title`/`status`/`detail`/`code`, status matching the HTTP status) with no raw git stderr and no absolute temp paths in the body.
5. `POST /api/fs/exec` returns a fresh `git rev-parse HEAD` after a commit: the value changes across the commit and matches real `git rev-parse HEAD` both times.

The script exits non-zero on the first failing step and always shuts the Host down and deletes its temp dirs unless `--keep` is passed (useful for reading `server.log` after a failure).

The requests authenticate the way loopback clients do: the server runs without `OHPICHAMBER_UI_PASSWORD`, so no credentials are needed. The project directory reaches the Host through the `x-ohpichamber-directory` header (and the `directory` query parameter for git routes), matching `resolveProjectDirectory` in `packages/web/server/lib/projects/project-directory-runtime.ts`.
