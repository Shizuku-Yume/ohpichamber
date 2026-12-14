import {
  app, BrowserWindow, clipboard, ClipboardItem, dialog, MessageChannelMain, nativeTheme, powerMonitor,
  session, shell,
} from 'electron';
import log from 'electron-log/main.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ElectronSshManager } from './ssh-manager.mjs';
import { persistMainWindowState, getWindowStateSnapshot } from './window-state.mjs';
import { createContextWindowController } from './context-window-controller.mjs';
import { createWindowGeometryState } from './window-geometry-state.mjs';
import { attachWindowEvents, isNativeWindowVisible } from './window-events.mjs';
import { createMainWindowHandoffs, createWindowLifecycle, isLastVisibleMacWindow } from './window-lifecycle.mjs';
import { applyDevDockIdentity } from './dev-dock-identity.mjs';
import { attachDevWindowTape } from './dev-window-tape.mjs';
import { clearAppCache } from './app-cache.mjs';
import { showWindow } from './window-hide.mjs';
import { tryParseExternalUrl } from './external-url-policy.mjs';
import {
  BACKGROUND_START_ARG, DEEP_LINK_PROTOCOL, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, UI_PROTOCOL,
  buildMainWindowOptions, buildRendererAdditionalArguments, buildStartupSplashUrl, isStartupSplashUrl,
  getLoginItemOptions, installStartupMarkSink, isDev, isMacMenuBarEnabled, macTrafficLightPosition,
  macosMajorVersion, readLoginItemSettings, readSettingsRoot, readThemeSource, resolveMainWindowBounds,
  resolveSplashBackgroundColor, settingsFilePath, shouldStartInBackground, shouldUsePackagedUi,
  startupStartedAt, takeDeferredAppEvents, takeEarlyWindow, wasEarlyWindowClosed,
  clampWindowBoundsToVisibleWorkArea,
} from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { LOCAL_HOST_ID, normalizeHostUrl, sanitizeClientTokenForStorage } from './desktop-hosts-storage.mjs';
import { isSplashColor } from './remote-page-policy.mjs';
import { createIpcRegistry } from './ipc-registry.mjs';
import { shellCommandSpecs } from './ipc-commands-shell.mjs';
import { hostCommandSpecs } from './ipc-commands-host.mjs';
import { resolveHostEntryForRuntimeKey, runtimeKeyForDeepLinkHost } from './notification-host-routing.mjs';
import { openWindowProjectInSshEditor } from './ssh-editor-url.mjs';
import { bindSystemPowerEvents } from './system-power.mjs';
import { createRuntimeConfigGate } from './packaged-runtime-config.mjs';
import { settleMainProcessCompileCache } from './compile-cache.mjs';
import { probeDirectHostWithRetry } from './host-probe-policy.mjs';
import { ensureDesktopLocalClientToken, shouldBootstrapPackagedLocalAuth } from './desktop-local-auth.mjs';
import { shouldRefreshLoginItemSettings } from './login-item-settings.mjs';
import { readDesktopKeepAwakeStatus, setDesktopKeepAwakeActive } from './keep-awake.mjs';
import { registerDesktopContextMenu } from './context-menu-registration.mjs';
import { createBrowserPanelPopups } from './browser-panel-popups.mjs';
import { readLinuxAutostartEnabled, setLinuxAutostartEnabled } from './linux-autostart.mjs';
import { reconcileAppImageDesktopEntry } from './linux-desktop-entry.mjs';
import { unsupportedAppSpecificOpenError, validateLocalPath } from './path-open-utils.mjs';
import { attachWindowNavigationGuards } from './window-navigation-guards.mjs';
import { createRelayDevTunnelBridge } from './relay-dev-tunnel.mjs';
import { attachRendererRecovery } from './renderer-recovery.mjs';
import { createLoadFailureWarningFilter } from './load-failure-warnings.mjs';
import { createBrowserDriveCommandHandlers } from './browser-drive-commands.mjs';
import { applyConnectAttemptTimeout } from 'ohpichamber/server/lib/network-defaults.js';
import { createInstalledAppCommands } from './installed-app-commands.mjs';
import { createDesktopUpdates } from './desktop-updates.mjs';
import { createApplicationMenu } from './application-menu.mjs';
import { createTrayNotifications } from './tray-notifications.mjs';
import { createDesktopShutdown } from './desktop-shutdown.mjs';
import { createDesktopHostServices } from './desktop-host-services.mjs';
import {
  BROWSER_PANEL_PARTITION, resolveBrowserPanelContents, hardenBrowserPanelSession,
  guardAttachedWebviews,
} from './browser-panel-session.mjs';
import { createPackagedUiProtocol } from './packaged-ui-protocol.mjs';
import { createLocalServer } from './local-server.mjs';
import { createDesktopDeepLinks } from './desktop-deep-links.mjs';
import { createHostWindows } from './host-windows.mjs';
import { createMiniChatWindows } from './mini-chat-windows.mjs';
import { createDesktopBoot } from './desktop-boot.mjs';
import { registerDesktopIpc } from './desktop-ipc.mjs';
import { desktopFileCommands } from './desktop-file-commands.mjs';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// This process runs quota/provider fetches under Node/undici, whose happy-eyeballs
// default aborts each connect attempt after 250ms — distant provider endpoints
// routinely need longer handshakes, surfacing as "fetch failed" (#3399). No-op on
// runtimes without the setter.
applyConnectAttemptTimeout();

try {
  process.chdir(os.homedir());
} catch {
  void 0;
}

log.initialize();
log.transports.file.maxSize = 5 * 1024 * 1024;
log.transports.file.level = 'info';
log.transports.console.level = isDev ? 'debug' : 'warn';

// The in-process web server runs in this same Node process and uses plain
// `console.log/warn/error`. Without piping console through electron-log,
// that output never lands in ~/Library/Logs/OhPiChamber/main.log and we
// can't diagnose issues (e.g. server and Agent Service lifecycle, SSE disconnects) after
// the fact. Route all console calls through electron-log so server-side
// diagnostics are persisted.
Object.assign(console, log.functions);

// Node prints process warnings through console.error, so Electron's per-attempt
// "Failed to load URL" warnings would flood main.log while the browser panel
// waits for a dev server. Wrap Node's printer so repeats go to debug instead.
const printProcessWarning = process.listeners('warning').find((listener) => listener.name === 'onWarning');
if (printProcessWarning) {
  const shouldReportWarning = createLoadFailureWarningFilter();
  process.off('warning', printProcessWarning);
  process.on('warning', (warning) => {
    if (shouldReportWarning(warning)) printProcessWarning(warning);
    else log.debug(`electron: ${warning.message}`);
  });
}

const STARTUP_PERF_ENABLED_VALUES = new Set(['1', 'true']);
const ELECTRON_STARTUP_PERF_PHASES = new Set([
  'electron.entry',
  'electron.app.ready',
  'electron.window.created',
  'electron.main.loaded',
  'electron.server.start',
  'electron.server.ready',
  'electron.navigation.start',
  'electron.navigation.ready',
  'electron.renderer.dom-ready',
  'electron.renderer.loaded',
  'electron.window.ready-to-show',
]);
const ELECTRON_STARTUP_DOCUMENT_CLASSES = new Set(['splash', 'application']);
const logElectronStartupEvent = ({ phase, at, totalDurationMs, durationMs, documentClass }) => {
  const enabled = STARTUP_PERF_ENABLED_VALUES.has(String(process.env.OHPICHAMBER_STARTUP_PERF ?? '').toLowerCase());
  if (!enabled || !ELECTRON_STARTUP_PERF_PHASES.has(phase)) return;
  const event = { phase, at, totalDurationMs };
  if (Number.isFinite(durationMs) && durationMs >= 0) event.durationMs = durationMs;
  if (ELECTRON_STARTUP_DOCUMENT_CLASSES.has(documentClass)) event.documentClass = documentClass;
  log.info('[startup-performance]', event);
};
const recordElectronStartupPerformance = (phase, details = {}) => {
  logElectronStartupEvent({
    phase,
    at: Date.now(),
    totalDurationMs: Math.max(0, performance.now() - startupStartedAt),
    durationMs: details.durationMs,
    documentClass: details.documentClass,
  });
};
// The entry module and the early window recorded their marks before the
// logger existed; they precede everything this module records.
installStartupMarkSink(logElectronStartupEvent);
recordElectronStartupPerformance('electron.main.loaded');
const classifyStartupDocument = (url) => String(url || '').startsWith('data:') ? 'splash' : 'application';

const LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
try {
  const logPath = log.transports.file.getFile().path;
  const logDir = path.dirname(logPath);
  const cutoff = Date.now() - LOG_MAX_AGE_MS;
  for (const entry of fs.readdirSync(logDir)) {
    const candidate = path.join(logDir, entry);
    try {
      const info = fs.statSync(candidate);
      if (info.isFile() && info.mtimeMs < cutoff) {
        fs.unlinkSync(candidate);
      }
    } catch {
      void 0;
    }
  }
} catch {
  void 0;
}

const registerDeepLinkProtocol = () => {
  try {
    if (!app.isDefaultProtocolClient(DEEP_LINK_PROTOCOL)) {
      app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL);
    }
  } catch (error) {
    // log.* not yet initialized at module top-level; fall back to console.
    console.warn('[electron] failed to register deep-link protocol:', error);
  }
};
if (process.platform !== 'linux' || !app.isPackaged) {
  registerDeepLinkProtocol();
}

const readAppMetadata = () => {
  const candidates = [
    path.join(__dirname, 'package.json'),
    path.join(__dirname, '..', 'package.json'),
    path.join(app.getAppPath?.() || '', 'package.json'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const raw = fs.readFileSync(candidate, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed?.name === '@ohpichamber/electron' && typeof parsed.version === 'string') {
        return { name: parsed.name, version: parsed.version };
      }
    } catch {
      void 0;
    }
  }
  return { name: '@ohpichamber/electron', version: app.getVersion() };
};

