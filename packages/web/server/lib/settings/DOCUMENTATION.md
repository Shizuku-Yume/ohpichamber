# Settings

## Ownership

This module owns OhPiChamber's settings persistence: the instance and profile files, their migrations, path and record normalization, request sanitizing and response shaping, and the generated registry snapshot `settings-registry.json` (`bun run settings-registry:generate` writes it from the UI registry). `GET` and `PUT /api/config/settings` are registered by `../host/settings-routes.ts`, which receives this runtime from server composition. What a setting means belongs to the feature that reads it.

## Invariants

- Managed-chat model and effort overrides round-trip through `chatsDefaultModel` and `chatsDefaultVariant`; blank strings clear them. Named OpenCode agent defaults do not become a second OMP root-agent authority.

- Feature read/modify/write operations use `updateSettingsFromDisk`. The same `settings-write-queue.ts` serializes user saves and feature writes for VAPID keys, public origin and private relay configuration. Each operation rereads under the queue; a failed operation rejects only its caller. Profile surfaces, unreadable-preference protection, icon preservation and reserved OMP preferences retain their existing owners.

- Settings callers that regenerate persisted identity use the strict reader: only ENOENT means first run. Corrupt JSON, non-object content, and I/O errors throw so a transient read failure cannot replace pairing keys and orphan devices.
- Settings writes replace complete files atomically because Electron and SSH readers can treat a partial JSON read as an empty document and then overwrite the user's settings. Only directories created by the write receive tightened permissions; existing administrator permissions and ACLs remain intact.
- Saves and reads share one validated view of the two files (`settings-file-state.ts`). A torn, locked or invalid file keeps serving its last valid content and pauses writes instead of degrading to an empty document; a file deleted outside keeps its last valid content in memory so the next save restores it rather than reseeding empty preferences. Only ENOENT before the first successful read means an empty document.
- Every save runs inside the cross-process file lock of `settings-exclusive-save.ts` and first takes in pending external edits: the user's keys win, every other outside key survives. Publication is revision-checked against the snapshot the save read; a file that changed underneath answers a conflict the queue retries from a fresh snapshot instead of failing the save spuriously or silently dropping it.
- A read that migrates legacy keys never writes inline beside the save queue: `settings-migrated-reader.ts` recomputes and writes the migration inside a queue turn, and a read made while the queue is busy serves the migrated values without writing.
- A save's profile-writability comes from its own read (`profileUnreadable` threaded through the write), never from the shared flag a concurrent read can flip.
- External edits reconcile through `settings-reconciliation.ts`: a valid `preferences.json` owns the whole profile, legacy-mirror profile edits inside `settings.json` are adopted into the preferences fields and the mirror rewritten, and reconciled changes are announced on the control stream with their key list so open clients live-apply them. Device-local, native-shell-owned, computed and secret keys are never announced.
- Write-path reads outside the runtime (gh CLI switches, Linear session comments, Electron shell and SSH manager mutations) read fail-closed through `settings-update-read.ts` / `readJsonObjectForUpdate`: any read failure other than a missing file throws before anything is written, so a locked or half-written file never wipes saved projects. Display-only reads stay lenient because they write nothing.
- Question presentation (`questionsInChat`) is a persisted boolean. Both chat and popup choices survive Host sanitizing; absent or invalid values do not overwrite the preference.
- `savePastedImagesAsFiles` is a profile boolean for Host-owned attachment saving. Both choices survive sanitizing, merging and response shaping; unrelated writes retain the choice.
- Project validation preserves entries after permission or transient filesystem failures. Project context reconciliation merges lists by identity across ID changes because a directory move cannot merge two existing `context.json` files; version-1 string conversion stays owned by `project-context`, and the destination wins when both values remain strings.
- Project-folder migration also checks raw names that the filesystem can hold because older IDs can still have data there. Orphan recovery uses a unique setup-command match against an otherwise empty canonical project; an orphan's folder is named by its actual raw filename.
- Empty notification templates select language-aware defaults. Migration clears only the old seeded English set and preserves user-authored text. Splitting scheduled tasks from the control tool preserves an earlier choice to disable that tool.
- Settings logs contain changed field names only because values can include credentials. Device keys remain local to the client, and each failed queued save rejects only its own caller so later saves can still run.
- A missing model-variant entry means the client never sent a selection; explicit null means Default. A variant without its model is discarded, and an empty dreaming-model selection remains a choice of the default model. Model IDs can contain slashes after the provider separator.
- Sidebar-order saves from older clients preserve omitted built-in sections beside their stored neighbours (`settings-sidebar.ts`, which validates every sidebar section, pin list and Pages field). Page ids in `sidebarPageOrder` and `sidebarHiddenPages` run to 128 characters, since an extension page is `guest:` plus an extension id of up to 64. The generated settings registry remains authoritative for writable keys; its JSON snapshot is loaded with `createRequire` because the server runs plain ESM across Node versions with differing import-attribute support.

