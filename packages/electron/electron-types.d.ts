import type { BrowserWindow, Event as ElectronEvent } from 'electron';

declare global {
  namespace Electron {
    interface BrowserWindow {
      __ocLabel?: string;
      __ocRuntimeConfig?: {
        apiBaseUrl: string;
        clientToken: string;
        requestHeaders: Record<string, string>;
        relayHostId?: string;
        explicitRuntime?: boolean;
      };
      __ocInitScript?: string;
      __ocRuntimeKey?: string | null;
      __ocHostWindowId?: string;
      __ocHostWindowBaseUrl?: string;
      __ocMiniChat?: boolean;
      __ocMiniChatSessionId?: string;
      __ocMiniChatFocusedAt?: number;
      __ocPinned?: boolean;
      __ocIdleUpdate?: boolean;
      __ocContextWindowOwnerId?: number | null;
      __ocTitleBarOverlayEnabled?: boolean;
      setTrafficLightPosition?(position: { x: number; y: number }): void;
    }
  }
}

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

export interface EarlyWindowHandoff {
  browserWindow: BrowserWindow;
  maximized: boolean;
  whenShown: Promise<void>;
}

export interface SessionLinkGate {
  isListening(): boolean;
  documentAsked(): void;
  documentReplaced(): void;
  applicationDocumentLoaded(): void;
}

export interface WindowGeometryState {
  schedule(browserWindow: BrowserWindow, immediate?: boolean): void;
  cancel(browserWindow: BrowserWindow): void;
}

export interface RuntimeConfigInput {
  apiBaseUrl?: string;
  clientToken?: string;
  requestHeaders?: Record<string, string>;
  relayHostId?: string;
  explicitRuntime?: boolean;
}

export interface SessionRoute {
  sessionId: string;
  messageId?: string;
}

export interface NativeNotificationPayload {
  title?: unknown;
  body?: unknown;
  sessionId?: unknown;
  directory?: unknown;
  runtimeKey?: unknown;
  requireHidden?: unknown;
  require_hidden?: unknown;
  tag?: unknown;
  kind?: unknown;
}

export type AppFocusListener = (event: ElectronEvent, browserWindow: BrowserWindow) => void;

declare global {
  var __OHPICHAMBER_UPDATER_E2E_BUILD__: boolean | undefined;
}

export interface DesktopHostEntry {
  id: string;
  label: string;
  url: string;
  apiUrl?: string;
  clientToken?: string;
  requestHeaders?: Record<string, string>;
  relay?: DesktopHostRelay | null;
}

export interface DesktopHostRelay {
  relayUrl: string;
  serverId: string;
  hostEncPubJwk: {
    kty: string;
    crv: string;
    x: string;
    y?: string;
  };
}

export interface DesktopHostsConfig {
  hosts: DesktopHostEntry[];
  defaultHostId: string | null;
  initialHostChoiceCompleted: boolean;
}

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

export interface BootOutcome {
  target: 'local' | 'remote' | null;
  status: string;
  hostId?: string;
  url?: string;
  localAvailable?: boolean;
  sshStartupFallbackHostId?: string;
}

export type UpdaterFeed =
  | Readonly<{ provider: 'github'; owner: string; repo: string }>
  | { provider: 'generic'; url: string };

export interface PendingDesktopUpdate {
  version?: string;
  downloaded?: boolean;
  downloadedFile?: string;
  manual?: boolean;
  electronUpdate?: unknown;
}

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
  quakeNormalBounds: WindowBounds | null;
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
}

export type EmbeddedServerHandle = import('ohpichamber/server/index.js').WebUiServerController;

export type AgentRuntimeInfo = import('./agent-runtime.mjs').AgentRuntimeResolution;

export interface TrayMenuSession {
  id?: string;
  title?: string;
  status?: string;
  unseen?: number;
  hasError?: boolean;
  subtitle?: string;
  directory?: string;
}

export interface TrayMenuApproval {
  id?: string;
  kind?: string;
  sessionId?: string;
  sessionTitle?: string;
  label?: string;
  directory?: string;
  canSave?: boolean;
}

export interface TrayMenuUsageGroup {
  provider?: string;
  account?: string;
  status?: string;
  rows?: { label?: string; value?: string }[];
}

export interface TrayMenuSnapshot {
  instanceName?: string;
  sessions?: TrayMenuSession[];
  approvals?: TrayMenuApproval[];
  usage?: { mode?: string; groups?: TrayMenuUsageGroup[] };
}

export interface TrayController {
  update(rawSnapshot: TrayMenuSnapshot): void;
  destroy(): void;
  setLocale(nextLocale: string): void;
}

export interface IdleUpdateController {
  queue(release: { version: string; channel: string }): Promise<IdleUpdateSnapshot>;
  cancel(): IdleUpdateSnapshot;
  noteSuspend(): IdleUpdateSnapshot | Promise<IdleUpdateSnapshot>;
  noteResume(): IdleUpdateSnapshot | Promise<IdleUpdateSnapshot>;
  noteRelease(release: { version: string; channel: string } | null): IdleUpdateSnapshot;
  beginInstall(): Promise<void>;
  stop(): IdleUpdateSnapshot;
  snapshot(): IdleUpdateSnapshot;
  settled(): Promise<void>;
  isClosingCountdown(): boolean;
}

export interface IdleUpdateSnapshot {
  phase: string;
  reason: string | null;
  remainingMs: number;
  version: string | null;
  channel: string | null;
}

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

export interface DevTunnelClient {
  open(options: {
    baseUrl: string;
    port: number;
    headers: Record<string, string>;
  }): Promise<{ localPort: number; reused: boolean }>;
  close(options: { baseUrl: string; port: number }): boolean;
  closeAll(): void;
}

export interface WindowRuntimeConfig {
  apiBaseUrl: string;
  clientToken: string;
  requestHeaders: Record<string, string>;
  relayHostId?: string;
  explicitRuntime?: boolean;
}
