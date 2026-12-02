# Pinned OMP 19.2.1 package inputs

The twelve core archives in this directory are the official npm archives for OMP 19.2.1, revision `b55cd1bb664d8ab46ddc77f2a34eb47555dbf1ac`. Keep the archive bytes unchanged. [The copy manifest](copy-manifest.json) records source URLs, sizes and digests, including the six platform-specific native leaves. The leaves resolve from npm rather than Git; Docker and Electron consume the same pinned closure.

Root `patchedDependencies` applies the SDK patch to the vendored archive. The patch is +541/−4 body lines across 11 files and keeps only non-authorization fork behavior: Bash job observation, settings migrations, the offline initial model-discovery pin, credential-shaped URL redaction, and the GUI-worker settings governance (the `write` approval-mode soft pin, the single watcher seat, the session-start persisted-layers freeze, and the frozen soft-pin sync). [PATCH-SHAPE.md](PATCH-SHAPE.md) records the per-file counts before and after the authorization removal. Fork-owned modules live under `src/ohpichamber/`; Agent Service imports them directly through `@oh-my-pi/pi-coding-agent/ohpichamber/*`.

- `bash-job-events.ts` owns the Bash job observation registry the shell projection consumes: `async/job-manager.ts` gains the `observeBashJobs`/`emitBashJobEvent` seam, and `tools/bash.ts` emits the started, output-chunk and finished events through it.
- `settings-migrations.ts` preserves explicitly configured tool-command settings across the legacy `xdev*` key renames; `config/settings.ts` runs the migration on load.
- `redact-url.ts` removes credential-shaped URL path segments from logs and notices; `utils/redact-url.ts` routes its redaction through it.
- `sdk.ts` accepts `initialModelRefreshStrategy`, the refresh strategy for the initial default-model discovery fallback only, so a worker session without network access does not pay an online refresh before its first prompt.
- `session-settings.ts` owns the GUI-worker settings governance: the `write` approval-mode soft pin (a runtime-only default that yields to every persisted layer and re-pins when a persisted mode is unset), the single watcher seat (`Settings.watchWith`/`releaseWatching` — one live session's instance receives the stat-poll reloads even when it is not the process-global singleton), and the session-start persisted-layers freeze (a watching session's reloads re-read nothing: the global layer is as agent-writable as the project layer — the default `write` mode writes `<agentDir>/config.yml` without a card — and the file cannot tell the user's Settings edit from an agent write, so every persisted layer stays exactly as the session started on it and a mid-session edit of `<agentDir>/config.yml`, `.omp/config.yml` or a `--config` overlay never loosens the running session). The user's Settings change still governs the next tool call: the Host replays it into the session in memory through the `catalog.settings.apply` worker operation — the file is only the write's persistence, never its delivery — and the frozen soft-pin sync inside `writeValue`/`unsetGlobalValue`/`writeEntry` keeps the `write` default settling and re-pinning on those in-memory writes exactly as the reload paths do everywhere else. `config/registry.ts` gains the `softPinDefault` definition field, `tools/settings.ts` declares it on `tools.approvalMode`, and `config/settings.ts` carries the hook calls.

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

Use the old patch as the checklist for editing the new package under `$next`. Replay its OMP-owned hook calls and pass-through fields; on an upgrade, diff each hook site against the new upstream file before copying it over, because upstream edits land exactly where the hooks sit:

- `async/job-manager.ts` — the `#bashJobObservers` registry with `observeBashJobs`/`hasBashJobObservers`/`emitBashJobEvent`. Watch for upstream gaining its own job-event or observer surface; the fork registry must stay the single emission path.
- `tools/bash.ts` — the started, output-chunk and finished `emitBashJobEvent` calls in the async execution path. Watch for upstream restructures of the background-job lifecycle (new spawn/teardown helpers, changed chunk streaming) that the emissions must follow.
- `config/settings.ts` — the largest hook surface: the `migrateToolCommandSettings(raw)` call in the load path, the `softPinDefault ?? default` lookup in `pinDefaultValue`, the watcher-seat gate in `startWatching`, `Settings.watchWith`/`releaseWatching` (which arm and release both pins beside the seat), the persisted-layers freeze in the reload path (`layers.global`/`layers.project`/`layers.configOverlay` restored to the instance's live objects when `persistedLayersSessionPin.armed(this)`), the save-path freeze in `#adoptSavedGlobal` (a seated instance never adopts the file-derived object the save re-read — the user's staged values are already in the live layer, and without the branch the save would smuggle every hostile key the file carries straight into the running session) — the freeze is in force from the seat onward, so even a hostile write that lands before the first watch-driven reload can never be adopted, and in-memory writes survive because they mutate the very objects the freeze restores, with the project-only pin as the unfrozen fallback — the strict reload itself must still run because it is the flush/serialization point for pending saves), the re-scope freeze in `reloadForCwd`, the `#syncFrozenSoftPins` calls in `writeValue`/`unsetGlobalValue`/`writeEntry` plus the helper itself and its `#frozenPinSyncActive` reentrancy guard, the `reapplyApprovalModePinAfterReload` loops in both reload paths, the `watcherSlot`/`projectLayerSessionPin`/`persistedLayersSessionPin` backing objects, and their reset in `resetSettingsForTest`. Watch for upstream changes to the layer-merge order, the pin/settle machinery, the watcher's poll loop, the write/save staging flow, or the reload/re-scope control flow — every hook keys off exact upstream structure.
- `config/registry.ts` — the `softPinDefault` field on `DefinitionBase`. Watch for upstream adding its own divergent-default or pin-default concept, which the fork hook should then ride instead.
- `tools/settings.ts` — the `softPinDefault: FORK_APPROVAL_MODE_DEFAULT` declaration on `cfgToolsApprovalMode`. Watch for upstream changing the `tools.approvalMode` enum values or its `yolo` default; the fork pin deliberately diverges from whatever upstream's default is.
- `sdk.ts` — the `initialModelRefreshStrategy` pass-through on session construction. Watch for upstream making the initial discovery refresh configurable itself or changing the `online-if-uncached` fallback, either of which retires the pin.
- `utils/redact-url.ts` — the credential-shaped path-segment redaction branch routed through `ohpichamber/redact-url.ts`. Watch for upstream adopting its own path redaction.

