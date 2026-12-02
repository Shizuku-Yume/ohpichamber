# Quota utilities

## Ownership

Shared quota helpers normalize provider JSON and format quota windows and result envelopes. Provider modules own HTTP requests and credential extraction. `contracts.ts` owns the data types.

## Invariants

- `asObject` accepts arrays and retains object identity (`value !== null && typeof value === 'object'`).
- `toNumber` accepts finite numbers and numeric strings (including blank strings as `0`).
- `toTimestamp` treats numeric zero as absent (`null`) and converts seconds below `1_000_000_000_000` to milliseconds; `normalizeTimestamp` accepts only numbers (including `0`) and scales seconds to milliseconds.
- `toUsageWindow` keeps `resetAt` as provided when absent (`undefined` or `null`), sets missing `windowSeconds` to `null`, omits falsy `valueLabel` / `value` / `credits`, and preserves `creditsUsed: 0`.
- `resolveWindowSeconds` and `durationToSeconds` return `null` for unsupported units or absent/zero durations.
- `readJsonFile` parses a JSON file via `z.json()` and returns `null` when missing, empty, or invalid.
- `formatMoney` and `formatCredits` return `null` for `null` or non-finite values.
