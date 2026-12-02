# Context Obligatory Messages

User-pinned messages are stored in `session.metadata.ohpichamber.context_obligatory_messages` as `{ id, createdAt, role, sessionID }` (written by the UI via a fresh-read metadata merge requiring an owner on new pins).

On canonical `session.compacted` events, `runtime.ts` skips non-root sessions (`rootSessionId !== sessionId`) before reading metadata, checks `context_obligatory_last_compaction_id` to avoid re-injecting the same compaction, pages `sessionService.history` (`limit=100`, up to 100 pages) to gather non-empty pinned message text sorted by `createdAt`, and bundles any pending pinned project knowledge (`../session-knowledge/DOCUMENTATION.md`) into one synthetic user context part sent via `sessionService.send` (using the latest assistant message's `providerId` and `modelId`, skipping if absent). Missing pinned messages are skipped without dropping the rest.

After a successful send, `persistContextCursor` merge-writes `context_obligatory_last_compaction_id` and clears the delivered project-knowledge signature in the same patch.

### Why forks start without inherited pins

Forks receive new session IDs, metadata records, and message IDs without a source-message ID map, so forks start without inherited `context_obligatory_messages`.
