# Shared pages

## Ownership

An agent's `ohpichamber_render` call with `share` sends a page by link and PIN through the relay, returning each recipient's response to the sharing session as a steered message. This module owns the server side: on-disk groups, crypto, signed relay calls, polling, delivery, card routes, and received pages.

- `render-page.js` (`../ohpichamber-control/`): validates the page, rejects `share` combined with `awaitAnswer` or `answerLater`, calls `createGroup`, and returns `{ title, shared: { recipients, expiresAt }, note }` without links or PINs so credentials never enter the transcript or model provider.
- `packages/ui`: builds and posts the self-contained HTML document and `source`; this module seals and uploads it without duplicating the UI renderer.
- Relay (`ohpichamber-website` `apps/relay`, `src/share/`): stores ciphertext, enforces expiry and PIN limits, and holds one answer slot.

## Files

- `expiry.ts`: two working days in local time, skipping weekends.
- `crypto.ts`: host side of the crypto contract in `apps/relay/src/share/viewer.ts`.
- `relay-client.ts`: availability, relay selection, request signing, `POST /p`, `POST /p/states`, `POST /p/:id/close`.
- `store.ts`: `<dataDir>/share-pages/<groupId>.json` and `<groupId>.html`.
- `runtime.ts`: groups, uploads, poller, delivery, cancellation.
- `routes.ts`: card routes and received-page routes.
- `received-link.ts`, `received-store.ts`, `received-runtime.ts`: received-page handling (*Receiving side*).

## Contract with the UI

Routes under UI auth at `/api/ohpichamber/sessions/:sessionId/share-pages/:callId`:

- `GET` -> `{ title, kind, expectAnswer, summary, expiresAt, documentState: preparing|ready, recipients: [{ recipientId, label, status: preparing|open|locked|answered|expired|cancelled|failed, link, pin, opens, answeredAt, answerSummary, error }] }`. `link` (`url#base64url(linkKey)`) and `pin` stay `null` until the recipient's relay share exists. Returns 403 `code: 'enterprise_mode'` when sharing is unavailable or the group's relay is disallowed.
- `POST .../document` `{ html, title, source }` (JSON up to 40 MB): seals `{ v: 1, title, html, source }` per recipient lacking a share (new or previously failed) and uploads it. `source` must be `{ format: 'ui', text }` or `{ format: 'html', text, summary }` (invalid shapes are omitted and ignored by the viewer). Returns 409 when no uploadable recipients remain or the share expired, 413 past the relay's 32 MiB ciphertext limit, and 403 `code: 'enterprise_mode'` when disallowed.
- `POST .../recipients/:recipientId/cancel`: withdraws that link (409 if already answered or expired).
- `GET .../preview` -> `{ html }`: local preview copy for the author.

Group updates broadcast on the control stream as `ohpichamber:share-page` `{ sessionId, callId }`.

## Invariants

- **Groups, credentials, and crypto:**
  - Group id hashes `(sessionId, callId)` so retries are idempotent and filename-safe. Each recipient gets a distinct 32-byte link key and uniform 6-digit PIN (rejection-sampled from 1 random word; iterating the word satisfies strict indexed-access checks).
  - Keys and PINs live only in `<groupId>.json` (`0600` in a `0700` directory) and `GET` responses; they are never logged, returned to tools, or sent to the relay (which receives ciphertext and `SHA-256(auth)` only).
  - Matches `viewer.ts`: 32-byte link key + UTF-8 PIN salt feed HKDF-SHA-256 (`ohpichamber-share-v1 auth` and `ohpichamber-share-v1 enc`). Blobs carry `0x01` + 12-byte IV + AES-256-GCM ciphertext/tag with separate document and answer AAD.
- **Expiry and uploads:**
  - Lifetime is two working days in server local time skipping Saturday/Sunday (Friday 17:00 -> Tuesday 17:00; weekend start -> Wednesday 00:00; holidays count as weekdays; DST counts elapsed hours; `expiresInHours` only shortens).
  - The 40 MB JSON limit supports 25 MB of inline images plus the renderer; sealed ciphertext must fit 32 MiB, and uploads refuse within 5 minutes of expiry.
  - First posted document is stored as the preview and reused by retries regardless of later posts. Uploads within a group run sequentially; one recipient failure marks that recipient `failed` without blocking others. Startup resumes `preparing` uploads from the stored document.
- **Polling, delivery, and cleanup:**
  - Poller batches `POST /p/states` (50 ids/request, 1/min per relay) while any share is `open`/`locked` or an answer is undelivered/unacked. Polls immediately on start, canonical hub connect, clock wake (15 s heartbeat >45 s late), and private relay control-socket `{ type: 'share-state', shareId }` (`../relay/host-client.js`). Local shares expire 8 days past deadline (relay keeps expired state 1 week).
  - Answers decrypt and save with a pre-minted `messageId` before delivery (`../ohpichamber-control/synthetic-delivery.js`, canonical send or `RUN_ACTIVE` steer; 409 and 404 count as delivered; 4 backoff attempts per poll, continuing across restarts). Failed saves roll back the recipient before delivery/ack so no duplicate `messageId` is minted. Admitted 2xx deliveries fire `onAnswerDelivered` -> `notifyShareAnswer` once, then close (ack) the relay share. Undecryptable answers mark the recipient `failed` and close.
  - `relay-client.ts` drops malformed state entries at the boundary. Cancel checks state first (taking any existing answer and returning 409), and every close (cancel/ack) collects any ciphertext submitted mid-race. Stale poll results cannot re-deliver a settled recipient. Embedded JSON escapes `<` inside the `ohpichamber-share-answer` envelope.
  - Both stores serialize atomic snapshot writes, move malformed files aside, block writes until a directory read succeeds, and keep retention cleanup errors from failing committed saves. Host signatures match `buildSharePayload` (method, path, body hash, metadata header); identity resets clear the cached signer, and `unavailable` state is ignored.
  - At most 100 groups remain on disk; oldest finished groups (every recipient answered+delivered, expired, cancelled, or failed) prune with their `.html`, never pruning active/undelivered or just-saved groups (card `GET` returns 404 afterwards while session messages stay).
