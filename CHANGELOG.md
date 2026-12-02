# Changelog

<!-- Legacy copy for app versions up to 1.22.1, which fetch this file for their update notes. Generated from changelog/*.md while it exists; delete it after 2026-09-19 and nothing will recreate it. -->

## [1.1.0] - 2026-12-02

### Improvements

- **Configuration names:** Environment variables now start with `OHPICHAMBER_`, and project settings, workflows, plans and notes live in `.ohpichamber/` inside the repository. Before upgrading, rename every `OPENCHAMBER_*` variable and run `mv .openchamber .ohpichamber` in each project; the old names are no longer read.
- Desktop/Web: Appearance and layout preferences saved in the browser, including the chosen theme, reset once after updating.
- Mobile/iOS: Home-screen widgets and Control Center controls need to be added again after updating.
- Server: The enterprise policy file moves to `/etc/ohpichamber/policy.json`.

### Fixes

- **Settings/Providers:** Uploaded provider logos and logos added by extensions show again, and an uploaded logo takes precedence over the chosen icon.

### SDK

- Manifests declare the minimum app version in `engines.ohpichamber`, and the SDK exports `OHPICHAMBER_SDK_API_VERSION` and `OHPICHAMBER_SDK_CHANNEL`. Rebuild extensions against `ohpichamber-sdk` 1.1.0 so they can connect to this version.

## [1.0.0] - 2026-12-02

OhPiChamber 1.0.0 is the first release built on Oh My Pi (OMP) across Web/PWA, Electron desktop, mobile, Docker, and the Guest SDK.

### New

- **Oh My Pi engine:** Sessions, streaming responses, tool cards, permissions, modes, goals, background jobs, checkpoints, and subagents run directly on the bundled Oh My Pi 19.2.1 runtime.
- **Bundled `omp` terminal command:** Desktop, CLI, and Docker installs provide an `omp` command backed by the bundled runtime when no other `omp` is on PATH, sharing the same `~/.omp/agent` configuration.
- **Native approvals and permission modes:** Tool approval cards follow Oh My Pi's own permission rules (`write` default so workspace edits proceed while shell execution asks), with four approval modes configurable in Settings → Sessions → Permissions.
- **Session modes, goals, and checkpoints:** Switch between normal, plan, goal, and workflow sessions; review plans, rewind checkpoints, steer or queue follow-ups, and run `/btw` side questions without losing the main thread.
- **Background jobs and live workbench:** Track running shells and agents from the composer strip and jobs sheet, inspect diffs, edit files, open terminals, and manage Git, GitHub, GitLab, Gitea, Gerrit, and Linear from one workspace.
- **Multi-platform packages:** Ships Linux x64/arm64 AppImages, Windows x64/arm64 installers, unsigned macOS arm64/x64 DMG/ZIP builds, signed Android APK, unsigned iOS IPA workflow artifact, standalone `ohpichamber` CLI/web package, and Docker Compose setup.

### Improvements

- **Session timeline and workbench polish:** Switch the sidebar between Grouped and Timeline views, preview audio, video, CSV tables, fonts, and diagrams in the Files panel, and use optional animated activity indicators for running sessions.
- **Settings alignment:** Provider credentials, model roles, thinking levels, memory, MCP servers, skills, and OMP configuration live in one unified Settings surface with instant search.
- **Internationalization:** Full interface coverage across 15 locales and product documentation in 12 languages.

### SDK

- **`ohpichamber-sdk` 1.0.0:** Guest panel manifest parser, iframe host bridge (`connectHost`), and background extension actions (`mode: "background"`) published for third-party extensions on Web and Desktop.

### Misc

- Bundled Oh My Pi runtime `19.2.1`; requires Node.js 24.14+ and Bun 1.3.14+ for standalone CLI/web installs.
- OpenCode runtime integration and the VS Code extension are removed; VS Code theme import and external editor launch remain supported.
