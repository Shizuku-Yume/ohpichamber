---
name: ui-api-decoupling
description: Use when creating or modifying OhPiChamber shared UI data access, Canonical Client calls, `RuntimeAPIs`, runtime fetch/auth/URLs, authenticated browser assets, bridges/proxies, runtime switching, or server API routes.
---

# UI API Decoupling

## Core Boundary

- Agent API calls use `canonicalClient` (`@/api/canonicalClient`) through the Host Gateway `/api/agent/v1` (see `.workflow/design/architecture.md` and `contracts.md`); OMP SDK objects stay private to the Bun Agent Service.
- OhPiChamber-owned HTTP capabilities use `RuntimeAPIs` where runtime-specific behavior exists, otherwise explicit OhPiChamber routes through `runtimeFetch`.
- Browser/realtime consumers use shared runtime URL/socket helpers.
- Shared UI never hardcodes localhost, ports, API origins, credentials, or one runtime's transport assumptions.
- Treat runtime adapters as the imperative shell: they own transport, auth, serialization, and platform mechanics. Shared feature code receives trusted contracts and owns domain decisions.

## Classify First

| Need | Correct path |
|---|---|
| Agent API endpoint (`/api/agent/v1`) | `canonicalClient` (`@/api/canonicalClient`) with `@ohpichamber/agent-contract` schemas |
| OhPiChamber HTTP route | `runtimeFetch('/api/...')` |
| Runtime-owned capability | Extend `RuntimeAPIs` and implement each applicable runtime |
| Browser-owned authenticated URL | Runtime URL resolver and scoped URL auth |
| SSE/WebSocket | Owning realtime transport; also load `relay-transport` |

## Name The Surfaces Before Editing

Before writing code that changes what a user can reach or do, write the surface list: every runtime this behavior exists on, and one line per runtime saying what happens there. Retained runtimes are web, Electron desktop, hosted mobile, and Capacitor mobile.

The step is done when no runtime is missing a line. "Not applicable" is a line; silence is not. A stable unsupported response is a valid outcome, an accidental fallthrough is not.

Record the list in the task or change summary for handoff and validation. A surface you cannot answer for is the finding — say so in the list rather than leaving the row blank.

This applies to any user-reachable behavior, not only shared UI data access. A sequence that spans native shell, server, and renderer has surfaces too; so does a capability that only one runtime implements today.

## Load References By Task

| Task | Required reference |
|---|---|
| Iframes, downloads, raw images, object URLs, URL tokens | `references/browser-assets-and-auth.md` |
| Adding runtime capabilities, Electron privilege/security, unsupported runtime behavior, legacy runtime boundaries | `references/runtime-parity.md` |
| Locating implementations, route registration, runtime switching, or focused tests | `references/implementation-map.md` |

Load every matching reference before editing.

## Mandatory Rules

1. **Do not bypass `canonicalClient` for `/api/agent/v1` agent calls.** Preserve schema validation, method, body, headers, query, auth, and abort signal.
2. **Keep server routes explicit.** Register settings and Host routes explicitly in Host composition; no generic `/api/*` fallback proxy exists.
3. **Use runtime APIs for runtime-owned capabilities.** Components consume hooks/providers, not runtime globals.
4. **Resolve runtime state at call time.** Do not cache runtime base URLs, resolver output, credentials, or client instances across endpoint switches.
5. **Let transport own auth.** HTTP uses runtime bearer handling; browser/realtime URLs use scoped short-lived URL auth where headers are impossible.
6. **Never put long-lived client credentials in URLs.** Do not manually append URL tokens.
7. **Define runtime parity explicitly.** Shared UI needs deliberate web, Electron, hosted-mobile, and Capacitor behavior or stable unsupported responses across retained surfaces.
8. **Authoritative fetches must signal failure.** Do not convert failure into a valid empty value that callers use to clear state.
9. **Keep privileges at the native/runtime boundary.** UI visibility and prompts are not authorization.
10. **Confirm trust-boundary mutations.** Host imports, credential writes, privileged deep links, and runtime switching require explicit user intent.
11. **Parse at the boundary.** Treat external, persisted, bridge, IPC, and network payloads as unknown until a schema, parser, or narrow constructor produces the trusted type consumed by shared code. Do not validate fields and then continue passing the raw payload.
12. **Model the real contract.** Prefer precise result/state unions and required dependencies over loose strings, boolean combinations, optional callback bags, `any`, or repeated casts. Make unsupported runtime behavior and failure distinct from valid empty success.
13. **Keep adapters deep and bridges thin.** Hide meaningful protocol or platform mechanics behind an intention-revealing runtime operation; do not add pass-through layers that only rename client, fetch, or bridge calls.

## HTTP Decision Rules

Pass route paths directly to `runtimeFetch`:

```ts
await runtimeFetch('/health');
await runtimeFetch('/api/config/settings');
await runtimeFetch('/api/fs/raw', { query: { path } });
```

Do not immediately fetch a URL produced by `getRuntimeUrlResolver()`. Use the resolver only when the browser/realtime API itself consumes the URL:

```ts
const imageSrc = getRuntimeUrlResolver().authenticatedAsset('/api/fs/raw?path=diagram.png');
const eventUrl = getRuntimeUrlResolver().sse('/api/event');
```

Plain `fetch` is reserved for intentional external origins that are not the active OhPiChamber runtime.

## Runtime Switch Safety

Review runtime base URL, auth, `canonicalClient` state, terminal/realtime transports, stores, session memory, and caches. Key caches by runtime identity where IDs, paths, or URLs can collide. Reset or reconnect affected state through the established runtime-switch flow.

Re-parse values obtained after a switch at their owning boundary. A type established for one runtime response does not make cached raw data from another runtime trustworthy.

## Common Anti-Patterns

| Avoid | Use |
|---|---|
| Raw feature `fetch` to `/api/agent/v1` | `canonicalClient` method |
| Component reads runtime globals | `useRuntimeAPIs()` / provider |
| Hardcoded runtime URL | `runtimeFetch` or runtime URL resolver |
| Browser URL containing bearer/client token | Scoped URL-auth helper |
| Web-only shared route | Explicit mobile/platform decision |
| Returning `[]` after authoritative fetch failure | Throw or distinct failure result |
| Component validates unknown JSON then passes it onward | Adapter parses once and returns a trusted contract |
| Boolean/nullable combinations for exclusive outcomes | Discriminated result or state union |

## Verification

- Agent calls go through `canonicalClient` and `@ohpichamber/agent-contract`.
- Server routes are registered explicitly with no generic proxy fallback.
- Request fidelity, auth, abort, query, and body behavior are tested.
- Browser/realtime auth uses narrow allowlists and scoped tokens.
- Every applicable runtime has implementation or explicit unsupported behavior, and the surface list written before editing has a line for each.
- Runtime switching cannot reuse stale endpoint/auth/cache state.
- Privileged Electron/extension behavior is enforced outside the renderer.
- Focused transport, bridge, auth, and runtime tests pass; static type/lint checks alone are insufficient.