const APP_METADATA = readAppMetadata();
const APP_VERSION = APP_METADATA.version;

/** @type {import('./electron-types.d.ts').ElectronAppState} */
const state = {
  serverHandle: null,
  sidecarUrl: null,
  localUiUrl: null,
  localOrigin: null,
  apiBaseUrl: null,
  clientToken: null,
  requestHeaders: {},
  bootOutcome: null,
  startupResolved: false,
  initScript: null,
  // { window, url, loaded } while the main window loads the application ahead
  // of startup resolution (startEarlyMainNavigation).
  earlyNavigation: null,
  mainWindow: null,
  quitRequested: false,
  quitConfirmed: false,
  quitInProgress: false,
  quitConfirmationPending: false,
  backgroundShutdownComplete: false,
  backgroundShutdownPromise: null,
  sshShutdownPromise: null,
  installingUpdate: false,
  // Latched from the moment an update install starts until the installer has
  // been handed control or the install has failed. While it is set, no other
  // path may end the process: the update sequence owns the exit.
  updateInstallPending: false,
  pendingUpdate: null,
  // The feed the updater's provider was last configured for; re-applying it
  // would replace the provider a download in flight is reading from.
  updaterFeed: null,
  updateDownloadPromise: null,
  updateDownloadVersion: null,
  unreachableHosts: new Set(),
  windowCounter: 1,
  // Quake Mode: the main window's normal geometry while it is showing the
  // top-attached dropdown instead. Restored when Quake hides for good or is
  // disabled; never persisted (writeWindowState skips Quake bounds).
  quakeActive: false,
  quakeNormalBounds: null,
  quakeNormalMaximized: false,
  focusedWindowIds: new Set(),
  miniChatWindowsBySession: new Map(),
  sshStatuses: new Map(),
  sshLogs: new Map(),
  trayController: null,
  trayFocusListener: null,
  lastFocusedWindowId: null,
  keepAwakeBlockerId: null,
};

const readDesktopMinimizeToTrayStatus = () => {
  const supported = process.platform === 'win32' || process.platform === 'linux';
  return {
    supported,
    enabled: supported && readSettingsRoot().desktopMinimizeToTrayEnabled === true,
  };
};

// Close-to-tray gate. The persisted key is still `desktopMinimizeToTrayEnabled`
// (settings written by earlier versions), but the behavior it controls is the
// window close path only; minimize stays a normal taskbar/dock minimize.
const shouldHideMainWindowToTray = (browserWindow) => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return false;
  if (!state.trayController) return false;
  if (!browserWindow || browserWindow.isDestroyed()) return false;
  if (browserWindow.__ocMiniChat === true || browserWindow.__ocContextWindowOwnerId) return false;
  return readSettingsRoot().desktopMinimizeToTrayEnabled === true;
};

const sshManager = new ElectronSshManager({
  settingsFilePath: settingsFilePath(),
  appVersion: APP_VERSION,
  emit: (event, detail) => emitToAllWindows(event, detail),
});

const {
  mutateSettingsRoot, getOrCreateDesktopInstallId, sameOrigin, buildRendererRuntimeConfig,
  readDesktopLocalClientToken, isLocalRuntimeUrl, readDesktopHostsConfig, writeDesktopHostsConfig,
  probeHostWithTimeout, resolveStoredClientTokenForUrl, waitForHealth, pickUnusedPort, isPortFree,
  detectLanIPv4Address, buildLocalUrl, loginRemoteAndIssueClientToken,
} = createDesktopHostServices({ state });

const writeWindowState = async (browserWindow) => {
  // Quake geometry is transient: persisting it would overwrite the user's
  // normal window bounds with the dropdown size.
  await persistMainWindowState({
    browserWindow,
    mainWindowId: state.mainWindow?.id,
    quakeActive: state.quakeActive,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    mutateSettingsRoot,
  });
};

const windowGeometryState = createWindowGeometryState({ persist: writeWindowState });
const debounceWindowStatePersist = (browserWindow, immediate = false) => {
  windowGeometryState.schedule(browserWindow, immediate);
};

const resourceRoot = () => isDev ? path.join(app.getAppPath(), 'resources') : process.resourcesPath;
const resolveWebDistDir = () => path.join(resourceRoot(), 'web-dist');
const packagedUiOrigin = () => `${UI_PROTOCOL}://app`;
const buildPackagedUiUrl = (pathname = '/index.html') => new URL(pathname, `${packagedUiOrigin()}/`).toString();

// Held while the main window loads the application ahead of the local server;
// see packaged-runtime-config.mjs.
const runtimeConfigGate = createRuntimeConfigGate();

// Settles when the launch's own startup has finished; a startup that fails
// exits the app instead.
const initialStartup = /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers());

const { registerPackagedUiProtocol } = createPackagedUiProtocol({ resolveWebDistDir, runtimeConfigGate });

const { shouldSkipLocalServer, spawnLocalServer, killSidecar } = createLocalServer({
  recordElectronStartupPerformance, state, mutateSettingsRoot, pickUnusedPort, isPortFree,
  buildLocalUrl, resolveWebDistDir,
  maybeShowNativeNotification: (payload) => maybeShowNativeNotification(payload),
  isAnyWindowFocused: () => isAnyWindowFocused(),
});

const buildInitScript = (localOrigin, bootOutcome, apiBaseUrl = '', clientToken = '', requestHeaders = {}) => {
  const home = JSON.stringify(os.homedir() || '');
  const local = JSON.stringify(localOrigin || '');
  const apiBase = JSON.stringify(apiBaseUrl || '');
  const token = JSON.stringify(clientToken || '');
  const headers = JSON.stringify(sanitizeRuntimeRequestHeaders(requestHeaders));
  const packagedOrigin = JSON.stringify(packagedUiOrigin());
  const macVersion = macosMajorVersion();
  const outcome = JSON.stringify(bootOutcome ?? null);
  const sshForwardedApiUrl = JSON.stringify(sshManager.isForwardedApiUrl(apiBaseUrl) ? apiBaseUrl : '');
  return [
    '(function(){',
    `try{var __oc_local=${local};var __oc_api=${apiBase};var __oc_headers=${headers};var __oc_packaged=${packagedOrigin};var __oc_origin=window.location&&window.location.origin||'';var __oc_is_packaged=__oc_origin===__oc_packaged;var __oc_is_local=__oc_local&&__oc_origin===new URL(__oc_local).origin;window.__OHPICHAMBER_MACOS_MAJOR__=${macVersion};window.__OHPICHAMBER_LOCAL_ORIGIN__=__oc_local;window.__OHPICHAMBER_API_BASE_URL__=__oc_api;window.__OHPICHAMBER_SSH_FORWARD_API_URL__=${sshForwardedApiUrl};if(__oc_is_local||__oc_is_packaged){window.__OHPICHAMBER_HOME__=${home};window.__OHPICHAMBER_RUNTIME_HEADERS__=__oc_headers;}if((__oc_is_local||__oc_is_packaged)&&${token}){window.__OHPICHAMBER_CLIENT_TOKEN__=${token};}var __oc_bo=${outcome};if(__oc_bo){window.__OHPICHAMBER_DESKTOP_BOOT_OUTCOME__=__oc_bo;}}catch(_e){}`,
    '}())',
  ].join('');
};

// Keep the main window aligned with global host configuration without overwriting
// the runtime-specific bootstrap retained by additional and Mini Chat windows.
const syncMainWindowInitScript = (initScript = state.initScript) => {
  if (!initScript) return;
  const mainWindow = state.mainWindow;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.__ocInitScript = initScript;
  }
};

const isBenignNavigationAbort = (error) => {
  if (!error || typeof error !== 'object') {
    return false;
  }

  if (error.errno === -3) {
    return true;
  }

  const message = typeof error.message === 'string' ? error.message : '';
  return message.includes('ERR_ABORTED') || message.includes(' (-3) loading ');
};

const navigateWindow = async (browserWindow, url, { allowAbort = false } = {}) => {
  const navigationStartedAt = performance.now();
  const documentClass = classifyStartupDocument(url);
  if (browserWindow.__ocLabel === 'main') {
    recordElectronStartupPerformance('electron.navigation.start', { documentClass });
  }
  try {
    await browserWindow.loadURL(url);
    if (browserWindow.__ocLabel === 'main') {
      recordElectronStartupPerformance('electron.navigation.ready', {
        documentClass,
        durationMs: performance.now() - navigationStartedAt,
      });
    }
  } catch (error) {
    if (allowAbort && isBenignNavigationAbort(error)) {
      return;
    }
    throw error;
  }
};

const emitToWindow = (browserWindow, event, detail) => {
  if (!browserWindow || browserWindow.isDestroyed()) return;
  browserWindow.webContents.send('ohpichamber:emit', { event, detail });
};

const emitToAllWindows = (event, detail) => {
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    emitToWindow(browserWindow, event, detail);
  }
};

// Session navigation must land in ONE window. Broadcasting it makes every
// open window adopt the same session, hijacking whatever the other windows
// were doing.
const primaryEventWindow = () => {
  const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
  if (windows.length === 0) return null;
  return (state.mainWindow && !state.mainWindow.isDestroyed())
    ? state.mainWindow
    : windows.find((window) => window.isFocused()) || windows.find((window) => window.isVisible()) || windows[0];
};

const emitToPrimaryWindow = (event, detail) => {
  emitToWindow(primaryEventWindow(), event, detail);
};

const lifecycle = createWindowLifecycle();
const handoffs = createMainWindowHandoffs({
  ready: (window) => window === state.mainWindow && mainWindowSessionLinkGate.isListening() && isMainWindowReadyForDeepLink(),
  emit: emitToWindow,
});
let pendingMarkAllRead = process.platform === 'win32' && process.argv.includes('--mark-all-read');
let mainWindowTrayActionsReady = false;
const nextWindowLabel = () => {
  const value = state.windowCounter++;
  return value === 1 ? 'main' : `main-${value}`;
};

