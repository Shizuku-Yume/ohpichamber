# Quota Module Documentation

## Purpose
This module fetches provider quota windows and credit balances for the web server runtime and Settings Usage page. Token analytics, costs, TTFT, tok/s, and error rates come from `GET /api/agent/v1/usage`.

## Native-backed providers

Providers covered by OMP usage probes (`claude`, `codex`, `github-copilot`, `github-copilot-addon`, `cursor`, `xai`, `cline-pass`, `hyper`, `zai-coding-plan`, `minimax-coding-plan`) have no Host scraper. `fetchQuota` calls `createNativeUsageReader` (`POST /internal/usage` with a 60s window and provider filter) and `nativeReportsToProviderResult` maps the report into this module's response contract. Workspace catalog selection still gates whether a provider is configured, without resolving the secret in Host (OMP's probe reads its own credential store).

- **Window keys:** Provider-wide windows key on duration labels (`5h`, `weekly`, `30d`). Collisions within the same bucket disambiguate with the amount unit (`5h-requests`, `5h-credits`), falling back to limit id. Model- or tier-scoped limits map under `usage.models`. Reset-credit counts render in the Usage page's native account section rather than the window list.
- **Multi-account precedence:** Selected native provider reports come first, ordered by `fetchedAt` descending so duplicate limit ids resolve deterministically to the freshest report.
- **Atomic failure:** If any requested native provider read fails, `createNativeUsageReader` fails the whole read so partial data does not mask an outage.
- **z.ai gift resets:** `zai-coding-plan` enriches successful native answers with `customer-package-reset/list` via `providers/zai-gift-reset.ts`, attaching each discovered gift to one window per reset type (preferring token-metered windows). A gift list failure or empty list leaves the quota response intact. This is the only Host-side vendor read for a native-backed provider.

Google and Antigravity quota scraping is absent (`cloudcode-pa.googleapis.com/v1internal` with the Antigravity OAuth client violates Google Antigravity ToS); `/api/quota/google` returns `Unsupported provider`.

Other probe-backed providers handled outside `createNativeQuotaProvider`:

- `kimi-for-coding` keeps its Host scraper because the `kimi-code` probe is OAuth-only, while the scraper also covers API-key accounts and Moonshot balance fallback.
- `ollama-cloud` keeps its Host scraper (`https://ollama.com/api/balance` and `https://ollama.com/api/me`) for API-key accounts because the native probe reports empty limits.

Node server entrypoints apply `../network-defaults.ts` before serving requests (5s connection timeout without changing address-family selection).
## Entrypoints and structure
- `packages/web/server/lib/quota/index.ts`: public entrypoint re-exporting dispatcher and provider fetchers.
- `packages/web/server/lib/quota/routes.ts`: Express route registration (`registerQuotaRoutes`).
- `packages/web/server/lib/quota/providers/index.ts`: provider registry, configured-provider filter, and coalescing dispatcher.
- `packages/web/server/lib/quota/native.ts`: native OMP usage reader (`createNativeUsageReader`), report conversion (`nativeReportsToProviderResult`), native provider factory (`createNativeQuotaProvider`), and `NATIVE_QUOTA_PROVIDERS`.
- `packages/web/server/lib/quota/providers/selected-credential.ts`: credential extraction (`credentialAccessToken`, `credentialRefreshToken`, `credentialExpiresAt`) and context validation (`requireSelectedCredential`).
- `packages/web/server/lib/quota/providers/zai-gift-reset.ts`: z.ai gift-reset listing and activation.
- `packages/web/server/lib/quota/utils/`: shared formatting and transform helpers.

## Credential architecture and resolution flow

`selected-usage.ts` supplies the control service's `usage.read` loader using the same catalog selectors and private resolver as the HTTP routes, scoped to the calling workspace and agent directory. A missing selected record is unconfigured; catalog, scope, and resolution failures remain errors. `listUsagePageProviders` returns built-in Usage page cards, excluding `github-copilot-addon`.

Live quota fetches resolve provider credentials dynamically from the workspace context:
1. **Request context:**
   Routes accept request context (`workspaceId`, `agentDirectoryId`, optional `providerId`, optional `credentialRef`) from query parameters or request body.
