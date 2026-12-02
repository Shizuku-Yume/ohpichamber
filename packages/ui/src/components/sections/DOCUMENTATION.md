# Settings sections

One directory per Settings page. `shared/` holds the page chrome and primitives; see [Settings UI Patterns](PATTERNS.md) for primitive selection, layout, and save-feedback rules.

Session defaults keep native OMP model roles authoritative. The managed-chat model/effort row is a Host-persisted override for chats outside projects, uses the shared model effort picker, and remains disabled until preferences are loaded.

Page-scoped OMP controls serialize writes against the last saved revision; after a `409` conflict, they read the latest snapshot and reapply the intended edit. Changing directories clears the previous snapshot without redirecting queued writes. Editing the first model role or retry selector preserves remaining selectors. Tools offers image generation models from the separate image catalog rather than chat models with image inputs. Contextual pages (`DefaultsSettings`, `GitSettings`, `MemoryPage`, `AgentsPage`, `ToolsPage`) edit their assigned roles inline against `omp.modelRoles`; `ModelRolesPage` also manages custom `@role` definitions backed by `modelRoles` and `modelTags`, and `ModelRoleLinkRow` formats resolved model names via `formatRoleDisplayValue` with navigation buttons for linked subsystems (`web`, `speech`). Usage folds Codex and Claude reset-credit auto-redeem toggles and thresholds into default-collapsed `SettingsDisclosure` rows.

Per-model compaction rules (`openchamber/ModelCompactionSettings.tsx`) and retry fallback chains (`openchamber/RetryFallbackChains.tsx`) add entries via `+ Add` dialogs and persist edits immediately through single-flight CAS updates inside flat `SettingsDisclosure` rows (preserving extended-context cost confirmation on token compaction rules). `RetryFallbackChains` reorders chain targets with `@dnd-kit` `SettingsSortableList` and renders the `web` chain as a `ModelRoleLinkRow` pointing to Web Search fallbacks.

Voice playback renders its voice-picker row only when the selected provider can supply voices (local voice options, OpenAI speech, system speech with voices, or Browser with voices and a language); the label and preview hide when unavailable or after the browser voice list empties. The compatible-server voice text field and provider status remain separate.

## Voice credentials

Voice Settings edits only the custom transcription key through the Host's `/api/voice/keys` endpoint (`{ stt: boolean }`); the saved placeholder and remove button follow that authoritative state. Legacy browser migration sends only `stt` and retains it locally if the write fails. Speech credentials are SDK-owned selected provider credentials, not Voice key fields.

## The OMP page

`openchamber/OmpSettingsPage.tsx` renders agent settings whose placement is `engine`, one tab at a time. `openchamber/ompSettingsLayout.ts` owns the tab table (`common`, `editing`, `execution`, `advanced`) of named groups ordered impact-first (capability toggles before tuning knobs).

- Rows render only when the snapshot carries them with placement `engine` and `conditionActive !== false`; missing layout ids are skipped, groups whose rows all hide omit their heading, and row keys match setting ids so condition flips preserve scroll position.
- `ompSettingsLayout.test.ts` enforces that the table is total and injective over engine setting ids exposed by the Agent Service.
- `read.summarize.enabled` is owned by `OmpReadSummaryPresetRow`, which writes that switch and its four thresholds in one PATCH; those thresholds remain individually editable under `advanced`.
- `advanced` ends with an action to open `config.yml` for settings left in the file.
- Settings search derives one entry per layout id (`lib/settings/search.ts`), and `ompSettingsTabForSearchTarget` activates the owning tab before highlighting the row.

## Autosave on configuration and behavior pages

`agents/`, `commands/`, `skills/`, `mcp/`, `plugins/`, `behavior/`, and `openchamber/OmpSettingsPage.tsx` persist mutations through the Canonical API (and `/api/behavior/agents-md` for `AGENTS.md`), carrying no manual Save, Apply, or Discard buttons for existing entities.

The contract in `shared/SettingsAutosave.tsx`:

