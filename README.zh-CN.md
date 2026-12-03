<div align="center">

<img src="packages/electron/resources/icons/icon.png" alt="OhPiChamber" width="112" />

<h1>OhPiChamber</h1>

<p>基于 Oh My Pi 构建的 OpenChamber AI 编程可视化工作区，覆盖桌面、Web 与移动端。</p>

<p>
  <a href="README.md">English</a> | 简体中文
</p>

<p>
  <a href="#概述">概述</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#支持平台">支持平台</a> ·
  <a href="#安装">安装</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="#文档">文档</a> ·
  <a href="#许可证">许可证</a>
</p>

</div>

---

## 概述

**OhPiChamber** 是 [OpenChamber](https://github.com/openchamber/openchamber) 面向 [Oh My Pi](https://github.com/can1357/oh-my-pi)（[omp.sh](https://omp.sh)）的分支版本，将 OpenChamber 的图形化工作区带到桌面端、Web 端与移动端。

## 核心能力

### 会话、项目与编排

按项目组织会话，或在仓库之外创建独立对话，并通过 Git worktree 隔离并行分支任务。支持切换会话模式、配置带 Token 预算的 **Session Goals**，以及在持久化消息队列中编辑或立即发送排队消息。可通过 **Multi-run** 并排对比多模型输出并用 **Fusion** 汇总结果，实时查看、干预或取消子代理，跟踪待办事项，运行工作流与定时任务，并在会话旁维护项目笔记、计划与待办清单。

### 代码审查、Git 与实时工作区

支持并排查看代码差异与 AI 引导的 **Changes Walkthrough**。在统一 Git 面板中完成暂存、提交、分支与 Git 身份管理，处理 GitHub、GitLab、Gitea 与 Gerrit 的 PR/MR 与 Issue 工作流，并可连接 Linear。可在内置编辑器（支持 Vim 模式）中编辑文件或调用外部编辑器（VS Code、Cursor、Windsurf、Sublime Text），在集成终端中执行命令，通过实时 **Preview** 预览本地开发服务，并在桌面端内置浏览器面板中打开页面。

### 模型、审批、技能与定制

支持通过 API 密钥、OAuth / 设备流登录或自定义 OpenAI 兼容端点接入模型提供商，并提供自动模型路由、预设与角色配置以及用量/配额统计。通过原生 Oh My Pi 工具审批控制代理操作，支持可配置的权限模式与允许/拒绝规则。支持技能目录（`SKILL.md`）、MCP 服务器、交互式 **Agent Pages**、语音听写与朗读，以及基于 Guest SDK（`ohpichamber-sdk`）的第三方扩展。界面提供 30+ 套内置浅色与深色主题、VS Code 主题导入、自定义 JSON 主题以及 15 种界面语言。

### 跨设备协同与远程访问

可在桌面端（Electron）、Web/PWA 与移动端（iOS 和 Android）之间切换，接入同一组项目与会话。通过一次性二维码（`ohpichamber://`）完成设备配对，并借助端到端加密私有中继、隧道（Cloudflare、ngrok、Tailscale）或反向代理从本地网络之外访问工作区。

## 支持平台

| 平台 | 构建产物与运行时 | 说明 |
| --- | --- | --- |
| **桌面端 (Electron)** | Linux x64 与 arm64 (`AppImage`)、Windows (`x64` / `arm64` 安装包与便携构建)、macOS (`arm64` / `x64` DMG 与 ZIP) | 原生桌面应用，详见[安装指南](packages/docs/content/docs/zh-cn/install.mdx)。 |
| **Web 与 PWA** | `ohpichamber` CLI（`npm` 包 `ohpichamber`） | 可在本地或服务器上运行，并可从浏览器安装为渐进式 Web 应用 (PWA)。 |
| **移动端 (Capacitor)** | Android (`APK`)、iOS (`IPA`) | 连接至已有的 OhPiChamber 服务器，详见[移动应用指南](packages/docs/content/docs/zh-cn/mobile.mdx)。 |
| **Docker** | `linux/amd64`（`Dockerfile` 与 `docker-compose.yml`，内置 `cloudflared`） | 容器化主机部署。 |

## 安装

### 桌面端与移动端

从 [GitHub Releases](https://github.com/Shizuku-Yume/ohpichamber/releases/latest) 下载桌面端安装包与 Android APK，并参考[安装指南](packages/docs/content/docs/zh-cn/install.mdx)完成各平台安装。iOS 安装及二维码设备配对见[移动应用指南](packages/docs/content/docs/zh-cn/mobile.mdx)。

### Web 与 PWA (CLI)

运行环境需要 Node.js 24.14+、`PATH` 中的 Bun 1.3.14+ 以及 `git`：

```bash
curl -fsSL https://raw.githubusercontent.com/Shizuku-Yume/ohpichamber/main/scripts/install.sh | bash
ohpichamber --ui-password your-strong-password
```

也可以直接使用 `bun add -g ohpichamber` 或 `npm install -g ohpichamber` 安装 CLI。首次启动会从 GitHub Release 下载当前平台的 Agent 运行时（约 250 MB）；无法访问 GitHub 的机器可以先下载 Release 里的 `ohpichamber-agent-runtime-<version>-<platform>-<arch>.tar.gz`，再用 `OHPICHAMBER_AGENT_RUNTIME_ARCHIVE` 指向它。启动后打开终端输出的地址（默认 `http://localhost:3000`）并输入界面密码登录。常用参数与子命令包括 `--port`、`--lan`、`tunnel`、`startup enable` 与 `connect-url --qr`。

当机器的 `PATH` 中没有其他 `omp` 二进制文件时，OhPiChamber 会提供一个内置 `omp` 命令（Linux 与 macOS 下为 `~/.local/bin/omp`，Windows 下为 `omp.cmd`，Docker 镜像中为 `/usr/local/bin/omp`），与应用共用 `~/.omp/agent` 目录；若用户之后自行安装了 `omp`，该命令会自动让位。

### Docker

```bash
export OHPICHAMBER_UI_PASSWORD=your-strong-password
mkdir -p data/ohpichamber data/omp data/ssh workspaces
sudo chown -R 1000:1000 data/ohpichamber data/omp data/ssh workspaces
docker compose up -d --build
curl -fsS http://localhost:3000/api/agent/v1/ready
```

## 本地开发

从源码构建需要 Node.js 24.14+、`package.json` 中声明的 Bun 版本以及 `git`。

| 命令 | 用途 |
| --- | --- |
| `bun install` | 安装工作区依赖 |
| `bun run dev` | 启动带热更新的 Web 开发服务器 |
| `bun run electron:dev` | 以开发模式启动 Electron 桌面应用 |
| `bun run build` | 构建各工作区包 |
| `bun run test` | 运行测试套件 |
| `bun run type-check` | 对工作区包执行类型检查 |
| `bun run lint` | 对工作区源码执行代码检查 |
| `bun run docs:validate` | 校验文档页面与链接 |

## 文档

- [安装指南](packages/docs/content/docs/zh-cn/install.mdx) — 各平台构建产物、前置依赖与部署方式
- [快速开始](packages/docs/content/docs/zh-cn/quickstart.mdx) — 初始配置与应用选择
- [移动应用指南](packages/docs/content/docs/zh-cn/mobile.mdx) — Android、iOS 安装与设备配对
- [反向代理配置](docs/REVERSE_PROXY.md) — 在反向代理后运行 OhPiChamber（英文）
- [自定义主题](docs/CUSTOM_THEMES.md) — 编写与加载自定义主题（英文）
- [备份与恢复](docs/BACKUP_AND_RESTORE.md) — 数据保留与迁移（英文）
- [桌面端说明](packages/electron/README.md) 与 [移动端说明](packages/mobile/README.md) — 各端构建参考（英文）
- [Guest SDK](packages/sdk/DOCUMENTATION.md) — 开发第三方扩展（英文）
- [安全策略](SECURITY.md) — 漏洞反馈（英文）

## 许可证

OhPiChamber 基于 [OpenChamber](https://github.com/openchamber/openchamber) 分支并由 [Oh My Pi](https://github.com/can1357/oh-my-pi) 驱动。

依据 [MIT 许可证](LICENSE)发布（`Copyright (c) 2025 Bohdan Triapitsyn`，保留原作者署名）。