Adapt fork modules only where the new SDK interfaces require it. Format every edit the way upstream formats its own sources so regenerated patches carry no formatting noise, and retain the initial offline discovery option while the upstream archive still needs it.

```sh
git -C "$next" add -f -A src
git -C "$next" diff --cached --full-index --binary -- src > "$work/omp-sdk.patch"
tar -xzf "$NEXT_ARCHIVE" -C "$work/verify"
patch --dry-run --fuzz=0 -d "$work/verify/package" -p1 < "$work/omp-sdk.patch"
patch --fuzz=0 -d "$work/verify/package" -p1 < "$work/omp-sdk.patch"
diff -r "$next/src" "$work/verify/package/src"
```

Copy `$work/omp-sdk.patch` to the new `patchedDependencies` destination. Update the vendor pins, manifests and lockfile for the new archive, then run the frozen check from the repository root in an isolated environment with `HOME`, `OHPICHAMBER_DATA_DIR` and `OHPICHAMBER_DESKTOP_USER_DATA_DIR` set to disposable directories.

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

The installed SDK's recursive diff against the verification tree must be empty: the vendored archive plus the patch is exactly what runs. Run the ten revert proofs in the isolated worktree. For each row, make only the listed edit in the installed copy under `$sdk/src` and set `test_file`, `file` and `selector` to the row's values.

