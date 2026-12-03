# Managed OhPiChamber Agent Tools

## Purpose

This directory holds `callback-address.ts`, the same-machine rule shared with the repository credential helper. The managed agent tools are declared once in the Host tool table (`packages/agent-contract/src/host-tools.ts`): each row owns the tool name, its settings key, default enablement polarity, agent-exposed actions, and description. The worker schema (`packages/agent-service/src/host-action-protocol.ts`), the worker registration, the Host enablement push, the control-service allowlist, and the Settings rows all derive from that table, so a new tool or action cannot drift out of sync between the sides. Tools are dispatched by the same control service the CLI uses (`../ohpichamber-control/DOCUMENTATION.md`), so tool, UI, and CLI behavior share one owner.

The Agent Service worker (`packages/agent-service/src/worker/host-tool.ts`) registers these tools via `createHostToolController`:

- `ohpichamber` (`agentControlToolEnabled !== false`) — projects, models, sessions, pull request watches (`pr.watch`/`pr.unwatch`), timer/script/extension waits (`wait.*`), scheduled tasks, `file.open`, and the terminal panel (`terminal.list`/`terminal.read`, additionally gated by the profile-scoped `agentTerminalToolEnabled` preference inside the action itself).
- `web` (`agentWebToolEnabled !== false`) — in-app browser panel navigation, snapshots, interaction, capture, and resize.
- `ohpichamber_knowledge` (`agentKnowledgeToolEnabled !== false`) — project Notes, Todos, and Plans (`knowledge.list`, `knowledge.save`, `knowledge.delete`, `knowledge.show`).
- `notify` (`agentNotifyToolEnabled === true`, default off) — `notify.send` via `../notifications/emit-route.ts`.
- `ohpichamber_usage` (`agentUsageToolEnabled === true`, default off) — `usage.read` for configured providers.
- `ohpichamber_actions` (`agentActionsToolEnabled === true`, default off) — `actions.list`, `actions.run`, `actions.logs`, and `actions.stop` (`../ohpichamber-control/project-actions.ts`). A run belongs to the session that started it; runs owned by the user or another session can be read but never stopped or replaced.
- `ohpichamber_render` (`agentRenderToolEnabled !== false`) — `render.page` inline HTML or openui-lang page (`../ohpichamber-control/render-page.ts`). With `awaitAnswer`, it waits for the user's answer using `toolCallId` routing.
- `ohpichamber_secret` (`agentSecretToolEnabled !== false`) — `secret.run`, `secret.forget`, and `secret.request` (file mode disabled). `secret.run` requires an exact-command Bash approval receipt before execution.
- `ohpichamber_workflow` (`agentWorkflowToolEnabled !== false`) — multi-agent workflow actions (`workflow.run`, `check`, `status`, `result`, `stop`, `resume`, `save`, `list`).

Each tool accepts `{ action, input }`. The Host checks that the action belongs to that tool's allowlist, enforces its feature policy, and dispatches. Disallowed actions are refused before forwarding.

## Knowledge actions

`ohpichamber_knowledge` reads and mutates the project's Notes, Todos, and Plans (`../project-context/DOCUMENTATION.md`). A note or todo may belong to a plan (`planId`), and a todo may depend on other todos in the same plan (`dependsOn`). The control service refuses missing, cross-plan, out-of-plan, or cyclic dependencies; deleting a todo removes it from dependent todos' `dependsOn` lists. Replacing a note or plan passes `expected` (the last read text) and returns `409` on mismatch so concurrent edits are not overwritten. Turning `agentKnowledgeToolEnabled` off makes the control service refuse these actions with `403`.

## Runtime flow

1. The Agent Service worker registers each enabled tool with the session's captured scope (`{ sessionId, rootSessionId, workspaceId }`). On a completed `/btw` branch rekey, `rekey` updates the captured scope.
2. A call sends `worker.action.request` over the supervisor channel with `toolName`, `action`, `input`, `sessionId`, and (for `ohpichamber_render` / `ohpichamber_secret`) `toolCallId`.
3. `../host/host-action-channel.ts` validates the captured scope against the live session, enforces feature policy, and dispatches to the control service.
4. Cancelled turns propagate the worker's `AbortSignal` and `worker.action.cancel` to abort the Host action.
5. The CLI calls the same control service through `../ohpichamber-control/routes.ts`.

## Agent context budget

- Rules on when to act belong in the tool description head (not per-action descriptions, which are read only after choosing the tool, and not duplicated in session context). Action descriptions state what each action does and takes.
- Combination rules are enforced by the control service and returned as usage errors on invalid calls; per-action examples and repeated parameter schemas are omitted.
- Session dispatches never wait. Callers needing the answer set `returnResult`, which returns immediately with `resultDelivery.status: 'pending'` and delivers the final answer into the calling session on completion (`../dispatch-results/DOCUMENTATION.md`). `session.messages` reads available history following canonical cursors (`all` reads full history); `wait` is CLI-only.
- Optional switches (`worktree`, `pullRequest`, `goal`, `agent`, `variant`, `returnResult`) state their defaults and an "only when the user asks" rule. `pullRequest` creates a worktree from a project pull or merge request number (`../git/DOCUMENTATION.md`).

## Security invariants

- The Host binds an action request to the session scope it captured at worker
  start. A scope that no longer matches the live session is refused
  (`UNAUTHORIZED`), so a stale worker cannot act on another project.
- Inputs map to a fixed action allowlist per tool. There is no arbitrary CLI,
  shell, route, or URL forwarding.
- Session/worktree deletion and project-path registration are not exposed.
- A feature that is off is refused at the control service, not merely hidden
  from the model; hiding a tool does not authorize its action.
- `callback-address.js` keeps the same-machine rule the repository credential
  helper uses: a request reaches the server only from this machine, and the
  helper's own token is never persisted, logged, returned to the UI, or
  written into a generated file.

## Result contract

Control service HTTP/CLI calls (`../ohpichamber-control/routes.ts`) return `{ schemaVersion: 1, ok: true, action, data }` (or `ok: false` with `error`). In the Agent Service worker (`packages/agent-service/src/worker/host-tool.ts`), `ohpichamber_render`, `ohpichamber_secret`, and `ohpichamber_usage` publish `{ ok: true, schemaVersion: 1, action, ohpichamber: { schemaVersion: 1, ok: true, action, answer?, data } }`, `workflow.run` publishes `{ ok: true, action: 'workflow.run', data }`, and other tools return the plain action value; cancellation surfaces as a native tool error state.

## Runtime parity

- Web, Electron desktop, hosted mobile, and Capacitor mobile all call the same Host; tools run in the Host-owned Agent Service worker, never in the renderer or client runtime.
