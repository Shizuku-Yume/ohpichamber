# Permission Auto-Accept Runtime

This module owns the authoritative Host-side per-session permission policy (`ask`, `safety`, `auto`) and the seam the Agent Service uses to answer tool execution approvals without prompting the user. `contracts.ts` defines the Host policy callbacks, parent lookup, and policy-change notifications.

## Modes

- `ask`: every tool execution request waits for the user.
- `safety`: the Host safety net (`routingRuntime.evaluatePermission`, Jev) decides. Only an `accept` verdict approves the request; `hold`, a missing classifier, a timeout, and errors leave the card on screen.
- `auto`: tool execution requests are approved immediately.

An explicit workspace or session deny always wins: it rejects at request time and is re-checked immediately before every programmatic approval, including after an asynchronous safety verdict.

## Which approvals participate

Only tool execution approvals marked `permissionRequest: true` by the Agent Service's native ACP permission gate or native approval extension (`approveBash`, `ui.approve`, observed `ui.select`) participate. Questions, plan review, unobserved `ui.select`, and `confirm`/`input`/`askDialog` never enter this path.

## State and persistence

Policy state lives under the `permissionAutoAccept` settings key:

```json
{ "permissionAutoAccept": { "sessions": { "ses_root_1": "auto", "ses_root_2": "safety" }, "revision": 3 } }
```

Boolean entries (`true`/`false`) convert on first read (`true` becomes `safety` when the legacy global safety net was enabled, otherwise `auto`). Writes are serialized and increment `revision`.

## Inheritance and defaults

- A session's mode is the nearest explicit mode in its `parentSessionId` lineage (its own first; forks and subagents inherit their ancestor's).
- A lineage with no explicit mode that reaches a confirmed root follows the current `permissionDefaultMode` (default `ask`), read on every resolution and never written into the policy. Changing the default therefore applies at once to every session nobody set by hand; `onPermissionDefaultModeChanged` (settings runtime) posts `POST /internal/permission-mode/reconsider` so approvals already waiting are answered again.
- An unknown parent (failed or missing lineage lookup), a lineage cycle, or an unreadable policy resolves to `ask` without caching a root, so a transient failure cannot block inheritance or grant a mode.

## Supervisor seam (`host-channel.ts`)

Because the supervisor is constructed before this runtime, `host-channel.ts` registers the runtime after construction (`registerHostPermissionRuntime`) and exposes `resolveHostPermissionMode` and `evaluateHostPermission`. Before registration and on any thrown error, queries fail closed (`mode: 'ask'`, `null` evaluation).

## Routes and events

- `GET /api/permission-auto-accept` returns `{ sessions, modes, revision }`, where `modes` holds the typed modes and `sessions` provides the boolean compatibility map (`isAutoAnsweringMode`).
- `PUT /api/permission-auto-accept/sessions/:sessionId` takes `{ mode, directory? }` (or `{ enabled }` for boolean compatibility), persists the write, broadcasts `ohpichamber:permission-auto-accept.updated`, and pushes the mode to the Agent Service (`POST /internal/sessions/:sessionId/permission-mode`) so waiting approvals are reconsidered. Invalid modes return `400`.

Events published:

- `ohpichamber:permission-auto-accept.updated` — `{ sessions, modes, revision }`.
- `ohpichamber:permission-auto-accept.left-for-user` — `{ permissionId, sessionId, directory }`, emitted once per held safety request so the UI can explain why an approval card appeared.

These routes use normal authenticated runtime auth and must never be added to browser URL-token allowlists.

## UI ownership

`packages/ui/src/stores/permissionStore.ts` renders a projection of server policy and pending requests without persisting an independent policy. The composer's shield button cycles `ask -> safety -> auto`, skipping `safety` while no classification provider is available (a `safety` session then behaves as `ask`).

Permission mode answers prompts; `tools.approvalMode` (OMP worker setting, default `write`, exposed in Settings → Sessions beside the default permission mode) decides which tools prompt.

## Tests

`runtime.test.js` covers restart persistence, legacy boolean conversion, the live default for sessions without an explicit mode, explicit overrides, ancestor inheritance, and notification outcomes.