const canUseTitleBarOverlay = (browserWindow) => (
  process.platform === 'win32' &&
  Boolean(browserWindow?.__ocTitleBarOverlayEnabled) &&
  typeof browserWindow.setTitleBarOverlay === 'function' &&
  !browserWindow.isDestroyed()
);

// Whether a main-frame navigation lands on this app's own UI. Pages served by
// the app keep the runtime a window reported; any other page drops it.
const isAppUiNavigationTarget = (raw) => {
  if (!raw) return false;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === `${UI_PROTOCOL}:`) return true;
  for (const base of [state.localUiUrl, state.localOrigin, state.sidecarUrl]) {
    if (!base) continue;
    try {
      if (new URL(base).origin === url.origin) return true;
    } catch {
      // A malformed configured base cannot match anything.
    }
  }
  return false;
};

// `adopt` hands over the window the entry module created before this module
// loaded; it is already on the splash and shows itself on ready-to-show.
/**
 * @param {object} input
 * @param {string} [input.label]
 * @param {boolean} input.restoreGeometry
 * @param {string | null} input.url
 * @param {import('./electron-types.d.ts').RuntimeConfigInput} [input.runtimeConfig]
 * @param {import('./electron-types.d.ts').EarlyWindowHandoff | null} [input.adopt]
 */
const createBrowserWindow = ({ label, restoreGeometry, url, runtimeConfig = {}, adopt = null }) => {
  const { bounds, maximized } = adopt
    ? { bounds: null, maximized: adopt.maximized }
    : restoreGeometry ? resolveMainWindowBounds() : { bounds: null, maximized: false };
  const desktopLocalOrigin = state.localOrigin || state.sidecarUrl || '';
  const rendererRuntimeConfig = buildRendererRuntimeConfig(url, runtimeConfig);
  const desktopApiBaseUrl = rendererRuntimeConfig.apiBaseUrl;
  const desktopClientToken = rendererRuntimeConfig.clientToken;
  const desktopRequestHeaders = rendererRuntimeConfig.requestHeaders || {};
  const titleBarOverlayEnabled = false;

  const browserWindow = adopt?.browserWindow ?? new BrowserWindow(buildMainWindowOptions({
    bounds,
    backgroundColor: resolveSplashBackgroundColor(),
    additionalArguments: buildRendererAdditionalArguments({
      localOrigin: desktopLocalOrigin,
      apiBaseUrl: desktopApiBaseUrl,
      clientToken: desktopClientToken,
      requestHeaders: desktopRequestHeaders,
      bootOutcome: state.bootOutcome || null,
      relayHostId: rendererRuntimeConfig.relayHostId || '',
      explicitRuntime: runtimeConfig.explicitRuntime === true,
      trayEnabled: isMacMenuBarEnabled(),
    }),
  }));
  browserWindow.__ocLabel = label || nextWindowLabel();
  browserWindow.__ocRuntimeConfig = { apiBaseUrl: desktopApiBaseUrl, clientToken: desktopClientToken, requestHeaders: desktopRequestHeaders };
  browserWindow.__ocInitScript = buildInitScript(desktopLocalOrigin, state.bootOutcome, desktopApiBaseUrl, desktopClientToken, desktopRequestHeaders);
  browserWindow.__ocTitleBarOverlayEnabled = titleBarOverlayEnabled;
  browserWindow.on('app-command', (event, command) => {
    if (command === 'browser-backward') event.preventDefault();
  });

  if (!adopt && maximized) {
    browserWindow.maximize();
  }

  browserWindow.on('focus', () => {
    state.focusedWindowIds.add(browserWindow.id);
  });
  browserWindow.on('blur', () => {
    state.focusedWindowIds.delete(browserWindow.id);
  });
  attachWindowEvents(browserWindow, emitToWindow);

  // Traffic lights disappear during dock-restore animation when using
  // titleBarStyle:'hidden' + custom trafficLightPosition. macOS caches a
  // snapshot of the window at miniaturize time and plays it during the
  // genie-restore animation. We re-assert button position on 'minimize'
  // (before the snapshot) and 'restore'/'show'/'focus' to cover other
  // transient reset states AppKit puts the buttons in.
  if (process.platform === 'darwin') {
    const refreshTrafficLights = () => {
      if (browserWindow.isDestroyed()) return;
      try {
        browserWindow.setWindowButtonVisibility(true);
        browserWindow.setTrafficLightPosition?.(macTrafficLightPosition());
      } catch { void 0; }
    };
    browserWindow.on('minimize', () => {
      refreshTrafficLights();
    });
    browserWindow.on('restore', () => {
      refreshTrafficLights();
      setTimeout(refreshTrafficLights, 250);
    });
    browserWindow.on('show', refreshTrafficLights);
    browserWindow.on('focus', refreshTrafficLights);
  }

  browserWindow.on('resize', () => {
    debounceWindowStatePersist(browserWindow, false);
  });
  browserWindow.on('maximize', () => {
    emitToWindow(browserWindow, 'ohpichamber:window-maximized-changed', { maximized: true });
    debounceWindowStatePersist(browserWindow, false);
  });
  browserWindow.on('unmaximize', () => {
    emitToWindow(browserWindow, 'ohpichamber:window-maximized-changed', { maximized: false });
    debounceWindowStatePersist(browserWindow, false);
  });
  browserWindow.on('move', () => {
    debounceWindowStatePersist(browserWindow, false);
  });
  browserWindow.on('close', (event) => {
    if (!state.quitRequested && (shouldHideMainWindowToTray(browserWindow) || shouldHideMainWindowToQuake(browserWindow)
      || isLastVisibleMacWindow(process.platform, browserWindow, BrowserWindow.getAllWindows(), isBrowserPanelPopup))) {
      event.preventDefault();
      persistAndHideWindow(browserWindow, { restoreFullScreen: false });
      return;
    }
    debounceWindowStatePersist(browserWindow, true);
    if (!state.quitRequested) {
      lifecycle.trackClose(event, browserWindow);
      if (browserWindow === state.mainWindow) previousRuntimeKey = browserWindow.__ocRuntimeKey || runtimeKeyForDeepLinkHost(browserWindow.__ocHostWindowId);
    }
  });
  browserWindow.on('closed', () => {
    windowGeometryState.cancel(browserWindow);
    state.focusedWindowIds.delete(browserWindow.id);
    if (state.mainWindow && browserWindow.id === state.mainWindow.id) {
      mainWindowTrayActionsReady = false;
      mainWindowSessionLinkGate.documentReplaced();
      state.mainWindow = null;
      state.quakeActive = false;
      state.quakeNormalBounds = null;
      state.quakeNormalMaximized = false;
    }
    if (BrowserWindow.getAllWindows().every((window) => window.__ocIdleUpdate)) quitAfterLastWindow();
  });

  // Any navigation target that isn't our own UI (local server / configured
  // desktop hosts) should open in the user's default browser, not spawn
  // another Electron window loading arbitrary web content. Configured hosts
  // count only for navigating this window (host switching); a link opened
  // into a new window (`window.open`, `target=_blank`) to a host goes
  // through openHostWindow instead, since a bare window on a host page lacks
  // the desktop runtime and its credentials and only shows the lock screen.
  attachWindowNavigationGuards({
    webContents: browserWindow.webContents,
    uiProtocol: UI_PROTOCOL,
    getAllowedOrigins: () => [state.localOrigin, state.sidecarUrl],
    findConfiguredHostForUrl,
    sessionRouteFromUrl,
    openHostWindow,
    onOpenSession: (route) => emitToWindow(browserWindow, 'ohpichamber:open-session', route),
    openExternal: (target) => shell.openExternal(target),
    log,
  });

  // The runtime key says which instance this window shows, and only a page of
  // this app can keep saying it. A page loaded in its place reports nothing, so
  // a kept key would make the reuse lookup raise this window for an instance it
  // no longer shows. Dropping it lets the creation-time host tag answer, the
  // same fallback a window that has not reported yet uses.
  browserWindow.webContents.on('did-navigate', (_event, url) => {
    if (!isAppUiNavigationTarget(url)) browserWindow.__ocRuntimeKey = null;
    // On commit: a navigation that only started can still leave this document in place.
    if (browserWindow === state.mainWindow) mainWindowSessionLinkGate.documentReplaced();
  });
  browserWindow.webContents.on('did-start-navigation', (details) => {
    if (browserWindow === state.mainWindow && details.isMainFrame && !details.isSameDocument) {
      mainWindowTrayActionsReady = false;
    }
  });

  // The app scales itself (View > Zoom changes the interface scale), so
  // Chromium's page zoom from pinch or Ctrl+wheel stays off.
  browserWindow.webContents.setZoomMode('disabled');
  attachRendererRecovery(browserWindow, { log, label: 'window' });
  attachDevWindowTape(app, browserWindow);

  browserWindow.webContents.on('dom-ready', () => {
    if (browserWindow.__ocLabel === 'main') {
      recordElectronStartupPerformance('electron.renderer.dom-ready', {
        documentClass: classifyStartupDocument(browserWindow.webContents.getURL()),
      });
    }
    const initScript = browserWindow.__ocInitScript;
    if (initScript) {
      void browserWindow.webContents.executeJavaScript(initScript).catch(() => { });
    }
  });

  browserWindow.webContents.on('did-finish-load', () => {
    if (browserWindow.__ocLabel === 'main') {
      recordElectronStartupPerformance('electron.renderer.loaded', {
        documentClass: classifyStartupDocument(browserWindow.webContents.getURL()),
      });
    }
    if (state.mainWindow && browserWindow.id === state.mainWindow.id) {
      handoffs.flush(browserWindow);
      if (pendingDeepLinks.length > 0) {
        const timer = setTimeout(() => flushPendingDeepLinks({ includeSessions: mainWindowSessionLinkGate.isListening() }), 400);
        if (typeof timer?.unref === 'function') timer.unref();
      }
      if (!isStartupSplashUrl(browserWindow.webContents.getURL())) mainWindowSessionLinkGate.applicationDocumentLoaded();
    }
  });

  if (!adopt) {
    browserWindow.once('ready-to-show', () => {
      if (browserWindow.__ocLabel === 'main') {
        recordElectronStartupPerformance('electron.window.ready-to-show', {
          documentClass: classifyStartupDocument(browserWindow.webContents.getURL()),
        });
      }
      showWindow(browserWindow);
      browserWindow.focus();
    });
  }

  if (url) {
    void navigateWindow(browserWindow, url);
  } else if (!adopt) {
    void navigateWindow(browserWindow, buildStartupSplashUrl(), { allowAbort: true });
  }

  return browserWindow;
};

