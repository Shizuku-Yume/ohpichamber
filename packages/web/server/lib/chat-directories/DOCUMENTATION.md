# Chat directory cleanup

## Ownership

Removes generated managed chat folders after confirmed Host session deletions. `scheduled-tasks/chats-scope.js` and the shared UI own creation; filesystem routes serve explicit file ops and draft rollback.

Constructed with the Host's Canonical event hub before session observers start (`10_000` ms read timeout). Shutdown detaches subscriptions and aborts pending cleanup before stopping the Agent Service.

## Invariants

- **Single Host authority:** Only the current Host owner token authorizes cleanup. An unavailable owner, owner change, or isolated-space event invalidates cached directories and pending cleanup.
- **Canonical scope & inventory:** Snapshots and full session updates resolve directories through matching Host scopes (`projectId`, `workspaceId`, `rootSessionId`), never agent-supplied paths or parent-directory guesses. The native session service provides complete global inventory (including archived roots, forks, and subagents); any inventory error or mismatched scope blocks removal. Sessions seen on events during inventory but missing from it are probed individually and dropped only on `SESSION_NOT_FOUND`.
- **Stream & mutation gating:** Removal requires a connected host stream and a complete inventory read taken after that connection. Stream loss or concurrent session mutations invalidate in-flight authority and force a fresh read (cascading deletions share one pending read).
- **Reference checks:** Any remaining session at the folder or any lexical/realpath descendant keeps the folder; unreadable references keep cleanup pending. Deleting the last session in a nested directory reclaims its generated chat folder.
- **Path eligibility & symlinks:** Only generated `YYYY-MM-DD/session-<uuid|digits-alnum>` directories under configured/legacy chats roots are eligible. Shared roots, date buckets, and symlinked date/session folders stay untouched (configured root symlinks are resolved first).
- **Atomic quarantine removal:** Before reading references, cleanup captures exact `dev`/`ino` (`bigint` `lstat`) for both the folder and its parent. A replacement at either path stays untouched. Eligible folders are atomically renamed into a private `.reclaiming-<id>` quarantine under the chats root, verified by `dev`/`ino`, and deleted only after a second clean inventory check under unchanged authority. Any reference, stream loss, owner change, shutdown, or check failure restores the folder via `mkdir` + rename onto an empty slot (leaving it in `.reclaiming-*` and logging its path if the original name was reused). Busy/locked quarantines (e.g. Windows) are logged and retried by quarantine path on the next pass.
- **Failure & lifecycle:** Failed initial inspection discards the candidate; once identity is captured, transient read/removal failures retain the candidate in memory until resolved or server exit (pending cleanup is not persisted).
- **Boundary validation:** Canonical inventory, snapshot, and event payloads are schema-validated before granting removal authority; non-null error codes preserve inherited properties without assuming `Error` instances.
