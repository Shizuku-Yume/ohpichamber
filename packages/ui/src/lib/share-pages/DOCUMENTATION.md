# Shared page client

## Ownership

This module owns the shared-page request failure contract (`api.ts`) and synthetic answer parsing (`answer.ts`). The server owns recipients, encryption, relay links, PINs and authoritative page state; the chat UI and receiving panel live in `components/chat/sharePages/DOCUMENTATION.md`.

## Invariants

- Failed reads parse structured server error envelopes into `SharePageRequestError` (`status` and optional `code`), and `isSharingTurnedOff` distinguishes enterprise refusal (`403`, `enterprise_mode`) from transport or other HTTP failures.
- Answer identity comes from server metadata and an unverified-sender `<openchamber-share-answer>` envelope (`readShareAnswer`). Summary and data lines decode JSON before shape validation so sender text remains data rather than a trusted instruction.