// Starts loading the packaged application in the main window before the local
// server is up. The document's runtime values wait behind runtimeConfigGate
// until activateMainWindow has them; the renderer loads its scripts meanwhile.
const startEarlyMainNavigation = (url) => {
  const mainWindow = state.mainWindow;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  runtimeConfigGate.hold();
  const loaded = navigateWindow(mainWindow, url, { allowAbort: true });
  // Awaited by activateMainWindow; a startup that fails first exits the app.
  loaded.catch(() => { });
  state.earlyNavigation = { window: mainWindow, url, loaded };
};

// Bounded so a renderer that never reports ready-to-show cannot hold the
// backend: the splash is a courtesy, the server is the product.
const SPLASH_SHOW_WAIT_MS = 500;

// Creates the main window on the splash and resolves once it is on screen, so
// the caller can defer main-thread-heavy work until the first paint happened.
const showMainWindowWithSplash = () => {
  const early = takeEarlyWindow();
  const browserWindow = createBrowserWindow({
    label: 'main',
    restoreGeometry: true,
    url: null,
    adopt: early,
  });
  state.mainWindow = browserWindow;
  // The entry module already gave the early window its bounded wait.
  if (early) return Promise.resolve();
  // The window's own ready-to-show listener calls show(); this one runs right
  // after it. macOS does not reliably emit 'show' for a window shown while the
  // app is not yet active, so that event is not awaited.
  return /** @type {Promise<void>} */ (new Promise((resolve) => {
    const timer = setTimeout(resolve, SPLASH_SHOW_WAIT_MS);
    browserWindow.once('ready-to-show', () => {
      clearTimeout(timer);
      resolve();
    });
  }));
};

const ensurePackagedLocalRuntimeAuth = async (uiUrl, apiBaseUrl, clientToken) => {
  const shouldBootstrap = shouldBootstrapPackagedLocalAuth({
    uiUrl,
    packagedUi: shouldUsePackagedUi(),
    isLocalRuntime: isLocalRuntimeUrl(apiBaseUrl),
  });
  if (!shouldBootstrap) return clientToken;

  const existingToken = clientToken || readDesktopLocalClientToken() || '';
  const result = await ensureDesktopLocalClientToken({
    apiBaseUrl,
    existingToken,
    fetchImpl: fetch,
    persistToken: (token) => mutateSettingsRoot((root) => {
      root.desktopLocalClientToken = token;
    }),
  });
  if (result.status === 'unavailable') {
    const details = { reason: result.reason };
    if (result.httpStatus !== undefined) details.status = result.httpStatus;
    log.warn('[electron] packaged local authentication unavailable', details);
  }
  return result.status === 'created' || result.status === 'existing' ? result.token : existingToken;
};

const activateMainWindow = async (url, localOrigin, bootOutcome, runtimeConfig = {}) => {
  const apiBaseUrl = typeof runtimeConfig.apiBaseUrl === 'string' ? runtimeConfig.apiBaseUrl : (state.apiBaseUrl || '');
  const requestedToken = typeof runtimeConfig.clientToken === 'string' ? runtimeConfig.clientToken : '';
  const clientToken = await ensurePackagedLocalRuntimeAuth(url, apiBaseUrl, requestedToken);
  state.startupResolved = true;
  state.localOrigin = localOrigin;
  state.apiBaseUrl = apiBaseUrl;
  state.clientToken = clientToken;
  state.requestHeaders = sanitizeRuntimeRequestHeaders(runtimeConfig.requestHeaders || {});
  state.bootOutcome = bootOutcome ?? null;
  const rendererRuntimeConfig = buildRendererRuntimeConfig(url, {
    apiBaseUrl: state.apiBaseUrl || '',
    clientToken: state.clientToken || '',
    requestHeaders: state.requestHeaders || {},
  });
  state.initScript = buildInitScript(
    localOrigin,
    state.bootOutcome,
    rendererRuntimeConfig.apiBaseUrl,
    rendererRuntimeConfig.clientToken,
    rendererRuntimeConfig.requestHeaders,
  );
  syncMainWindowInitScript(state.initScript);

  const mainWindow = state.mainWindow;
  const earlyNavigation = state.earlyNavigation;
  state.earlyNavigation = null;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.__ocRuntimeConfig = rendererRuntimeConfig;
    mainWindow.__ocInitScript = state.initScript;
  }
  // The runtime is in state now: the document loading ahead of startup gets it.
  runtimeConfigGate.release();
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (earlyNavigation?.window === mainWindow && earlyNavigation.url === url) {
      await earlyNavigation.loaded;
    } else {
      await navigateWindow(mainWindow, url, { allowAbort: true });
    }
    showWindow(mainWindow);
    mainWindow.focus();
    return mainWindow;
  }

  state.mainWindow = createBrowserWindow({
    label: 'main',
    restoreGeometry: true,
    url,
    runtimeConfig,
  });
  return state.mainWindow;
};

/** @type {string | null | undefined} */
let previousRuntimeKey;
const openMainWindowOnce = async () => {
  await lifecycle.waitForClose();
  if (state.quitRequested || state.quitInProgress) return null;
  if (!state.startupResolved) {
    // The tray, a second launch, a deep link or a shortcut can ask for a window
    // while startup still runs. Resolving next to it would start the in-process
    // server a second time, and that run replaces the first one's listener.
    await initialStartup.promise;
  }
  if (state.mainWindow && !state.mainWindow.isDestroyed()) return state.mainWindow;

  if (!state.startupResolved) {
    const { initialUrl, localOrigin, bootOutcome, apiBaseUrl, clientToken, requestHeaders } = await resolveInitialUrl();
    return activateMainWindow(initialUrl, localOrigin, bootOutcome, { apiBaseUrl, clientToken, requestHeaders });
  }

  const previous = previousRuntimeKey && resolveHostEntryForRuntimeKey(previousRuntimeKey, hostRoutingContext());
  if (previous && !previous.relay && state.bootOutcome?.sshStartupFallbackHostId !== previous.id
    && !state.unreachableHosts.has(previous.apiUrl || previous.url)) {
    await switchToHostById(previous.id);
    if (state.mainWindow && !state.mainWindow.isDestroyed()) state.mainWindow.__ocHostWindowId = previous.id;
    previousRuntimeKey = null;
    return state.mainWindow;
  }
  previousRuntimeKey = null;
  const config = readDesktopHostsConfig();
  const localUiUrl = shouldUsePackagedUi() ? buildPackagedUiUrl('/index.html') : (state.sidecarUrl || state.localOrigin);
  const host = config.defaultHostId && config.defaultHostId !== LOCAL_HOST_ID
    ? config.hosts.find((entry) => entry.id === config.defaultHostId)
    : null;
  if (host && state.bootOutcome?.sshStartupFallbackHostId === host.id) {
    return activateMainWindow(localUiUrl, state.localOrigin, state.bootOutcome, {
      apiBaseUrl: state.sidecarUrl || state.localOrigin || '',
      clientToken: readDesktopLocalClientToken(),
      requestHeaders: {},
    });
  }
  const relayHost = host && host.relay && typeof host.relay === 'object' ? host : null;
  if (relayHost) {
    // Relay hosts have no reachable HTTP base. Boot the LOCAL UI with the local
    // runtime; the renderer re-opens the E2EE tunnel on startup by reading the
    // relay descriptor + token from desktopHosts and calling
    // switchRuntimeEndpoint({ relay }).
    const localApiBaseUrl = state.sidecarUrl || state.apiBaseUrl || state.localOrigin || '';
    const localToken = resolveStoredClientTokenForUrl(localApiBaseUrl, config) || state.clientToken || '';
    return activateMainWindow(localUiUrl, state.localOrigin, state.bootOutcome, {
      apiBaseUrl: localApiBaseUrl,
      clientToken: localToken,
      requestHeaders: {},
    });
  }
  const apiBaseUrl = host?.apiUrl || host?.url || state.sidecarUrl || state.apiBaseUrl || '';
  const clientToken = host?.clientToken || resolveStoredClientTokenForUrl(apiBaseUrl, config) || state.clientToken || '';
  const requestHeaders = sanitizeRuntimeRequestHeaders(host?.requestHeaders || {});
  const targetUrl = host?.url && apiBaseUrl && !state.unreachableHosts.has(apiBaseUrl)
    ? (shouldUsePackagedUi() ? buildPackagedUiUrl('/index.html') : host.url)
    : localUiUrl;
  return activateMainWindow(targetUrl, state.localOrigin, state.bootOutcome, { apiBaseUrl, clientToken, requestHeaders });
};

/** @type {Promise<import('electron').BrowserWindow | null | undefined> | null} */
let mainWindowOpening = null;
const openMainWindow = () => {
  if (!mainWindowOpening) {
    mainWindowOpening = openMainWindowOnce().finally(() => { mainWindowOpening = null; });
  }
  return mainWindowOpening;
};

const {
  pendingDeepLinks, takePendingSessionDeepLinks, pendingHostActions, switchToHostById,
  flushPendingDeepLinks, mainWindowSessionLinkGate, isMainWindowReadyForDeepLink, handleDeepLinks,
  extractInitialDeepLinks,
} = createDesktopDeepLinks({
  state, readDesktopLocalClientToken, readDesktopHostsConfig, buildPackagedUiUrl, emitToWindow,
  emitToAllWindows, emitToPrimaryWindow, lifecycle, handoffs, activateMainWindow,
  focusForegroundWindow: () => focusForegroundWindow(),
});