2. **Catalog selection:**
   Host `private-credential.ts` (`createCatalogCredentialSelections`) validates the workspace scope via Host `resolveWorkspaceScope`, queries the workspace provider catalog from Agent Service (`GET /api/agent/v1/workspaces/:workspaceId/providers`), and maps native provider IDs to logical quota IDs using `QUOTA_PROVIDER_RELATIONS`:
   - `anthropic` (method `oauth`) -> `claude`
   - `openai-codex` (method `oauth`) -> `codex`
   - `github-copilot` -> `github-copilot-addon` (and `github-copilot` directly)
   - `charm-hyper` -> `hyper`
   - `zai` -> `zai-coding-plan`
   - `zhipu-coding-plan` -> `zhipuai-coding-plan`
   - `kimi-code` -> `kimi-for-coding`
   - `nanogpt` -> `nano-gpt`
   - `minimax-code` -> `minimax-coding-plan`
   - `minimax-code-cn` -> `minimax-cn-coding-plan`
   - `wafer-serverless` -> `wafer`
   - `xai-oauth` (method `oauth`) -> `xai`
   - Native providers without an explicit alias mapping retain their native `providerId` (for example, `cline-pass`, `cursor`, `deepinfra`, `deepseek`, `openrouter`, `neuralwatt`, `kilo`, `zenmux`).
   Selections are filtered against `listConfiguredQuotaProviders` in `providers/index.ts`.
3. **Secret resolution:**
   `fetchQuotaForProvider` invokes `requireSelectedCredential({ ...selection, purpose: 'quota', resolveCredential })` in `providers/selected-credential.ts`. Host `resolveCredential` calls the Agent Service internal endpoint `POST /internal/workspaces/:workspaceId/credentials/resolve`. A missing selected record (`CREDENTIAL_UNAVAILABLE`) becomes an unconfigured result; every other resolution failure keeps the provider configured and returns a sanitized error.
4. **Agent Service storage owner:**
   The dedicated Bun Agent Service worker owns `AuthStorage` and `NativeCredentials`:
   - API key credentials: command-backed credentials (`!`) are rejected with 422; keys are resolved via `resolveConfigValue(credential.key)`.
   - OAuth credentials: fresh access tokens are retrieved via `AuthStorage.oauth.accessById`, which handles OAuth token refresh automatically.
5. **Secret boundary:**
   Resolved credential material remains private to server memory and is never returned in HTTP responses to the browser.

## Change events

Extension usage providers come from the extension catalog; committed lifecycle writes to an extension declaring `contributes.quota` emit `ohpichamber:quota-providers-changed` (`{ providerId: 'ext-<guestId>' }`) validated against `quotaProvidersChangedPropertiesSchema` in `extension-registry.ts`. Built-in logical provider ids (`{ providerId: 'claude' }`, etc.) emit the same event when a committed canonical provider write (`quotaMutation` in `packages/web/server/lib/host/canonical-routes.ts`) changes account selection, OAuth authentication, provider configuration, deletion, or credentials. Failed writes and incomplete OAuth flows emit nothing. `packages/ui/src/lib/quota/extensionProviders.ts` mirrors the schema; `extension-registry-events.test.js` covers parity and emission.

## Supported provider IDs (dispatcher)

Registered in `packages/web/server/lib/quota/providers/index.ts` and dispatchable via `fetchQuotaForProvider(providerId)`:

