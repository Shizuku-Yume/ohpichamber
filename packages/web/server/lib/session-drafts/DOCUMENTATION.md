# Session drafts

Drafts of new sessions the user started and left before sending. The server
keeps them for every client, so a draft begun on the desktop shows in the
sidebar on the phone too and opens there with its attachments.

## Storage

- `session-drafts.json` in the OhPiChamber data directory: `{ version: 1,
  drafts }`, each draft with its id, directory, project id, optional target folder id, `lead: true` when it starts a lead, text, confirmed
  mentions, attachments and times. A file that does not parse as a store is a
  500, never an empty list.
- Attachment bytes live in `session-drafts/<draft id>/<attachment id>`. An
  attachment is `data` (bytes stored here, from the user's device) or `path`
  (a file on this server, attached by path, stored as the path only).
- Ids are letters, digits, `_`, `.` and `-`, so no id leaves the folder.
- At most 200 drafts, 20 attachments and 25 MB of attachment bytes per draft.

## Invariants

- Draft and attachment ids start with a letter or digit, excluding `.` and
  `..`, and destination paths are checked again before writing bytes. An id
  cannot escape the draft folder even if an earlier validator changes.
- Request limits account for base64's extra third of attachment size. Client
  responses expose server paths only for path attachments and omit the private
  storage location of uploaded bytes.
- A save decodes and measures every attachment before it writes the first one.
  Cleanup runs only after a successful save, so bytes written before a 400 or
  413 would stay on disk with no draft that owns them.
- The byte limit covers new and kept attachments together, in any order, and
  applies only to a save that adds bytes: a draft an older build stored over the
  limit still saves its text.

## Routes

- `GET /api/session-drafts`: every draft, without where the bytes live.
- `PUT /api/session-drafts/:id`: creates or replaces a draft. An attachment
  carries `dataUrl` when its bytes are new, `path` for a server file, or only
  its id to keep what the draft already holds; anything else is dropped, and
  files no longer listed are removed.
- `DELETE /api/session-drafts/:id`: removes the draft and its files.
- `GET /api/session-drafts/:id/attachments/:attachmentId`: a stored
  attachment's bytes.

Failures answer the Host problem shape (`application/problem+json`: `type`,
`title`, `status`, `detail`, `code`, `retryable`), with `detail` carrying the
message the client shows: 400 `INVALID_REQUEST` for malformed drafts, ids and
attachment data URLs, 404 `NOT_FOUND` for a missing attachment, 409 `CONFLICT`
at the 200-draft cap, 413 `PAYLOAD_TOO_LARGE` past the byte limit, and 500
`OPERATION_FAILED` for storage failures. A 500 `detail` is always the fixed
category sentence (`'Failed to read session drafts'`, `'Failed to save the
session draft'`, `'Failed to discard the session draft'`, `'Failed to read the
attachment'`), never the caught error text: filesystem error messages carry
private absolute paths. The raw error is logged once server-side through
`redactGitText` (`../git/redaction.ts`). The draft body is parsed with zod at
the route boundary (`parseBody` in `../shared/http-problem.ts`), so a malformed
body answers `400` with the precise invalid-input detail and `details.path`.

Writes are serialized (`routes.ts`), and each mutation that changes the store triggers `onChanged` to emit `ohpichamber:session-drafts-changed` to connected clients (`packages/ui/src/stores/useSessionDraftsStore.ts`, `packages/ui/src/components/session/sidebar/DOCUMENTATION.md`). If the change callback throws, the completed write remains saved and clients read it on their next load.