const {
  openTrackerItem, flushTrackerItem,
  parseSessionRoute, sessionRouteFromUrl, findConfiguredHostForUrl, hostRoutingContext, openHostWindow,
  createAdditionalWindow,
} = createHostWindows({
  state, readDesktopLocalClientToken, readDesktopHostsConfig, buildPackagedUiUrl, navigateWindow,
  emitToWindow, lifecycle, handoffs, nextWindowLabel, createBrowserWindow,
  ensurePackagedLocalRuntimeAuth, getMainWindowOpening: () => mainWindowOpening,
});

const { createMiniChatWindow, setMiniChatPinned, resolveMiniChatRuntimeConfig } = createMiniChatWindows({
  state, sameOrigin, readDesktopHostsConfig, resolveStoredClientTokenForUrl, packagedUiOrigin,
  buildPackagedUiUrl, buildInitScript, navigateWindow, lifecycle, nextWindowLabel,
  ensurePackagedLocalRuntimeAuth, sessionRouteFromUrl, findConfiguredHostForUrl, openHostWindow,
});

const { computeBootOutcome, resolveInitialUrl } = createDesktopBoot({
  state, sshManager, readDesktopLocalClientToken, readDesktopHostsConfig, probeHostWithTimeout,
  waitForHealth, buildPackagedUiUrl, shouldSkipLocalServer, spawnLocalServer,
});

// The tunnel client lives in the web package (it already has a WebSocket
// client) and is loaded only if the user actually previews a remote dev server.
/** @type {Promise<import('./electron-types.d.ts').DevTunnelClient> | null} */
let devTunnelClientPromise = null;
const relayDevTunnelBridge = createRelayDevTunnelBridge({
  createMessageChannel: () => new MessageChannelMain(),
  logger: log,
});
const getDevTunnelClient = async () => {
  if (!devTunnelClientPromise) {
    devTunnelClientPromise = import('ohpichamber/server/lib/dev-tunnel/client.js')
      .then(({ createDevTunnelClient }) => /** @type {import('./electron-types.d.ts').DevTunnelClient} */(createDevTunnelClient({ logger: log })))
      .catch((error) => {
        devTunnelClientPromise = null;
        throw error;
      });
  }
  return devTunnelClientPromise;
};

const closeAllDevTunnels = () => {
  relayDevTunnelBridge.closeAll();
  if (!devTunnelClientPromise) return;
  const pending = devTunnelClientPromise;
  devTunnelClientPromise = null;
  pending.then((client) => client.closeAll()).catch(() => { });
};

const contextWindowController = createContextWindowController({
  BrowserWindow,
  createBrowserWindow,
  nextWindowLabel,
  resolveRuntimeConfig: resolveMiniChatRuntimeConfig,
  mutateSettingsRoot,
  readSettingsRoot,
  emitToWindow,
  isQuitting: () => state.quitRequested,
  isMainWindow: (browserWindow) => browserWindow === state.mainWindow,
  isBrowserPanelPopup: (browserWindow) => isBrowserPanelPopup(browserWindow),
  getWindowStateSnapshot,
  clampWindowBoundsToVisibleWorkArea,
  log,
});

const revealMainWindow = async () => {
  await lifecycle.waitForClose();
  if (state.quitRequested || state.quitInProgress) return null;
  let target = state.mainWindow;
  if (!target || target.isDestroyed()) {
    target = await openMainWindow().catch(() => null) || state.mainWindow;
  }
  if (target && !target.isDestroyed()) {
    if (target.isMinimized()) target.restore();
    showWindow(target);
    target.focus();
  }
  return target;
};

const {
  shutdownBackgroundServices, flushRendererStorage, isLinuxPackageInstall, systemShutdown,
  installAllowedOnQuit, performConfirmedQuit, requestQuitWithConfirmation,
} = createDesktopShutdown({
  state, sshManager, windowGeometryState, debounceWindowStatePersist, BROWSER_PANEL_PARTITION,
  closeDownloads: () => closeDownloads(),
  killSidecar, contextWindowController, stopIdleUpdate: () => idleUpdateController.stop(),
  automaticDesktopUpdatesEnabled: () => automaticDesktopUpdatesEnabled(),
  installDownloadedUpdate: (options) => installDownloadedUpdate(options),
});

const {
  commands: updateCommands, idleUpdateController, automaticDesktopUpdatesEnabled, installDownloadedUpdate,
  automaticDesktopUpdateMenuItem, setupAutoUpdater,
} = createDesktopUpdates({
  state, APP_VERSION, isLinuxPackageInstall, mutateSettingsRoot, emitToAllWindows,
  systemShutdown, performConfirmedQuit, shutdownBackgroundServices, flushRendererStorage,
  installAllowedOnQuit, isLocalRuntimeUrl, getMenuLocale: () => getMenuLocale(), debounceWindowStatePersist,
});

const {
  commands: menuCommands, getLocale: getMenuLocale, shouldHideMainWindowToQuake, persistAndHideWindow,
  handleHistoryAction, getMenuTargetWindow, dispatchOpenMiniChat, applyApplicationMenu,
  applyDesktopMiniChatGlobalShortcut, applyDesktopQuakeModeShortcut,
} = createApplicationMenu({
  state, lifecycle, emitToWindow, emitToAllWindows, revealMainWindow, openMainWindow,
  debounceWindowStatePersist, performConfirmedQuit, mutateSettingsRoot, automaticDesktopUpdateMenuItem,
  isBrowserPanelPopup: (window) => isBrowserPanelPopup(window),
  setContextMenuLocale: (locale) => desktopContextMenu.setLocale(locale),
  handleInvoke: (window, command) => handleInvoke(window, command),
});

const {
  commands: trayCommands, maybeShowNativeNotification, isAnyWindowFocused, focusForegroundWindow,
  setupTray, dispatchTrayAction, focusMainWindowWithSession, resolveTraySurface,
} = createTrayNotifications({
  state, lifecycle, handoffs, primaryEventWindow, emitToPrimaryWindow, emitToWindow,
  openTrackerItem, hostRoutingContext, resourceRoot, revealMainWindow, debounceWindowStatePersist,
  getMenuTargetWindow, dispatchOpenMiniChat,
});

