# Integrations catalog

The Integrations page (sidebar header, next to Archive) offers a hand-picked list of outside services. Each entry installs at user or workspace scope through the same Host routes Settings uses: `useMcpConfigStore` (`MCPServerConfig`), the skills-catalog flow, native OMP plugins, and extensions. The catalog points at vendor material; every install downloads from the vendor's source onto the user's machine. Only bundled logos live in this repository.

## Ownership

The catalog owns the bundled service definitions, vendor branding, and suitability probe. Settings stores and Host routes own installation and credential persistence. Entry and URL changes require review and reach users with the next release. Recheck vendor URLs when changing an entry.

## Invariants

- Every entry has at least 1 installable component. Local MCP commands run on the host running the Agent Service.
- Skill installed checks and uninstall lookups use the SKILL.md frontmatter name when it differs from the folder basename; only authored skills (`authoredSkillId === skillDir`) count as installed, never read-only or inherited skills. Extension installed identities match their `panel.id`.
- Missing picker values leave interpolation tokens unresolved, so validation rejects incomplete entries before installation.
- Vendor logos are bundled 128px WebP assets (`assets/integration-logos/*.webp`); displaying a tile never fetches a vendor logo at runtime. A simple-icons glyph takes precedence over a vendor logo, then the tile falls back to its sprite icon.
- Without `--register`, the suitability probe only reads the initialization response and OAuth metadata. Registration leaves an unused vendor-side client; the probe requests the authorization page without following redirects and does not complete sign-in.
- Enterprise mode hides the page (`SidebarHeader`) and `IntegrationsCatalogView` renders nothing while active; Host routes enforce the refusal.
- Outbound links (`homepage`, skill source, token help, terms) open in a new tab with `rel="noreferrer"`; the page makes no request to a vendor on render.

## Decisions

### Why registry-compatible field names and not catalog-only names

Fields shared with the official MCP Registry `server.json` use its names so importing registry entries stays possible.

### Why a longer local startup timeout (`LOCAL_TIMEOUT_MS = 30000`)

Local packages (`npx`, `uvx`, `docker`) download on first run and exceed short default startup timeouts.

### Why vendor colors and not theme tokens

Brand glyphs use simple-icons' CC0 artwork and literal vendor colors so tiles retain the service's own appearance. Glyph colors contrast with the brand fill.

### Why white-backed logos and not transparent logos

Transparent vendor icons receive a white backing so dark marks remain visible on dark tiles.

## Files

| File | Holds |
|---|---|
| `registry.ts` | Every entry, typed. The only list. |
| `brand-icons.ts` | Generated brand glyphs and colors. Edit `generate-brand-icons.mjs`, then run it. |
| `vendor-logos.ts`, `../../assets/integration-logos/` | Vendor app icons for entries simple-icons lacks, written by `generate-vendor-logos.mjs`. |
| `probe-mcp.mjs` | The suitability probe for remote MCP servers (below). |
| `../i18n/messages/integrations-catalog.i18n.ts` | Page strings and each entry's `description` and `details`, all locales. |
| `../../components/views/IntegrationsCatalogView.tsx` | The page: browse, detail, install and uninstall. |

## Entry model

- An entry bundles components: at most one MCP server (`MCPServerConfig`), plus native OMP plugins (`@oh-my-pi/pi-coding-agent`), skills, or an OhPiChamber extension. The entry id is also the MCP server name. Currently no `plugin` entry is listed in `registry.ts`, though the `plugin` component kind and install path remain for native OMP plugin packages.
- **MCP.** `Install` writes a `MCPServerConfig` through `useMcpConfigStore` (stdio command or HTTP URL). Token entries write a workspace credential (`writeWorkspaceMcpCredential`) referenced by `credentialRef` (`Authorization: Bearer <secret>`) or `headerCredentialRefs` for custom headers.
- **Local MCP environment inputs.** A local MCP server declares needed environment variables in `local.envInputs` (`envName`, label key, `required`). The install form collects them and stores each as a workspace credential referenced from `envCredentialRefs` in two saves: the server is saved first, credentials are written, then a second save adds `envCredentialRefs`. The first save may connect once without its environment; the install outcome is the save after the references. Credential references stored through the user MCP file resolve from every workspace, so an entry with filled environment values may install at either user or workspace scope. Do not ask for the same value as a `{token}` in `command`.
- **Skills.** The installer requires a configured skill repository source; the catalog does not register one silently. `Install` on a skill opens Settings → Skills catalog, which registers the source, scans it, and prompts on conflicts.
- The main part is the MCP server when the entry has one, else its first component. An entry counts as installed once its main part is; a missing bundled skill gets its own Install on the detail page. Uninstall removes only what the catalog installed; authored skills are removed by `skillDir` so same-named skills elsewhere survive.

## What belongs

An entry earns its place when all of these hold:

- **Work-team use.** Engineering, product, design, data or ops work in a company. Consumer services (music, travel, fitness, finance apps) stay out.
- **Vendor-run.** The server, plugin or skill is published by the service itself (`verified: true` means exactly this). Community wrappers of someone else's API stay out. OhPiChamber's own extensions belong in the `ohpichamber` category with OhPiChamber as the publisher; their Settings cards stay in place.
- **Installs from the catalog.** One-click OAuth, a token field, or a local command the user's machine can run. Services requiring a pre-registered app stay out.
- **Licensed to install.** Skills and plugins come from sources with an open license (MIT, Apache-2.0, ISC, MPL-2.0). Vendor terms instead of a license go in `termsUrl`, which the detail page links. A skill repository with no license is acceptable only when the vendor plainly publishes it for installation (a `skills.sh.json` or install instructions); otherwise leave it out.
Candidates come from vendor docs and from integrations.sh, whose credential notes mark servers that need no app registration as "self-onboarding". Use it to find candidates; the app never fetches it, and nothing is imported from it wholesale.

