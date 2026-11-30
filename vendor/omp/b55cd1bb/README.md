# Pinned OMP 19.2.1 package inputs

The twelve core archives in this directory are the official npm archives for OMP 19.2.1, revision `b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac`. Keep the archive bytes unchanged. [The copy manifest](copy-manifest.json) records source URLs, sizes and digests, including the six platform-specific native leaves. The leaves resolve from npm rather than Git; Docker and Electron consume the same pinned closure.

Root `patchedDependencies` applies the SDK patch to the vendored archive. The patch is +154/−1 body lines across 8 files and keeps only non-authorization fork behavior: Bash job observation, settings migrations, the offline initial model-discovery pin, and credential-shaped URL redaction. [PATCH-SHAPE.md](PATCH-SHAPE.md) records the per-file counts before and after the authorization removal. Fork-owned modules live under `src/ohpichamber/`; Agent Service imports them directly through `@oh-my-pi/pi-coding-agent/ohpichamber/*`.

- `bash-job-events.ts` owns the Bash job observation registry the shell projection consumes: `async/job-manager.ts` gains the `observeBashJobs`/`emitBashJobEvent` seam, and `tools/bash.ts` emits the started, output-chunk and finished events through it.
- `settings-migrations.ts` preserves explicitly configured tool-command settings across the legacy `xdev*` key renames; `config/settings.ts` runs the migration on load.
- `redact-url.ts` removes credential-shaped URL path segments from logs and notices; `utils/redact-url.ts` routes its redaction through it.
- `sdk.ts` accepts `initialModelRefreshStrategy`, the refresh strategy for the initial default-model discovery fallback only, so a worker session without network access does not pay an online refresh before its first prompt.

To refresh artifacts, verify the official npm provenance and integrity for the target release; compare archive sizes and SHA-256 against the manifest. Update the root and service manifests, lockfile, Docker inputs and desktop staging checks together. Verify the SDK patch against a pristine extraction of the coding-agent archive before installing.

## Replaying the SDK patch

From the repository root, set `NEXT_ARCHIVE` to the new coding-agent `.tgz` and `TMPDIR` to an existing disk-backed scratch directory. Use the Bun version pinned in `package.json`.

```sh
set -eu
: "${NEXT_ARCHIVE:?Set NEXT_ARCHIVE to the new coding-agent .tgz}"
: "${TMPDIR:?Set TMPDIR to a disk-backed directory}"
export TMPDIR
repo=$PWD
old="$repo/vendor/omp/b55cd1bb"
old_archive="$old/tarballs/oh-my-pi-pi-coding-agent-19.2.1.tgz"
old_patch="$old/patches/@oh-my-pi%2Fpi-coding-agent@vendor%2Fomp%2Fb55cd1bb%2Ftarballs%2Foh-my-pi-pi-coding-agent-19.2.1.tgz.patch"
work=$(mktemp -d "$TMPDIR/omp-sdk-replay.XXXXXX")
mkdir "$work/old" "$work/new" "$work/verify"
tar -xzf "$old_archive" -C "$work/old"
patch --fuzz=0 -d "$work/old/package" -p1 < "$old_patch"
tar -xzf "$NEXT_ARCHIVE" -C "$work/new"
next="$work/new/package"
git -C "$next" init -q
git -C "$next" add -f src
git -C "$next" -c user.name=OMP -c user.email=omp@example.invalid commit -qm pristine
cp -a "$work/old/package/src/ohpichamber" "$next/src/"
```

Use the old patch as the checklist for editing the new package under `$next`. Replay its OMP-owned hook calls and pass-through fields: the job-observer registry and emission points, the settings-migration call, and the `initialModelRefreshStrategy` fallback pin. Adapt fork modules only where the new SDK interfaces require it. Format every edit the way upstream formats its own sources so regenerated patches carry no formatting noise, and retain the initial offline discovery option while the upstream archive still needs it.

```sh
git -C "$next" add -f -A src
git -C "$next" diff --cached --full-index --binary -- src > "$work/omp-sdk.patch"
tar -xzf "$NEXT_ARCHIVE" -C "$work/verify"
patch --dry-run --fuzz=0 -d "$work/verify/package" -p1 < "$work/omp-sdk.patch"
patch --fuzz=0 -d "$work/verify/package" -p1 < "$work/omp-sdk.patch"
diff -r "$next/src" "$work/verify/package/src"
```

Copy `$work/omp-sdk.patch` to the new `patchedDependencies` destination. Update the vendor pins, manifests and lockfile for the new archive, then run the frozen check from the repository root in an isolated environment with `HOME`, `OPENCHAMBER_DATA_DIR` and `OPENCHAMBER_DESKTOP_USER_DATA_DIR` set to disposable directories.

```sh
bun install --frozen-lockfile
sdk=packages/agent-service/node_modules/@oh-my-pi/pi-coding-agent
diff -r "$work/verify/package/src" "$sdk/src"
bun run --cwd packages/agent-service test
bun run --cwd packages/agent-service type-check
bun run check
bun run --cwd packages/web build:server
bun run --cwd packages/electron prepare:agent-runtime
bun run --cwd packages/electron verify:agent-runtime
```

The installed SDK's recursive diff against the verification tree must be empty: the vendored archive plus the patch is exactly what runs. Run the four revert proofs in the isolated worktree. For each row, make only the listed edit in the installed copy under `$sdk/src` and set `test_file`, `file` and `selector` to the row's values.

| `file` | Installed-copy edit | `test_file` | `selector` |
|---|---|---|---|
| `async/job-manager.ts` | Replace the `#bashJobObservers` registry with an inert implementation: `observeBashJobs` returns a no-op unsubscribe, `hasBashJobObservers` is false, `emitBashJobEvent` drops the event. | `packages/agent-service/src/worker/sdk-patch-hooks.test.ts` | `bash job observation` |
| `config/settings.ts` | Remove the `migrateToolCommandSettings(raw)` call from the settings load path. | `packages/agent-service/src/worker/settings-write.test.ts` | `tool command settings retain explicit legacy values` |
| `sdk.ts` | Restore the hardcoded `modelRegistry.refresh("online-if-uncached")`, dropping the `initialModelRefreshStrategy` fallback. | `packages/agent-service/src/worker/sdk-patch-hooks.test.ts` | `offline model-discovery pin` |
| `utils/redact-url.ts` | Remove the credential-shaped path-segment redaction branch. | `packages/agent-service/src/worker/sdk-patch-hooks.test.ts` | `url redaction` |

```sh
rc=0
bun test "$test_file" -t "$selector" || rc=$?
cp "$work/verify/package/src/$file" "$sdk/src/$file"
diff -r "$work/verify/package/src" "$sdk/src"
test "$rc" -eq 1
bun test "$test_file" -t "$selector"
```

Save both test results and the empty restoration diff for each row. Check that each removed-hook run failed at the expected assertion — the WorkerShell snapshot never carries the native background job, the legacy `xdev` keys read as defaults, the discovery-backed provider lands in `getDiscoveryFailures()`, the token-shaped path segment survives redaction — and that Electron reports the new OMP version ready. The selectors are substring matches of the test names in `sdk-patch-hooks.test.ts` and `settings-write.test.ts`.