- Toggles, chips, selects, pickers, and row removals call `requestSave()` right after setting state; the hook drains after render commits.
- Text inputs save on blur via `SettingsPageLayout` `onBlurCapture`; long editors (skill documents, local plugin files) also save on `Cmd/Ctrl+Enter`.
- Save callbacks compare form state against their saved baseline and return `AUTOSAVE_UNCHANGED`, `AUTOSAVE_SAVED`, or `autosaveFailed(reason)`. Success is silent except where `NativeBehaviorFiles` additionally calls `reportSettingsSaveState`. Failures raise an error toast (`"Couldn't save: <reason>"`).
- **One page, one save routine.** Sub-sections report failures through the owning page routine so errors appear once.
- Saves serialize: a `requestSave()` while a write is in flight schedules one follow-up using the latest committed state; unmounting cancels pending follow-ups.

### Reconciliation

Store refreshes and catalog reloads can arrive while a save is in flight or after an edit begins. Commands compare incoming values against both their saved baseline and an active submitted snapshot; agents, skills, plugins, and native behavior files preserve dirty drafts while updating baselines; failed writes leave forms dirty for retry. Reconciliation is scoped to the selected entity and Settings directory so switching entities or directories drops stale save completions. Runtime endpoint switches remount Settings via the keyed `SyncProvider` in `App.tsx`.

### Creating an entity

A new agent, command, skill, MCP server, or native behavior file stays an in-memory draft until **Create** validates and writes it once; **Cancel** discards the draft without writing to disk. Once created, the editor switches to autosave. Supporting files in `skills/` save on dialog close for existing files and on confirm for new files; `skills/useDraftFill.ts` hydrates a new skill draft once per draft and editor key so background list refreshes do not overwrite typed fields.

## Providers

Every OMP built-in provider and custom provider appears as a card (`providers/ProviderGrid.tsx`). Selecting a card opens its detail view (`ProviderAccounts`, `ProviderApiKeyForm`, `ProviderOAuthMethods`, and `ProviderOptionsSection`). Environment-backed credentials display `"From $VAR"` (variable name only, never its value) from `ProviderAuthState.environment` (`{ variable, active }`) while keeping the API-key form available so a saved key can outrank the environment variable. In enterprise mode, stored accounts remain visible and credential/configuration writes stay disabled.

Native OAuth (`providers/ProviderOAuthMethods.tsx`) runs one attempt at a time (`start` → `status` poll / `input` → `commit`), cancels abandoned or unmounted flows upstream, and tracks `expectedRevision`.

Custom provider IDs match the model selector grammar (letters, digits, `.`, `_`, `-`, case-insensitively unique, no `/`, `#`, `@`, `:`, whitespace, or prototype names such as `__proto__`). Custom base URLs allow query strings (such as Azure `?api-version=`) but no userinfo.

### Discovery and metadata autofill

- **Find models** (`POST /api/agent/v1/workspaces/:id/providers/discover`) opens `CustomProviderModelsDialog` with filter chips (`all`, `stale`, `text`, `image`, `embedding`, `audio`) and counts. Staleness is evaluated against form rows regardless of how a row was added, **Add all models** adds missing discovered IDs prefilled from the catalog, **Remove stale models** confirms before deleting, and family grouping activates only when all visible rows carry a family. Discovery never sets up recurring sync or removes rows on failure.
- **Try to fill in model info** fills only untouched fields: first offline via `POST /api/agent/v1/workspaces/:id/providers/enrich` (cap 500 IDs), then remaining unknown IDs via Host route `POST /api/openchamber/openrouter/model-info` (cap 200 IDs, sending model IDs only; returns `403` `enterprise_mode` under enterprise policy or `502` on upstream failure while preserving offline results). Beyond-cap IDs report with unresolved IDs (naming up to 10 plus `"and N more"`), and each filled value tracks provenance (`"From the OMP model catalog"` / `"From OpenRouter"`). Typed or explicitly cleared limits are not overwritten.

### Custom providers and overrides

