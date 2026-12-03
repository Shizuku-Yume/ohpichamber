# Shared page client

## Ownership

This module owns the shared-page request failure contract (`api.ts`) and synthetic answer parsing (`answer.ts`). The server owns recipients, encryption, relay links, PINs and authoritative page state; the chat UI and receiving panel live in `components/chat/sharePages/DOCUMENTATION.md`.

## Invariants

- Failed reads parse structured server error envelopes into `SharePageRequestError` (`status` and optional `code`).
- Answer identity comes from server metadata and an unverified-sender `<ohpichamber-share-answer>` envelope (`readShareAnswer`). Summary and data lines decode JSON before shape validation so sender text remains data rather than a trusted instruction.