const desktopCommandHandlers = {
  ...createBrowserDriveCommandHandlers({ resolveBrowserPanelContents, sshManager, getWebPort: () => (state.serverHandle ? state.serverHandle.getPort() : 0) }),
  ...menuCommands,
  'desktop_pick_theme_file': async (browserWindow) => {
    const { pickThemeFile } = await import('./theme-file-picker.mjs');
    return pickThemeFile({ showDialog: (options) => dialog.showOpenDialog(browserWindow || undefined, options) });
  },
  'desktop_start_window_drag': async () => null,
  // Used after an MCP authorization finishes in the system browser: the app
  // raises itself rather than relying on the browser to hand control back.
  // A browser will not follow a custom-protocol link without a user gesture,
  // and the completion page has none.
  'desktop_focus_window': async (browserWindow) => {
    const target = browserWindow && !browserWindow.isDestroyed()
      ? browserWindow
      : (state.mainWindow && !state.mainWindow.isDestroyed() ? state.mainWindow : null);
    if (!target) return false;
    if (target.isMinimized()) target.restore();
    showWindow(target);
    target.focus();
    app.focus?.({ steal: true });
    return true;
  },
  'desktop_is_window_fullscreen': async (browserWindow) => Boolean(browserWindow?.isFullScreen()),
  'desktop_set_window_title': async (browserWindow, args) => {
    if (browserWindow) {
      browserWindow.setTitle(args.title);
    }
    return null;
  },
  'desktop_get_app_version': async () => APP_VERSION,
  'desktop_get_agent_runtime': async () => {
    if (!state.agentRuntime) return null;
    return {
      source: state.agentRuntime.source || 'bundled',
      ompVersion: state.agentRuntime.ompVersion || undefined,
      bunVersion: state.agentRuntime.bunVersion || undefined,
      path: state.agentRuntime.path || undefined,
    };
  },
  'desktop_get_launch_at_login': async () => {
    if (process.platform === 'linux') {
      return { supported: true, enabled: await readLinuxAutostartEnabled() };
    }
    if (process.platform !== 'darwin' && process.platform !== 'win32') return { supported: false, enabled: false };
    const settings = app.getLoginItemSettings(getLoginItemOptions());
    return { supported: true, enabled: settings.openAtLogin === true };
  },
  'desktop_set_launch_at_login': async (_browserWindow, args) => {
    if (process.platform === 'linux') {
      const enabled = args.enabled;
      return setLinuxAutostartEnabled({
        enabled,
        appName: app.getName(),
        backgroundArg: BACKGROUND_START_ARG,
      });
    }
    if (process.platform !== 'darwin' && process.platform !== 'win32') return { supported: false, enabled: false };
    const enabled = args.enabled;
    const settingsArgs = {
      openAtLogin: enabled,
      ...(process.platform === 'win32' ? getLoginItemOptions() : { args: enabled ? [BACKGROUND_START_ARG] : [] }),
      ...(process.platform === 'win32' ? { enabled } : {}),
    };
    app.setLoginItemSettings(settingsArgs);
    const settings = app.getLoginItemSettings(getLoginItemOptions());
    return { supported: true, enabled: settings.openAtLogin === true };
  },
  'desktop_get_minimize_to_tray': async () => readDesktopMinimizeToTrayStatus(),
  'desktop_set_minimize_to_tray': async (_browserWindow, args) => {
    if (process.platform !== 'win32' && process.platform !== 'linux') return { supported: false, enabled: false };
    const enabled = args.enabled;
    await mutateSettingsRoot((root) => {
      root.desktopMinimizeToTrayEnabled = enabled;
    });
    setupTray();
    return readDesktopMinimizeToTrayStatus();
  },
  'desktop_get_keep_awake': async () => readDesktopKeepAwakeStatus(state),
  'desktop_set_keep_awake': async (_browserWindow, args) => {
    const enabled = args.enabled;
    await mutateSettingsRoot((root) => {
      root.desktopKeepAwakeEnabled = enabled;
    });
    const active = setDesktopKeepAwakeActive(state, enabled);
    return { supported: true, enabled, active };
  },
  // Dev-server tunnels: bind a loopback port here and pipe it to a dev server
  // on the remote OhPiChamber host, so the browser panel loads a real origin
  // instead of a rewritten page. Deliberately absent from
  // the registry remoteSafe flag — a remote page must never open local listeners.
  'desktop_dev_tunnel_open': async (browserWindow, args) => {
    const baseUrl = args.baseUrl;
    const port = args.port;

    if (args.relay) {
      const targetKey = args.targetKey.trim();
      const opened = await relayDevTunnelBridge.open({ targetKey, remotePort: port, webContents: browserWindow?.webContents });
      return opened;
    }

    const headers = {};
    for (const [name, value] of Object.entries(args.requestHeaders ?? {})) {
      if (value) headers[name] = value;
    }
    if (args.clientToken) {
      headers.Authorization = `Bearer ${args.clientToken}`;
    }

    const client = await getDevTunnelClient();
    const result = await client.open({ baseUrl, port, headers });
    return { localPort: result.localPort, reused: result.reused, url: `http://ohpichamber-preview.localhost:${result.localPort}/` };
  },
  'desktop_dev_tunnel_close': async (_browserWindow, args) => {
    const baseUrl = args.baseUrl?.trim() ?? '';
    const port = args.port ?? 0;
    if (!baseUrl || !(port > 0)) return { closed: false };
    const client = await getDevTunnelClient();
    const closed = client.close({ baseUrl, port });
    return { closed };
  },
  'desktop_relay_dev_tunnel_close_all': async (browserWindow) => {
    return { closed: relayDevTunnelBridge.closeForWebContents(browserWindow?.webContents.id) };
  },
  ...desktopFileCommands,
  ...trayCommands,
  'desktop_set_window_runtime_key': async (browserWindow, args) => {
    // The instance the sender window currently shows, reported by its renderer
    // at boot and on every switch. openHostWindow's reuse lookup matches it
    // before the creation-time tag, so a window switched in place to a saved
    // host is reused by a notification click or session link for that host.
    // Local pages only: this writes the identity the reuse lookup trusts, so
    // its spec keeps remoteSafe off.
    if (browserWindow && !browserWindow.isDestroyed()) {
      browserWindow.__ocRuntimeKey = args.runtimeKey.trim();
      flushTrackerItem(browserWindow);
    }
    return null;
  },
  'desktop_clipboard_read_selection': async () => {
    if (process.platform !== 'linux' || !clipboard.selection) return '';
    return clipboard.selection.readText();
  },
  'desktop_clipboard_write_selection': async (_browserWindow, args) => {
    if (process.platform !== 'linux' || !clipboard.selection) return false;
    await clipboard.selection.writeText(args.text);
    return true;
  },
  'desktop_tray_actions_ready': async (browserWindow) => {
    if (browserWindow !== state.mainWindow) return null;
    mainWindowTrayActionsReady = true;
    if (pendingMarkAllRead) {
      pendingMarkAllRead = false;
      void dispatchTrayAction({ type: 'mark-all-read' });
    }
    return null;
  },
  'desktop_clear_cache': async () => {
    await clearAppCache({ session: session.defaultSession, windows: BrowserWindow.getAllWindows() });
    return null;
  },
  'desktop_open_path': async (_browserWindow, args) => {
    const targetPath = args.path;
    const appName = args.app?.trim() ?? '';
    const validated = await validateLocalPath(targetPath);
    if (process.platform === 'darwin') {
      const openArgs = appName ? ['-a', appName, validated.path] : [validated.path];
      spawn('open', openArgs, { detached: true, stdio: 'ignore' }).unref();
      return null;
    }
    if (appName && process.platform !== 'linux' && process.platform !== 'win32') {
      throw new Error(unsupportedAppSpecificOpenError('paths'));
    }
    const errorMessage = await shell.openPath(validated.path);
    if (errorMessage) {
      throw new Error(`Failed to open path: ${errorMessage}`);
    }
    return null;
  },
  'desktop_open_external_url': async (_browserWindow, args) => {
    const target = args.url;

    const parsed = tryParseExternalUrl(target);
    if (!parsed) throw new Error('URL scheme cannot be opened externally');

    // A saved instance opens in the app, like the window.open path above.
    const host = findConfiguredHostForUrl(parsed.toString());
    if (host) {
      const sessionRoute = /** @type {import('./electron-types.d.ts').SessionRoute | null} */ (sessionRouteFromUrl(parsed.toString()));
      await openHostWindow(host, sessionRoute, { reuseOpenWindow: true });
      return null;
    }

    await shell.openExternal(parsed.toString());
    return null;
  },
  'desktop_reveal_path': async (_browserWindow, args) => {
    const validated = await validateLocalPath(args.path);
    if (validated.stats.isDirectory()) {
      const errorMessage = await shell.openPath(validated.path);
      if (errorMessage) {
        throw new Error(`Failed to reveal path: ${errorMessage}`);
      }
      return null;
    }

    shell.showItemInFolder(validated.path);
    return null;
  },
  'desktop_open_in_app_over_ssh': async (browserWindow, args) => {
    return await openWindowProjectInSshEditor(args, {
      window: browserWindow,
      context: hostRoutingContext(),
      liveConnection: (id) => sshManager.connectedSshParsed(id),
      resolveSsh: (destination, sshArgs) => sshManager.dumpSshConfig(destination, sshArgs),
      openExternal: (url) => shell.openExternal(url),
      log: (step, error) => log.warn(`[electron] open in editor over SSH: ${step} failed`, error instanceof Error ? error.message : error),
    });
  },
  ...createInstalledAppCommands({ emitToAllWindows }),
  'desktop_hosts_get': async () => {
    const config = readDesktopHostsConfig();
    return {
      ...config,
      hosts: config.hosts.map((host) => sshManager.isForwardedApiUrl(host.apiUrl || host.url, host.id)
        ? { ...host, sshForwarded: true }
        : host),
      localOrigin: state.localOrigin || state.sidecarUrl || null,
    };
  },
  'desktop_hosts_set': async (_browserWindow, args) => {
    const nextConfigInput = args.input;
    await writeDesktopHostsConfig(nextConfigInput);
    const updatedConfig = readDesktopHostsConfig();
    const envTarget = normalizeHostUrl(process.env.OHPICHAMBER_SERVER_URL || '');
    if (Object.prototype.hasOwnProperty.call(nextConfigInput, 'localClientToken') && isLocalRuntimeUrl(state.apiBaseUrl || state.sidecarUrl || state.localOrigin || '')) {
      state.clientToken = readDesktopLocalClientToken();
    }
    state.bootOutcome = computeBootOutcome({
      envTargetUrl: envTarget || undefined,
      probe: null,
      config: updatedConfig,
      localAvailable: Boolean(state.sidecarUrl || state.localOrigin),
    });
    state.initScript = buildInitScript(state.localOrigin, state.bootOutcome, state.apiBaseUrl || '', state.clientToken || '', state.requestHeaders || {});
    syncMainWindowInitScript(state.initScript);
    return null;
  },
  'desktop_local_client_token_get': async () => readDesktopLocalClientToken(),
  // A page that another instance served cannot switch to Local in place. The
  // local server answers only this app's own origins, and the local token
  // stays with local pages. For such a page the main window loads the Local
  // UI, the same way ohpichamber://host/local does. The app's own pages get
  // false and switch in place.
  'desktop_switch_to_local': async (browserWindow) => {
    if (!browserWindow || browserWindow.id !== state.mainWindow?.id) return false;
    if (!state.sidecarUrl || isLocalSender(browserWindow.webContents)) return false;
    // Not awaited, because the navigation replaces the page that waits for this answer.
    void switchToHostById(LOCAL_HOST_ID).catch((error) => {
      log.warn('[electron] failed to switch the main window to Local:', error);
    });
    return true;
  },
  'desktop_install_id_get': async () => getOrCreateDesktopInstallId(),
  'desktop_host_probe': async (_browserWindow, args) => {
    return probeDirectHostWithRetry((timeoutMs) => probeHostWithTimeout(
      args.url,
      timeoutMs,
      args.clientToken ?? '',
      args.requestHeaders ?? {},
      args.expectedServerId ?? '',
    ));
  },
  'desktop_remote_password_login': async (_browserWindow, args) => {
    return loginRemoteAndIssueClientToken({
      url: args.url,
      password: args.password,
      trustDevice: args.trustDevice,
      requestHeaders: args.requestHeaders,
    });
  },
  'desktop_set_window_theme': async (browserWindow, args) => {
    const mode = args.themeMode ?? '';
    const variant = args.themeVariant ?? '';
    const splash = args.splash ?? null;
    if (splash) {
      const colors = {};
      for (const key of ['bgLight', 'fgLight', 'bgDark', 'fgDark']) {
        if (isSplashColor(splash[key])) colors[key] = splash[key];
      }
      if (Object.keys(colors).length === 4) {
        const current = readSettingsRoot().desktopSplashColors;
        const unchanged = current && typeof current === 'object'
          && ['bgLight', 'fgLight', 'bgDark', 'fgDark'].every((key) => current[key] === colors[key]);
        if (!unchanged) {
          mutateSettingsRoot((root) => ({ ...root, desktopSplashColors: colors })).catch((error) => log.warn('[electron] could not save splash colors:', error));
        }
      }
    }
    // Priority order: themeMode expresses the user's intent (including
    // "follow OS"). Variant is just the resolved variant at send time;
    // when mode === 'system' with variant === 'dark' (because OS is
    // currently dark), we must still pin themeSource to 'system' so
    // Chromium keeps reacting to OS theme changes.
    if (mode === 'system') {
      nativeTheme.themeSource = 'system';
    } else if (mode === 'light') {
      nativeTheme.themeSource = 'light';
    } else if (mode === 'dark') {
      nativeTheme.themeSource = 'dark';
    } else if (variant === 'light') {
      nativeTheme.themeSource = 'light';
    } else if (variant === 'dark') {
      nativeTheme.themeSource = 'dark';
    } else {
      nativeTheme.themeSource = 'system';
    }
    if (canUseTitleBarOverlay(browserWindow)) {
      const useDark = nativeTheme.shouldUseDarkColors;
      browserWindow.setTitleBarOverlay({
        color: useDark ? '#151313' : '#f5f5f4',
        symbolColor: useDark ? '#fafaf9' : '#1c1917',
        height: 48,
      });
    }
    return null;
  },
  ...updateCommands,
  'desktop_get_lan_address': async () => await detectLanIPv4Address(),
  'desktop_new_window': async () => {
    const config = readDesktopHostsConfig();
    const localUiUrl = shouldUsePackagedUi() ? buildPackagedUiUrl('/index.html') : (state.sidecarUrl || state.localOrigin);
    let targetUrl = localUiUrl;
    /** @type {import('./electron-types.d.ts').RuntimeConfigInput} */
    let runtimeConfig = {
      apiBaseUrl: state.sidecarUrl || state.localOrigin || '',
      clientToken: readDesktopLocalClientToken(),
      requestHeaders: {},
    };
    if (config.defaultHostId && config.defaultHostId !== LOCAL_HOST_ID) {
      const host = config.hosts.find((entry) => entry.id === config.defaultHostId);
      const apiUrl = host?.apiUrl || host?.url;
      if (host?.url && apiUrl && !state.unreachableHosts.has(apiUrl)
        && state.bootOutcome?.sshStartupFallbackHostId !== host.id) {
        targetUrl = shouldUsePackagedUi() ? buildPackagedUiUrl('/index.html') : host.url;
        /** @type {import('./electron-types.d.ts').RuntimeConfigInput} */
        runtimeConfig = {
          apiBaseUrl: normalizeHostUrl(apiUrl) ?? undefined,
          clientToken: sanitizeClientTokenForStorage(host.clientToken) ?? undefined,
          requestHeaders: sanitizeRuntimeRequestHeaders(host.requestHeaders),
        };
      }
    }
    await createAdditionalWindow(targetUrl || '', runtimeConfig);
    return null;
  },
  'desktop_new_window_for_host': async (_browserWindow, args) => {
    const hostId = args.hostId.trim();
    const config = readDesktopHostsConfig();
    const host = config.hosts.find((entry) => entry.id === hostId);
    if (!host) throw new Error('Host not found');
    await openHostWindow(host);
    return null;
  },
  'desktop_new_window_at_url': async (_browserWindow, args) => {
    const targetUrl = normalizeHostUrl(args.url);
    if (!targetUrl) {
      throw new Error('Invalid URL');
    }
    const config = readDesktopHostsConfig();
    const providedToken = args.clientToken ?? '';
    const clientToken = sanitizeClientTokenForStorage(providedToken) || resolveStoredClientTokenForUrl(targetUrl, config);
    // The saved host the request headers fall back to. A window opened for it
    // is tagged with its id, so a notification click for that host reuses this
    // window instead of opening another one.
    const hostForUrl = config.hosts.find((host) => normalizeHostUrl(host.apiUrl || host.url) === targetUrl);
    const requestHeaders = sanitizeRuntimeRequestHeaders(args.requestHeaders ?? hostForUrl?.requestHeaders ?? {});
    let windowUrl = targetUrl;
    /** @type {import('./electron-types.d.ts').RuntimeConfigInput} */
    const runtimeConfig = { apiBaseUrl: targetUrl, clientToken: clientToken ?? undefined, requestHeaders };
    if (shouldUsePackagedUi()) {
      windowUrl = buildPackagedUiUrl('/index.html');
    }
    const createdWindow = await createAdditionalWindow(windowUrl, { ...runtimeConfig, explicitRuntime: true });
    if (createdWindow && hostForUrl) {
      createdWindow.__ocHostWindowId = hostForUrl.id;
      createdWindow.__ocHostWindowBaseUrl = windowUrl;
    }
    return null;
  },
  'desktop_open_session_mini_chat_window': async (browserWindow, args) => {
    const sessionId = args.sessionId.trim();
    if (!sessionId) throw new Error('Session id is required');
    const directory = args.directory.trim();
    await createMiniChatWindow({ mode: 'session', sessionId, directory, runtimeConfig: resolveMiniChatRuntimeConfig(browserWindow, args) });
    return null;
  },
  'desktop_open_draft_mini_chat_window': async (browserWindow, args) => {
    const directory = args.directory.trim();
    const projectId = args.projectId?.trim() ?? '';
    await createMiniChatWindow({ mode: 'draft', directory, projectId, runtimeConfig: resolveMiniChatRuntimeConfig(browserWindow, args) });
    return null;
  },
  'desktop_set_window_pinned': async (browserWindow, args) => setMiniChatPinned(browserWindow, args.pinned),
  'desktop_get_window_pinned': async (browserWindow) => {
    return { pinned: Boolean(browserWindow?.__ocPinned) };
  },
  'desktop_take_pending_host_actions': async (browserWindow) => {
    // Pairing links and relay host activations run in the main window only.
    if (!browserWindow || !state.mainWindow || browserWindow.id !== state.mainWindow.id) return [];
    return pendingHostActions.splice(0, pendingHostActions.length);
  },
  'desktop_take_pending_session_links': async (browserWindow) => {
    // Session links open in the main window only.
    if (!browserWindow || !state.mainWindow || browserWindow.id !== state.mainWindow.id) return [];
    mainWindowSessionLinkGate.documentAsked();
    handoffs.flush(browserWindow);
    return takePendingSessionDeepLinks();
  },
  'desktop_open_host_session': async (_browserWindow, args) => {
    const runtimeKey = args.runtimeKey.trim();
    const sessionId = args.sessionId.trim();
    const messageId = args.messageId?.trim() ?? '';
    if (!runtimeKey || !sessionId) throw new Error('runtimeKey and sessionId are required');
    // The session belongs to another instance than the one the calling
    // window shows: open it in a window for that instance instead.
    const host = resolveHostEntryForRuntimeKey(runtimeKey, {
      hosts: readDesktopHostsConfig()?.hosts || [],
      localUrl: state.sidecarUrl || null,
      localClientToken: readDesktopLocalClientToken(),
    });
    if (!host) {
      log.warn('[electron] open-host-session: no host for runtime key', { runtimeKey });
      return { opened: false };
    }
    await openHostWindow(host, parseSessionRoute(sessionId, messageId || null), { reuseOpenWindow: true });
    return { opened: true };
  },
  'desktop_focus_main_window': async (_browserWindow, args) => ({
    focused: Boolean(await focusMainWindowWithSession({
      sessionId: args.sessionId?.trim(), directory: args.directory?.trim(),
      mode: args.mode?.trim(), projectId: args.projectId?.trim(),
    })),
  }),
  'desktop_close_current_window': async (browserWindow) => {
    if (browserWindow && !browserWindow.isDestroyed()) {
      browserWindow.close();
    }
    return null;
  },
  // Minimize always goes to the taskbar/dock, even with tray background mode
  // on: hiding the window here would drop the taskbar entry and make the
  // in-app minimize button behave differently from the native one. Only
  // closing hands the window to the tray.
  'desktop_minimize_current_window': async (browserWindow) => {
    if (browserWindow && !browserWindow.isDestroyed()) {
      browserWindow.minimize();
    }
    return null;
  },
  'desktop_toggle_current_window_maximized': async (browserWindow) => {
    if (browserWindow && !browserWindow.isDestroyed()) {
      if (browserWindow.isMaximized()) {
        browserWindow.unmaximize();
      } else {
        browserWindow.maximize();
      }
      return { maximized: browserWindow.isMaximized() };
    }
    return { maximized: false };
  },
  'desktop_get_current_window_state': async (browserWindow) => {
    return {
      maximized: Boolean(browserWindow && !browserWindow.isDestroyed() && browserWindow.isMaximized()),
      visible: isNativeWindowVisible(browserWindow),
    };
  },
  'desktop_ssh_instances_get': async () => sshManager.readInstances(),
  'desktop_ssh_instances_set': async (_browserWindow, args) => {
    await sshManager.setInstances(args.config);
    return null;
  },
  'desktop_ssh_import_hosts': async () => await sshManager.importHosts(),
  'desktop_ssh_connect': async (_browserWindow, args) => {
    await sshManager.connect(args.id.trim());
    return null;
  },
  'desktop_ssh_disconnect': async (_browserWindow, args) => {
    await sshManager.disconnect(args.id.trim());
    return null;
  },
  'desktop_ssh_status': async (_browserWindow, args) => {
    const id = args.id?.trim() ?? '';
    return await sshManager.statusesWithDefaults(id || undefined);
  },
  'desktop_ssh_logs': async (_browserWindow, args) => sshManager.logsForInstance(args.id.trim(), args.limit ?? 200),
  'desktop_ssh_logs_clear': async (_browserWindow, args) => {
    sshManager.clearLogsForInstance(args.id.trim());
    return null;
  },
  'desktop_open_context_window': (browserWindow, args) => contextWindowController.invoke(browserWindow, 'desktop_open_context_window', args),
  'desktop_reveal_context_window': (browserWindow, args) => contextWindowController.invoke(browserWindow, 'desktop_reveal_context_window', args),
  'desktop_take_context_window_restore': (browserWindow, args) => contextWindowController.invoke(browserWindow, 'desktop_take_context_window_restore', args),
};