Custom providers and built-in provider overrides edit OMP `models.yml` via `ProviderConfigureRequest.native`:

- Provider-level `api` is optional (`Per-model (no provider default)` allows mixed protocols such as `openai-responses`, `anthropic-messages`, and `google-generative-ai` under one gateway).
- `auth` / `authHeader` / `apiKey` status and non-destructive header patches preserve existing `models.yml` secrets.
- Built-in providers open in **Provider overrides** mode (`modelOverrides`, endpoint/header/discovery/compat overrides, **Reset overrides** confirmation).
- Per-model advanced settings synchronize structured OpenAI/Bedrock `compat` flags (`supportsStore`, `supportsDeveloperRole`, `supportsReasoningEffort`, `supportsUsageInStreaming`, `requiresThinkingAsText`, `maxTokensField`) with the raw JSON editor while preserving unknown keys.
- Model rows render collapsed; once 6 or more models exist, a search box and per-API protocol filter chips appear above the list. Unknown capability flags (such as tool support) are omitted on save rather than defaulting to false.

### Provider icons and logos

`ProviderLogo` (`components/ui/ProviderLogo.tsx` and `hooks/useProviderLogo.ts`) resolves marks in order: the uploaded logo (`lib/customProviderLogos.ts`, `packages/web/server/lib/appearance/provider-logo-routes.ts`), the chosen profile icon (`customProviderIcons` in desktop settings, unless `ignoreCustomIcon`), an active extension's logo (`contributes.providerLogos`, `lib/guests/provider-logos.ts`), the bundled SVG (`assets/provider-logos/*.svg`, aliases in `useProviderLogo.ts`), the `models.dev` logo of a provider the catalog carries (an id the catalog does not carry gets no probe), and the fallback icon. Uploaded and extension logos are fetched through `useRuntimeObjectUrl` (so the runtime's auth and base URL apply) and drawn in their own colours; the bundled/remote raster/SVG draws carry `dark:invert` except masked (`tint`) marks. `updatedAt` versions the upload query, so a re-upload or removal is drawn without a reload, and a removed upload falls through to the next source. A failed fetch or an image the browser cannot draw falls through to the next mark, and an upload or extension logo suppresses the bundled/remote preload (`preloadProviderLogos`). While an extension logo loads, a bundled logo stays on screen (it costs no request); a models.dev one is not fetched for nothing. Custom providers apply icon/logo changes after provider save (logo upload failures raise a toast without reopening the form); other providers upload/remove logos immediately from their page.

### Connect provider picker

`providers/ProviderConnectPicker.tsx` and `connectableProviders.ts` list providers with `auth.status === 'missing'` and at least one `authMethods` entry (env-authenticated providers stay on the grid with a direct key button via `listProvidersAcceptingKey`). `POPULAR_PROVIDERS` render first as cards with notes and Recommended pills; remaining providers appear in a searchable row grid behind **Show all**.

## MCP and OAuth

### Read-only MCP rows

`McpGrid` renders configured servers from `useMcpConfigStore` with runtime-reported status from `useMcpStore` matched by `serverId`. Servers projected from a hand-written config file that does not match the managed envelope carry `managed: false` (`agent-service/src/worker/mcp-user-file.ts`); their rows render read-only with no edit or delete actions, because editing them would rewrite the user's file.

### MCP OAuth

`mcp/McpOAuthSignIn.tsx` drives Agent Service OAuth state (`GET`/`POST .../mcp/servers/:id/oauth`) for both MCP Settings and the Integrations catalog.