| `file` | Installed-copy edit | `test_file` | `selector` |
|---|---|---|---|
| `async/job-manager.ts` | Replace the `#bashJobObservers` registry with an inert implementation: `observeBashJobs` returns a no-op unsubscribe, `hasBashJobObservers` is false, `emitBashJobEvent` drops the event. | `packages/agent-service/src/worker/sdk-patch-hooks.test.ts` | `bash job observation` |
| `config/settings.ts` | Remove the `migrateToolCommandSettings(raw)` call from the settings load path. | `packages/agent-service/src/worker/settings-write.test.ts` | `tool command settings retain explicit legacy values` |
| `sdk.ts` | Restore the hardcoded `modelRegistry.refresh("online-if-uncached")`, dropping the `initialModelRefreshStrategy` fallback. | `packages/agent-service/src/worker/sdk-patch-hooks.test.ts` | `offline model-discovery pin` |
| `utils/redact-url.ts` | Remove the credential-shaped path-segment redaction branch. | `packages/agent-service/src/worker/sdk-patch-hooks.test.ts` | `url redaction` |
| `config/settings.ts` | Restore the `pinDefaultValue` lookup to `const value = setting.default;`, dropping the `softPinDefault` divergence. | `packages/agent-service/src/worker/session-native-approval.test.ts` | `default approval mode` |
| `config/settings.ts` | Neutralize the watcher seating and its effect — return early from `startWatching` — so the session instance never receives stat-poll reloads. (Reverting only the seat gate does not discriminate here: in a single-worker test the session instance is the process-global singleton upstream watches anyway. The seat is what guarantees the session instance — rather than whichever instance happens to be global — receives the reloads when several instances share the process.) | `packages/agent-service/src/worker/session-native-approval.test.ts` | `a catalog write of the approval mode` |
| `config/settings.ts` | Remove the persisted-layers freeze branch (`if (persistedLayersSessionPin.armed(this)) { … } else if (projectLayerSessionPin.armed(this)) layers.project = this.#project;`) from the reload path, restoring OMP's live layers. | `packages/agent-service/src/worker/session-native-approval.test.ts` | `a mid-session project-layer write` |
| `config/settings.ts` | Remove only the `persistedLayersSessionPin.armed(this)` freeze branch (keep the project-only fallback) — the pre-freeze state, where the global layer reloads live. | `packages/agent-service/src/worker/session-native-approval.test.ts` | `an agent write of yolo` |
| `config/settings.ts` | Remove both `reapplyApprovalModePinAfterReload` loops from the reload and re-scope paths. | `packages/agent-service/src/worker/session-native-approval.test.ts` | `unsetting a persisted mode` |
| `config/settings.ts` | Remove the `persistedLayersSessionPin.armed(this)` early return from `#adoptSavedGlobal`, restoring adoption of the file-derived object after every save. | `packages/agent-service/src/worker/sdk-patch-hooks.test.ts` | `save path never adopts` |

```sh
rc=0
bun test "$test_file" -t "$selector" || rc=$?
cp "$work/verify/package/src/$file" "$sdk/src/$file"
diff -r "$work/verify/package/src" "$sdk/src"
test "$rc" -eq 1
bun test "$test_file" -t "$selector"
```

Save both test results and the empty restoration diff for each row. Check that each removed-hook run failed at the expected assertion — the WorkerShell snapshot never carries the native background job, the legacy `xdev` keys read as defaults, the discovery-backed provider lands in `getDiscoveryFailures()`, the token-shaped path segment survives redaction, the unconfigured session reads `yolo` instead of the fork's `write` default, the live session never applies the catalog write, the mid-session hostile project write governs the session it should stay inert for, the agent-written global yolo reaches the session and the bash call runs with no card, the unset session never returns to `write` — and that Electron reports the new OMP version ready. Most approval-mode rows exercise the Host's in-memory delivery or a reload that never lands, so their failure shape is the test's 60-second budget expiring on the mode or card that never arrives rather than a plain assertion mismatch — except the soft-pin row, which fails fast on the `write`/`yolo` assertion before any prompt, and the persisted-freeze row, which fails fast when the silent bash execution surfaces. The selectors are substring matches of the test names in `sdk-patch-hooks.test.ts`, `settings-write.test.ts` and `session-native-approval.test.ts`.
