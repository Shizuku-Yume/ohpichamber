# Skills Catalog

## Ownership
This module scans trusted Git skill repositories and prepares installation trees for the Canonical Host Gateway. Native skill discovery and prompt expansion live in the Bun Agent Service; repository preparation never writes an active skill source directly.

## Files
- `cache.ts`: scan-result cache (in-memory + persisted `skills-catalog-cache.json`, 3-hour default TTL, 2 concurrent scans, caches `ok: true` results only).
- `curated-sources.ts`: predefined skill sources (`CURATED_SKILLS_SOURCES`, `getCuratedSkillsSources()`).
- `disk-cache.ts`: atomic debounced JSON disk-cache helpers.
- `github-meta.ts`: best-effort GitHub `{ stars, repoUpdatedAt }` metadata (`fetchGitHubRepoMetas`, `clearGitHubMetaCache()`), 1.5-second timeout, 3-hour success TTL / 5-minute failure TTL, persisted to `skills-github-meta.json`.
- `git.ts`: `runGit`, `looksLikeAuthError`, `assertGitAvailable` (non-interactive `GIT_TERMINAL_PROMPT=0`, SSH keys injected via `core.sshCommand`).
- `installed-sources.ts`: authored source identity mapping for installed skill badges.
- `install.ts`: sparse-checkout preparation (`prepareSkillsFromRepository`), symlink and traversal rejection, and binary supporting file preservation.
- `remove-directory.ts`: `removeDirectory` (retries at 250, 500, 1000, and 2000 ms; logs a warning and still succeeds if deletion fails) and `removeStaleCatalogFolders` (sweeps `openchamber-(vscode-)?skills-(scan|install)-*` temp folders older than 1 hour owned by the current user, one sweep per process, started non-blocking before each scan/install clone).
- `scan.ts`: `scanSkillsRepository` (clones, parses `SKILL.md` YAML frontmatter, validates directory basenames against `/^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/`, 1-64 chars).
- `source.ts`: `parseSkillRepoSource` (HTTPS, SSH `git@host:owner/repo.git`, and `owner/repo[/subpath]` shorthand; optional `#ref` branch/tag).

## Gateway and Host ownership
- `prepareSkillsFromRepository({ source, subpath, identity, credentialResolver, selections }, consume)` downloads selected directories via sparse checkout (preferring `--depth=1 --filter=blob:none`, falling back to `--depth=1`), rejects path traversal, duplicate destination names, and symlinks (including linked source ancestors), preserves binary supporting files, and passes trusted temporary staging directories to `consume`. The callback finishes before temporary cleanup, including on failure.
- `../host/skill-catalog-owner.ts` resolves administrator-visible builtins and configured custom repositories at request time, reuses scan/cache and Host Git identity policy, and accepts installs only by approved `sourceId` plus scanned relative skill selections. Client source URLs, identity overrides, and destination paths are not install authority. `hideBuiltinSkillCatalogs` and per-source license exclusions remain enforced by the Host during both listing and installation.
- `../host/skill-catalog-routes.ts` registers workspace `/skills/repositories` (`GET`), `/source`, `/scan`, and `/install` (`POST`) through the authenticated Canonical Gateway (`@openchamber/agent-contract/skill-repositories.ts`).
- The shared `skill-file-owner` commits prepared directories to workspace `.omp/skills` or the selected agent directory's `skills` root. It owns CAS, same-source staging, durable replacement recovery, single source revision per batch, publication, and worker apply fanout, repeating CAS and overwrite checks inside its serialized transaction. Committed persistence is reported separately from active apply failure; a prepared download is never treated as a committed source.

## Runtime surfaces and UI
- Web/PWA, Electron, Hosted mobile, and Capacitor mobile all use the authenticated Canonical Host Gateway; Electron's renderer never downloads repositories or imports the native SDK, and Capacitor mobile has no local filesystem installation fallback.
- `useSkillsCatalogStore` consumes canonical schemas/client methods, preserves failed authoritative reads, deduplicates same-source loads, rejects obsolete runtime/workspace/refresh results, and resets on endpoint changes. Installed badges carry the native authored source identity independent of native discovery IDs; uninstall targets that authored identity under source CAS.
- Source repositories are user-selected downloads, not conversation-content egress.

## Response Contracts
All exported functions return `{ ok, ... }` result objects rather than throwing. Error kinds: `authRequired`, `networkError`, `conflicts`, `invalidSource`, `gitUnavailable`, `unknown`.

### Scan Skills Repository (`scanSkillsRepository`)
- `ok`, `normalizedRepo` (`owner/repo`), `effectiveSubpath`, `items` (`{ repoSource, repoSubpath, skillDir, skillName, frontmatterName, description, installable, warnings }`), `error` (`{ kind, message }`).

### Canonical Install Skills (`POST .../install`)
- `ok: true`: `workspaceId`, native-scope `installed` entries, `skipped` entries, and `commit` (`SkillInstallResult`, or `null` when every selection was skipped). `commit` retains Host-authoritative `sourceRevision`, `persistence: committed`, and independent per-worker apply outcomes. `no-active-workers` is a legitimate committed HTTP success, not a claim that a worker applied it.
- Committed source with partial, failed, or unavailable active application returns HTTP 503 `SKILL_APPLY_FAILED` with typed details (`result: SkillInstallResult` and `repository` installed/skipped/commit outcome).
- `ok: false`: explicit conflict or download failure; invalid requests and unauthorized sources return canonical Problem Details.

### Parse Source (`parseSkillRepoSource`)
- `ok`, `host`, `owner`, `repo`, `cloneUrlSsh`, `cloneUrlHttps`, `effectiveSubpath`, `normalizedRepo`, `ref`, `error` (`{ kind, message }`).

## Invariants and notes
- An SSH URL is `git@host:owner/repo.git`, so nothing in the URL can name a skill subpath; `options.subpath` is the only subpath source for SSH, whereas shorthand sources read the subpath from the URL tail (`owner/repo/sub/path`).
- Cache keys include normalized repository (with `#ref` suffix when set), subpath, and selected identity (`normalizedRepo[#ref]::subpath::identityId`); the refresh button passes `refresh: true` to bypass the cache.
- Install conflict policies (`prompt`, `skipAll`, `overwriteAll`) apply at workspace/agent scope, with per-skill decision entries overriding the global policy.
- GitHub metadata timeouts (1.5 s) keep optional enrichment from blocking catalog loading; failed lookups cache for 5 minutes.
