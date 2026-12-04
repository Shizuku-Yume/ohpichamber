// Shared JSDoc typedefs for the Electron main process modules.
//
// This file is referenced from `main.mjs` (and its sibling modules) through
// `import('./electron-types.d.ts')`-style type imports. It carries the shapes
// of the runtime objects those modules pass around so `checkJs` can verify
// them without `@ts-ignore` or `any` casts.
//
// Grouping: the first section covers the core window/host/boot types used in
// the first half of main.mjs; the second covers the updater, tray, jump-list
// and IPC-facing types used in the second half.

import type { BrowserWindow, Event as ElectronEvent } from 'electron';

// ---------------------------------------------------------------------------
// core window/host/boot types
// ---------------------------------------------------------------------------

/**
 * Custom properties the main process stamps on the BrowserWindows it creates.
 * They carry the window's runtime bootstrap, its ownership tags and the mini
 * chat / host-window identity used by reuse lookups.
 */
declare global {
  namespace Electron {
    interface BrowserWindow {
      /** Window label ('main', 'main-2', ...) used for startup perf classification. */
      __ocLabel?: string;
      /** Per-window runtime bootstrap handed to the renderer. */
      __ocRuntimeConfig?: {
        apiBaseUrl: string;
        clientToken: string;
        requestHeaders: Record<string, string>;
        relayHostId?: string;
        explicitRuntime?: boolean;
      };
      /** The init script executed on dom-ready. */
      __ocInitScript?: string;
      /** The instance runtime key this window's renderer last reported. */
      __ocRuntimeKey?: string | null;
      /** The configured host id this window was opened for. */
      __ocHostWindowId?: string;
      /** The base URL a host window reloads onto for session routes. */
      __ocHostWindowBaseUrl?: string;
      /** Whether this is a Mini Chat window. */
      __ocMiniChat?: boolean;
      /** The dedupe key a session-mode Mini Chat window is filed under. */
      __ocMiniChatSessionId?: string;
      /** Last focus timestamp of a Mini Chat window. */
      __ocMiniChatFocusedAt?: number;
      /** Whether a Mini Chat window is pinned above other windows. */
      __ocPinned?: boolean;
      /** Whether this is the idle-update countdown window. */
      __ocIdleUpdate?: boolean;
      /** Owner window id of a context (child) window. */
      __ocContextWindowOwnerId?: number | null;
      /** Whether the Windows title-bar overlay was enabled for this window. */
      __ocTitleBarOverlayEnabled?: boolean;
      /**
       * macOS-only traffic-light repositioning. Electron exposes this at
       * runtime but it is absent from the public typings; every call site is
       * platform-gated to darwin.
       */
      setTrafficLightPosition?(position: { x: number; y: number }): void;
    }
  }
}

/** A window state rectangle as persisted and restored across launches. */
export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

/** The early (pre-main-module) window handoff record from early-startup.mjs. */
export interface EarlyWindowHandoff {
  browserWindow: BrowserWindow;
  maximized: boolean;
  whenShown: Promise<void>;
}

/** The session link gate returned by createSessionLinkGate. */
export interface SessionLinkGate {
  isListening(): boolean;
  documentAsked(): void;
  documentReplaced(): void;
  applicationDocumentLoaded(): void;
}

/** The window geometry debouncer returned by createWindowGeometryState. */
export interface WindowGeometryState {
  schedule(browserWindow: BrowserWindow, immediate?: boolean): void;
  cancel(browserWindow: BrowserWindow): void;
}

/** Input accepted by the window runtime config builders. */
export interface RuntimeConfigInput {
  apiBaseUrl?: string;
  clientToken?: string;
  requestHeaders?: Record<string, string>;
  relayHostId?: string;
  explicitRuntime?: boolean;
}

/** A parsed session/message route carried in window URLs. */
export interface SessionRoute {
  sessionId: string;
  messageId?: string;
}

/** A native notification payload after normalizeNotificationInput. */
export interface NativeNotificationPayload {
  title?: unknown;
  body?: unknown;
  sessionId?: unknown;
  directory?: unknown;
  runtimeKey?: unknown;
  requireHidden?: unknown;
  require_hidden?: unknown;
  [key: string]: unknown;
}

/** Listener registered on `app` for window focus stamping. */
export type AppFocusListener = (event: unknown, browserWindow: BrowserWindow) => void;

// ---------------------------------------------------------------------------
// updater, tray, jump-list and IPC-facing types
// ---------------------------------------------------------------------------

// Compile-time constant injected by `scripts/bundle-main.mjs` (esbuild
// `define`); it is `true` only in the updater end-to-end fixture build.
declare global {
  var __OHPICHAMBER_UPDATER_E2E_BUILD__: boolean | undefined;
}
/** A stored remote host entry as read from the desktop hosts config. */
export interface DesktopHostEntry {
  id: string;
  label: string;
  url: string;
  apiUrl?: string;
  clientToken?: string;
  requestHeaders?: Record<string, string>;
  relay?: DesktopHostRelay | null;
}

/** A sanitized relay descriptor on a stored host. */
export interface DesktopHostRelay {
  relayUrl: string;
  serverId: string;
  hostEncPubJwk: {
    kty: string;
    crv: string;
    x: string;
    [key: string]: unknown;
  };
}

/** The persisted hosts configuration as `readDesktopHostsConfig` returns it. */
export interface DesktopHostsConfig {
  hosts: DesktopHostEntry[];
  defaultHostId: string | null;
  initialHostChoiceCompleted: boolean;
}

