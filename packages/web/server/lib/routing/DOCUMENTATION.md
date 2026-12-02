# Routing

## Purpose

Jev model routing, the permission safety net, and the classification provider
that answers both. With the `openchamber/auto` model selected, the server asks
[Jev](https://docs.typesafe.ai) (TypeSafe's System One decision model) which
task category a message belongs to and sends it with that category's model,
thinking variant and agent. In a session whose permission mode is `safety`
(`../permission-auto-accept/DOCUMENTATION.md`), the same kind of call decides
whether a permission is accepted or stays on screen for the user.

Routing runs in the OpenChamber server with no env gate.

## Files

- `defaults.ts` — the Auto sentinel (`openchamber/auto`), Jev endpoints and models, built-in categories (`trivial`, `research`, `implement`, `hard`), `ROUTING_INSTRUCTIONS`, `SAFETY_INSTRUCTIONS`, and history excerpt limits (`3` turns, `600` user chars, `300+300` answer chars).
- `classifier.ts` — classification provider resolution (`resolveClassifier`, `classifierEndpoint`, `legacyClassifier`, `parseCustomEndpointUrl`, `readPinnedCustomEndpoint`).
- `store.ts` — persists `routing.json` (only overrides from built-ins), `routing-auth.json` (TypeSafe key, mode `0600`), `classification.json` (provider pick), `classifier-endpoint.json` (custom endpoint, mode `0600`), and `classifier-gemini-key.json` (Gemini key, mode `0600`) in the data directory. Missing files read as defaults; unreadable pick/endpoint/key files read as absent; malformed `routing.json` throws.
- `jev.ts` — request builders, answer parsing, and timeout-bounded HTTP calls (`4,000 ms`) to `classifierEndpoint`.
- `history.ts` — bounded text excerpts from settled turns (`loadSettledTurns` in `../session-assist/context.ts`). Only `Turn.status === 'completed'` settles an answer, and its `finishedAt` sets prompt-cache age; tool payloads and unfinished answers never establish a warm model.
- `cache.ts` — `cacheHoldCategory` ("Try to preserve cache usage") and `PROMPT_CACHE_TTL_MS` (`5` minutes).
- `runtime.ts` — `createRoutingRuntime`: Auto selection (`resolveAutoSelection`), permission safety verdicts (`evaluatePermission`), settings updates, availability (`describe`), and decision events. Requires the Agent Service, Host session/workspace scope resolvers, and selected credential resolver. `describe(workspaceId)` reads catalog presence only; `classifierEndpoint(workspaceId)` and `testClassifier(draft, workspaceId)` require an authorized workspace and resolve native credentials only at execution time. Image attachment metadata produces an `attachmentHint` for the classifier (`routingRequestTextOf`) without reaching the Agent Service.
- `routes.ts` — registers `/api/routing` (`GET`, `PUT`), `/api/routing/token` (`PUT`, `DELETE`), `/api/routing/classifier` (`PUT`), `/api/routing/classifier/gemini` (`PUT`, `DELETE`), `/api/routing/classifier/custom` (`PUT`, `DELETE`), and `/api/routing/classifier/test` (`POST`), accepting `workspaceId` in query for workspace-scoped provider availability.

## Invariants

- Gemini classification retains its Host-owned key store and authenticated
  `PUT`/`DELETE /api/routing/classifier/gemini` routes. Saving selects Gemini;
  deleting removes only its key. State exposes presence, never the key. Enterprise
  mode refuses new keys and cannot select Gemini for execution. All four retained
  clients use the same Host policy and transport.

- The Auto sentinel is a Host choice, never an OMP model. A native send passes
  `{ providerId: 'openchamber', modelId: 'auto' }` to `resolveAutoSelection`.
  The returned `{ model: { providerId, modelId, variant? }, agent, decision }`
  is captured by Host prompt delivery before execution. A non-Auto request
  returns null without consulting the service or classifier. There is no
  session Auto mark, model-switch route, proxy rewrite or private selection
  endpoint. Routing category/fallback files retain their own persisted binding
  shape; that binding is projected into native captured send options.
- Host session scope authorizes routing and must match any requested workspace.
  Missing scope and provider/credential service failures remain errors, not
  successful empty availability. Auto without a fallback fails before execution.
- Routing failures keep the user's own behaviour: a Jev error, timeout, unknown
  category or low confidence routes to the fallback model, and the decision
  carries the reason.
- The routing question sends `ROUTING_INSTRUCTIONS` as one string (matching Test), because self-hosted System One servers may reject instruction arrays with 400.
- The safety net accepts only on a verdict from Jev. With no usable
  classification provider it holds quietly (the session behaves like `ask`);
  when Jev fails it holds, broadcasts `openchamber:routing.safety-skipped` with
  the error, and does not remember the failure, so reconnect reconciliation asks
  again. It runs whether or not Auto routing is enabled: the routing config's
  `safetyNet.enabled` is no longer read except once, by
  `legacySafetyNetEnabled`, when the permission policy converts pre-modes
  entries. `safetyNet.threshold` still applies.
- A category without a model uses the fallback model *and* variant; a variant travels only with the model it was chosen for. `resolveAutoSelection` always returns `agent: null` (category config retains `agent` in storage and `cacheHoldCategory` compares it, without switching session agents).
- A variant the canonical model catalog excludes is dropped before capture,
  so execution uses the model's default thinking level. An unreadable catalog,
  or one that does not know the model yet, cannot invalidate a saved variant.
- A provider's prompt cache belongs to one model, so a model switch makes the
  new model read the whole context uncached. With `preserveCache` on (the
  default; a config without the key reads as on), a send Jev routes to a
  built-in category below the one the session is on runs as that one instead,
  while the cache is likely warm. "Below" is the built-in order trivial <
  research < implement < hard; the session is on the highest enabled built-in
  category whose model wrote the last settled answer. Moving up is never held,
  and neither is a send routed to a user category, a fallback for low
  confidence or an error, or a hold that would change the agent (another
  agent is another system prompt, which misses the cache anyway). Warm means strictly less than 5 minutes since the last settled answer completed. The decision names the category used and `cacheHold.requested`, the one Jev chose.
- Auto is offered (`autoReady`) with a usable classification provider
  (`jevAvailable`), `enabled`, a fallback model and at least two enabled
  categories.
- Safety receives a canonical pending `ApprovalRequest`. Jev sees its
  `actionType`, `toolName`, `commandSummary` and `details`, not its identity or
  CAS tokens. Terminal or malformed requests cannot produce acceptance.
- Verdicts are cached for 15 minutes, bound to approval ID, session, epoch,
  worker generation, version, effective source and safety threshold. Availability
  and enterprise policy are rechecked before a cached acceptance. Reconciliation
  cannot reuse a verdict across a worker/epoch or threshold change; forgetting
  one request leaves independent siblings. The permission owner applies approval
  CAS and forgets resolved requests.

## Where a Jev request goes

The user picks a classification provider in Settings → Providers →
Classification providers:

- `off`: no Jev at all. Every Jev feature takes its no-provider path.
- `openrouter`: `openrouter.ai/api/v1/systemone` as `jev-latest`, using native
  provider `openrouter` with configured API-key authentication.
- `vercel`: `ai-gateway.vercel.sh/typesafe/v1/systemone` as `typesafe-ai/jev`,
  using native provider `vercel-ai-gateway` with configured API-key authentication.
- `gemini`: `generativelanguage.googleapis.com/v1beta/decisions` as
  `gemini-decision-1` with `x-goog-api-key` from `classifier-gemini-key.json`
  (mode `0600`) and `format: 'gemini'`.
- `typesafe`: `api.typesafe.ai/v1/systemone` as `jev-latest` with the key saved
  in `routing-auth.json`. Saving a key also picks it.
- `custom`: any System One endpoint with URL, model, and optional key saved in
  `classifier-endpoint.json` (mode `0600`). `setCustomEndpoint` stores the full
  `http(s)` URL as entered (trimmed, `#fragment` stripped, no URL credentials
  and no path segments appended), bypassing the TTS remote-URL gate. Saving
  selects `custom` unless `key` is `null`; an omitted or empty `key` keeps the
  existing key, while `null` removes it without changing the pick.
  An administrator can pin the endpoint (`readPinnedCustomEndpoint`): `jev` in
  the machine policy file, else `OPENCHAMBER_JEV_URL`, `OPENCHAMBER_JEV_MODEL`
  defaulting to `jev-latest`, optional `OPENCHAMBER_JEV_API_KEY` (source rules
  in `../enterprise-mode.js`). The pin
  replaces the saved endpoint, `customEndpoint.pinned` tells the page to show
  it read-only, and `setCustomEndpoint` / `clearCustomEndpoint` answer 409.

In enterprise mode (policy file or `OPENCHAMBER_ENTERPRISE_MODE`, `../enterprise-mode.js`)
`resolveAccess` treats the pick as `off` whatever is stored (the stored pick is
kept for when the mode is lifted), `setClassifierSource` refuses anything but
`off` and `setToken` and `setCustomEndpoint` refuse every write with 403, and `describe` reports
`enterpriseMode` so the page shows why only Off is offered. With a pinned
endpoint it is the administrator's own infrastructure, so it becomes the
default (`custom` unless the stored pick is `off`) and `custom` is the one
other pick allowed.

Jev reads conversation excerpts, so it defaults to `off` unless a TypeSafe key is saved (which defaults to `typesafe`). Retired picks (`zen-promo`, `zen-key`) normalize on read to the first usable key in fallback order (`typesafe`, `custom`, `openrouter`, `vercel`) or `off`; an unusable selected source falls back along the same order.

Native availability comes from `GET /api/agent/v1/workspaces/:workspaceId/providers` (presence and opaque `credentialRef` only). Execution resolves only the chosen provider with the authorized workspace, agent-directory, provider ID, credential reference, and purpose `routing`, rechecking presence and enterprise policy on every call. Unscoped calls can use Host TypeSafe/Gemini/custom settings but cannot borrow workspace keys.

## Events

Broadcast on the OpenChamber control stream: `openchamber:routing.updated`
(availability, including `jevAvailable`), `openchamber:routing.decision` (per
send), `openchamber:routing.permission-held`,
`openchamber:routing.safety-skipped`. Showing the held request itself is not
routing's job: the permission auto-accept runtime reports every request it
left for the user (`../permission-auto-accept/DOCUMENTATION.md`).

`/api/routing` exposes `classification` (`selected`, `effective`, `sources`) as the full state, plus compatibility projections `jevSource` (`typesafe` or `zen-free`) and `classifier` (non-null only when both `selected` and `effective` are `typesafe` or null).

## UI

`packages/ui/src/stores/useRoutingStore.ts` projects `/api/routing` and these
events (`selectSafetyNetAvailable` gates the safety-net mode everywhere);
`hooks/useRoutingSync.ts` keeps it current and shows the skipped-check toast. `lib/routing/autoModel.ts` owns the sentinel; `useConfigStore` accepts it
as a valid selection while `autoReady`. `ModelPickerList` renders it as the
pinned `leadingEntry`; `ModelControls` hides the agent and thinking controls
while Auto is selected. `PermissionCard` shows the hold reason. Settings →
Routing (`components/sections/routing/RoutingPage.tsx`) edits the config with
debounced saves. Settings → Providers → Classification providers
(`components/sections/classification/ClassificationProvidersPage.tsx`) picks
the source and manages the TypeSafe key and, through `CustomEndpointFields.tsx`,
the custom endpoint; `JevAccessNote` links there from the
features that need Jev.

## Tests

`store.test.js` (defaults, deviation round-trip, the cache setting's default,
deleted built-ins, malformed
file, token file mode, classifier pick, custom endpoint file), `runtime.test.js`
(native captured selections, bounded settled history, fallback/confidence,
cache hysteresis, model variants and agent choice, canonical safety inputs,
request-identity cache boundaries, durable settings, enterprise policy and
selected-provider use-time resolution), and `routes.http.test.js` (real runtime
and durable settings through HTTP, scoped catalog presence, secret-free state,
draft probes, preserved service errors and enterprise refusal). Native delivery
and permission auto-accept owner suites exercise their consumers.
