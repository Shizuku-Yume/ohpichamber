# Pinned OMP 19.2.1 package inputs

The twelve core archives in this directory are the official npm archives for OMP 19.2.1, revision `b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac`. Keep the archive bytes unchanged. [The copy manifest](copy-manifest.json) records source URLs, sizes and digests, including the six platform-specific native leaves. The leaves resolve from npm rather than Git; Docker and Electron consume the same pinned closure.

Root `patchedDependencies` applies the SDK patch to the vendored archive. The patch adds fork-owned modules under `src/ohpichamber/`. Agent Service imports those modules directly through `@oh-my-pi/pi-coding-agent/ohpichamber/*`.

- `model-mediation.ts` gates credential release, and `host-refusal.ts` handles candidate refusals without losing the Host's reason.
- `memory-mediation.ts` authorizes remote embeddings and extraction before minting credentials, pins the admitted endpoint, and keeps the remote gate closed on refusal. `redact-url.ts` removes credential-shaped URL path segments from logs and notices.
- `bash-execution.ts` owns the process-wide fail-closed Bash hook. `bash-job-events.ts` owns job observation, and `tool-command-policy.ts` resolves special commands to the implementation registered by the tool policy wrapper.
- `cleanse-host.ts` reuses the Host's existing session objects and authorizers. `settings-migrations.ts` preserves configured tool-command settings across key renames.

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

Use the old patch as the checklist for editing the new package under `$next`. Replay its OMP-owned hook calls and pass-through fields. Adapt fork modules only where the new SDK interfaces require it. Keep authorization ahead of execution or credential release, and preserve how children inherit Host policy. Retain the initial offline discovery option while the upstream archive still needs it.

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
bun test packages/web/server/lib/host/worker-operation-authorizer.test.js
bun run --cwd packages/agent-service type-check
bun run check
bun run --cwd packages/web build:server
bun run --cwd packages/electron prepare:agent-runtime
bun run --cwd packages/electron verify:agent-runtime
```

Run the three revert proofs in the isolated worktree. For each row, make only the listed edit in the installed copy under `$sdk/src` and set `file` and `selector` to the corresponding filename and test selector.

| `file` | Installed-copy edit | `selector` |
|---|---|---|
| `sdk.ts` | Remove the `createAgentSession` registry wrap that calls `mediateModelRegistry`. | `manual compact with its candidate provider.use denied sends nothing` |
| `ohpichamber/bash-execution.ts` | Disable the missing-authorizer throw in `authorizeBashExecutionOrThrow`. | `a Bash tool whose session has no authorizer fails closed` |
| `ohpichamber/memory-mediation.ts` | Remove the `authorizeEmbeddingUse` call in the remote embedding admission branch. | `memory embeddings with provider.use denied send nothing` |

```sh
test_file=packages/agent-service/src/worker/session-native.test.ts
rc=0
bun test "$test_file" -t "$selector" || rc=$?
cp "$work/verify/package/src/$file" "$sdk/src/$file"
diff -r "$work/verify/package/src" "$sdk/src"
test "$rc" -eq 1
bun test "$test_file" -t "$selector"
```

Save both test results and the empty restoration diff for each row. Check that each removed-hook run failed at the expected assertion, and that Electron reports the new OMP version ready.
