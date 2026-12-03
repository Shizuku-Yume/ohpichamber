# Update release notes

## Ownership

Reads the bundled release-note index (`resources/changelog/index.json` or repo `changelog/index.json`) for the update dialog (`fetchUpdateNotes` / `renderUpdateNotes`) and Settings About (`fetchReleaseNotes`, served at `GET /api/ohpichamber/release-notes`). Release generation belongs to `scripts/changelog`.

## Behavior and invariants

- The index is read synchronously once and cached in memory (`cachedIndex`). Missing or invalid index files yield `null` (leaving updates available without notes); an empty matching range returns `[]` from `fetchReleaseNotes` or `null` from `renderUpdateNotes`.
- `VERSION_PATTERN` matches `^\d+\.\d+\.\d+$` and `DATE_PATTERN` matches `^\d{4}-\d{2}-\d{2}$`; entries failing either check are skipped.
- Range selection covers `(fromVersion, toVersion]` sorted newest-first via the injected `compareVersions` comparator (`../version-order.js`). When `since` is omitted or not older than `version`, `fetchReleaseNotes` returns only `version`.
- Text fields (`version`, `date`, `title`, `intro`) are coerced with `String(...)` and trimmed (empty becomes `null`); non-array bullet groups (`app.new`, `improvements`, `fixes`, `sdk`, `misc`) normalize to `[]`, and bullet items are coerced with `String(...)` without trimming. Missing values stay distinct from `null` until normalization.