const desktopCommands = createIpcRegistry({ ...shellCommandSpecs, ...hostCommandSpecs }, desktopCommandHandlers);

const handleInvoke = (browserWindow, command, args = {}) => desktopCommands.dispatch(command, browserWindow, args);

const desktopContextMenu = registerDesktopContextMenu({
  clipboard,
  ClipboardItem,
  logCopyError: () => log.warn('[context-menu] Failed to copy link to clipboard'),
  onSaveImageError: (reason) => {
    log.error('[context-menu] Image save failed:', reason);
    dialog.showErrorBox('Save Image As', 'Could not save the image. Check your connection and the destination folder.');
  },
  onHistoryAction: handleHistoryAction,
  showInspectElement: isDev,
});

const browserPanelPopups = createBrowserPanelPopups({
  partition: BROWSER_PANEL_PARTITION,
  logLoadError: (message, error) => log.warn(message, error),
});
const isBrowserPanelPopup = browserPanelPopups.isBrowserPanelPopup;

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'window') {
    guardAttachedWebviews(contents);
    return;
  }
  if (contents.getType() !== 'webview') return;
  browserPanelPopups.attachPopupRouting(contents);
});

const { isLocalSender, closeDownloads } = registerDesktopIpc({ state, desktopCommands, handleInvoke });