## Vetting a candidate

1. Find the vendor's official MCP URL in their docs.
2. Run the probe with `--register`:

   ```sh
   node packages/ui/src/lib/integrations-catalog/probe-mcp.mjs https://mcp.example.com/mcp --register
   ```

   It runs dynamic client registration as `client_name: "ohpichamber"` with a `http://127.0.0.1:<port>/callback` redirect, then requests the authorization page. It leaves one unused client registered at the vendor.
3. Read the verdict:

   | Verdict | Entry |
   |---|---|
   | `one-click OAuth` | `auth: 'oauth'` with the remote URL |
   | `open` | `auth: 'none'`, or `auth: 'token'` with `tokenOptional: true` when a key raises limits. Many servers list their tools without sign-in and ask for the account only when a tool runs (Courier, Browserbase, OneUptime, Storyblok): check the vendor docs and use `auth: 'token'` there |
   | `no OAuth metadata` | usually a token header: `auth: 'token'`, `tokenHeader`, `tokenHelpUrl` from the vendor docs |
   | `needs a registered app` or `closed` | not suitable yet |

4. Trust the probe over the vendor's docs, in both directions. The probe stops at the authorization page, so the token's return to the loopback port is proven only by a real sign-in.

Done when every candidate has a verdict, and every entry you add matches its verdict's row.

## Adding an entry

- Place it in `registry.ts` next to entries of the same auth kind, with one or two categories from `CATALOG_CATEGORY_ORDER`. `CATALOG_FEATURED_IDS` is the opening section; change it only when asked.
- Bundle the vendor's own skills only when they work with the server: the agent uses them alongside its tools (Render deploy and debug, the Exa research orchestrator). Skip skills that teach calling the vendor's REST API by hand, framework-by-framework families, or scripts driving a vendor CLI or `curl` (Tavily, Browserbase, Parallel research, Axiom SRE). A skill installs under its folder basename, so the basename must name the skill on its own and stay unique (PostHog's `all` and `api` folders cannot be bundled), and its frontmatter `name` must be a plain kebab-case name (skip namespaced styles like `webflow-mcp:site-audit`). Set `skillName` when the SKILL.md frontmatter name differs from the folder.
- Plugins pin a major version in `spec` and carry `license`.
- For a local server that needs environment variables, add `envInputs` to `local` instead of putting the value in `command`: one `{ id, envName, labelKey: 'integrationsCatalog.entry.<id>.env.<inputId>', required? }` per variable. Required ones block install while empty; the Host stores each value as a workspace credential and passes it through `envCredentialRefs`. Variables that only apply to some picker choices (MCP Toolbox's non-postgres databases) stay out; the user sets them in Settings → MCP.
- Write `integrationsCatalog.entry.<id>.description` (one line: what the agent does with it) and `.details` (two or three sentences, mention bundled skills) in every locale block; `locale-ui-patterns` owns translation.
- Brand: add the simple-icons slug to `BRANDS` in `generate-brand-icons.mjs` and run it. When simple-icons has no glyph, add the vendor's own app icon to `LOGOS` in `generate-vendor-logos.mjs` (its iOS touch icon, a favicon of 120px or more, or its GitHub organization avatar), run it and look at the result: a GitHub placeholder avatar or a 32px favicon is worse than no logo. Without either the entry shows `icon` from the sprite; a new sprite name needs `bun run icons:generate`.
- Run the catalog tests (`IntegrationsCatalogView.test.tsx`, `registry.test.ts`, `i18n/messages.test.ts`), then `bun run check:changed`.

## Not suitable yet

Probed, with the reason, so they are not retried blind. Recheck when the reason may have changed.

| Service | Reason |
|---|---|
| Slack, HubSpot, Box, PagerDuty | No dynamic registration: needs a registered app (client ID and secret). A catalog field for the user's own OAuth client would open these. |
| Canny, DocuSeal, Front, Loops, Smartsheet, Wrike, Zoom | No dynamic registration (probed 2026-10-15). |
| Checkly, Dovetail | Dynamic registration is advertised but disabled. |
| Calendly, Gamma, Grain, MeetGeek, SignNow | Refuse a loopback redirect URI. |
| DevRev | Rejects `127.0.0.1` as a redirect host. |
| Adobe Acrobat | Accepts only allow-listed client names. |
| Reclaim, Omni | Authorization page answers 401 to a fresh client. |
| Docusign, Mailchimp, Square, Adobe Photoshop and Creativity | Refuse before sign-in. |
| Fullstory, Pendo, Avo | No answer from the listed MCP URL. |
| Google Workspace | Developer Preview program, plus a Google Cloud project and OAuth client per user, or our own verified Google app. |
| Google Cloud (BigQuery and others) | GA, but the same OAuth-client requirement as Workspace. |
| Microsoft 365 | No public hosted server for third-party clients. |
| Anthropic office skills (docx, xlsx, pptx, pdf) | Proprietary license forbids redistribution and use outside Anthropic's products. |
| Figma skill | Kept, with `termsUrl`: governed by Figma Developer Terms. |