| Provider ID | Display name | Module | Credential source & authority |
| --- | --- | --- | --- |
| `claude` | Claude | native (`anthropic` probe) | Canonical usage report for `anthropic`. |
| `cline-pass` | ClinePass | native (`cline-pass` probe) | Canonical usage report for `cline-pass`. |
| `codex` | Codex | native (`openai-codex` probe) | Canonical usage report for `openai-codex`. |
| `cursor` | Cursor | native (`cursor` probe) | Canonical usage report for `cursor`. |
| `deepinfra` | DeepInfra | `providers/deepinfra.ts` | Selected API key via Agent Service `AuthStorage`. |
| `deepseek` | DeepSeek | `providers/deepseek.ts` | Selected API key via Agent Service `AuthStorage`. |
| `exe-dev` | exe.dev | `providers/exe-dev.ts` | Unsupported for selected credential quota (`isConfigured: () => false`). |
| `hyper` | Charm Hyper | native (`charm-hyper` probe) | Canonical usage report for `charm-hyper`. |
| `zai-coding-plan` | z.ai | native (`zai` probe) + `providers/zai-gift-reset.ts` | Canonical usage report for `zai`; gift-reset activation stays Host-only. |
| `zhipuai-coding-plan` | Zhipu AI Coding Plan | `providers/zhipuai-coding-plan.ts` | Native provider `zhipu-coding-plan`, API key via Agent Service `AuthStorage`. |
| `kimi-for-coding` | Kimi for Coding | `providers/kimi.ts` | Native provider `kimi-code`, API key via Agent Service `AuthStorage`. Falls back to Moonshot balance on 401/403. |
| `openrouter` | OpenRouter | `providers/openrouter.ts` | Selected API key via Agent Service `AuthStorage`. Fixed endpoint `https://openrouter.ai/api/v1/key`. |
| `nano-gpt` | NanoGPT | `providers/nanogpt.ts` | Native provider `nanogpt`, API key via Agent Service `AuthStorage`. |
| `github-copilot` | GitHub Copilot | native (`github-copilot` probe) | Canonical usage report for `github-copilot`. |
| `github-copilot-addon` | GitHub Copilot Add-on | native (`github-copilot` probe) | Canonical usage report for `github-copilot`. |
| `minimax-coding-plan` | MiniMax Coding Plan (minimax.io) | native (`minimax-code` probe) | Canonical usage report for `minimax-code`. |
| `minimax-cn-coding-plan` | MiniMax Coding Plan (minimaxi.com) | `providers/minimax-cn-coding-plan.ts` / `providers/minimax-shared.ts` | Native provider `minimax-code-cn`, API key via Agent Service `AuthStorage`. |
| `ollama-cloud` | Ollama Cloud | `providers/ollama-cloud.ts` | Selected API key via Agent Service `AuthStorage` (`https://ollama.com/api/balance`, `/api/me`). |
| `wafer` | Wafer.ai | `providers/wafer.ts` | Native provider `wafer-serverless`, API key via Agent Service `AuthStorage`. |
| `neuralwatt` | NeuralWatt | `providers/neuralwatt.ts` | Selected API key via Agent Service `AuthStorage`. |
| `kilo` | Kilo Code | `providers/kilo.ts` | Selected API key via Agent Service `AuthStorage`. |
| `zenmux` | ZenMux | `providers/zenmux.ts` | Selected API key via Agent Service `AuthStorage`. |
| `xai` | xAI | native (`xai-oauth` probe) | Canonical usage report for `xai-oauth`. |
| `mistral` | Mistral | `providers/mistral.ts` / `providers/mistral-billing.ts` | Selected API key via Agent Service `AuthStorage` (`https://api.mistral.ai/v1/billing`). |

## Internal-only provider module
- `providers/openai.ts`: shared parsing helper module; not registered in the dispatcher.

## HTTP routes
`packages/web/server/lib/quota/routes.ts` registers endpoints under `/api/quota/*`:

- `GET /api/quota/extensions`: returns `{ extensions }` from `listExtensionQuotaProviders`.
- `GET /api/quota/providers`: accepts workspace context via query (`workspaceId`, `agentDirectoryId`, optional `providerId`, optional `credentialRef`) and returns `{ providers, nativeToLogical }`.
- `GET /api/quota/:providerId`: dispatches `ext-*` IDs through `readExtensionQuotaProvider` (404 if unknown, 503 if unavailable); for built-in providers, resolves workspace credential selection and calls `fetchQuotaForProvider`. A known provider with no selected credential returns HTTP 200 with `ok: false`, `configured: false`, `usage: null`, and no `error`. A configured provider whose credential resolution or provider request fails returns `configured: true` with a sanitized `error`. Unsupported providers, scope failures, and catalog/service failures return HTTP 503.
- `POST /api/quota/:providerId/gift-reset/use`: supported only for `zai-coding-plan` (other IDs return 404). Accepts `{ recordId, resetType }` (`FIVE_HOUR` | `WEEK`) with workspace context in body and activates the reset via `useZaiGiftReset`.

Every error response from these routes is `application/problem+json` in the shared Host problem shape (`../shared/http-problem.ts`): `{ type, title, status, detail, code, retryable, details? }` — never a bare `{ error }` body. The `detail` is a fixed sentence written for the user (for example `Quota provider catalog unavailable` or `Invalid gift reset request`); unexpected exception text stays in the server log. An unsupported gift-reset provider answers `404 NOT_FOUND` with the machine code in `details.reason: 'UNSUPPORTED_PROVIDER'`, and a failed activation answers `502 OPERATION_FAILED` with the fixed sentence `Failed to activate gift reset`.

