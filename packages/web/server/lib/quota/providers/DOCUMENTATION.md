# Quota providers

## Ownership

This folder owns the built-in quota readers and registry. `../utils` owns shared formatting and result construction; `../credentials/contracts.ts` defines `CredentialJson` and legacy provider credential types while runtime credentials resolve through Agent Service `AuthStorage`. `../native.ts` owns the native-backed entries (`claude`, `codex`, `github-copilot`, `github-copilot-addon`, `cursor`, `xai`, `cline-pass`, `hyper`, `zai-coding-plan`, `minimax-coding-plan`), which read canonical OMP usage reports instead of scraping directly. `zai-gift-reset.ts` keeps only the z.ai gift-reset listing and activation OMP does not implement.
## Invariants

- File JSON and decoded payloads are untrusted; object checks (`asObject`) accept arrays and string checks (`asNonEmptyString`) trim and reject blanks.
- MiniMax `base_resp` status `0` is success; `1004` reports that MiniMax does not share limits for this key; other failures keep the supplied message.
- `pickChatModel` throws `m.model_name.toLowerCase is not a function` when a truthy non-string `model_name` reaches the text-model match; `fetchQuota` surfaces that error message to the caller.
- Registry lookup uses `Object.entries` / `Object.hasOwn` so prototype property names stay unsupported. Configuration failures skip only the failing provider, and `pendingFetches` coalesces concurrent reads by request key until the tracked promise settles.
- DeepInfra interprets a negative `stripe_balance` as spendable credits and a positive balance as money owed.
- `openai.ts` stays outside the dispatcher's registered provider map as an internal parsing helper.