- Session cost amounts stay ordered yellow below red (`settings-session-limits.ts`): an update carrying both amounts at or past equality is dropped, and a merge that would put the stored pair out of order keeps the stored pair, a side never saved counting as its default ($5 yellow, $20 red). Amounts that are not positive and finite never reach the document, so a bad value cannot replace a good one.

## Decisions

### Why settings preserve the transcription prompt as typed

`settings-dictation.ts` keeps `sttPrompt` untrimmed because the client applies
the save response to the field as the user types. Dictation trims it when
starting a transcription.

### Why request values and sanitized settings have separate types

`settings-helpers.ts` keeps unchecked settings fields schema-derived and unknown;
`SanitizedSettings` describes only the fields its checks establish. In particular,
notification templates are passed through after an object check that also accepts
arrays, and provider logo MIME types keep the schema's inferred string type.
Merged disk settings remain unchecked because migrations preserve legacy keys.
The path normalizers preserve non-string inputs unchanged. Their conditional
return types express that passthrough, while string callers receive strings.
Normalized projects, model references and skill catalogs are owned by
`settings-normalization-runtime.ts`; tunnel presets use the existing contract
from `tunnels/managed-config.ts`.

Usage-group property reads retain JavaScript's primitive boxing and nullish
`TypeError`. Optional unknown properties describe those
reads without claiming that unchecked entries are valid group configurations.
Falsy custom-group entries still short-circuit before reading their properties.

### Why Zod's undefined catch has a local declaration

Zod accepts `catch(undefined)` at runtime and returns undefined on failure, which
the effort sanitizer discards. `zod-catch.d.ts` adds that overload without changing
the schema. Its output includes undefined and keeps object fields optional;
it does not claim an optional inner schema or an `unwrap` result the runtime
does not provide.

### Why persistence readers keep unchecked field values

Instance reads accept every non-null object, including arrays. Preference reads
reject arrays as containers, check the version and entry layout, and leave each
stored value unchecked. Both readers therefore use the schema-derived
`SettingsDocument` fields. A successful file read does not establish sanitized
projects, tunnel presets, notification text or permission modes.

Property guards preserve primitive boxing where legacy code reads optional
properties. Null project entries and non-list tunnel presets still fail during
queued persistence. Array checks and own-property checks remain at dictionary
and file boundaries, including token string checks that reject inherited object
members. Internal migration inputs and sanitized project paths no longer need
object or string rechecks. Filesystem error-code guards retain the existing
object acceptance rule. Temporary-file cleanup and an invalid legacy directory
remain best-effort operations.

### Why orphan recovery runs once and not on every settings read

Unmatched orphan files remain on disk, so repeating the scan adds filesystem work without new evidence. The process remembers the first attempt, including before its first await, to prevent concurrent and frequent settings reads from repeating it.

### Why settings project validation runs only on project updates

Validation probes every project's filesystem path. Theme and window-state saves need no such work, so unrelated updates preserve the project list without revalidating it.

## Modules