## Response contract
Provider modules return standardized results via shared helpers:
- Required fields: `providerId`, `providerName`, `ok`, `configured`, `usage`, `fetchedAt`.
- Optional field: `error`, `planLabel`.
- Unsupported requests return `ok: false`, `configured: false`, `error: 'Unsupported provider'`.
- An unconfigured provider returns `ok: false`, `configured: false`, `usage: null` and no `error`.
- A configured provider failure returns `ok: false`, `configured: true` and a sanitized `error`; the last successful sample is not replaced by the failure.
- `usage.windows` contains window records keyed by window identifier (such as `5h`, `weekly`, `monthly`, `credits_balance`).
- Optional provider-specific data is exposed under `usage.models` (for example, Claude).
- Concurrent requests for the same `(providerId, options.providerId, workspaceId, agentDirectoryId, credentialRef)` key are coalesced by `fetchQuotaForProvider` via `pendingFetches`.

### Structured metered credits

Credit-metered windows carry `credits: { used, limit, remaining? }` alongside `valueLabel`. Native OMP credit-unit limits populate it in `native.ts`; `zhipuai-coding-plan.ts` populates it directly and preserves valid reported `remaining` (which can differ from `limit - used`). `credits` is an additive sibling field rather than a new `value` kind because `value` is a closed discriminated union in client schemas.

## Provider-specific semantics

### MiniMax Coding Plan (minimaxi.com)
`minimax-coding-plan` (international) is native-backed; `minimax-cn-coding-plan` uses the Host scraper in `minimax-shared.ts`:
- **Endpoints:** Tries `https://api.minimaxi.com/v1/token_plan/remains`, falling back to `https://www.minimaxi.com/v1/api/openplatform/coding_plan/remains`.
- **Field semantics:** On Token Plan, `current_interval_usage_count` is remaining quota (`used = total - remaining`). On legacy Coding Plan, `usage_count` is consumed quota.
- **Model selection:** Picks chat model matching `MiniMax-M*` (with positive total), then `general`/`chat`/`text`, then a model with `current_interval_remaining_percent`, then `models[0]`.
- **Status check:** `current_weekly_status === 3` (`WINDOW_STATUS_INACTIVE`) omits the weekly window.

### ZenMux
Reports Pay As You Go credit balance via `GET https://zenmux.ai/api/v1/management/payg/balance` (`data.total_credits` as USD balance).

### Kimi for Coding
Queries `GET https://api.kimi.com/coding/v1/usages` (supporting ratio-based `usages` and legacy `limits[]` shapes). On HTTP 401/403, falls back to Moonshot balance (`GET https://api.moonshot.ai/v1/users/me/balance`).

### OpenRouter
Queries `GET https://openrouter.ai/api/v1/key`. Rejects management keys (`is_management_key: true`) with an error requiring an inference API key.

### Zhipu AI & z.ai
- **Zhipu AI (`zhipuai-coding-plan`):** Queries `https://open.bigmodel.cn/api/monitor/usage/quota/limit`, validates business failures inside HTTP 200 responses (`{ code, msg, success: false }`), and maps `TOKENS_LIMIT` / `CREDIT_LIMIT` to hourly/weekly windows and `TIME_LIMIT` to `MCP Tools`.
- **z.ai (`zai-coding-plan`):** Windows come from the native probe; Host merges `customer-package-reset/list` records onto matching windows and activates resets via `POST /api/quota/zai-coding-plan/gift-reset/use` (`providers/zai-gift-reset.ts`).

### Ollama Cloud and exe.dev
- `ollama-cloud.ts` queries `https://ollama.com/api/balance` and `https://ollama.com/api/me` using the selected API key.
- `exe-dev.ts` exports `isConfigured: () => false` and returns an error indicating selected credential quota is unsupported.

## Notes for contributors
- Provider modules must export `providerId`, `providerName`, `isConfigured(credential)`, and `fetchQuota(options)`.
- Use shared helpers from `packages/web/server/lib/quota/utils/index.ts` (`buildResult`, `toUsageWindow`, formatting helpers).
- Tests must mock `resolveCredential` returning `{ type: 'api_key', key }` or `{ type: 'oauth', access, refresh, expires }`. Never hardcode secrets in tests or docs.