- `mcpOAuthRedirect.ts` selects `MCP_OAUTH_LOOPBACK_REDIRECT_URI` (`http://localhost:38471/callback`) when the UI runs on the Host machine, or `<Host base>/api/agent/v1/mcp/oauth/callback` for remote web, LAN, mobile, and SSH-forwarded desktop clients; explicit user-typed redirect URIs take precedence.
- Under E2EE relay (`!currentMcpOAuthAutoOpen()`), neither loopback nor the Host callback is reachable from the consenting browser, so the panel keeps the loopback redirect, does not auto-open the browser, and relies on **Open in browser** plus manual callback pasting.
- Non-local redirects drop `launchUrl` on the worker so OMP does not point to an unreachable loopback `/launch` route.
- With `autoStart` (catalog install), a single-shot ref (`autoStarted`) prevents StrictMode/re-render double starts and clears via `onAutoStartConsumed`.
- Pending flows open `launchUrl ?? authorizationUrl` once per `flowId`, poll every 1.5 s up to a 5-minute timeout budget (ignoring transient poll transport errors), stop the elapsed clock on timeout with **Try again**, and funnel both polling and manual callback completion through one `applyResult` latch that resets if auth clears. Unmounting cancels any active flow with its `persistedRevision`, `workerGeneration`, and `flowId`.
- Error codes map explicitly: `MCP_OAUTH_CANCELLED` (neutral style), `MCP_OAUTH_IN_PROGRESS` (info banner; adopts active flow), `MCP_OAUTH_CLIENT_REGISTRATION_REJECTED` (shows provider message and focuses client-ID field), `enterprise_mode` (localized policy info banner), and other errors in red.

### Usage: what was spent and what is left

`usage/UsagePage.tsx` renders OMP statistics (`GET /api/agent/v1/usage`, covering all OMP sessions including TUI sessions) alongside configured provider account limits (`NativeAccountUsage` and `ProviderQuota`). Account numbers reflect display order, not identifiers. Matching native provider-level windows supersede duplicate Host quota windows while preserving model-level/Guest SDK windows and Work Status preferences. Unknown model pricing (`pricing === null`) renders as `"—"`; unconfigured quota plans are omitted, and failed provider reads keep their visible error and retained sample.

## Skills catalog list

`skills/catalog/SkillsCatalogRows.tsx` renders all rows directly below 100 items (`VIRTUAL_CATALOG_MIN_ROWS`) so short catalogs retain native find-in-page and sequential Tab order, and virtualizes lists of 100 or more rows inside `.overlay-scrollbar-target` (with `ESTIMATED_ROW_HEIGHT = 84`). Before virtualizing, it locates the scroller so initial `scrollTop` does not reset to 0, holds estimated height on initial render so scroll clamping does not occur, and ignores zero-height measurements while hidden.

## Integrations: provider cards

`integrations/IntegrationsPage.tsx` renders one `SourceControlProviderCard` per served source-control provider and one `TrackerSettings` per served tracker in registry order (`lib/source-control/providers/registry.ts`, `lib/trackers/registry.ts`).

`SourceControlProviderCard` derives labels, icons, and instance fields from the provider descriptor:

