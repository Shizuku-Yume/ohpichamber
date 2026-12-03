<div align="center">

<img src="packages/electron/resources/icons/icon.png" alt="OhPiChamber" width="112" />

<h1>OhPiChamber</h1>

<p>OpenChamber's visual workspace for AI coding, built on Oh My Pi across desktop, web, and mobile.</p>

<p>
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="#overview">Overview</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#platforms">Platforms</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#development">Development</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#license">License</a>
</p>

</div>

---

## Overview

**OhPiChamber** is a fork of [OpenChamber](https://github.com/openchamber/openchamber) built for [Oh My Pi](https://github.com/can1357/oh-my-pi) ([omp.sh](https://omp.sh)). It brings OpenChamber's graphical workspace to desktop, web, and mobile on top of the Oh My Pi runtime.

## Capabilities

### Sessions, Projects & Orchestration

Organize sessions by project, keep standalone Chats outside repositories, and isolate parallel branches in Git worktrees. Switch session modes, set **Session Goals** with token budgets, and edit or immediately send prompts in a persistent message queue. Compare runs side by side with **Multi-run**, synthesize results with **Fusion**, monitor, steer, or cancel live subagents, track todos, run workflows and scheduled tasks, and keep project notes, plans, and to-do lists alongside your sessions.

### Code Review, Git & Live Workspace

Inspect side-by-side diffs and step through an AI-guided **Changes Walkthrough**. Stage, commit, and manage branches and Git identities in a unified Git panel, handle pull requests and issues across GitHub, GitLab, Gitea, and Gerrit, and connect Linear. Edit files in the built-in editor with Vim mode or open them in external editors (VS Code, Cursor, Windsurf, Sublime Text), run commands in the integrated terminal, preview local dev servers in live **Preview**, and open pages in the desktop browser pane.

### Models, Approvals, Skills & Customization

Connect model providers with API keys, OAuth/device-flow sign-in, or custom OpenAI-compatible endpoints, with auto model routing, presets and roles, and usage/quota tracking. Review agent actions through native Oh My Pi tool approvals with configurable permission modes and allow/deny rules. Extend workflows with the Skills catalog (`SKILL.md`), MCP servers, interactive **Agent Pages**, voice dictation and text-to-speech, and third-party extensions built with the Guest SDK (`ohpichamber-sdk`). Customize the workspace with 30+ built-in light and dark themes, VS Code theme import, custom JSON themes, and 15 interface languages.

### Cross-Device Continuity & Remote Access

Switch between Desktop (Electron), Web/PWA, and Mobile (iOS and Android) on the same projects and sessions. Pair devices with one-time QR codes (`ohpichamber://`) and reach your workspace outside your local network via an end-to-end encrypted private relay, tunnels (Cloudflare, ngrok, Tailscale), or a reverse proxy.

## Platforms

| Platform | Artifacts & Runtime | Details |
| --- | --- | --- |
| **Desktop (Electron)** | Linux x64 & arm64 (`AppImage`), Windows (`x64` / `arm64` installer and portable build), macOS (`arm64` / `x64` DMG and ZIP) | Native desktop app; see the [Install Guide](packages/docs/content/docs/install.mdx). |
| **Web & PWA** | `ohpichamber` CLI (`npm` package `ohpichamber`) | Runs locally or on a server and installs as a Progressive Web App. |
| **Mobile (Capacitor)** | Android (`APK`), iOS (`IPA`) | Connects to an existing OhPiChamber server; see the [Mobile Guide](packages/docs/content/docs/mobile.mdx). |
| **Docker** | `linux/amd64` (`Dockerfile` and `docker-compose.yml`, includes `cloudflared`) | Containerized host deployment. |

## Installation

### Desktop & Mobile

Download Desktop installers and Android APKs from [GitHub Releases](https://github.com/Shizuku-Yume/ohpichamber/releases/latest) and follow the platform setup steps in the [Install Guide](packages/docs/content/docs/install.mdx). For iOS setup and QR device pairing, see the [Mobile Guide](packages/docs/content/docs/mobile.mdx).

### Web & PWA (CLI)

Requires Node.js 24.14+, Bun 1.3.14+ on `PATH`, and `git`:

```bash
curl -fsSL https://raw.githubusercontent.com/Shizuku-Yume/ohpichamber/main/scripts/install.sh | bash
ohpichamber --ui-password your-strong-password
```

You can also install the CLI directly with `bun add -g ohpichamber` or `npm install -g ohpichamber`. The first start downloads the Agent runtime for your platform (about 250 MB) from the GitHub release; on a machine without GitHub access, point `OHPICHAMBER_AGENT_RUNTIME_ARCHIVE` at a copy of the release's `ohpichamber-agent-runtime-<version>-<platform>-<arch>.tar.gz`. Open the URL printed by the CLI (default `http://localhost:3000`) and sign in with your UI password. Common options and subcommands include `--port`, `--lan`, `tunnel`, `startup enable`, and `connect-url --qr`.

When no other `omp` binary is present on `PATH`, OhPiChamber provides a bundled `omp` command (`~/.local/bin/omp` on Linux and macOS, `omp.cmd` on Windows, `/usr/local/bin/omp` in Docker) sharing `~/.omp/agent` with the app, and defers automatically to any user-installed `omp`.

### Docker

```bash
export OHPICHAMBER_UI_PASSWORD=your-strong-password
mkdir -p data/ohpichamber data/omp data/ssh workspaces
sudo chown -R 1000:1000 data/ohpichamber data/omp data/ssh workspaces
docker compose up -d --build
curl -fsS http://localhost:3000/api/agent/v1/ready
```

## Development

Building from source requires Node.js 24.14+, the Bun version declared in `package.json`, and `git`.

| Command | Purpose |
| --- | --- |
| `bun install` | Install workspace dependencies |
| `bun run dev` | Start the web development server with HMR |
| `bun run electron:dev` | Launch the Electron desktop app in development mode |
| `bun run build` | Build workspace packages |
| `bun run test` | Run test suites |
| `bun run type-check` | Type-check workspace packages |
| `bun run lint` | Lint workspace sources |
| `bun run docs:validate` | Validate documentation pages and links |

## Documentation

- [Install Guide](packages/docs/content/docs/install.mdx) — Platform artifacts, prerequisites, and deployment options
- [Quickstart](packages/docs/content/docs/quickstart.mdx) — Initial setup and choosing an app
- [Mobile Guide](packages/docs/content/docs/mobile.mdx) — Android, iOS setup, and device pairing
- [Reverse Proxy Setup](docs/REVERSE_PROXY.md) — Running OhPiChamber behind a reverse proxy
- [Custom Themes](docs/CUSTOM_THEMES.md) — Authoring and loading custom themes
- [Backup & Restore](docs/BACKUP_AND_RESTORE.md) — Preserving and restoring data
- [Desktop Shell Reference](packages/electron/README.md) & [Mobile Shell Reference](packages/mobile/README.md) — Platform build details
- [Guest SDK](packages/sdk/DOCUMENTATION.md) — Building third-party extensions
- [Security Policy](SECURITY.md) — Reporting vulnerabilities

## License

OhPiChamber is forked from [OpenChamber](https://github.com/openchamber/openchamber) and powered by [Oh My Pi](https://github.com/can1357/oh-my-pi).

Released under the [MIT License](LICENSE) (`Copyright (c) 2025 Bohdan Triapitsyn`, original attribution retained).