- `packages/web/server/lib/settings/settings-runtime.js`: Settings persistence runtime (disk IO, migrations, normalization, project validation, and persisted update serialization). With no project stored, the legacy migration turns a stored `lastDirectory` into the first project, except a folder inside the chats roots (`chatRoots` dep, compared lexically and by realpath): with no project open the UI's last directory is usually a chat's, and a chat belongs to no project.
- `packages/web/server/lib/settings/settings-helpers.js`: Settings payload sanitization/format helpers runtime for response shaping and persisted merge prep. `lastDirectory: ''` is kept as written: the UI sends it when the last project is removed, and every reader (the warm-up, the legacy last-directory-to-project migration, request directory resolution) treats it as unset.
- `packages/web/server/lib/settings/settings-normalization-runtime.js`: path/settings/tunnel normalization and sanitization helpers runtime used by settings/routes/config wiring. Project records keep `labelSource` beside `label` so every client can tell a derived label from one the user typed; an unknown value, or a source without a label, is dropped.

## Public exports (settings-runtime.js)
- `createSettingsRuntime(dependencies)`: creates settings lifecycle runtime for read/migrate/persist concerns.
- Returned API:
  - `readSettingsFromDisk()`
  - `readSettingsFromDiskMigrated()`
  - `writeSettingsToDisk(settings)`
  - `persistSettings(changes)`
  - `PUT /api/config/settings` preserves each project's Host-owned `iconImage` from the current settings inside the write queue, matching by normalized path. Project icon routes alone update that field; client project-list saves still control membership and other project fields.
  - `registerSessionProject(resolveProject)`: resolves one project against the
    latest registry inside the settings write queue and appends only if absent.
    It preserves unrelated keys and navigation pointers, writes only the instance
    document, rejects malformed input settings and reports success after the
    atomic write. Trust checking belongs to the session destination route.
- Persistent per-session permission modes are stored under `permissionAutoAccept`, and the mode for new sessions under `permissionDefaultMode`; execution ownership lives in `lib/permission-auto-accept/`.
- Queued follow-up messages live in `<data-dir>/message-queue.json`, not in settings; execution ownership lives in `lib/message-queue/`.
- Shared sidebar preferences are stored as validated top-level fields: `sidebarProjectDisplayMode`, `sidebarSessionGroupingMode`, `sidebarListSessionGrouping`, `sidebarProjectSortOrder`, `sidebarShowChatsSection`, `sidebarShowWorkSection`, `sidebarShowPinnedSection`, `sidebarDetailedZoneRows`, and `sidebarWorktreeNameByBranch`. Device-local picker selection and sticky-header state do not enter either settings file.
- Two files (`settings-files.js`): `settings.json` holds instance facts and any legacy or unknown keys; `preferences.json` beside it holds every key the generated registry snapshot (`settings-registry.json`) marks `profile`, as `{ version: 1, fields: { key: { value, updatedAt, surfaces? } } }`. Keys the snapshot marks `perSurface` are stored per surface kind: `GET`/`PUT /api/config/settings` read the client's kind from the `surface` query parameter (`settingsSurfaceOf`; the legacy `x-openchamber-surface` header is still honoured, but a header forces a CORS preflight that cross-origin shells and older instances refuse, so clients must not send one) (`web`, `desktop`, `vscode`, `mobile`; anything else means base), `persistSettings(changes, { surface })` writes a changed per-surface key under `surfaces[surface]` and never touches its base, and `readSettingsFromDisk({ surface })` resolves that kind's value first, the base otherwise. A write only clears a per-surface key its own view held: a key set from one kind alone has no base, so another kind's write or a base write never sees it and must keep it (`buildPreferencesFields`); dropping it there once wiped a fresh setting on every unrelated save. Callers without a surface (migrations, the seed, server-side feature writers) read and write the base. `readSettingsFromDisk()` returns the merged document and seeds `preferences.json` once from an existing `settings.json` (which it leaves intact). An existing `preferences.json` that fails to parse is a failure, not an empty profile: it is never seeded or overwritten, the merged read serves the instance part, and `persistSettings` drops profile keys with a warning until the file is fixed or removed. `writeSettingsToDisk(document)` splits by scope and writes `settings.json` as the instance part plus a copy of the profile's base values (`legacySettingsDocumentOf`): a build from before the split reads only that file, so a rollback keeps the user's preferences, while current builds ignore the copy because `preferences.json` wins in the merge; device keys are dropped from writes. Modules that read one profile key off the disk on a hot path use `readMergedSettingsSync`.

