# Process ownership

## Launch paths

Desktop's main process hosts `ohpichamber` in-process under Electron's
Node runtime. Its Git commands use Node `child_process` and `simple-git`, not
`Bun.spawn`.

| Owner | Children and workload | End of ownership |
|---|---|---|
| `web/server/lib/host/agent-service-supervisor.ts` | Supervised Bun Agent Service process (`packages/agent-service/src/index.ts`) | Host close or backend shutdown terminates the supervisor and child service processes. |
| Bun Workers | Agent execution, tools, MCP, and workspace catalogs | Worker processes run under Bun scoped to workspace cwd; termination on session deletion or backend stop. |
| `web/server/lib/git/` (process spawning in `git-exec.ts`; reads in `status.ts`/`diff.ts`/`branches.ts`; mutations across `worktree-*.ts` and `mutation-queue.ts`) | Git status, diff, branch and worktree reads plus explicit mutations | Command completion. Status includes several subprocesses and runs at most once per directory at a time (see the git module documentation); branch discovery can contact remotes. Git never waits on a terminal prompt: `GIT_TERMINAL_PROMPT=0` makes an unanswerable credential prompt fail instead of holding a hidden console open. These commands are independent of the selected terminal shell. |
| `web/server/lib/fs/` | `git check-ignore` during file listing and search (unused stderr discarded at spawn); explicit background exec jobs | Ignore checks finish with the command. Exec jobs have their own deadline. |
| `web/server/lib/terminal/runtime.ts` | `node-pty` on Electron, with ConPTY on Windows; interactive shells and command-mode project actions | Exit, explicit close, force-kill, idle cleanup, or backend shutdown. Pending creates and restarts retain ownership until cleanup finishes. |
| `electron/main.mjs` | In-process backend and native SSH lifecycle | Quit, relaunch, and update installation await backend cleanup (`stopEmbeddedServer()`). On Windows, managed teardown runs process-tree termination before root termination. |

Git refreshes also follow completed agent tools, visible repository views, and
sidebar status requests. Client-side coalescing does not own server subprocess
lifetime. Worktree topology observation uses ordinary status/list requests,
not a separate filesystem watcher or polling process.

## Validation limits

Windows 10/11 ConPTY handle release, console visibility, and Git-for-Windows parentage under long-running agent workloads have not been verified on a native Windows runtime.
