# Shared page client

## Ownership

This module owns synthetic answer parsing (`answer.ts`); failed shared-page reads use the shared Host problem parser (`@/lib/hostProblem`). The server owns recipients, encryption, relay links, PINs and authoritative page state; the chat UI and receiving panel live in `components/chat/sharePages/DOCUMENTATION.md`.

## Invariants

- Answer identity comes from server metadata and an unverified-sender `<ohpichamber-share-answer>` envelope (`readShareAnswer`). Summary and data lines decode JSON before shape validation so sender text remains data rather than a trusted instruction.