- **Enterprise policy:** under enterprise mode (`isSharingAvailable`, `isRelayBaseAllowed`, `../enterprise-mode.js`), sharing requires a pinned relay; shares created on other relays stay on disk and answer 403 `enterprise_mode` on card routes (hiding the card) while already-accepted answers still deliver locally. Tool schema updates with managed config on policy change.

## Receiving side

Received links open via `packages/ui/src/components/chat/sharePages/received/` under UI auth at `/api/ohpichamber/received-pages`:

- `GET /config` -> `{ available, bases }`: allowed relay bases (never 403; `available: false` with `[]` in enterprise mode without a pinned relay).
- `POST /` `{ url }`: registers link and key immediately without contacting the relay (`400` `invalid_link` / `link_not_allowed`).
- `GET /` -> `{ pages }`: newest-first list across the server without `source` and with answer summary only (in enterprise mode, pinned relay only).
- `GET /:id`, `POST /:id/status` (502 on relay failure without mutating local state), `GET /:id/document` (`{ html }`, 404 until opened).
- `POST /:id/open` `{ pin }`: verifies PIN and decrypts (`pinRejected: true` + `attemptsLeft`, or `locked`/`expired`/`answered`/`cancelled` state).
- `POST /:id/answer` `{ data, summary }`: seals `{ v: 1, data, summary, submittedAt }` and submits (409 `code: page_<status>` if already answered, read-only, or closed on relay).

Record shape: `{ receivedId, host, status: open|locked|answered|expired|cancelled|missing, kind, wantsAnswer, expiresAt, attemptsLeft, opened, title, source, answer }`; updates broadcast as `ohpichamber:received-page` `{ receivedId }`.

Invariants:
- Allowed bases (`allowedReceiveBases`): `https://share.openchamber.dev` plus the configured sharing relay, or only the pinned relay in enterprise mode. Links must be `<base>/p/<22-char id>#<43 base64url chars>` over `https:` with no query or credentials; existing records on other relays remain usable outside enterprise mode and return 403 `enterprise_mode` inside it.
- Registration sets `receivedId` (hash of relay base + share id) immediately and may replace the link key only before opening. PINs are never saved: opening retains derived `auth` and AES key bytes (`deriveShareSecrets` / `deriveShareKeys`), never returned in responses.
- `<dataDir>/received-pages/<id>.json` (`0600` in `0700` dir) and `<id>.html` keep up to 100 records, pruning least recently touched.
- No relay call on either side follows redirects (`redirect: 'error'`), and 5xx/proxy/malformed bodies leave local state untouched. Local `answered` status persists even after the author's ack deletes the relay share.
- `source` text truncates at 200,000 characters on both sides; answer summaries truncate at 500 characters, and JSON data > 16,000 characters is refused.

## Decisions

- **Unchecked boundary inputs and guards:** HTTP bodies and tool fields stay unchecked until runtime guards (`isString` in `../shared/guards.js`, container body guard accepting objects/arrays with inherited property reads, `String` link coercion, local `ENOENT` guard matching objects/functions without requiring `Error`); `open` exposes decrypted bytes via a 200-only overload. Missing answer data fails delivery before posting.
- **POSIX-only mode assertion:** receiving tests assert `0600` bits only on POSIX because Windows reports `0666` regardless of ACLs, while still verifying stored secrets everywhere.
- **JSON-text share input:** tool input accepts JSON strings once alongside objects to accommodate model serialization while preserving usage errors.
- **Server-scoped receiving and proxy:** received pages span the server (links carry no folder) and route relay calls through the server because the relay sends no CORS headers, enterprise policy applies at host egress, and keys stay off client storage; derived secrets (`auth` + AES key) let answers submit days later without storing the raw PIN.
- **UI-built documents and steered delivery:** `packages/ui` builds the document to avoid duplicating the renderer; answers wake sessions via steered synthetic messages (`../dispatch-results/`, `../workflows/`) with `verified="false"` (no author/recipient accounts) and per-recipient links/PINs so answers stay distinct and immutable.
- **Short fixed expiry and no non-enterprise toggle:** two working days (shorten-only) avoids pending-answer management UI; sharing only occurs when the user copies and sends a link, so only enterprise mode gates availability (`../enterprise-mode.js`). Groups pin their creation relay origin; polling once a minute complements private-relay nudges since most installs lack a control socket.

## Runtime parity

- Web and desktop: `ohpichamber_render` (`render.page` + `share`) via OMP Host.
- Hosted and Capacitor mobile: sending card and receiving pages work through the connected server; phones open received pages full screen.