## Public exports (settings-files.js)
- `parsePreferencesDocument(raw)`, `serializePreferencesDocument(fields)`, `flattenPreferences(fields)`, `buildPreferencesFields(previousFields, document, now)`, `instancePartOf(document)`, `seedPreferencesFrom(document, now)`, `readMergedSettingsSync({ fs, path, settingsFilePath })`, `getSettingsScope(key)`, `isProfileSettingsKey(key)`, `isDeviceSettingsKey(key)`, `preferencesFilePathFor(settingsFilePath, path)`.
- The VS Code extension host writes the same two files with the same shape (`packages/vscode/src/settings-files.ts`); format changes go to both.

## Public exports (settings-helpers.js)
- `createSettingsHelpers(dependencies)`: creates settings helper runtime for settings request/response shaping.
- Returned API:
  - `normalizePwaAppName(value, fallback?)`
  - `sanitizeSettingsUpdate(payload)`
  - `mergePersistedSettings(current, changes)`
  - `formatSettingsResponse(settings)`

## Public exports (settings-normalization-runtime.js)
- `createSettingsNormalizationRuntime(dependencies)`: creates normalization/sanitization runtime for shared settings and tunnel helper logic.
- Returned API:
  - `normalizeDirectoryPath(value)`
  - `normalizePathForPersistence(value)`
  - `normalizeSettingsPaths(input)`
  - `listSettingsPaths(input)`: every path in a settings document, spelled the way `canonicalPaths.of` is asked for it
  - `normalizeTunnelBootstrapTtlMs(value)`
  - `normalizeTunnelSessionTtlMs(value)`
  - `normalizeManagedRemoteTunnelHostname(value)`
  - `normalizeManagedRemoteTunnelPresets(value)`
  - `normalizeManagedRemoteTunnelPresetTokens(value)`
  - `isUnsafeSkillRelativePath(value)`
  - `sanitizeTypographySizesPartial(input)`
  - `normalizeStringArray(input)`
  - `sanitizeModelRefs(input, limit)`
  - `sanitizeSkillCatalogs(input)`
  - `sanitizeProjects(input)`

### Why canonical paths are looked up before a settings read and not during it

`canonical-paths.ts` resolves symbolic links (the JavaScript `fs.realpath`, which keeps a Windows drive letter where the native one answers the UNC path) and, on `win32` and `darwin`, recovers the on-disk casing of each component by listing its ancestors, so a project stored in the wrong case still matches the directory the runtime reports (#1913). An exact name wins, so case-sensitive volumes are never rewritten; a path that cannot be resolved stays as stored; a backslash is a legal name character on macOS. `readSettingsFromDiskMigrated`, `persistResolvedSettings` and session project registration call `refresh` for every path in the document, then the synchronous normalizers read the answers through `canonicalPaths.of`. The normalizers used to call `realpathSync` and `readdirSync` themselves, which froze the whole desktop app for the length of an SMB timeout on every settings read while a project's share was offline (#2096).

A refresh asks `../directory-reachability` first and never touches an unreachable path: its last canonical form, or the stored one, stays in use. It waits at most half a second; a later answer is used by the next read. Lookups run one at a time, so a share that dies mid-lookup holds one pool thread. One refresh lists each shared ancestor once (#6084), and nothing is cached between refreshes except the answers, which every reachable refresh replaces. Project validation likewise keeps an unreachable project: only a folder known to be gone is dropped.

