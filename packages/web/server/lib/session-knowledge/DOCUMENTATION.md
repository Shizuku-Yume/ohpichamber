# Session Knowledge

Tracks each session's pinned project notes and plans, and whether the current revision of those pins has been delivered.

Memory and session-linking are not part of prompt knowledge: `buildKnowledgeText` emits only user pins and plans.

## Ownership

Knowledge resolution runs in the Host rather than the UI so non-UI prompt paths (scheduled tasks and dispatched sessions) receive pinned context, and delivery signatures live with session metadata across tab closes and compactions. The UI reads `/api/session-knowledge/summary` and writes pins via `POST /api/session-knowledge/pin`. Pin writes fail in the Host problem shape (`application/problem+json`): 400 `INVALID_REQUEST` for a malformed body, 500 `OPERATION_FAILED` with the underlying message in `detail`.
## The contract

`session.metadata.ohpichamber.project_context_pins` owns the note and plan ids
attached to that session. Pins never come from project-wide note or plan state.
A new-session draft passes its pins into this metadata when its first message
creates the session.

Directories beneath the managed `~/.config/ohpichamber/chats` root resolve to that root before project context is read. Every ordinary chat therefore shares one Chats knowledge owner instead of creating an unreachable context store for each dated session directory.

`session.metadata.ohpichamber.knowledge_context_delivered` holds the signature
of what the session is carrying. It lives with the session, so it survives the
tab closing and is visible to every sender, including the ones with no tab.

The signature covers content revisions of the pins, not just identity: editing a
pinned note must re-send it, not merely renaming one. With no pins the signature
and the text are empty, so session linking cannot create an otherwise empty
delivery.

## Three moments, one delivery

| Moment | Delivery |
|---|---|
| A message from the UI | the Host attaches the pending pins to that prompt |
| A scheduled task or a session the agent dispatched | the same Host delivery path attaches the pending pins |
| After compaction | the `context-obligatory` turn carries the pins again, alongside the user's pinned messages |

All three moments share the same Host-owned resolution and delivered signature;
the UI never assembles, attaches or reports the block.

The Agent Service renders attached context and pins as a hidden user-text part, and this module tracks the delivered signature.

## What the block carries

- Pinned notes and pinned plan bodies (`buildPinnedBlock`). A plan whose markdown cannot be read is marked `(plan content unavailable)` rather than dropped.
- Memory indexes and tool guidance are excluded from `buildKnowledgeText`; it carries only user pins.

## Failure behaviour

Nothing here may fail a send: callers treat errors as an empty block. Unreadable plans are marked inline, and project context load failures send no pins rather than failing the send. Pinned text is cut at 8,000 characters (`…\n\n(truncated)` plus `(project knowledge truncated)`).

Callers call `recordDelivered` only after the send is accepted so a failed send does not mark undelivered context as sent.

## Where memory lives

Long-term memory is owned by `packages/agent-service` (`../agent-memory/DOCUMENTATION.md`), not here. Pinned notes and plans stay scoped to the session that pinned them.
