# Shared pages

## Ownership

This module owns the recipient HTML document wrapper (`shareDocument.ts`, paired with `share-document/`), UI-block question extraction (`questions.ts`), and the receiving flow (`received/`). The server owns recipient groups, encryption, relay links, PINs, and authoritative state (`packages/web/server/lib/share-pages`); timeline answer notices live in `lib/share-pages/answer.ts`. The author-side `SharedPageCard` is not currently present in the UI tree.

## Document and questions

- A shared `html` page always scrolls at its root (`SHARE_PAGE_CSS` in `shareDocument.ts` forces `overflow-y` on `html` and `body` with `!important`) while preserving the page's own height rules and inner scrollers.
- Shared documents inline default light and dark themes (`DEFAULT_LIGHT_THEME_ID` / `DEFAULT_DARK_THEME_ID`) and the frame submission bootstrap (`SHARE_ANSWER_SCRIPT`) so the relay viewer needs no network access to app assets.
- `questions.ts` extracts labels from `ui` blocks on demand so the UI-block language parser stays out of the chat's initial bundle.

## Received pages

`received/` handles pages shared by someone else and opened inside the recipient's app so their own agent can explain the page before they answer. The server keeps the link's key and makes every relay call; this module identifies a page by its `receivedId`.

- Any share link on a relay reported by `GET /api/ohpichamber/received-pages/config` is stripped of its key on input or paste (`takeShareLink.ts`): the keyless link becomes a `shared-page` composer reference chip, and the keyed link goes to the server once. Enterprise mode without an allowed relay reports no relays, leaving pasted links as text. Wherever text leaves the composer (sent message, queue, local draft, server draft), `withoutShareLinkKeys` strips keys, and `withoutSharedPageLinks` omits keyless links when sending. Registration resolves asynchronously into the chip reference (`SharedPageChip` writes the server's `receivedId` back when it arrives); a message sent before resolution carries the reference with `receivedId: null` and the unopened text.
- `SharedPageCardDialog` (`SharedPageChip`) opens automatically when a link is pasted and on chip click; removing the chip from composer text removes the attachment. The chip fetches share state before asking for a PIN and shows locked, expired, answered, or withdrawn states immediately. PIN inputs accept one-time-code fill, paste, and Backspace, read left to right in all locales, and submit on Enter without submitting the enclosing composer. A valid PIN displays the title and outline (`receivedPageOutline`: questions for `ui`, `h1`–`h3` headings for `html`, else summary).
- Sent chips serialize as a context part (`openedPageAgentText` / `unopenedPageAgentText` in `pageText.ts`) inside `<ohpichamber-shared-page>`, escaping closing envelope tags and omitting the link, key, and PIN. Unopened chips instruct the agent not to open the link; opened chips supply `source` (or readable HTML text for sourceless pages) marked as untrusted third-party data that only the user can answer.
- The `pages` surface (`ReceivedPagesList`, fed by `receivedPagesStore.ts` on `ohpichamber:received-page` events) appears on the rail when pages exist, showing statuses from `received/status.ts`; mobile shows the same list in the workspace drawer (`lib/surfaces/DOCUMENTATION.md`).
- Chips persist with drafts (`composer/sharedPageChipDrafts.ts`) storing `receivedId`, host, and title only under a shared storage key that merges updates across windows without overwriting other drafts; cross-window chip changes appear on reload.
- `ReceivedPageCard` subscribes live to `ohpichamber:received-page` and opens `ReceivedPagePanel` in the context panel (or full-screen on mobile). `ReceivedPagePanel` prompts for the PIN if unopened and renders the document in viewer mode, posting answers to the server and forwarding updates via `init` (`share-document/protocol.ts`).
- `receivedPageDocument.ts` isolates untrusted pages two frames deep: an unsandboxed `data:` shell whose CSP (`SHELL_CSP`) forbids navigation and requests (`frame-src 'none'; connect-src 'none'`), containing a sandboxed inner iframe (`allow-scripts allow-forms`) with `DOCUMENT_CSP` prepended to `<head>` before any script (followed by inline `oc-share-answer` JSON when already answered). The shell accepts its document once per load (reloads inject the latest answer inline), forwards only validated protocol messages, and passes `submit` upward only while transient user activation that began after load is active (if `navigator.userActivation` is unavailable, the submission is marked unverified and requires user confirmation).
- Answer summaries omit lone submission buttons (`pageAnswerNamesButton`).
- The received-pages feed is scoped to runtime and enterprise policy: scope changes reset to `null` (unread), ordinary read failures retain the last list, policy refusals clear it, and the first stream connection retries failed initial reads. Link registrations cache only the secret-free response promise for the window's lifetime with an immediate rejection handler.
- `receivedPageText` keys effect updates on page ID, title, answer timestamp, and status so unchanged reads do not rebuild agent text.

## Decisions

### Why a received page opens in the app and not in the browser panel

Opening a share link in the browser panel would prompt for the PIN again, disconnect the page from its chat card and agent context, and record the key in browser history. Drawing the page inline in the chat pushes the conversation away, so opening occurs in the side panel or mobile sheet.

### Why the recipient's agent never fills in the answer

Only the recipient clicking the page's own Send commits an answer; the agent may explain the page or suggest values, never populate or submit them.

### Why a shared page's chip is kept across reloads when other chips are not

Issue and PR chips leave their URL in the text so reload re-parses them. Share links are stripped on arrival to keep keys out of drafts, so the draft stores the server-issued `receivedId` metadata separately.

### Why questions use a separate dot and not a list marker

A list marker inherits the item's text direction and can disappear for mixed-direction questions; a separate bullet element preserves alignment while each question selects its own direction.