const quitAfterLastWindow = () => {
  if (process.platform === 'darwin' || idleUpdateController.isClosingCountdown()) return;
  if (state.updateInstallPending) {
    log.info('[electron] last window closed while an update install is pending; leaving the exit to the installer');
    return;
  }
  if (state.installingUpdate) app.quit();
  else void performConfirmedQuit();
};
app.on('window-all-closed', quitAfterLastWindow);

app.on('before-quit', (event) => {
  state.quitRequested = true;
  // Loopback listeners would otherwise outlive the window that needed them.
  closeAllDevTunnels();

  if (state.installingUpdate) {
    return;
  }

  if (process.platform === 'darwin' && !state.quitConfirmed) {
    event.preventDefault();
    void requestQuitWithConfirmation();
    return;
  }

  if (!state.backgroundShutdownComplete) {
    event.preventDefault();
    performConfirmedQuit();
  }
});

const handleSecondInstance = async (argv) => {
  await lifecycle.waitForClose();
  if (state.quitRequested || state.quitInProgress) return;
  if (process.platform === 'win32' && Array.isArray(argv) && argv.includes('--mark-all-read')) {
    pendingMarkAllRead = true;
    if (mainWindowTrayActionsReady) {
      pendingMarkAllRead = false;
      void dispatchTrayAction({ type: 'mark-all-read' });
    }
  }
  const urls = Array.isArray(argv)
    ? argv.filter((arg) => typeof arg === 'string' && arg.startsWith(`${DEEP_LINK_PROTOCOL}://`))
    : [];
  if (urls.length > 0) handleDeepLinks(urls);
  if (BrowserWindow.getAllWindows().length > 0) {
    focusForegroundWindow();
  } else {
    void openMainWindow();
  }
};

const handleOpenUrl = async (url) => {
  await lifecycle.waitForClose();
  if (state.quitRequested || state.quitInProgress) return;
  handleDeepLinks([url]);
  if (BrowserWindow.getAllWindows().length === 0) {
    void openMainWindow();
  }
};

app.on('second-instance', (_event, argv) => {
  handleSecondInstance(argv);
});

app.on('open-url', (event, url) => {
  event.preventDefault();
  handleOpenUrl(url);
});

// Events the entry module buffered while this module was loading. Replayed
// once startup has resolved, so a deep link that arrives with the launch
// cannot start a second backend resolution next to the one in progress.
const replayDeferredAppEvents = () => {
  for (const event of takeDeferredAppEvents()) {
    if (event.type === 'open-url') handleOpenUrl(event.url);
    else if (event.type === 'second-instance') handleSecondInstance(event.argv);
  }
};

app.on('activate', async () => {
  if (!state.startupResolved) await initialStartup.promise;
  await lifecycle.waitForClose();
  if (state.quitRequested || state.quitInProgress) return;
  const windows = BrowserWindow.getAllWindows().filter((window) =>
    !window.isDestroyed() && !window.__ocIdleUpdate && !window.__ocContextWindowOwnerId && !isBrowserPanelPopup(window));
  // Only spawn a main window when there is genuinely nothing to come back to.
  if (windows.length === 0) {
    await openMainWindow();
    return;
  }

  // Otherwise bring back the surface the user was last on — restoring it if
  // minimized — instead of surfacing a hidden window or creating a new one.
  // This covers e.g. "only a minimized mini-chat remains": it should un-minimize
  // rather than open the main window.
  const remembered = resolveTraySurface();
  const targetWindow = (remembered && windows.includes(remembered))
    ? remembered
    : (windows.find((window) => window.isVisible() && !window.isMinimized()) || windows[0]);
  if (targetWindow.isMinimized()) targetWindow.restore();
  showWindow(targetWindow);
  targetWindow.focus();
});

// Off the startup path: the flush writes the cache synchronously.
const COMPILE_CACHE_SETTLE_DELAY_MS = 5_000;
const scheduleCompileCacheSettle = () => {
  const timer = setTimeout(() => {
    void settleMainProcessCompileCache({ userDataDir: app.getPath('userData') });
  }, COMPILE_CACHE_SETTLE_DELAY_MS);
  timer.unref?.();
};

app.whenReady().then(async () => {
  if (wasEarlyWindowClosed()) return;
  systemShutdown.attach({ app, BrowserWindow, powerMonitor });
  const loginItemSettings = readLoginItemSettings();
  const isBackgroundStart = shouldStartInBackground(loginItemSettings);
  // The window goes up before anything else so the splash renders while the
  // rest of startup runs. Everything below shares the main thread with the
  // renderer's navigation callbacks, and importing the server module graph
  // blocks it for a few hundred milliseconds.
  const mainWindowShown = isBackgroundStart ? null : showMainWindowWithSplash();
  log.info('[electron] app starting', {
    version: APP_VERSION,
    packaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    argv: process.argv,
    isBackgroundStart,
    loginItemSettings,
  });
  nativeTheme.themeSource = readThemeSource();
  registerPackagedUiProtocol();
  hardenBrowserPanelSession();
  setupAutoUpdater();

  applyApplicationMenu();
  if (process.platform === 'darwin') {
    void applyDevDockIdentity({ app, electronDir: __dirname, log });
  }
  setupTray();
  applyDesktopMiniChatGlobalShortcut();
  applyDesktopQuakeModeShortcut();

  if ((process.platform === 'darwin' || process.platform === 'win32') && app.isPackaged
    && shouldRefreshLoginItemSettings(loginItemSettings)) {
    app.setLoginItemSettings({
      openAtLogin: true,
      ...(process.platform === 'darwin' ? { args: [BACKGROUND_START_ARG] } : {}),
      ...(process.platform === 'win32' ? { ...getLoginItemOptions(), enabled: true } : {}),
    });
  }

  if (process.platform === 'linux' && app.isPackaged) {
    try {
      const enabled = await readLinuxAutostartEnabled();
      if (enabled) {
        await setLinuxAutostartEnabled({
          enabled: true,
          appName: app.getName(),
          backgroundArg: BACKGROUND_START_ARG,
        });
      }
    } catch (error) {
      log.warn('[electron] failed to reconcile Linux autostart entry', error);
    }
    try {
      const desktopResult = await reconcileAppImageDesktopEntry();
      log.info('[electron] AppImage launcher entry', desktopResult);
      if (desktopResult?.status === 'integrated' && desktopResult.desktopPath) {
        try {
          await execFileAsync('update-desktop-database', [path.dirname(desktopResult.desktopPath)]);
        } catch {
          void 0;
        }
        try {
          const { stdout } = await execFileAsync('xdg-mime', ['query', 'default', 'x-scheme-handler/ohpichamber'], { encoding: 'utf8' });
          if (!stdout.trim()) {
            await execFileAsync('xdg-mime', ['default', 'ohpichamber.desktop', 'x-scheme-handler/ohpichamber']);
          }
        } catch {
          void 0;
        }
      }
    } catch (error) {
      log.warn('[electron] failed to reconcile AppImage launcher entry', error);
    }
    registerDeepLinkProtocol();
  }

  bindSystemPowerEvents(powerMonitor, idleUpdateController, emitToAllWindows);

  if (isBackgroundStart) {
    const { localOrigin, bootOutcome, apiBaseUrl, clientToken, requestHeaders } = await resolveInitialUrl();
    state.localOrigin = localOrigin;
    state.apiBaseUrl = apiBaseUrl;
    state.clientToken = clientToken;
    state.bootOutcome = bootOutcome ?? null;
    state.requestHeaders = sanitizeRuntimeRequestHeaders(requestHeaders || {});
    // Serverless background startup re-probes the remote when a window is
    // eventually opened instead of trusting reachability from login time.
    state.startupResolved = !(await shouldSkipLocalServer());
    state.initScript = buildInitScript(localOrigin, state.bootOutcome, apiBaseUrl, clientToken, state.requestHeaders);
    log.info('[electron] started in background without window');
    initialStartup.resolve();
    replayDeferredAppEvents();
    scheduleCompileCacheSettle();
    return;
  }

  const initial = extractInitialDeepLinks();
  if (initial.length > 0) handleDeepLinks(initial);

  await mainWindowShown;
  const { initialUrl, localOrigin, bootOutcome, apiBaseUrl, clientToken, requestHeaders } = await resolveInitialUrl({
    onPlainLocalBoot: startEarlyMainNavigation,
  });
  await activateMainWindow(initialUrl, localOrigin, bootOutcome, { apiBaseUrl, clientToken, requestHeaders });
  initialStartup.resolve();
  replayDeferredAppEvents();
  scheduleCompileCacheSettle();
}).catch((error) => {
  if (state.quitInProgress) return;
  log.error('[electron] startup failed:', error);
  app.exit(1);
});
