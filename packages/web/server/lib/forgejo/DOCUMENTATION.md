# Forgejo module

## Ownership

Forgejo source-control provider: descriptor (`descriptor.ts`), provider factory (`provider.ts` wrapping `createGiteaFamilyProvider` with `GITEA_EDITIONS.forgejo`), and recorded API fixtures (`fixtures/api.json`, origin `https://forgejo.example.com`). Registered last in `source-control/provider-descriptors.js` and `source-control/provider-registry.js`. Behavior, mappings, and mutations live in `../gitea/DOCUMENTATION.md` unless noted below.

Target: Forgejo 7.0+ (reports Gitea 1.21 compatibility). Codeberg runs Forgejo.

## Invariants

- **Shared Gitea descriptor base (`...giteaDescriptor`):** Overrides `id: 'forgejo'`, `label: 'Forgejo'`, `iconId: 'forgejo'`, `defaultInstances: ['https://codeberg.org']`, placeholder, and Forgejo PR template lookup ordering (`.forgejo/`, `.gitea/`, `.github/` YAML/Markdown). CLI auth is disabled (`gt` requires Gitea 28+).
- **Logo attribution:** `FORGEJO_PATH` in `descriptor.ts` is Caesar Schinas's Forgejo logo scaled to 24×24 under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- **Codeberg default instance:** `codeberg.org` remotes match before any account connects (`builtInDefaultHosts` prevents extension claims). Network calls to Codeberg happen only when opening the Settings card (`GET /api/v1/version`) or connecting an account.
- **Accounts & mutations:** Stored under `section('forgejo')` of `source-control-auth.json`; mutation digests match Gitea's schema with the Forgejo actor (`mutation-digest-freeze.test.js`).
- **Provider disambiguation:** `/api/forgejo/v1/version` (404 on Gitea) and `+gitea-` suffixes on `/version` (e.g. `16.0.6` on `/version` alone vs `16.0.6+gitea-1.22.0` on `/api/forgejo/v1/version`) distinguish Forgejo from Gitea. Connecting on the wrong card fails with `409 SOURCE_CONTROL_INSTANCE_OTHER_PROVIDER` before storing credentials; versions below 7.0 fail with `400 UNSUPPORTED_PROVIDER_VERSION`.
- **User-facing wording:** Client, resources, and errors use `descriptor.label` (`Forgejo`).

## Forgejo-specific behavior and limits

- **Combined status `warning`:** Mapped as failure alongside `failure`.
- **Review verdicts:** Newer reviews do not mark prior reviews `dismissed`; verdicts are read per review (like Gitea 1.21).
- **Merge 405 responses:** Already-merged PRs return 405 with an empty body (`"Forgejo request failed with status 405"`). Immediate post-write merges may return 405 `Please try again later` while Forgejo recalculates mergeability; head re-read passes the message through for user retry.
- **Branch updates (`POST /pulls/{n}/update`):** Forgejo does not expose a rebase endpoint (footer shows Update branch only) and takes no expected-head parameter. A pre-write `GET` rejects stale heads with `409 SOURCE_CONTROL_MUTATION_TARGET_MISMATCH` (`state: 'failed'`) before sending, while an interrupted post-send update reconciles as `outcome-unknown` (`../gitea/DOCUMENTATION.md`).
- **Unverified environments:** Forgejo 7–14, authenticated Codeberg tokens, MySQL/PostgreSQL backends, Forgejo Actions statuses, and split SSH/web hosts.

## Enterprise mode

Like Gitea and self-managed GitLab, Forgejo sends credentials and PR/issue content only to user-configured instances (outside enterprise mode). Codeberg receives an anonymous `/version` check when opening the Forgejo Settings card.

## Decisions

- **Edition over a separate dialect module:** API fields and routes match Gitea (`GITEA_EDITIONS.forgejo` carries the small differences); provider options (`authStore` vs provider-specific store) are owned by the Gitea family.
- **Server-reported card disambiguation:** Probing arbitrary remotes was rejected; checking `/version` (and `/api/forgejo/v1/version` if needed) on connect prevents both cards claiming the same origin without leaking traffic to unknown hosts.
