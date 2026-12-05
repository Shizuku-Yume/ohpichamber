# Directory reachability

## Ownership

Checks whether a directory's underlying disk responds without blocking the server on OS mount/share timeouts (17–22 s on Windows, >1 min on macOS). Answers `available`, `missing`, or `unreachable` for features touching project disks:

- `index.ts` — reachability cache and helper process coordinator.
- `gate.ts` — middleware refusing requests targeting unreachable paths with a `503` `SERVICE_UNAVAILABLE` problem (`application/problem+json` via `../shared/http-problem.ts`); the human sentence sits in `detail`, while `details.reason` carries `DIRECTORY_UNREACHABLE` and `details.directory` the offending path.
- `while-reachable.ts` — cancels multi-project tasks if a folder stops answering.
- `thread-pool.ts` — widens `UV_THREADPOOL_SIZE` to `32` at startup (until pool creation, so child terminals/git do not inherit it) so hung calls before a share drops cannot exhaust the default 4-thread pool.

`../git/reachable-disk.ts` (`assertPathReachable`/`assertRepositoryReachable`/`assertLinkedRepositoryReachable`) checks reachability before the Git modules start git.

## Invariants

- `missing` requires `ENOENT`/`ENOTDIR` from a responding disk; absent Windows drives/UNC shares, absent macOS `/Volumes/*` roots, or errors like Windows `UNKNOWN` classify as `unreachable`.
- First probes wait at most `3 s`; known-unreachable paths answer within `100 ms` and re-probe in the background for self-recovery.
- Unresponsive folders mark ancestor paths as suspects up to the highest responding ancestor; descendants of suspects fail without new probes.
- No process spawns with `cwd` or runs sync fs calls on an unchecked project path. Git runs from `os.tmpdir()` using `-C` (`../git/git-launch.ts` `launchesFrom`, which appends to `simple-git` `_plugins` `spawn.args` and throws if an upgrade removes them).

## Decisions

- **Helper probe process (`probe-process.ts`):** Up to `2` probes run in-process; if one exceeds `250 ms`, work moves to a helper process with 256 threads (idle exit after `60 s`). Calls stuck for `30 s` retry in a fresh helper (backoff up to `10 min`) so remounted shares recover.
- **`opendir` instead of `stat`:** macOS caches `stat`/`access`/`chdir` briefly after a share drops; opening and reading one entry (`opendir` + `close` in `finally` so GC never closes handles on the main thread) queries the live filesystem.
