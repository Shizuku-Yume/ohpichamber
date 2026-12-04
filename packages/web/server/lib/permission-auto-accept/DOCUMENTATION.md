# Permission Auto-Accept Runtime

This module owns the authoritative Host-side per-session permission policy (`ask`, `auto`) and the seam the Agent Service uses to answer tool execution approvals without prompting the user. `contracts.ts` defines the Host policy callbacks, parent lookup, and policy-change notifications.

## Modes

- `ask`: every tool execution request waits for the user.
- `auto`: tool execution requests are approved immediately.

An explicit workspace or session deny always wins: it rejects at request time and is re-checked immediately before every programmatic approval.

## Which approvals participate

Only tool execution approvals marked `permissionRequest: true` by the Agent Service's native ACP permission gate or native approval extension (`approveBash`, `ui.approve`, observed `ui.select`) participate. Questions, plan review, unobserved `ui.select`, and `confirm`/`input`/`askDialog` never enter this path.

## State and persistence

Policy state lives under the `permissionAutoAccept` settings key:

```json
{ "permissionAutoAccept": { "sessions": { "ses_root_1": "auto", "ses_root_2": "ask" }, "revision": 3 } }
```

Boolean entries (`true`/`false`) convert on first read (`true` becomes `auto`, `false` becomes `ask`). A stored `safety` entry — the retired mode — reads as `ask` through `migratePermissionMode`, both here and in the settings sanitizer. Writes are serialized and increment `revision`.

## Inheritance and defaults

- A session's mode is the nearest explicit mode in its `parentSessionId` lineage (its own first; forks and subagents inherit their ancestor's).
- A lineage with no explicit mode that reaches a confirmed root follows the current `permissionDefaultMode` (default `ask`), read on every resolution and never written into the policy. Changing the default therefore applies at once to every session nobody set by hand; `onPermissionDefaultModeChanged` (settings runtime) posts `POST /internal/permission-mode/reconsider` so approvals already waiting are answered again.
- An unknown parent (failed or missing lineage lookup), a lineage cycle, or an unreadable policy resolves to `ask` without caching a root, so a transient failure cannot block inheritance or grant a mode.

## Supervisor seam (`host-channel.ts`)

Because the supervisor is constructed before this runtime, `host-channel.ts` registers the runtime after construction (`registerHostPermissionRuntime`) and exposes `resolveHostPermissionMode`. Before registration and on any thrown error, queries fail closed (`mode: 'ask'`). The worker auto-answers every `auto` request itself, so the Host never evaluates a classifier: `isPermissionAutoAnswered` is exactly "the resolved mode is `auto`".

## Routes and events

- `GET /api/permission-auto-accept` returns `{ sessions, modes, revision }`, where `modes` holds the typed modes and `sessions` provides the boolean compatibility map (`isAutoAnsweringMode`).
- `PUT /api/permission-auto-accept/sessions/:sessionId` takes `{ mode, directory? }` (or `{ enabled }` for boolean compatibility), persists the write, broadcasts `ohpichamber:permission-auto-accept.updated`, and pushes the mode to the Agent Service (`POST /internal/sessions/:sessionId/permission-mode`) so waiting approvals are reconsidered. Error responses use the shared `application/problem+json` Host problem shape (`../shared/http-problem.ts`): an invalid mode answers `400 INVALID_REQUEST` with the validation sentence in `detail`; an unexpected load or persist failure answers `500 OPERATION_FAILED` with a fixed category sentence (the caught error goes to the server log, never the body).

Events published:

- `ohpichamber:permission-auto-accept.updated` — `{ sessions, modes, revision }`.

The retired safety net's `ohpichamber:permission-auto-accept.left-for-user` event is gone with the mode.

These routes use normal authenticated runtime auth and must never be added to browser URL-token allowlists.

## UI ownership

`packages/ui/src/stores/permissionStore.ts` renders a projection of server policy and pending requests without persisting an independent policy. The composer's shield button cycles `ask -> auto`.

Permission mode answers prompts; `tools.approvalMode` (OMP worker setting, default `write`, exposed in Settings → Sessions beside the default permission mode) decides which tools prompt.

## Tests

`runtime.test.js` covers restart persistence, legacy boolean conversion, the stored-`safety`-reads-as-`ask` migration, the live default for sessions without an explicit mode, explicit overrides, ancestor inheritance, and notification outcomes.
