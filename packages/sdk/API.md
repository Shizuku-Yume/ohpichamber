# ohpichamber-sdk — developer API reference

What third-party guest authors import and call. Source of truth: [packages/sdk/src](https://github.com/Shizuku-Yume/ohpichamber/tree/main/packages/sdk/src). Author guides live in the [product docs](https://github.com/Shizuku-Yume/ohpichamber/tree/main/packages/docs/content/docs) (`sdk.mdx`, `sdk/host.mdx`, `sdk/ui.mdx`) and in [GUEST_SERVICES.md](./GUEST_SERVICES.md) for local services.

**Package:** `ohpichamber-sdk`

**API version:** manifest `apiVersion: 1`, wire envelope `v: 2` (private `MessagePort` bootstrap)

**Runtimes that load guests:** Web and Electron. `loadGuestCatalog` currently marks mobile surfaces `unsupported`, so mobile opt-in fields (`panel.mobile`, `page.mobile`) are accepted by the SDK schema but inactive in the current mobile shell.

Wire `v: 2` is the private bootstrap transport; manifest `apiVersion` stays `1` because the `manifest`/`contributes` schema did not change. The host refuses a `v: 1` window `hello` and names the mismatch in the pane instead of waiting for a timeout; a `v: 1` bootstrap announcement is dropped without granting anything.

Two entrypoints:


| Import                | Role                                                           |
| --------------------- | -------------------------------------------------------------- |
| `ohpichamber-sdk`    | Manifest parse, iframe protocol, `connectHost`                 |
| `ohpichamber-sdk/ui` | Optional DOM drawing kit (buttons, fields, lists, popups) |


---

## Ship checklist (install fails without these)

`inspectGuestPackage` (Settings → Extensions install) checks the folder or zip **on disk**. Parse alone is not enough. No OhPiChamber runtime compiles TypeScript: packaged desktop, `ohpichamber serve`, and the dev server all serve the built `.js` files as they sit in the package.


| Must exist                                                                       | When                                            | Failure code       |
| -------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------ |
| Semver `version` on `package.json` (`1.0.0`)                                     | Always on install                               | `invalid-manifest` |
| `panel.entry` or `background.entry` HTML file | Every declared entry | `invalid-manifest` |
| Every relative `<script src="…">` `.js` from that HTML | Every declared entry | `missing-build` |
| File named by `panel.icon`                                                       | Only when icon ends in `.svg` (e.g. `icon.svg`) | `invalid-manifest` |
| File named by `service.entry` (e.g. `service/main.js`)                               | When `contributes.service` is set                 | `missing-build`    |


**Icon.** Remixicon kebab name (`window`) needs no file. A package SVG path (`icon.svg`) must sit inside the package. URLs and absolute paths fail parse as `invalid-panel-icon`. Missing SVG on disk fails install as `invalid-manifest`.

**Panel JS.** Classic IIFE. The iframe cannot load ESM. Point `panel/index.html` at `./main.js` and ship that file.

**Service JS.** Same rule as the panel: `service.entry` must be compiled JS already in the package. `.ts` alone fails as `missing-build`.

Bundle with the SDK helper from the guest folder (`--node` targets Node for the service):

```bash
bunx openchamber-guest-bundle panel/main.ts panel/main.js
bunx openchamber-guest-bundle --node service/main.ts service/main.js
bunx openchamber-guest-check   # says what the host would refuse
```

Zip or folder for install should include at least: `package.json`, `panel/index.html`, `panel/main.js`, and any declared `icon.svg` / `service/main.js`. Skip `node_modules` and TypeScript sources. Zip and git installs land in `{dataDir}/extensions/{id}`. See [GUEST_SERVICES.md](./GUEST_SERVICES.md).

---

## 1. `connectHost` — iframe client

```ts
import { connectHost, HostRequestError } from 'ohpichamber-sdk';

const host = connectHost();
```

Throws `HOST_UNAVAILABLE` when there is no `window`. Outside an iframe (`parent === self`) it still returns a client, but every call rejects with `HOST_UNAVAILABLE`. The host bootstrap runs before authored Guest metadata and scripts, creating a per-document private `MessageChannel`, transferring one end to the exact parent, and receiving the SDK port over that private channel. `connectHost` consumes that port through an internal same-document event; iframe `load` and window-message envelopes never grant capabilities. Call `dispose()` on teardown; in-flight RPCs reject as `HOST_UNAVAILABLE`. In-flight RPCs time out after 20 s with `HOST_TIMEOUT`.

### 1.1 Subscriptions (host pushes)

Each returns an unsubscribe function. State subscriptions replay the last known value from `ready` or the last dedicated push. Control activations and popover-close events are delivered only to current listeners.


| Method                         | Payload                 | Notes                                                        |
| ------------------------------ | ----------------------- | ------------------------------------------------------------ |
| `onReady(listener)`            | `HostReadyContext`      | First snapshot and later full refreshes                      |
| `onDirectory(listener)`        | `string \| null`        |                                                              |
| `onSession(listener)`          | `SessionSnapshot \| null` |                                                            |
| `onSessionLifecycle(listener)` | `SessionLifecycleEvent` | `{ sessionId, phase }` — `started` / `completed` / `failure` |
| `onConnection(listener)`       | `GuestConnection`       | `{ connected, account }`                                     |
| `onSettings(listener)`         | `GuestSettings`         | Declared integration fields only (`Record<string, string>`)  |
| `onItem(listener)`             | `GuestItem \| null`     | The item this surface was opened for: the chip (`AttachIssueRequest`), a message (`GuestMessageItem`), or a session (`GuestSessionItem`); `null` from the rail icon or + menu |
| `onStatusControl(listener)` | `{ id, value? }` | Host Work Status control activation. Register synchronously; only status frames with advertised status controls receive events |
| `onPopoverClosed(listener)` | `{ id, reason }` | Dismissal of this frame's anchored popover. Events go to the owner, are not replayed, and identify the opening being closed |
| `onResolve(handler)`           | `{ command, args }` → `Promise<AttachIssueRequest \| null>` | Answers a `contributes.commands` slash command. Return the chip to attach, `null` for nothing (the user sees a short notice), or throw (the message reaches the user). One handler at a time |
| `onBlock(listener)` | `GuestBlockCall` | The call a `block` frame draws: `{ name, args, answered }`. Replays, and again once answered. The arguments are written by a model: treat them as untrusted |
| `onServiceEvent(listener)` | `{ topic, data }` | What the extension's service sent with `emit`. Nothing replays: read the current state from the service first |
| `onAction(handler)` | `GuestActionItem` → `void \| Promise<void>` | Runs a `mode: "background"` message or session action. Register synchronously after `connectHost`. Await every operation; the frame is removed when the handler settles. Throw to report an error. One handler at a time; returns an unsubscribe function |
| `onFileOpen(listener)` | `FileEditorDocument` | File editors only: `{ path, name, readOnly, encoding: 'text', content }` or `{ ..., encoding: 'binary', bytes }` (a `Uint8Array`) of the file this frame edits. Replays the last file; the same file pushed again is not repeated. Registering also sends Cmd/Ctrl+S inside the frame to the host's save |
| `onFileSnapshot(handler)` | `'save' \| 'handoff'` → `FileEditorSnapshot \| Promise<FileEditorSnapshot>` | File editors only: return the whole edited file (`{ content, version }` for a text editor, `{ bytes, version }` for a binary one) and a version of the state it came from. `save` writes it; `handoff` moves it into the host's source view. Throwing fails that save. One handler at a time |
| `onFileSaved(listener)` | `version: string` | File editors only: the snapshot with that version is on disk. Answer with `reportFileChange({ dirty, edited: false })` so edits made during the write stay unsaved |


`ready.session` and `onSession` return the current session with optional `context` and `tokens` fields. `context` is `{ tokens, limit }` for the latest measured context fill: `tokens` counts the most recent assistant step, while `limit` is the context window of the model that answered that step, or `null` if unknown. It is `null` before a measured reply or after a compaction until another reply. `tokens` contains `{ prompt, output, reasoning, cacheRead, cacheWrite, cacheHitPercent }`, the cumulative session totals shown in the app. `prompt` includes uncached input and cache reads/writes; `cacheHitPercent` is `null` without prompt tokens. `tokens` is `null` before the session reports usage. Both fields update with the session and are optional for older hosts.


`HostReadyContext`


| Field          | Type                     | Meaning                                                                                  |
| -------------- | ------------------------ | ---------------------------------------------------------------------------------------- |
| `theme.mode`   | `'light' \| 'dark'`      |                                                                                          |
| `theme.tokens` | surfaces, text, interaction states, `primary`, status colors, `font`, `fontSize` (the app's body text in px, follows the interface font size; absent from older hosts), `mono`, `radius` | Pass to `applyHostReady` before mounting UI |
| `locale`       | `string`                 | Host language tag                                                                        |
| `directory`    | `string \| null`         |                                                                                          |
| `session`      | snapshot or `null`       | Title falls back to `id`. `busy` is live status. `model` is `providerID/id` when present |
| `surface` | `'panel' \| 'dialog' \| 'page' \| 'background' \| 'status' \| 'file' \| 'popover' \| 'block'` | Where the host mounted this frame |
| `popover` | optional `{ id, data }` | Present in a host-created popover frame. `data` is bounded JSON from the owning frame |
| `connection`   | `{ connected, account }` | Integration link state; a tracker extension without an integration gets its tracker account |
| `settings`     | `Record<string, string>` | Declared keys only, without `secret` fields                                                                       |
| `item`         | `GuestItem \| null`      | Set when the user clicked this guest's chip on the composer, or ran one of this guest's `contributes.actions`. Narrow with `isGuestMessageItem` / `isGuestSessionItem` / `isGuestAttachItem` / `isGuestLinkItem` |


`theme.tokens` includes `primaryText`, `successText`, `warningText`, `errorText`, and `infoText` for text on neutral surfaces and tinted controls; keep using base colors for fills and `primaryForeground` on a solid primary fill. `applyHostReady` exposes these as `--primary-text`, `--success-text`, `--warning-text`, `--error-text`, `--info-text` (and `--oc-*-text`), plus optional syntax tokens (`syntaxKeyword`, `syntaxString`, `syntaxNumber`, `syntaxFunction`, `syntaxType`, `syntaxComment`, `syntaxVariable`, `syntaxOperator`) as `--oc-syntax-*` and `--syntax-*` (missing tokens clear on later snapshots). Apply each `onReady` snapshot to pick up theme changes.

`features` is optional and advertises implemented host capabilities: `deviceStorage?: true`, `statusControls?: true`, `popovers?: true`, `lateGenerateResults?: true`, and `microphone?: true`.
`GuestItem` is `AttachIssueRequest | GuestMessageItem | GuestSessionItem | GuestSelectionItem | GuestFileItem | GuestDiffItem | GuestLinkItem`:

```ts
type GuestMessageItem = {
  kind: 'message';
  action: string;          // the action id from the manifest
  sessionId: string;
  sessionTitle: string;
  directory: string | null;  // the session's project directory
  messageId: string;
  role: 'user' | 'assistant';
  text: string;            // what the Markdown export renders for that message, at most 200 000 chars
};

type GuestSessionItem = {
  kind: 'session';
  action: string;
  sessionId: string;
  sessionTitle: string;
  directory: string | null;  // the session's project directory
  messages?: Array<{ id: string; role: 'user' | 'assistant'; text: string; createdAt: number }>; // oldest first; only with payload ["messages"] and the conversation grant. Same messages the Markdown export writes: the conversation plus context the user attached (`user`); OMP's own plumbing messages are left out
  truncated?: boolean;     // the oldest messages were dropped so the item stays under 2 000 000 serialized chars
};

type GuestLinkItem = {
  kind: 'link';            // the user clicked an identifier or link `contributes.links` claims, with action "open"
  identifier: string;      // what the key or `{id}` matched, e.g. "DEMO-12"
  url?: string;            // the clicked link without its fragment and other query parameters; for an identifier in text, the link the first fillable template names; absent without one, or when the identifier lacks `urls.identifier`'s shape
};
```


Access tokens never appear in `ready` or in request results.

**Session lifecycle phases:** live `busy` / `retry` → `started`; `idle` → `completed`; unknown status → `failure` (not abort/crash).

### 1.2 Actions (RPC)


| Method            | Arguments                         | Returns                        | Behavior                                                                              |
| ----------------- | --------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------- |
| `toast` | `{ kind: 'info' \| 'success' \| 'error', message, copy?, dismiss?, persistent? }` | `Promise<void>` | Show a toast, optionally with host-owned Copy and OK buttons; see Toast buttons below |
| `openUrl`         | `url: string`                     | `Promise<void>`                | Open an http(s) URL. In the desktop app with a project open, a local address (`localhost`, `127.0.0.1`, `[::1]`) opens in the browser panel beside the chat, and other links follow the user's setting for chat links; elsewhere the system browser opens it |
| `openSurface`     | `surfaceId: string`               | `Promise<void>`                | Show that surface; resolves once visible, rejects `NO_DIRECTORY` or `UNSUPPORTED` when it cannot open |
| `writeClipboard`  | `text: string`                    | `Promise<void>`                | Copy in the host (1–32 000 chars)                                                      |
| `compose`         | `{ text, mode?: 'append' \| 'replace' }` | `Promise<void>`         | Write text into the current composer                                                  |
| `attach`          | `AttachIssueRequest`              | `Promise<void>`                | Composer chip, alongside other attached items                                         |
| `startSession`    | `StartSessionRequest`             | `Promise<{ sessionId, sent }>` | Create session (+ optional worktree), write snapshot. `text` can become first message |
| `prompt`          | `{ text, send?: boolean }`        | `Promise<{ sent }>`            | Current session: omit/`false` = replace-compose; `send: true` = send                  |
| `sessionLink`     | `AttachIssueRequest`              | `Promise<void>`                | Write snapshot on **current** session. Does not create one                            |
| `close`           | —                                 | `Promise<void>`                | Dismiss an attach dialog or the calling popover. No-op on the rail |
| `oauthStart`      | —                                 | `Promise<void>`                | Open provider authorize URL (or first-party Linear)                                   |
| `oauthDisconnect` | —                                 | `Promise<void>`                | Drop guest tokens / Linear connection                                                 |
| `request`         | `{ method, path, query?, body? }` | `Promise<{ status, body }>`    | HTTPS call on declared `apiOrigin`. Host attaches auth                                |
| `serviceRequest`    | same shape as `request`           | `Promise<{ status, body }>`    | Proxy to this guest's local service on loopback                                         |
| `serviceStatus`   | —                                 | `Promise<{ status }>`          | `'stopped' \| 'starting' \| 'ready' \| 'failed'`                                      |
| `readFile`        | `path: string`                    | `Promise<{ content }>`         | UTF-8 text. Relative = inside the open project (`files`); `/…` or `~/…` = declared `filesystem` pattern |
| `writeFile`       | `path: string, content: string`   | `Promise<{ written: true }>`   | Atomic (temp + rename), creates parent folders. Same path rules                        |
| `listDir`         | `path: string`                    | `Promise<{ entries }>`         | `{ name, kind: 'file' \| 'directory' \| 'other' }[]`, sorted, capped at 2 000. Same path rules |
| `stat`            | `path: string`                    | `Promise<{ kind, size, mtime }>` | `kind` adds `'missing'`; a missing path is not an error. Same path rules              |
| `setBadge`        | `count: number \| null`          | `Promise<void>`                | Number on this guest's rail icon, 0–999 (clamped); `null` clears. Opening the panel clears it too. In memory only |
| `openCommit`      | `sha: string`                     | `Promise<void>`                | Show that commit of the open project in the host's Diff view (commit scope). 7–64 hex chars. `NO_DIRECTORY` without a project, `NOT_FOUND` for an unknown commit, `UNSUPPORTED` where the host has no Diff view |
| `openWalkthrough` | `{ base: string }`                | `Promise<void>`                | Show Changes Walkthrough on "This branch" of the open project's checked-out branch, compared with `base` (a branch name, a remote-tracking branch of the bound remote like `origin/main`, or `refs/heads/…` / `refs/remotes/…`). A bare name prefers the bound remote's copy when present; a remote ref requires that remote-tracking branch and never falls back to a local branch. Without a bound remote, only local branches qualify. Unknown base/branch or detached HEAD rejects `NOT_FOUND`; `NO_DIRECTORY` without a project; `HOST_UNAVAILABLE` if unreadable or worktree is creating; `UNSUPPORTED` in Mini Chat or mobile. After `openSession` the frames reload, so persist state via `storage` before navigating |
| `setHeight`       | `height: number`                  | `Promise<void>`                | Content height in CSS px. Work Status clamps to 24–480 (taller content scrolls); docked shared surfaces size 24 px up to half the panel; other surfaces ignore it |
| `setStatusControls` | `GuestStatusControl[]` | `Promise<void>` | Replace host-rendered controls for this mounted status frame. Requires `features.statusControls`; old hosts reject with `UNSUPPORTED` |
| `openPopover` | `GuestPopoverRequest` | `Promise<void>` | Open a sandboxed frame outside this frame's bounds, anchored to a rectangle in its viewport. Requires `features.popovers` |
| `closePopover` | `id, reason?: 'closed' \| 'escape'` | `Promise<void>` | Close this frame's matching opening, or the popover frame itself. A stale id cannot close a replacement |
| `setPopoverAnchorActive` | `id, active: boolean` | `Promise<void>` | Report anchor pointer/focus activity so the host can allow travel between the anchor and popover |
| `generate`        | `{ prompt, system?, maxOutputTokens? }` | `Promise<{ text }>`      | One-off text from the user's Small Model (capability `model`). No session or history; waits up to 960 s (`GUEST_GENERATE_TIMEOUT_MS`) |
| `reportFileChange` | `{ dirty, edited }`              | `void`                         | File editors only. `dirty` against the last saved version; `edited` when the document itself changed, which holds autosave back until edits stop |
| `requestFileSave` | —                                 | `void`                         | File editors only. Save now, as Cmd/Ctrl+S does |
| `reportFileUnsupported` | —                           | `void`                         | File editors only. This file cannot be opened here; the host shows its source and a notice |
| `dispose`         | —                                 | `void`                         | Remove listener, reject pending RPCs                                                  |


`AttachIssueRequest`

```ts
{
  providerId: string;  // usually panel id
  id: string;          // guest identifier, not a GitHub number
  title: string;
  url: string;
  text?: string;       // optional model context
  kind?: 'issue' | 'pull';  // default issue
  author?: string;
  branches?: { head: string; base: string };  // for pull
  data?: JsonValue;    // opaque, comes back as ready.item.data; not sent to the model
}
```

`data` is plain JSON (`string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }`). It is stored with the chip and the session snapshot and returned unchanged when the user clicks the chip. `JSON.stringify(data).length` must stay within `GUEST_ATTACH_DATA_MAX` (16 000): `clampAttachRequest` silently drops a larger `data`, and the host schema refuses the whole message if it arrives over the limit.

`StartSessionRequest` adds `projectId?`, `navigation?: 'preserve' | 'open'`, and `worktree?` to the attach fields. Navigation defaults to `preserve`. Without `projectId`, the current directory is used. With one, creation targets that registered project without switching the app first.

`worktree` is `false` or omitted for the target directory, `true` for a generated new worktree, `{ kind: 'existing', directory }` for a known worktree belonging to the project, or `{ kind: 'new', name?, baseBranch? }`. `name` names both the branch and worktree. Omitted name/base use the host's normal defaults. First-message model/agent/variant selection is captured when the call starts.

A created session returns `{ sessionId, directory, sent, linked, worktree? }`. `linked: false` means the session exists but saving the attached item failed. If a worktree was created but bootstrap or session creation failed, the result is `{ sessionId: null, sent: 'skipped', directory, worktree, failure }`, where `failure` is `bootstrap-failed` or `session-create-failed`. The worktree is retained. Inspect the result before offering Retry, which would otherwise create another worktree. The call waits up to 180 seconds; a timeout does not prove the server rolled back.

### Workspace lists and subscriptions

These methods extend the existing `sessions` capability. They expose registered projects on the connected server, session metadata and live state, and known worktrees. They do not grant conversation content or file access.

| Method | Result |
| --- | --- |
| `listProjects()` | `Promise<GuestProjectsSnapshot>` |
| `listWorktrees(projectId)` | `Promise<GuestWorktreesSnapshot>` |
| `listSessions(projectId)` | `Promise<GuestSessionsSnapshot>` including known archived sessions |
| `onProjects(listener)` | `Promise<() => void>` |
| `onWorktrees(projectId, listener)` | `Promise<() => void>` |
| `onSessions(projectId, listener)` | `Promise<() => void>` |
| `openSession(sessionId)` | `Promise<void>`, explicitly opens the chat and closes the page |

Await subscription registration to handle refusal, then retain its returned unsubscribe function. Each subscription sends an initial snapshot, then changes. At most 32 subscriptions per iframe. `dispose()` releases them all. Unmount, disable, uninstall and runtime switch also release host subscriptions.

Snapshots carry `state: 'loading' | 'ready' | 'error'`; session snapshots also carry per-directory `coverage`. Loading/error may retain data. Only `ready` establishes complete empty success. Reads use existing shared stores and hydration, never a git scan per extension request.

Projects contain `id`, `name`, `directory`. Worktrees contain `directory`, `name`, `branch`, and `status: 'ready' | 'pending' | 'invalid' | 'missing'`. Session records contain `id`, `title`, `projectId`, `directory`, optional `agent`, `parentId`, `createdAt`, `updatedAt`, `archivedAt`, `worktree`, `activity`, `outcome`, `items`, `links`, `inWork`, and `unread` (newer optional fields are omitted by older hosts):

- `items` holds only this extension's `id` and optional `data`.
- `links` lists every thread linked to the session (`title`, `url`, `kind: 'issue' | 'change'`, `linkedAt`), read-only.
- `inWork` is `true` when the session sits in the sidebar's In work block (`false` when the setting is off).
- `unread` is `true` when the last turn ended and nobody has opened the session since (persisted in OMP).
- `tool` is present while `activity` is `running`: `{ name, target }` for the running or just-finished tool (`target` is relative to `directory` or bare name outside it, `null` when none; shell command text never appears).
- `context` (`{ tokens, limit }`) and `tokens` hold latest-step context fill and cumulative session usage as described above.
- `agent` is the session's agent name for top-level sessions and subsessions.
- `activity` is `unknown`, `idle`, `running`, `retrying`, `waiting-permission`, or `waiting-question`. `outcome` is the last observed `completed` or `failed` turn (`null` when unknown or working), kept in memory for the latest 2,000 observed sessions and reset on runtime switch. An idle event preserves an observed failure until another run starts. Blocking-request contents and approve/reply actions are not exposed.

### Running shells

These methods need the `shells` capability. They expose the running shell commands in a scope — one session and its subagents, a registered project, or every session — and let the extension read their output and stop them. OhPiChamber answers from its local store; no network read happens per request.

| Method | Result |
| --- | --- |
| `onRunningShells(scope, listener)` | subscription: the running shell commands in scope — one session and its subagents (`{ kind: 'session', sessionId }`), a registered project (`{ kind: 'project', projectId }`), or every session (`{ kind: 'global' }`) — oldest first, with each command's `background` flag, plus the ones that ended since OhPiChamber started watching |
| `readShellOutput(shellId, { cursor?, tailBytes? })` | one page of a running or ended command's output; `tailBytes` is capped at 65536 |
| `stopShell(shellId)` | sends the agent the stop note first, then removes the command |

Await subscription registration to handle refusal, then retain its returned unsubscribe function. Each subscription sends an initial snapshot, then changes, and counts against the same 32-subscription limit as the workspace subscriptions. The snapshot is `{ kind: 'shells', scope, shells, ended }`, where `scope` echoes the subscription's scope; each shell is `{ id, sessionID, command, startedAt, background }`, at most 200, oldest first. `background` is `true` for a job the turn does not wait for, and `false` while the turn that ran it is blocked on it.

`ended` holds the commands in scope that OhPiChamber saw running and saw end, oldest end first, at most 200 with the newest kept. Each adds `status`, `endedAt`, and `exit` when the command exited with a code. `status` is `exited`, `timeout`, `killed` (a signal), `stopped` (by a user: Stop in the app, `stopShell`, or aborting the turn that waited on it), or `unknown` (the end fell into a reconnect and OhPiChamber only saw the command gone). The list lives in memory: it starts empty when the app loads and resets on a runtime switch, so keep anything you show across reloads in extension storage.

`readShellOutput` returns `{ output, cursor, skipped }`; omit `cursor` to start `tailBytes` before the end, and `skipped` says earlier output was dropped. OMP keeps an ended command's output until it evicts the command (the latest 25 ended commands per directory); a stopped command's output is removed with it. A shell OhPiChamber has not seen, a stopped one, and one whose output OMP no longer keeps are `NOT_FOUND`; `stopShell` on a shell that is not running is `NOT_FOUND` too. An unapproved `shells` capability is `NOT_GRANTED`.

### Microphone

`openMicrophone()` needs the `microphone` capability and resolves to `{ stream, close, onEnded }`. `stream` is a `MediaStream` with one mono audio track carrying the user's microphone; hand it to an `RTCPeerConnection`, a `MediaRecorder` or an `AudioContext` as you would one from `getUserMedia`. The frame cannot call `getUserMedia` itself: its origin is opaque and the browser refuses it, so OhPiChamber captures and streams the audio in.

Call it from a click inside your frame, because the audio inside the frame starts only from the user's gesture. Check `features.microphone` on `onReady` first; older hosts and hidden background frames answer `UNSUPPORTED`. One microphone is open per frame at a time, and a second call while it is open is `HOST_REJECTED`. The user or the system refusing access is `DENIED`, no input device is `NOT_FOUND`, an unapproved capability is `NOT_GRANTED`. The open waits up to 120 s, since the system may be showing its permission prompt.

`close()` stops the capture and ends the track; calling it twice is safe. `onEnded(listener)` hears the host stop on its own, with `revoked` when the user withdrew the grant or paused the extension and `device-lost` when the input device went away; the handle is closed by then. Reloading or removing the frame stops the capture too. Echo cancellation, noise suppression and auto gain are on.

### Extension storage

`host.storage.get(key, options?)` returns JSON or `undefined` for a missing key. JSON `null` is a stored value. `set(key, value, options?)` and `delete(key, options?)` return `Promise<void>`; `keys(options?)` returns `Promise<string[]>` in sorted order.

Storage belongs to the extension on the connected server and needs no extra capability. Keys contain 1 to 128 characters, each serialized value is at most 64 KiB UTF-8, and the complete namespace is at most 2 MiB and 2,000 keys. Use a project ID in your key when data belongs to one project. Concurrent operations serialize on the server, writes are atomic, and read/write failures preserve existing data. Uninstall deletes the namespace, including for folder installs.

Omit `options`, or pass `{ scope: 'instance' }`, for this existing server-owned storage. `{ scope: 'device' }` stores data in the current browser profile, scoped by the host runtime, guest ID, and server-issued installation identity. Use it only after `onReady` reports `features.deviceStorage: true`. Older hosts reject device requests with `UNSUPPORTED`; the SDK never changes them into instance requests. Different runtime identities keep separate preferences even when a server copies an installation identity. URL aliases are not guaranteed to share data; saved host and relay connections follow the host's existing runtime identity rules. Device namespaces have the same 2 MiB and 2,000-key limits, and serialized preference content across the browser database has a 16 MiB limit; browser metadata has separate overhead. A successful uninstall makes an installation namespace inaccessible, but an offline profile may retain those bytes until site data is removed. Device storage is for preferences, not secrets, credentials, or SSO state.

### Full-screen pages

`contributes.page: true` reuses `panel.entry`; `{ entry: 'panel/page.html', title?: 'Board' }` uses separate package HTML and needs no `panel.entry` (`page: true`, `attach`, `actions`, and `commands` still need `panel.entry` or `background.entry`). Pages use the same installed/approved/enabled gate as panels, open only from the sidebar's Extension pages menu (`openSurface` does not open them), report `ctx.surface === 'page'`, close via `close()`, and reset to chat on reload or runtime switch.

### Work Status sections

`contributes.statusSection: true` reuses `panel.entry`; `{ entry: 'status/index.html', title?: 'Recent commits', height?: 160, defaultExpanded?: false, requiresProject?: true }` uses separate package HTML (checked at install). The object form needs no `panel.entry`. `title` (1–60 chars) replaces `panel.name` on the header; `height` (24–480, default 120) sets initial height before `setHeight`. Omitted `defaultExpanded` preserves the default (a saved user choice wins). `requiresProject` hides the section when no project is open. `ctx.surface` is `'status'`; frames mount only while the panel is visible and expanded, so keep no state you cannot rebuild.

`setStatusControls` accepts 0–4 declarations (`kind: 'button' | 'select'`, id kebab-case 1–40 chars, label 1–60 chars; selects take 1–16 unique options with values 1–80 chars and a matching `value`). Register `onStatusControl` synchronously after `connectHost` and gate `setStatusControls` on `features.statusControls`. Controls belong to the expanded mounted frame and clear on fold, hide, or project change (re-publish from `onDirectory`). The host rejects stale, unknown, disabled, or invalid controls, and enforces 20 changed publications per second per frame. Keep a fallback body control visible until `setStatusControls` succeeds on older hosts (`UNSUPPORTED`).

### File editors

`contributes.fileEditors` lists up to 8 editors: `{ id: 'canvas', title: 'Excalidraw', match: ['*.excalidraw', '*.excalidraw.md'], entry: 'editor/index.html' }`. `match` holds 1–16 case-insensitive filename patterns (no `/`, `*` any run, `?` one char, at least one non-wildcard). `content` is `"text"` (default; text files only, `\n` normalized, host restores original line endings on write) or `"binary"` (`Uint8Array`, no source view; host saves unsaved changes before fullscreen transitions). The first enabled, approved matching editor wins ahead of built-in viewers (`ctx.surface === 'file'`). Web and desktop only; `examples/checklist-editor` is a complete editor.

The host owns file I/O, saving, autosave, unsaved prompts, and external change detection (no `files` capability needed). It sends content via `onFileOpen`, requests snapshots via `onFileSnapshot` (`'save' | 'handoff'`), and confirms disk writes via `onFileSaved`. Report edits with `reportFileChange` (`createFileSaveTracker(version)` handles dirty state) and reject unsupported files with `reportFileUnsupported`. Files over 20 000 000 chars/bytes stay with the host view, wrong-kind snapshots fail the save, and external changes, discards, or fullscreen toggles reload the frame.
`sent` **values** (`startSession` / `prompt`): `sent` | `no-model` | `skipped` | `failed`. After `no-model` / `failed` on `startSession`, the session still exists.

**File path rules** (`readFile` / `writeFile` / `listDir` / `stat`): a relative path (`README.md`, `src/x.ts`, `.`) is joined to the project that is open when the call runs and needs the `files` capability; no open project is `NO_DIRECTORY`. A path starting with `/` or `~/` is outside the project, must match one of the package's `contributes.filesystem` globs, and needs the `filesystem` capability. Any `..` segment, a backslash, or a symlink that leads out of the allowed tree is `BAD_PATH`. The host compares canonical (realpath) paths, so `/tmp/x` on macOS is checked as `/private/tmp/x` and a pattern's literal prefix is canonicalized the same way. Content over 2 000 000 characters is `FILE_TOO_LARGE` in both directions; an OS permission refusal is `DENIED`.

`request` **/** `serviceRequest` **rules:** `method` is `GET` | `POST` | `PUT` | `PATCH` | `DELETE`. `path` must start with `/`, no scheme, stay on the declared origin (cloud API or service loopback). Guest parses `body` as JSON when needed.

### Toast buttons

`ToastRequest.copy` is an optional boolean or `{ text: string }`. `true` copies the displayed message; an object supplies the clipboard value. `false` or omission adds no Copy button. The custom text must contain 1 to `GUEST_CLIPBOARD_TEXT_MAX` characters, with whitespace preserved. The displayed message is trimmed and must contain 1 to `GUEST_TOAST_MAX` characters. The client rejects invalid text lengths as `HOST_REJECTED` before sending; the host independently validates the wire payload.

`dismiss: true` adds OK. `persistent: true` disables automatic expiry and always adds OK regardless of `dismiss`, so every persistent toast can be closed. Omitted or false `persistent` retains the host's usual duration.

Copy leaves the toast open, reports success on the button, and shows a retryable error when the clipboard fails. OK dismisses only its own toast. Buttons use the host's locale and clipboard helper, retain only the supplied text and toast identity, work after guest disposal or a runtime switch, and never call back into the extension. The `toast` promise resolves after display acknowledgement.

### Blocks in the chat

`contributes.blocks` adds components agents write in a UI block, drawn by your page with the grants of your panel. `host.onBlock` gives the call. `host.setHeight` sizes the frame, up to `GUEST_BLOCK_HEIGHT_MAX`. Set `answers: true` on a component that answers: agents are told to ask with it, a waiting page adds no Send button, and the block offers a note the agent reads with the answer; a note alone also answers, with `answered` holding its text. `host.answerBlock(text)`, called from a click, hands the agent `text` as a block's button does and starts its next turn; one answer per block, up to `GUEST_BLOCK_ANSWER_MAX` characters, and `answered` shows it after a reload. Without a click, or on a block that cannot take an answer, it rejects with `HOST_REJECTED`.

### Background actions

`contributes.actions[].mode` accepts `"open"` or `"background"`. Omitted mode keeps panel/dialog routing and `onItem` delivery. Background actions load `background.entry` when declared, otherwise `panel.entry` (never attach-dialog HTML).

`contributes.background` is `{ entry: "<package-local .html>" }`. It starts on demand for an action or command and adds no rail icon, attach picker, or full-screen page. Identity remains in `panel.id/name/icon`. Open-mode actions, `page: true`, and enabled `attach` require `panel.entry`; invalid combinations fail as `invalid-panel`. With neither `panel.entry` nor `background.entry`, only `tools` and `providerLogos` are allowed.

When both entries exist, `background.entry` handles `onResolve` for slash commands (`surface: "background"`) instead of the visible panel. Clicking an attached chip from a background-only extension shows a no-panel notice; its browser action remains available.

Each background click mounts a fresh sandboxed iframe and sends one `action` request (`id`, `GuestActionItem`). `host.onAction` sends `action-result` (`{ ok: true }` or `{ ok: false, error }` capped at `GUEST_RESOLVE_ERROR_MAX` chars); there is no acknowledgement for `action-result`. `ready.surface` is `"background"` and `ready.item` is `null`; context updates never replay the action. The 20 s deadline covers loading and execution, with at most 8 concurrent invocations. Completion, failure, timeout, disabling, lost approval, update/removal, runtime switch, and host unmount release the frame without rolling back completed effects or retrying.

See [Actions without opening a panel](./README.md#actions-without-opening-a-panel) for a toast example.

### Late generate answers

A `generate` call runs to the server's deadline with no cancellation even if the panel closes, switches projects, or reloads. If the original frame is gone when the answer arrives, the host keeps it for 1 hour (up to 8 per extension, oldest dropped) in memory for the same extension, surface, project, and window, delivering it once via `onLateGenerateResult` as soon as a listener registers (or immediately if one is active). Failed generations are kept as `{ ok: false, code, error }`. Hidden frames (background actions and slash-command resolver frames) do not receive or leave kept answers. Page reload, app restart, another window, disabling/removing/reinstalling, or withdrawing `model` approval drops kept answers. Older hosts omit `features.lateGenerateResults`.

`request` is the trimmed `{ prompt, system?, maxOutputTokens? }` the frame sent; use it to match against your pending requests.

```ts
host.onLateGenerateResult((late) => {
  if (late.request.system !== SUMMARY_SYSTEM) return;
  if (late.ok) showSummary(late.result.text);
  else showError(late.error);
});
```

### Anchored popovers

`openPopover` accepts `{ id, anchor: { x, y, width, height }, width, height, side?, focus?, data }`. The anchor uses CSS pixels relative to the calling iframe's viewport. Width is 160..640 pixels, height is 48..480 pixels, and `data` is JSON limited to 16,000 serialized characters. IDs contain 1..80 ASCII letters, digits, underscores or hyphens. Use a new id for each opening. `side` is `left`, `right`, `top` or `bottom`, defaulting to `left`; the host flips or shifts the card to fit the viewport. `focus` defaults to false, so pointer previews do not take keyboard focus.

The host loads the caller's existing package entry in a fresh `sandbox="allow-scripts"` iframe with `surface: 'popover'`. Render the card from `ready.popover.data` instead of mounting your ordinary page. Apply subsequent theme snapshots without repeating data loads. The child inherits the extension's approved capabilities and existing host APIs. It cannot open another popover or choose an entry, URL or HTML document.

Visible Web and Electron panel, page, and status frames advertise `features.popovers`; dialogs, background frames, file editors, and popovers do not. `mountPopoverAnchor` opens on mouse hover, keyboard focus, and touch/pen tap (on touch, the tap replaces the element's click). Older hosts reject with `UNSUPPORTED`. Each opening loads a new frame, so cold loading and relay transport can delay the preview.

Only one extension popover is active per host document. Opening another retires the previous one. Escape, outside interaction, owner scrolling, resizing, owner removal and changes to project, runtime, installation or authorization dismiss it. A host modal dialog takes precedence and closes previews. Close events name the opening and one of `escape`, `outside`, `anchor`, `owner`, `closed`, or `replaced`. A closing child uses `host.close()` or `closePopover(ready.popover.id)`. The SDK forwards Escape and pointer/focus activity from the child, whose events cannot bubble across the sandbox.

A `focus: true` request requires the source frame to have focus. Non-focusing previews are constrained to a visible anchor in the source frame; the host cannot verify pointer activity inside an opaque-origin guest document. The child can use `host.setHeight` to fit its content within the popover height limit; this resizes only that child and includes the host border. Scrolling an unrelated host panel does not dismiss the preview.

Use `mountPopoverAnchor` from `ohpichamber-sdk/ui` for DOM anchors. It measures the element, handles hover and keyboard opening, reports activity while the pointer crosses between frames, and retires the preview when the anchor scrolls away or is removed. Retain and call its `dispose()` when replacing rows. Low-level callers must perform those lifecycle steps themselves. The host can validate the source iframe and rectangle but cannot inspect an element inside its sandbox.

### 1.3 Error codes (`HostRequestError.code`)


| Code               | When                                          |
| ------------------ | --------------------------------------------- |
| `HOST_UNAVAILABLE` | No window, not in iframe, or disposed         |
| `HOST_TIMEOUT`     | No answer for 20s                             |
| `HOST_REJECTED`    | Host refusal, or unknown wire code            |
| `DISCONNECTED`     | No token / Linear connection                  |
| `DISABLED`         | Extension paused in Settings                  |
| `BAD_PATH`         | Path left origin or malformed                 |
| `NO_INTEGRATION`   | Manifest has no `integration`                 |
| `NO_SESSION`       | `prompt` / `sessionLink` with no open session |
| `SESSION_BUSY`     | `prompt({ send: true })` while busy           |
| `NO_SERVICE`         | No service, not approved, or not running        |
| `NOT_GRANTED`      | The user has not approved this capability     |
| `NO_DIRECTORY`     | Relative file path with no open project       |
| `NOT_FOUND`        | `readFile` / `listDir` on a path that does not exist |
| `FILE_TOO_LARGE`   | File or content over 2 000 000 characters     |
| `DENIED`           | The operating system refused the file access  |
| `NO_MODEL`         | `generate` with no usable Small Model         |
| `MODEL_FAILED`     | The Small Model returned an error             |
| `UNSUPPORTED`      | This host surface cannot do that (for example `openCommit` without a Diff view, or `openWalkthrough` in Mini Chat) |
| `SERVICE_FAILED`     | Service crashed or never became ready           |
| `REQUEST_FAILED`     | `serviceRequest` was sent but got no usable answer; the service may have acted on it |
| `RESPONSE_TOO_LARGE` | `request` / `serviceRequest` answer over 8 000 000 bytes; the call ran, ask for a smaller page |


### 1.4 Field limits (client clamps before send)


| Field                            | Max       |
| -------------------------------- | --------- |
| Clipboard text                   | 32 000    |
| Compose / prompt / attach `text` | 16 000    |
| Attach `data` (serialized)       | 16 000    |
| Attach `id`                      | 128       |
| Attach `title`                   | 200       |
| Attach `url`                     | 2 000     |
| Attach `author`                  | 80        |
| Branch name                      | 200       |
| Request path                     | 2 000     |
| Request body                     | 64 000    |
| Request response (bytes)         | 8 000 000 |
| Request timeout                  | 20 000 ms |
| `resolve` answer (host waits)    | 20 000 ms |
| Background action loading and execution | 20 000 ms |
| Badge count                      | 999       |
| Message item `text`              | 200 000   |
| Session item (serialized)        | 2 000 000 |
| File path                        | 1 024     |
| File content (read and write)    | 2 000 000 |
| `listDir` entries                | 2 000     |
| `generate` prompt / system       | 64 000 / 8 000 |
| `generate` `maxOutputTokens`     | 4 000     |
| `generate` answer                | 256 000   |
| `generate` timeout               | 960 000 ms |


---

## 2. `ohpichamber-sdk/ui` — drawing kit

DOM building blocks that use host tokens. They do **not** call the provider or `connectHost`. You compose the screen and wire callbacks yourself.

Always call theme first:

```ts
import { applyHostReady, mountList } from 'ohpichamber-sdk/ui';

let mounted = false;
host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  if (mounted) return;
  mounted = true;
  // then mount…
});
```

Every mount returns `{ update(partial), dispose() }`. `update` merges the fields you pass and repaints; `dispose` removes the node and its listeners.

Selection controls report a proposed value; the caller commits it with `update`. Use `activeId` for tabs, `value` for selects, and `checked` for checkboxes and switches. Text and search inputs display typing immediately, but call `update({ value })` too so later updates do not restore stale props. Button clicks do not change `variant`; use tabs for mode selection. Preserve input state across tab changes instead of remounting empty fields.

```ts
import { mountTabs } from 'ohpichamber-sdk/ui';

let activeId = 'convert';
const tabs = mountTabs(root, {
  items: [{ id: 'convert', label: 'Convert' }, { id: 'format', label: 'Format' }],
  activeId,
  onChange: (next) => {
    activeId = next;
    tabs.update({ activeId });
    // Show the matching panel while preserving its draft values.
  },
});
```

### 2.1 Theme


| Function                      | Role                                                      |
| ----------------------------- | --------------------------------------------------------- |
| `applyHostReady(ctx, root)`   | Writes theme tokens + `data-oc-surface` / `data-oc-theme` |
| `applyHostTheme(theme, root)` | Tokens only                                               |


### 2.2 Mount functions


| Function                          | Use for                    | Main props                                                                                                  |
| --------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `mountButton(root, props)`        | Button                     | `label`, `onClick`, `variant?` (`default` / `secondary` / `outline` / `ghost` / `destructive`), `size?` (`default` / `sm` / `xs`), `disabled?`, `loading?` |
| `mountTextField(root, props)`     | Input or textarea          | `value`, `onChange`, `label?`, `placeholder?`, `password?`, `multiline?`, `rows?`, `disabled?`, `error?`, `helper?`, `mono?` |
| `mountSearchField(root, props)`   | Search box                 | `value`, `onChange`, `placeholder?`, `label?`, `autofocus?`                                                  |
| `mountSelect(root, props)`        | Dropdown                   | `value`, `options: { id, label, hint? }[]`, `onChange`, `label?`, `placeholder?`, `searchable?`, `searchPlaceholder?`, `disabled?` |
| `mountCheckbox` / `mountSwitch`   | Checkbox / toggle          | `label`, `checked`, `onChange`, `disabled?`, `description?`                                                  |
| `mountTabs(root, props)`          | Pill tabs                  | `items: { id, label, count? }[]`, `activeId`, `onChange`, `trackBackground?`                                 |
| `mountBadge(root, props)`         | Pill                       | `label`, `tone?` (`neutral` / `primary` / `success` / `warning` / `error` / `info`)                          |
| `mountList(root, props)`          | Keyboard list              | `items: { id, title, subtitle?, leading?, meta?, badge?, disabled? }[]`, `onSelect`, `selectedId?`, `emptyText?`, `ariaLabel?` |
| `mountEmpty(root, props)`         | Empty / disconnected state | `title`, `body?`, `action?: { label, onClick }`                                                              |
| `mountSpinner(root, props?)`      | Loading ring               | `size?` (`sm` / `default`), `label?`                                                                         |
| `mountBanner(root, props)`        | Notice                     | `tone` (`info` / `success` / `warning` / `error`), `title`, `body?`, `action?`                               |
| `mountSeparator(root, props?)`    | Divider                    | `label?`                                                                                                     |
| `mountProgress(root, props)`      | Progress bar               | `value` (0..100), `tone?`, `label?`                                                                          |
| `mountMenu(root, props)`          | Action dropdown            | `label`, `items: ({ id, label, destructive?, disabled? } \| { separator: true })[]`, `onSelect`, `variant?`, `size?` |
| `mountText(root, props)`          | Provider text              | `text`, `onOpenUrl?`                                                                                         |


### 2.3 Helpers


| Function                                   | Role                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `filterSelectOptions(options, query)`      | Same case-insensitive label / id match `mountSelect` uses                    |
| `moveListSelection(items, currentId, key)` | Keyboard step (`next` / `previous` / `first` / `last`) that skips disabled items |
| `navigationKey(event, axis?)`              | Maps arrows, Home, End, Ctrl+N / Ctrl+P to a step                            |
| `splitTextMedia(text)`                     | Splits text into runs, `![alt](https://…)` images, and `[label](https://…)` links |


`mountText` keeps everything as text except `http(s)` markdown images and links. A sandboxed iframe cannot open a link itself, so pass `onOpenUrl` and forward the URL to `host.openUrl`.

---

## 3. Manifest and host-side parse (`ohpichamber-sdk`)

Used by the OhPiChamber host and by tools that validate packages. Guests rarely call these from the iframe.

### 3.1 Manifest block (inside `package.json`)

```json
{
  "name": "@acme/hello-panel",
  "version": "1.0.0",
  "openchamber": {
    "apiVersion": 1,
    "engines": { "openchamber": ">=1.0.0" },
    "id": "acme-hello",
    "name": "Hello",
    "icon": "window",
    "contributes": {
      "panel": { "entry": "panel/index.html" },
      "attach": "dialog",
      "capabilities": ["prompt", "sessions", "files", "shells"],
      "filesystem": ["~/.config/example/settings.json", "/tmp/acme/**"],
      "actions": [
        { "id": "create-task", "label": "Create task from message", "icon": "add-circle", "where": "message", "roles": ["assistant"] },
        { "id": "summarize", "label": "Summarize session", "where": "session", "payload": ["messages"] }
      ],
      "commands": [{ "name": "task", "description": "Attach a task by id" }],
      "tools": [{ "match": "tasks_*", "name": "Tasks", "icon": "checkbox-circle", "title": "{input.id}", "output": "table", "columns": ["id", "title", "status"] }],
      "integration": { /* oauth | token | host */ },
      "service": { /* optional local process */ }
    }
  }
}
```


| Key                   | Rules                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `version`             | Semver required on install (`1.0.0`)                                                                                                                                                 |
| `apiVersion`          | Must be `1`                                                                                                                                                                          |
| `engines.openchamber` | Optional. Only `1.0.0` or `>=1.0.0`. Older host → `host-too-old`                                                                                                                   |
| `id`, `name`, `icon`  | Beside `contributes`. Older packages keep them in `panel`, and that still works. `id` is kebab-case                                                                                 |
| `icon`                | Remixicon kebab name (`window`) **or** package `.svg` path. Remixicon needs no file. An `.svg` path must exist on disk or install fails (`invalid-manifest`). No URLs/absolute paths |
| `panel.entry` | Optional visible-panel HTML path inside the package. No `..`, absolute path, or URL. Its scripts must be built. Omitting it removes the rail icon and visible views; `background.entry` can still run code. With neither entry, only `tools` and `providerLogos` plus package identity/version/engines are allowed. `hasGuestPage` means a visible panel, not background execution |
| `panel.mobile` | Optional `true` in manifest schema (inactive while `loadGuestCatalog` marks mobile `unsupported`) |
| `background.entry` | Optional package-local `.html` path. Loaded on demand for background actions and slash commands, preferred over `panel.entry` for these calls. Adds no rail icon. The file and its built scripts must exist. Malformed declarations are `invalid-background` |
| `attach`              | `true` / `"panel"` → + menu opens rail; `"dialog"` → host window; omit/`false` → off menus. Object form `{ "mode": "panel" \| "dialog", "entry"?: "panel/attach.html" }`: `entry` (dialog only, same path rules as `panel.entry`, must exist with built scripts) loads instead of `panel.entry` |
| `capabilities`        | Optional list of `prompt`, `sessions`, `files`, `model`, `shells`, `microphone`. `files` is read **and** write inside the open project; `model` is `generate`; `shells` is the running-shell methods; `microphone` is `openMicrophone`. Approved once at install |
| `actions` | Optional, 1–8 entries, unique kebab-case `id`, `label` 1–40 chars, optional `icon` with the `panel.icon` rules, `where: "message" \| "session" \| "selection" \| "file" \| "diff"`, optional `display: "label" \| "icon" \| "both"` on a selection, optional `mode: "open" \| "background"`. Message actions may narrow `roles` to `["user"]` / `["assistant"]`, default both. Session actions may request `payload: ["messages"]`, adding the `conversation` capability. Invalid shape is `invalid-actions`. Default `open` mode opens the guest with `ready.item`, using the attach dialog for `attach: "dialog"` and the rail otherwise. `background` calls `onAction` in a temporary hidden frame; see Background actions above |
| `commands`            | Optional, 1–8 entries, unique `name` matching `/^[a-z][a-z0-9-]{0,23}$/`, optional `description` 1–80 chars (`invalid-commands`). `/name args` in the chat box calls `onResolve` instead of the model and attaches what it returns. A name the composer already has (built-in, OMP command, skill) is ignored with a console warning |
| `tools`               | Optional, 1–16 entries formatting extension tool calls in chat (`invalid-tools`). `match` is the OMP tool name (`jira_search`), 1–128 chars of `[A-Za-z0-9_.:-]`, with optional trailing `*` (`jira_*`). Exact matches beat wildcards; among equals the first enabled, approved extension wins. Optional `name` (1–40), `icon` (Remixicon or package `.svg`), `title` / `subtitle` templates (1–200, `{input.path}` / `{output.path}` / `{metadata.path}`, missing paths render empty, values capped at 200), `output` (`"auto"` \| `"text"` \| `"json"` \| `"markdown"` \| `"code"` \| `"table"` \| `"card"`), `language` (`code`), `columns` (`table`, 1–16 dotted paths over output array or `output.items`), and `card` (`card`, see Tool cards below). With Code Mode, a finished script making one call matches its direct tool name (`example.findings` → `example_findings`) with the script return value as `output` |
| `providerLogos`       | Optional map of 1–256 OMP provider IDs (`/^[a-z0-9][a-z0-9._-]{0,63}$/`) to package `.svg` or `.png` (up to 1 MiB each). Lookup order: uploaded logo, chosen icon, extension logo, bundled logo, models.dev logo, generic mark. First enabled, approved extension wins; SVG `currentColor` follows the theme. Bad shape is `invalid-provider-logos`; missing/empty/oversized file is `invalid-manifest` |
| `fileEditors`         | Optional, 1–8 editors: unique kebab-case `id`, `title` 1–60 chars, `match` 1–16 file-name patterns (no `/`, not only wildcards), `entry` package `.html` with built scripts, optional `content` `"text"` (default) or `"binary"` (`invalid-file-editors`). See File editors above |
| `filesystem`          | Optional, 1–16 globs, each 1–256 chars, starting with `/` or `~/`; `**` spans folders, `*` / `?` stay in one segment; no `..`, empty segment, or backslash (`invalid-filesystem`). Declaring it adds the `filesystem` capability and the dialog lists the globs |
| `integration`         | Optional. Exactly one of `oauth`, `token`, or `host` (`provider: "linear"` only)                                                                                                     |
| `service`               | Optional local process (`entry` built `.js`, `runtime: "host"`). `provides` supports `"browser"`, `"source-control"` (needs `sourceControl`), `"notifications"` (needs `notifications`), `"tracker"` (needs `tracker`; mutually exclusive with `sourceControl`), and `"quota"` (needs `quota`). `surface: true` adds a host-drawn shared panel. See [GUEST_SERVICES.md](./GUEST_SERVICES.md) |
| `sessionEvents`         | Optional, needs `service`. `{ "events": [1–4 distinct of "turn-finished", "turn-failed", "permission-asked", "question-asked"], "content"?: true }`. Host posts events across all projects to `POST /session-events`; `content: true` adds the `transcript` capability. Errors are `invalid-session-events`. See [GUEST_SERVICES.md](./GUEST_SERVICES.md#session-events-contributessessionevents) |
| `marks`                 | Optional `true`, needs `service` (`invalid-marks`). Adds the `marks` capability so `setMark(target, mark)` can set `{ icon, tone, text, url? }` or `null` on sidebar rows (`{ sessionId }`, `{ directory, branch }`, `{ directory }`). Declare `service.keepRunning` so marks persist |
| `notifications`         | Required with `provides: ["notifications"]`, refused without it (`invalid-service`). Declares `label` (1–64), `instances`, and `token`; `panel.id` max 28 chars (`ext-<panel.id>`). See [GUEST_SERVICES.md](./GUEST_SERVICES.md#notification-channel-provides-notifications) |
| `tracker`               | Required with `provides: ["tracker"]`, refused without it or alongside `sourceControl` (`invalid-service`). Declares `wire: 1`, `label` (1–64), `instances`, `auth` (`token` and/or `oauth`), `capabilities`, `stateFilters` (`open`, `all`, plus up to 14), `identifier` (`key-number` \| `number` \| `short-code`), `urls.item` (1–8 templates); `panel.id` max 28 chars (`ext-<panel.id>`). See [GUEST_SERVICES.md](./GUEST_SERVICES.md#tracker-provides-tracker) |
| `links`                 | Optional `{ "action": "open" \| "attach", "identifier"?: { "keys": [1–8 uppercase keys] }, "urls"?: { "origin", "identifier", "item": [1–8 templates] } }`, at least one of `identifier` / `urls`. Keys match whole words (`PROJ-123`) outside code/words/paths; `origin` is an exact `https` origin or `https://*.example.com` subdomain wildcard. `open` needs `panel.entry` (`GuestLinkItem`); `attach` adds a composer chip and disallows `{segment}`/`{segments+}` (and `identifier: "number"` with `identifier.keys`). Built-in app links keep priority. Adds `links` capability; edits re-prompt (`invalid-links`). Reference: `examples/tasks-demo` |
| `quota`                 | Required with `provides: ["quota"]`, refused without it (`invalid-service`). Lists up to 16 unique OMP provider IDs (`providers`) whose stored credentials the service receives; `panel.id` max 28 chars (`ext-<panel.id>`). See [GUEST_SERVICES.md](./GUEST_SERVICES.md#usage-provider-provides-quota) |
| `sourceControl`         | Required with `provides: ["source-control"]`, refused without it (`invalid-service`). Declares `wire: 1`, `label`, `terminology`, `referencePrefix`, `repositoryPath`, `instances`, `capabilities`, `token`, `transport`, `limits`, `trackedItems`, `presentation`; `panel.id` max 28 chars (`ext-<panel.id>`). See [GUEST_SERVICES.md](./GUEST_SERVICES.md#source-control-provider-provides-source-control) |


Extra keys are dropped, not forwarded.

#### Tool cards

`output: "card"` draws a tool's JSON output as a card, from the output alone: no extension code runs.

```json
{
  "match": "jira_get_issue",
  "name": "Jira issue",
  "title": "{input.key}",
  "output": "card",
  "card": {
    "label": "{output.key} · {output.fields.issuetype.name}",
    "title": "{output.fields.summary}",
    "status": { "value": "{output.fields.status.name}", "tones": { "In Progress": "info", "Blocked": "error", "Done": "success" } },
    "fields": [
      { "label": "Assignee", "value": "{output.fields.assignee.displayName}" },
      { "label": "Priority", "value": "{output.fields.priority.name}" }
    ],
    "link": { "label": "Open in Jira", "url": "{output.url}" }
  }
}
```

| Part | Rules |
| ---- | ----- |
| `label`, `title` | Optional templates, 1–200 chars, at least one `{output.path}` placeholder; `{input.…}` and `{metadata.…}` are refused |
| `status` | Optional `{ value, tones? }`. `value` is a template like the above. `tones` maps up to 16 status texts (1–64 chars, matched exactly) to `"neutral"` \| `"info"` \| `"success"` \| `"warning"` \| `"error"`; a status without an entry is neutral |
| `fields` | Optional, 1–8 of `{ label, value }`: `label` plain text 1–40, `value` a template |
| `link` | Optional `{ label, url }`: `label` plain text 1–40. `url` is `{output.path}` alone (the output holds the address), or an `https://` address written around `{output.path}` placeholders, which may also read `{settings.<id>}`: a `contributes.integration.settings` field declared without `secret` |

At least one of `label`, `title`, `status`, `fields`. Unknown keys are refused. `card` without `output: "card"`, or the reverse, is `invalid-tools`, and the message names the place (`contributes.tools[0].card.link.url: …`).

- An object output is one card. An array, or an object with an `items` array, is a list: one row per item with its label, title, first field and status, the first 200 items, no link. In a row `{output.path}` reads the item.
- A path that is absent, or holds `null`, a blank string, an object or an array, is missing. A part with nothing resolved is hidden. When no label, title, status or field resolves, or the output is not JSON, the chat shows the output as it would without the rule.
- The link shows only for an `https` address without a user name or password, at most 2,048 characters. In a written address every placeholder has to resolve and each value is percent-encoded, so a value cannot change the host or path the manifest wrote; a value that would be a `.` or `..` path step gives no link. In the host a placeholder stands between dots or at either end: `https://tracker.example{output.path}` is refused, and a placeholder that ends the host lets its value choose the host. `https://{settings.site}/browse/{output.key}` works when `site` is a bare host name; a full address, a port or a path in the setting gives no link.
- `card` requires a host that supports `output: "card"`; older hosts reject it with `invalid-tools`.

### 3.2 Parse / version helpers


| Export                                             | Role                                                      |
| -------------------------------------------------- | --------------------------------------------------------- |
| `parseManifest(document)` (`ohpichamber-sdk/schemas`) | Typed document → success/failure (does not throw on junk) |
| `parseManifestJson(json)` (`ohpichamber-sdk/schemas`) | String → same result                                      |
| `guestToolCardSchema` (`ohpichamber-sdk/schemas`) | The zod schema of a tool rule's `card`, for a host that re-reads a catalog row |
| `resolveAttachMode(attach)`                        | Normalize to `'panel' \| 'dialog' \| null`                |
| `resolveAttachEntry(contributes)`                  | Dialog page from the object form, or `null` when the dialog reuses `panel.entry` |
| `hasGuestPage(contributes)` | `true` when `panel.entry` is set; background-only and tools-only packages return `false` |
| `resolveIntegrationAuth` / `resolveIntegrationApi` | Auth kind and API origin                                  |
| `toPublicIntegration` / `toPublicService`            | Catalog-safe public slices                                |
| `isGuestPackageSvgIcon`                            | Whether icon is a package SVG path                        |
| `compareOpenChamberVersions`                       | Semver compare                                            |
| `hostMeetsOpenChamberEngine`                       | Host vs `engines.openchamber` floor                       |
| `openChamberEngineMinimum`                         | Normalize `>=1.0.0` → floor string                       |
| `parseOpenChamberVersion`                          | Parse `x.y.z`                                             |


### 3.3 Protocol helpers (host + guest tooling)


| Export                                                                                                            | Role                               |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `readHostMessage` (`ohpichamber-sdk`)                                                                            | Guest-side read of a host push; no schema library |
| `parseHostMessage` / `parseGuestMessage` (`ohpichamber-sdk/schemas`)                                             | Host-side typed parse              |
| `hostMessageSchema` / `guestMessageSchema` (`ohpichamber-sdk/schemas`)                                           | Zod schemas for `postMessage` data |
| `clampAttachRequest` / `clampStartSessionRequest` / `clampPromptRequest`                                          | Enforce field max lengths          |
| `isGuestRequestPath` / `isGuestRequestResult` / `isStartSessionResult` / `isPromptResult` / `isServiceStatusResult` | Narrow result payloads             |
| `isGuestAttachItem` / `isGuestMessageItem` / `isGuestSessionItem` / `isGuestLinkItem`                             | Narrow `ready.item`                |
| `clampBadgeCount` / `guestActionsNeedConversation`                                                                | Badge range; whether declared actions need `conversation` |
| `isHostRequestErrorCode` / `resolveHostRequestErrorCode`                                                          | Error code validation              |


Constants: `OPENCHAMBER_SDK_CHANNEL`, `OPENCHAMBER_SDK_API_VERSION`, `HOST_LINEAR_API_ORIGIN`, `GUEST_*_MAX`, `GUEST_REQUEST_TIMEOUT_MS`, `GUEST_ACTIONS_MAX`, `GUEST_COMMANDS_MAX`, `GUEST_COMMAND_NAME`, `GUEST_TOOLS_MAX`, `GUEST_TOOL_MATCH`, `GUEST_TOOL_OUTPUTS`, `HOST_REQUEST_ERROR_CODES`, `SERVICE_STATUS_VALUES`, `SESSION_LIFECYCLE_PHASES`, `START_SESSION_SENT`.

Wire messages added for these: host → guest `resolve` (`{ id, payload: { command, args } }`), guest → host `resolve-result` (`{ id, payload: { item } | { error } }`, no `result` comes back) and `badge` (`{ count }`).

---

## 4. Local services (`contributes.service`)

For Docker sockets, CLI binaries, kubectl, and similar. The sandboxed iframe cannot dial Unix sockets; the host spawns a package entry and proxies HTTP.

Panel → `serviceRequest` → host → `127.0.0.1:port` → service process → socket/CLI.


| Panel call                                      | Role                             |
| ----------------------------------------------- | -------------------------------- |
| `serviceRequest({ method, path, query?, body? })` | Proxy to this guest's service only |
| `serviceStatus()`                                 | Lifecycle state                  |


Manifest sketch: `service.entry` (path to **built** JS, e.g. `service/main.js`), `runtime: "host"`, `permissions.sockets` and/or `permissions.exec`. Install refuses with `missing-build` when that file is absent. Declaring a service adds `service` to the capabilities the user approves at install; until then `serviceRequest` is `NO_SERVICE`.

Full local-service contracts, provider schemas, outbound proxies, and host callbacks (`createServiceHost`, `contributes.sessionEvents`, `contributes.waits`, `contributes.mentions`, `surface: true`, env vars, `/health`, grants, socket overrides) live in [GUEST_SERVICES.md](./GUEST_SERVICES.md).

Provider HTTP entrypoints and SDK helpers at a glance:
- `provides: ["browser"]` → `POST /browser-control`, `readBrowserProviderRequest` ([browser provider](./GUEST_SERVICES.md#browser-provider-provides-browser))
- `provides: ["source-control"]` → `POST /source-control` (`SOURCE_CONTROL_PROVIDER_PATH`), `readSourceControlProviderRequest`, `createSourceControlForge`, `sourceControlProviderSchemasV1` ([source-control provider](./GUEST_SERVICES.md#source-control-provider-provides-source-control), `examples/source-control-provider`)
- `provides: ["notifications"]` → `POST /notifications` (`NOTIFICATIONS_PROVIDER_PATH`), `readNotificationsProviderRequest`, `createNotificationsOutbound`, `notificationsProviderSchemasV1` ([notification channel](./GUEST_SERVICES.md#notification-channel-provides-notifications), `examples/notification-webhook`)
- `provides: ["tracker"]` → `POST /tracker` (`TRACKER_PROVIDER_PATH`), `readTrackerProviderRequest`, `createTrackerOutbound`, `trackerProviderSchemasV1` ([tracker](./GUEST_SERVICES.md#tracker-provides-tracker), `examples/tracker-provider`)
- `provides: ["quota"]` → `POST /quota` (`QUOTA_PROVIDER_PATH`), `readQuotaProviderRequest`, `quotaProviderSchemasV1` ([usage provider](./GUEST_SERVICES.md#usage-provider-provides-quota), `examples/quota-provider`)
- Host callbacks, marks, schedules, mentions → `createServiceHost`, `readServiceScheduleRequest`, `POST /schedule`, `MENTIONS_SEARCH_PATH`, `MENTIONS_RESOLVE_PATH` ([calling OhPiChamber](./GUEST_SERVICES.md#calling-openchamber))
- Session events (`contributes.sessionEvents`) → `POST /session-events` (`SESSION_EVENTS_PATH`), `readSessionEventRequest`, `sessionEventResultSchema` ([session events](./GUEST_SERVICES.md#session-events-contributessessionevents), `examples/session-events-log`)
- Shared surface (`surface: true`) → `GET /surface/frame`, `POST /surface/input`, `readSurface*` ([shared surface](./GUEST_SERVICES.md#shared-surface-surface-true))

Bundle the service with the Node target:

```bash
bunx openchamber-guest-bundle --node service/main.ts service/main.js
```

---

## 5. What this package does not provide

Frozen on `apiVersion` 1 — named in docs, no host hole yet:

- Host-side `issues.search` / `issues.get` (guest draws the list; chip is `attach`)
- Public OAuth broker
- Keyboard shortcuts for commands, raw git remotes, magic prompts
- Second `host.provider` beyond Linear
- Arbitrary filesystem access from the page (only the open project with `files`, or declared `contributes.filesystem` globs), terminal, pairing, or host React components. A declared `service` is outside these limits: it is a process with the user's rights and no sandbox
- Network access from the page. Pages run under a Content Security Policy: scripts, styles, images, fonts, media and workers come from the package itself or `data:`/`blob:`, and `fetch` reaches only the package's own files. Ship fonts and images inside the package. To talk to an outside service, use `request` (the integration's `apiOrigin`) or declare up to 8 https origins in `contributes.origins`, for example `"origins": ["https://fonts.example.com"]`. The user approves that list at install, and again when an update adds to it. Approved origins are open to `fetch`, images, fonts, styles and media, never to scripts or workers. A `fetch` whose response you read also needs that server to allow CORS for the `null` origin, since the page's origin is opaque

A self-navigation is refused by Electron's main-process guard when the destination falls outside that window's allowed app origins. Web/PWA has no equivalent navigation hook. Do not use guest navigation to transfer data or assume the browser host blocks it.

Do not go around the guest contract through `RuntimeAPIs`.

---

## 6. Minimal panel sketch

Mount once and keep the handles. `onReady` can repeat when the session or theme changes. Field listeners replay their current values too; compare relevant fields before fetching data again. For a complete request example with stale-response handling, see [the extension example](https://github.com/Shizuku-Yume/ohpichamber/tree/main/packages/sdk).

```ts
import { connectHost } from 'ohpichamber-sdk';
import { applyHostReady, mountList, mountEmpty } from 'ohpichamber-sdk/ui';

const host = connectHost();
const root = document.querySelector('#root')!;

let mounted = false;
host.onReady((ctx) => {
  applyHostReady(ctx, document.documentElement);
  if (mounted) return;
  mounted = true;

  const signInRoot = root.appendChild(document.createElement('div'));
  const listRoot = root.appendChild(document.createElement('div'));
  mountEmpty(signInRoot, {
      title: 'Connect Acme',
      action: { label: 'Sign in', onClick: () => { void host.oauthStart(); } },
  });

  mountList(listRoot, {
    items: [], // fill from host.request
    onSelect: (id) => {
      void host.attach({
        providerId: 'acme-hello',
        id,
        title: id,
        url: '',
      });
    },
  });
  host.onConnection((connection) => {
    signInRoot.hidden = connection.connected;
    listRoot.hidden = !connection.connected;
  });
});
```

---

## Related files


| File                                                                                                                                                                                                                                                                                                                      | Audience                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| [README.md](./README.md) | Package overview and first extension |
| [DOCUMENTATION.md](./DOCUMENTATION.md) | Agent / maintainer invariants |
| [GUEST_SERVICES.md](./GUEST_SERVICES.md) | Local service contract |
| [src/ui/DOCUMENTATION.md](./src/ui/DOCUMENTATION.md) | UI kit invariants |
| [sdk.mdx](https://github.com/Shizuku-Yume/ohpichamber/blob/main/packages/docs/content/docs/sdk.mdx) / [sdk/host.mdx](https://github.com/Shizuku-Yume/ohpichamber/blob/main/packages/docs/content/docs/sdk/host.mdx) / [sdk/ui.mdx](https://github.com/Shizuku-Yume/ohpichamber/blob/main/packages/docs/content/docs/sdk/ui.mdx) | Author-facing website pages |
