# Configuration store

## Ownership

This module owns the composer's directory-scoped provider/model catalogs,
model and effort selection, settings defaults, voice preferences, startup, and
connection state. `../useConfigStore.ts` composes these slices and preserves
the public import path. `useAgentsStore` owns agent catalogs; `../agentConfigBridge.ts`
supplies selection and readiness without a second agent cache. Session-specific
picks belong to `sync/selection-store.ts`. `canonicalClient` owns agent transport;
Host preferences and voice keys use their Host services.

## Invariants

- Every slice receives the same Zustand `set` and `get`. Cross-slice actions
  read through `get()` so they see the current directory and selection.
- Runtime generations reject obsolete responses. Catalog epochs (`catalogLifecycle`)
  reject reads retired by an explicit reload. Runtime subscriptions retire
  in-flight startup work through the connection owner.
- Directory snapshots and active fields update together. Persisted catalogs
  (`../configCatalogCache.ts`) provide startup continuity; successful live loads
  establish catalog readiness (`providersLoaded`).
- Manual model, agent, and effort choices take precedence over resolved
  defaults. A failed load preserves the previous catalog.
- Promoting a draft session (`materializedDraftSessionId`) carries the session's
  captured model selection across directory activation and initial provider
  loading instead of resetting to directory defaults.
- Persistence uses the `config-store` key (version 1) with runtime-key matching
  and selection-only snapshots (`persistence.ts` strips legacy `opencodeDefaultAgent`
  keys on hydration). Catalog persistence stays in `../configCatalogCache.ts`.
- The provider loader reads canonical catalogs and OMP settings (`selectionResolution.ts`
  retains `"opencode"`/`"big-pickle"` only as the unconfigured fallback model ID).
- Explicit catalog reloads retire pending reads without clearing published
  catalogs. Provider epochs belong to `catalogLifecycle`; agent generations
  belong to `useAgentsStore`. Joined agent readers obtain a replacement only
  while their runtime is current.

## Decisions

### Why subscriptions are installed by the composer

The composer installs the runtime listener before creating the store, then installs hydration and
configuration listeners after creation, preserving the singleton's setup order.
Subscription handles stay at module scope, so repeated setup cannot install
duplicate listeners or repeat catalog hydration.

### Why request state stays with its owner

Defaults, model metadata, and initialization own separate in-flight requests,
and runtime reset clears each of them. Catalog freshness and epochs share
`catalogLifecycle.ts`; in-flight catalog requests live in `catalogRequests.ts`.
Directory keys do not depend on project defaults or worktree mapping storage.
Selection resolution receives settings readiness from its caller; the public
selector reads it from the store.