- Cards with `auth.login` show the service-owned sign-in hint when unauthenticated and render the signed-in user without token, add-account, or CLI-switch controls; failed status reads retain prior auth metadata and report an error, clearing only on a successful empty response.
- Where both device code (`oauth`) and token (`pat`) exist, a `SettingsChipGroup` switches between them (defaulting to the active account's method); CLI login keeps its own row. `username` and `http-password` fields adapt the token form (Gerrit); `sshUrl` (published as `instance-url` for compatibility) saves via `authSetSshUrl` (Gitea/Forgejo).
- `normalizeInstanceInput` validates origin/host, HTTPS (or loopback HTTP where allowed), ports, and reserved hosts.
- Token inputs clear only after server acceptance and are never logged; `INVALID_TOKEN` and `SourceControlInstanceOtherProviderError` keep the typed token and show the error/target provider label inline. Async work guards against runtime switches (`captureRuntime`), `github-com-device` legacy flow hides under `"Other instances"`, unknown field kinds show an update notice, and search anchors follow `integrations.source-control.<id>[.connect]` and `integrations.<id>[.add-workspace|.mapping|.session-comments]`.

`TrackerSettings` handles browser OAuth polling, disconnect, account switching (`multipleAccounts`), `TrackerProjectMapping`, and `TrackerSessionComments`. Extension-backed trackers (`ext-<guest id>`, `lib/trackers/extension.ts`) reuse `TrackerSettings` under `"Extension accounts"` in `GuestIntegrationsSection.tsx` (omitted on hosted and Capacitor mobile), reading `user` instance, `token` (`basic` scheme adds username), and `oauth` (`hasClient`) prompts from auth status `connect` and mapping connect error codes (`TOKEN_REQUIRED`, `TOKEN_REFUSED`, `USERNAME_REQUIRED`, `USERNAME_INVALID`, `INSTANCE_REQUIRED`, `INSTANCE_MISMATCH`, `UNSUPPORTED_INSTANCE`, `CLIENT_MISSING`, `TRACKER_UNAVAILABLE`, `CONNECT_SUPERSEDED`). Copy helpers in `sourceControlProviderSettings.ts` and `trackerSettingsCopy.ts` share `{provider}` / `{cli}` templates except where grammatical agreement requires tracker-specific keys.

## Magic Prompts

`magic-prompts/` uses explicit per-prompt **Save** and **Reset** actions (`packages/web/server/lib/magic-prompts/DOCUMENTATION.md`). Global scope opens by default; Project scope targets the exact project path selected in Settings without changing the active chat directory. Saving the built-in text in Global removes the override; in Project it keeps the override so it continues overriding Global.

Failed reads or `invalid` scopes render Retry without an editor. Drafts and single-flight writes isolate by runtime, scope, project, and prompt; stale reads older than the latest write are dropped. File paths render in `dir="ltr"`.

## Plugins: installed list, marketplace, capabilities

`plugins/PluginsPage.tsx` pairs an installed plugin/local-extension list with marketplace install/uninstall and capability inventory (`plugins/ExtensionControlCenter.tsx`). One page-level lifecycle bar (`Active session runtime` / `Restart idle sessions to apply`) handles active workers rather than repeating apply controls per row. `ExtensionControlCenter` omits empty sources and shows only user-facing names, scopes, and triggers.

## Agents and permissions

Custom agents remain editable, renameable, and deletable in `agents/AgentsPage.tsx`; duplicating copies the stored agent (model, `allowedTools`, and metadata) into a new draft. Permissions edit `allowedTools` through `updateAgent`.

## Project settings and the personal setup file

`projects/ProjectSettingsPanel.tsx` renders in Settings (`frame="page"`) and in the sidebar edit dialog (`frame="dialog"`), with icon/color/name header and **General**, **Actions**, **Worktrees**, and **Environment** tabs. Identity edits autosave after 450 ms via `useProjectIdentityAutoSave`, flushing valid pending names on unmount and serializing queued updates per project across editor remounts (because icon uploads can finish after unmount). Empty names are rejected and failures raise an error toast. **Close project** appears in the page header behind a confirmation dialog.

`projects/projectSetupModel.ts` maps setup edits between `.openchamber/project.json` (Team) and user project config (`packages/web/server/lib/projects`, Only me):

- Team entries edit in place; moving between files writes destination before removing source and re-reads after every edit.
- Hiding a team action writes only personal `hiddenSharedActionIds`.
- Unparseable `.openchamber/project.json` files refuse team writes so unparsed fields are not dropped.
- `useProjectSetup.ts` throws on read failure (`fetchProjectSetup`) and shows Retry rather than treating failure as an empty file.
- `projectSettingsTabs.ts` persists the Settings page tab for search navigation (`prepareSettingsSearchTarget`), while dialogs always open on General.
- Project colors use 6-digit hex presets (`lib/colorPresets.ts`); `resolveProjectColor` (`lib/projectMeta.ts`) continues rendering legacy theme-key colors until changed.

## Appearance: color mode and theme list

`openchamber/ThemeAppearancePicker.tsx` owns the color mode cards and theme list; `openchamber/ThemeSchematic.tsx` draws the preview cards:

- Schematics paint each element with the same token, `cssGenerator` fallback chain, and opacity as the live components (message text 90%, selected session row 70%, effort label 75%, inline code and background) using `Theme` objects directly (not CSS variables) so inactive themes preview accurately.
- Schematics switch layout by `isMobile`. Hovering previews on desktop without applying; tapping selects immediately on touch.
- A Light/Dark tab switch shows one column of choices matching the cards above; the list scrolls independently to cap page height, keeps the active theme scrolled into view across tab/column changes, and shows delete buttons at rest for imported themes.

## About: updates

`AboutSettings.tsx` renders app, connected-server, and `ompVersion` rows, `InstanceServiceUrls`, `OmpCommandRow`, `AboutUpdatesSection`, and `AboutReleaseNotes`. Electron checks the fork's GitHub Releases feed via its updater; Web/PWA, hosted mobile, and Capacitor update outside the app. See `components/update/DOCUMENTATION.md` for update ownership.

## Invariants

### Drafts, selection and policies

- Settings project selection leaves the chat, session list, and file tree unchanged; provider detail selection is page-local.
- Renaming a skill moves its directory in place to preserve supporting files.
- Snippet editors reset when switching snippets or drafts (including a new draft reusing a discarded name), preserve edits when refreshing the same file, and select an async create result only while that draft remains active.
- Routing saves serialize against the starting runtime (dropping pending saves on runtime switch), update only idle drafts, and preserve trailing whitespace when a response only trims the current draft; Routing prefills its initial fallback only from a concrete session-default model (never Auto).
- Existing `AGENTS.md` content (including empty files) is authoritative on disk. Window focus/visibility refreshes `AGENTS.md` while preserving dirty drafts and passes `expectedContent` on PUT so external edits return `409` instead of overwriting.

### Provider configuration and authentication

- Custom-provider edits start from stored configuration; resolved environment variables, headers, generated reasoning levels, and secrets cannot be baked into explicit configuration by unrelated edits.
- Clearing saved reasoning levels sends an empty list; new rows without levels omit the key, and protocol changes rebuild levels.
- Unchecking an image model writes `chat` explicitly so server merges do not retain `image`.
- The custom-provider form hydrates once per provider ID (`key` includes provider ID and configuration revision) so background refreshes preserve in-progress edits.
- OAuth status, completion, and cancellation keep the starting workspace/runtime and cancel abandoned attempts on unmount.
- Successful credential writes can optimistically update status until catalog refresh completes; account switching waits for the server.
- A provider routes through one active credential; credentials under other integrations remain removable, and environment-backed credentials cannot be removed in Settings.
- A single usable account hides the Use action while keeping its Active indicator; automatic account switching is opt-in per provider and merges against the latest stored list.

### MCP and source control

- MCP snippet import accepts a canonical server record or a single standard `mcpServers` entry, enforces canonical stdio/HTTP/SSE transport rules (refusing absolute command paths, URL credentials, query strings, and shell/env expansion expressions), lists omitted native options by field name, and places literal env/header secrets into private credential drafts rather than server config. Imported credentials enforce manual key normalization and refuse keys that normalization changes, validation rejects, or duplicate headers case-insensitively.
- Command import intercepts paste events (since direct clipboard reads can be denied) and splits only whole-field single-command pastes into arguments.
- Runtime MCP status outranks store diagnostics.
- Web-search choices lock when project configuration overrides the file Settings writes; missing configured providers stay named.
- Web-search fallback rows use flat `SettingsSortableList` rows (`Button` + `SettingsCardPill`); `McpPage.tsx` shares `SettingsCardPill`; `GitHubComAccountSection.tsx` and `SourceControlProviderCard.tsx` use flat `SettingsControlGroup` / `SettingsFieldRow` layouts without boxed instance containers or row top borders.
- Failed account-list reads preserve an identity's stored account; only explicit selection changes it, and public author writes leave private migration fields to the server.
- Managed SSH references stay opaque with safe labels; mounting preserves the saved key and runtime switches clear references from other machines. SSH key fields omit for non-SSH transports; transport auth and commit signing stay independent.
- Re-authentication adds credentials so existing bindings keep their original credential; short handles appear only to disambiguate identical rows.
- Stale-address and questionable-account grants stay unresolved in the endpoint editor; the System identity uses effective bindings via machine Git. Submodule and LFS grants require an identity with account and transport, and repository identities propose only for their own instance (including separate SSH hosts).
- Instance capabilities reload on descriptor identity changes; account summaries prefer the acting account. CLI accounts apply only after explicit selection, and a saved CLI switch without a matching account row remains reachable separately.
- Tracker mappings reload on account change; browser sign-in polling stops on card close/unmount. Tracker session comments default to off and govern completion/failure comments on the server.
- Extension-channel read failure preserves the last list; approval/pause changes re-read the list.

### Desktop, models and status

- Either desktop Save + restart action writes all pending restart drafts together; invalid network drafts block restart so another section's restart cannot discard them.
- The network password is write-only and omitted when unchanged; LAN access requires a valid password draft and enterprise restrictions remain server-enforced.
- Global Mini Chat and Quake combos check in-app conflicts and release an in-app binding only after storing the global combo succeeds; releasing a global combo stores it as unassigned so clearing does not restore its default.
- Shortcut recording suspends the global/in-app registry and cancels armed sequences before field handlers; recorded `Escape` stays in the recorder. Global shortcuts allow one chord (all 4 modifiers + key); in-app shortcuts allow sequences with a smaller simultaneous-key cap. `mod` maps to Command on macOS and Control elsewhere; non-macOS Meta maps to `super`.
- The reset dialog stays mounted when its trigger disappears after reset so it can finish closing.
- Passkeys are web-only. Capacitor uses native notification permissions, suppresses focused notifications, and uses generic notification text.
- Classification, goal automation, and per-session warming require an OhPiChamber server. Unavailable classification shows the server's effective safety-mode and goal-checker fallback without erasing the saved choice; admin-pinned endpoints stay read-only, and empty custom-endpoint keys keep the saved key (including draft tests).
- Server-persisted language survives cleared browser storage and syncs across clients. Enterprise font previews show the effective system font when a stored font requires a CDN.
- Session defaults preserve manual chat models and pinned agent models; offered choices require verified credentials and the live catalog. Thinking levels reset when changing models; clearing the goal-model picker returns to the small model.
- Walkthrough models exclude only explicit lack of structured output; missing metadata keeps models eligible.
- A memory-organizing model missing from the catalog stays named; removing a browser-provider extension falls back to the built-in provider. Memory refresh runs after the persisted setting write settles.
- Compaction rollback restores only fields untouched by newer writes; hand-written values outside offered steps stay selectable.
- Retention fields remain editable with automatic cleanup off (manual cleanup uses them); the In work block excludes archived sessions.
- Message-search status polling continues past an initially settled answer after toggling because debounced saves can trigger indexing later.
- Voice keys stay on the server; dictation cleanup starts off and retains the raw transcription if the small model is unavailable. Voice pickers share install state and display the server's choice when no saved model exists. `VoiceSettings` uses `Input` (`inputSize="compact"`) and `Button` primitives, and `LocalModelPicker` renders flat `SettingsRadioGroup` / `SettingsRadioOption` rows.
- Balance-only usage windows omit percentage bars and used captions.
- About offers upgrade commands only for package-manager installations; update notes cover the offered release range (a stable release offered to Canary shows only that release's notes).

### Extensions, plugins and catalogs

- Local desktop extension installation passes a path; web and remote desktop upload archives (with file drops suppressing browser navigation).
- Extension updates serialize so failures leave completed updates intact; runtime switches abort the batch and increased capability requests require review. Declining a new extension removes it while existing extensions may stay pending; changed credential grants require re-approval and cannot override enterprise refusal.
- Plugin pending state is per row; failed plugin revisions stay visible over active older revisions.
- Failed catalog-list reads disable mutations so assumed empty lists cannot overwrite other sources. Only identities with credentials change cloning; System transport uses standard Git setup. Catalog skill paths already include their source subpath.

### Remote connections

- Opening SSH switches the runtime to the forwarded URL; navigating to the remote UI changes the trusted origin and prevents the desktop shell from reconnecting a dropped tunnel.
- SSH confirmation stays inside the page's dialog focus tree (avoiding Electron Windows focus loss) and leaving the form abandons the operation and clears unresolved password state.
- Pairing shares device metadata across transports, deduplicates re-pairing by install ID, orders direct candidates before relay, redeems relay grants over a temporary tunnel without persisting them, and stores all offered transports plus the shared token on saved hosts. Re-importing updates the matching record; renaming preserves relay credentials and learned addresses, while relay-only transport changes require fresh pairing.
- Pairing auto-close requires successful reads that first observe and then lose the session; failures retain the list, and notifications fire only for matching redeemed clients. Device labels name this server's entry while exported connection labels name the issuing server; dense payloads use high-resolution QR output with low error correction.
- LAN availability comes from the server bind address (falling back to browser origin only on read failure); publishing to LAN requires a UI password.
- Only reconnecting SSH status runs the stuck-state timer; saved-host probes run per list identity, pause when hidden, and retain last state on relay-conflict failures (`RelayConflictNotice`). A running tunnel's port belongs to its identity, so port changes require a new tunnel.

### Shared controls and project editing

- Card menus and switches sit as siblings of card navigation buttons (no nested interactive elements); checkbox descriptions with links stay outside the clickable row.
- Header actions wrap before starving titles; the first rendered section drops its leading gap and divider even when earlier platform-specific sections return null.
- Select width classes use `ch` (typography scaling leaves root `rem` unchanged); number steppers reserve button space and keep intrinsic width.
- Full-width field rows stay in full-width sections; `SettingsTwoColumn` cells use `SettingsStackedField`.
- Disabled-row explanations and required warnings stay visible (touch users cannot hover or long-press). `SettingsInfoHint` and disabled-option tooltips handle trigger clicks so Base UI trigger-press close does not undo touch opening; disabled buttons use wrapper triggers and links inside popups keep click handling.
- Dragging closes row tooltips so they cannot swallow `Escape` during keyboard drag; mobile project selection uses a bottom sheet instead of select popups.
- Theme color-mode options use `div[role="radio"]` (button SVG rules clear shape fills); light-theme selected options use canvas color. Theme list padding and scroll padding match edge fades; keyboard navigation uses one tab stop, moves focus after deletion, and falls back to the first theme when missing. Theme search ranks prefix, word-prefix, and substring matches; theme import reserves a partial-result line to keep its footer steady.
- Project icon popups portal into Settings dialogs to stay inside their focus trap and stacking context; system file pickers sit outside popups so opening them does not close the popup.
- Project identity refreshes follow the store only while clean; selecting a symbol clears any uploaded image.
- Custom worktree creation commands stay personal; worktree mutation lists act as invalidation signals for an authoritative re-read.
- `SettingsNewBadge` reads the Settings device context and stays hidden outside it.
- Disabled subcontrols preserve layout space so toggling does not shift neighboring rows.
- Project setup's personal-only mode omits team setup commands while keeping team teardown commands; migrating notes/todos between local and repository storage delegates to the server.
- Model-picker Auto appears only for routing-processed selections; routing categories and fallback selections require concrete models, and compact triggers retain accessible names.
- Phone workspace tabs are device-local and keep at least one visible tab; plain Settings page titles remain accessible focus targets when the mobile header already names them.
- The floating Settings close button reserves scrollbar clearance (`settingsScrollbarClearance.ts`).

### Why Jev has a dedicated page

Jev answers OhPiChamber classification requests and the server owns its selection and keys. A dedicated Gemini key enables Jev without enabling Gemini chat models.

### Why settings links use text color and not the accent

Underlining identifies links while the accent remains reserved for primary actions; hover and focus strengthen the underline.
