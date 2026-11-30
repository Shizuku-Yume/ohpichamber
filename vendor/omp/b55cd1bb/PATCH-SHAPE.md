# OMP 19.2.1 SDK patch shape, before and after the authorization removal

Counts are `+added/−removed` patch body lines per file (`diff` body rows only, no context or headers). Before: the 19.2.1 patch as landed by the OMP upgrade (`patch.patch` copy in the host-auth-removal study), +1100/−114 across 31 files. After: the regenerated patch in this directory, +541/−4 across 11 files, keeping only non-authorization behavior — Bash job observation, the xdev→commands settings migrations, the offline model-discovery pin, credential-shaped URL path redaction, and the GUI-worker settings governance (the `write` approval-mode soft pin, the single watcher seat, the session-start persisted-layers freeze, and the frozen soft-pin sync). The host-authorization layer (+910/−112 of the patch body, 698 of the 799 fork-owned lines) is gone; child sessions run as OMP builds them.

## OMP-owned files

| File | Before | After |
|---|---:|---:|
| `src/async/job-manager.ts` | +19/−0 | +19/−0 |
| `src/cleanse/agent.ts` | +17/−4 | — |
| `src/cleanse/checkers.ts` | +11/−2 | — |
| `src/cleanse/index.ts` | +22/−3 | — |
| `src/config/account-pools.ts` | +9/−0 | — |
| `src/config/registry.ts` | — | +5/−0 |
| `src/config/settings.ts` | +3/−0 | +168/−3 |
| `src/exec/tool-command-host.ts` | +2/−3 | — |
| `src/job-widgets/author.ts` | +6/−1 | — |
| `src/mnemopi/backend.ts` | +23/−71 | — |
| `src/sdk.ts` | +43/−2 | +9/−1 |
| `src/session/agent-session.ts` | +9/−1 | — |
| `src/session/model-controls.ts` | +5/−1 | — |
| `src/session/session-advisors.ts` | +27/−5 | — |
| `src/session/session-maintenance.ts` | +26/−13 | — |
| `src/session/turn-recovery.ts` | +20/−7 | — |
| `src/task/executor.ts` | +5/−0 | — |
| `src/task/persisted-revive.ts` | +15/−1 | — |
| `src/task/structured-subagent.ts` | +2/−0 | — |
| `src/tools/bash.ts` | +18/−0 | +16/−0 |
| `src/tools/settings.ts` | — | +5/−0 |
| `src/tools/index.ts` | +10/−0 | — |
| `src/utils/redact-url.ts` | +6/−0 | +6/−0 |
| `src/vibe/runtime.ts` | +3/−0 | — |
| **Total** | **+301/−114 (415 changed across 22 files)** | **+228/−4 (232 changed across 7 files)** |

## Fork-owned files

| File | Before | After |
|---|---:|---:|
| `src/ohpichamber/bash-execution.ts` | +43/−0 | — |
| `src/ohpichamber/bash-job-events.ts` | +47/−0 | +47/−0 |
| `src/ohpichamber/cleanse-host.ts` | +77/−0 | — |
| `src/ohpichamber/host-refusal.ts` | +56/−0 | — |
| `src/ohpichamber/memory-mediation.ts` | +262/−0 | — |
| `src/ohpichamber/model-mediation.ts` | +234/−0 | — |
| `src/ohpichamber/redact-url.ts` | +18/−0 | +18/−0 |
| `src/ohpichamber/session-settings.ts` | — | +212/−0 |
| `src/ohpichamber/settings-migrations.ts` | +36/−0 | +36/−0 |
| `src/ohpichamber/tool-command-policy.ts` | +26/−0 | — |
| **Total** | **+799/−0 (799 changed across 9 files)** | **+313/−0 (313 changed across 4 files)** |