/** Result of probing a host over the network. */
export interface HostProbeResult {
  status:
  | 'ok'
  | 'unreachable'
  | 'incompatible'
  | 'wrong-service'
  | 'update-recommended'
  | 'auth';
  latencyMs?: number;
}

/**
 * How the launch resolved its target. Produced by `computeBootOutcome` and the
 * SSH-fallback shortcut in `resolveInitialUrl`, consumed by the renderer to
 * decide which runtime surface to restore.
 */
export interface BootOutcome {
  target: 'local' | 'remote' | null;
  status: string;
  hostId?: string;
  url?: string;
  localAvailable?: boolean;
  sshStartupFallbackHostId?: string;
}

/** The update feed the auto-updater reads. */
export type UpdaterFeed =
  | Readonly<{ provider: 'github'; owner: string; repo: string }>
  | { provider: 'generic'; url: string };

/** State tracked for a pending (downloading or downloaded) desktop update. */
export interface PendingDesktopUpdate {
  version?: string;
  downloaded?: boolean;
  downloadedFile?: string;
  manual?: boolean;
  electronUpdate?: unknown;
}

/** The shared mutable application state object (`state` in main.mjs). */
export interface ElectronAppState {
  serverHandle: import('ohpichamber/server/index.js').WebUiServerController | null;
  sidecarUrl: string | null;
  localUiUrl: string | null;
  localOrigin: string | null;
  apiBaseUrl: string | null;
  clientToken: string | null;
  requestHeaders: Record<string, string>;
  bootOutcome: BootOutcome | null;
  startupResolved: boolean;
  initScript: string | null;
  earlyNavigation: {
    window: BrowserWindow;
    url: string;
    loaded: Promise<void>;
  } | null;
  mainWindow: BrowserWindow | null;
  quitRequested: boolean;
  quitConfirmed: boolean;
  quitInProgress: boolean;
  quitConfirmationPending: boolean;
  backgroundShutdownComplete: boolean;
  backgroundShutdownPromise: Promise<unknown> | null;
  sshShutdownPromise: Promise<unknown> | null;
  installingUpdate: boolean;
  updateInstallPending: boolean;
  pendingUpdate: PendingDesktopUpdate | null;
  updaterFeed: UpdaterFeed | null;
  updateDownloadPromise: Promise<unknown> | null;
  updateDownloadVersion: string | null;
  updateCheckPromise?: Promise<unknown> | null;
  unreachableHosts: Set<string>;
  windowCounter: number;
  quakeActive: boolean;
  quakeNormalBounds: unknown;
  quakeNormalMaximized: boolean;
  focusedWindowIds: Set<number>;
  miniChatWindowsBySession: Map<string, BrowserWindow>;
  sshStatuses: Map<string, unknown>;
  sshLogs: Map<string, unknown>;
  trayController: TrayController | null;
  trayFocusListener: ((event: ElectronEvent, browserWindow: BrowserWindow) => void) | null;
  lastFocusedWindowId: number | null;
  keepAwakeBlockerId: number | null;
  agentRuntime?: import('./agent-runtime.mjs').AgentRuntimeResolution | null;
  miniChatFocusListener?: ((event: ElectronEvent, browserWindow: BrowserWindow) => void) | null;
  [key: string]: unknown;
}

/** The embedded in-process web server handle (`startWebUiServer` result). */
export type EmbeddedServerHandle = import('ohpichamber/server/index.js').WebUiServerController;

/**
 * Resolved agent runtime locations for the supervised Bun Agent Service.
 * Kept in sync with the duck type `resolveAgentRuntime` returns; the canonical
 * shape lives in agent-runtime.mjs as `AgentRuntimeResolution`.
 */
export type AgentRuntimeInfo = import('./agent-runtime.mjs').AgentRuntimeResolution;

/** The tray controller returned by `createTrayController`. */
export interface TrayController {
  update(rawSnapshot: unknown): void;
  destroy(): void;
  setLocale(nextLocale: string): void;
}

/** The idle-update controller returned by `createDesktopIdleUpdate`. */
export interface IdleUpdateController {
  queue(release: { version: string; channel: string }): Promise<IdleUpdateSnapshot>;
  cancel(): Promise<IdleUpdateSnapshot> | IdleUpdateSnapshot;
  noteSuspend(): unknown;
  noteResume(): unknown;
  noteRelease(release: { version: string; channel: string } | null): unknown;
  beginInstall(): Promise<unknown>;
  stop(): unknown;
  snapshot(): IdleUpdateSnapshot;
  settled(): Promise<unknown>;
  isClosingCountdown(): boolean;
}

/** The idle-update state machine snapshot. */
export interface IdleUpdateSnapshot {
  phase: string;
  reason: string | null;
  remainingMs: number;
  version: string | null;
  channel: string | null;
}

/** A Windows jump-list category as produced by `buildUnreadJumpList`. */
export interface JumpListTaskItem {
  type: string;
  program: string;
  title: string;
  args: string;
}

export interface JumpListCategoryResult {
  type: string;
  name?: string;
  items: JumpListTaskItem[];
}

/** The dev tunnel client (`ohpichamber/server/lib/dev-tunnel/client.js`). */
export interface DevTunnelClient {
  open(options: {
    baseUrl: string;
    port: number;
    headers: Record<string, string>;
  }): Promise<{ localPort: number; reused: boolean }>;
  close(options: { baseUrl: string; port: number }): boolean;
  closeAll(): void;
}

/** Runtime values handed to one window's renderer. */
export interface WindowRuntimeConfig {
  apiBaseUrl: string;
  clientToken: string;
  requestHeaders: Record<string, string>;
  relayHostId?: string;
  explicitRuntime?: boolean;
}
