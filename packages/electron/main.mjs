import { app, BrowserWindow, clipboard, ClipboardItem, dialog, globalShortcut, ipcMain, MessageChannelMain, nativeTheme, net as electronNet, powerMonitor, session, shell, webContents } from 'electron';
import log from 'electron-log/main.js';
import dgram from 'node:dgram';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ElectronSshManager } from './ssh-manager.mjs';
import { readJsonObjectForUpdate, replaceFileWithRetry } from './windows-file-replace.mjs';
import { persistMainWindowState, getWindowStateSnapshot } from './window-state.mjs';
import { createContextWindowController } from './context-window-controller.mjs';
import { createWindowGeometryState } from './window-geometry-state.mjs';
import { attachWindowEvents, isNativeWindowVisible } from './window-events.mjs';
import { isJumpListSessionId } from './dock-menu.mjs';
import { createMainWindowHandoffs, createWindowLifecycle, FLUSH_WINDOW_STATE, isLastVisibleMacWindow } from './window-lifecycle.mjs';
import { createSessionLinkGate } from './session-link-gate.mjs';
import { applyDevDockIdentity } from './dev-dock-identity.mjs';
import { attachDevWindowTape } from './dev-window-tape.mjs';
import { resolveAgentRuntime } from './agent-runtime.mjs';
import { startOmpCommandInstall } from './omp-command-install.mjs';
import { stopEmbeddedServer } from './server-shutdown.mjs';
import { describeStartupEnvironmentOverrides, resolveStartupUrlProbePlan } from './startup-url-selection.mjs';
import { clearAppCache } from './app-cache.mjs';
import { showWindow } from './window-hide.mjs';
import { tryParseExternalUrl } from './external-url-policy.mjs';
import {
  BACKGROUND_START_ARG,
  DEEP_LINK_PROTOCOL,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  UI_PROTOCOL,
  buildMainWindowOptions,
  buildRendererAdditionalArguments,
  buildStartupSplashUrl,
  isStartupSplashUrl,
  getLoginItemOptions,
  getWindowIconPath,
  installPackagedUiRequestHandler,
  installStartupMarkSink,
  isDev,
  isMacMenuBarEnabled,
  macTrafficLightPosition,
  macosMajorVersion,
  readLoginItemSettings,
  readSettingsRoot,
  readPreferredLocale,
  readThemeSource,
  resolveMainWindowBounds,
  resolveBrowserPanelPreloadPath,
  resolvePreloadPath,
  resolveSplashBackgroundColor,
  settingsFilePath,
  shellEnvironmentAbort,
  shouldStartInBackground,
  shouldUsePackagedUi,
  startShellEnvironmentProbe,
  startupStartedAt,
  takeDeferredAppEvents,
  takeEarlyWindow,
  usesFramelessChrome,
  wasEarlyWindowClosed,
  clampWindowBoundsToVisibleWorkArea,
} from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import {
  LOCAL_HOST_ID,
  buildStoredHostEntry,
  normalizeHostUrl,
  sanitizeClientTokenForStorage,
  sanitizeHostRelayForStorage,
} from './desktop-hosts-storage.mjs';
import { isRemoteSafeCommand, isSplashColor, redactHostsConfigForRemote } from './remote-page-policy.mjs';
import { createIpcRegistry } from './ipc-registry.mjs';
import { shellCommandSpecs } from './ipc-commands-shell.mjs';
import { hostCommandSpecs } from './ipc-commands-host.mjs';
import { connectDefaultSshInstanceAtStartup, resolveDefaultSshInstanceId } from './startup-ssh.mjs';
import { findReusableHostWindowIndex, resolveHostEntryForRuntimeKey, runtimeKeyForDeepLinkHost } from './notification-host-routing.mjs';
import { openWindowProjectInSshEditor } from './ssh-editor-url.mjs';
import { bindSystemPowerEvents } from './system-power.mjs';
import { canInstallOnQuit, createSystemShutdownTracker } from './auto-update.mjs';
import { isPackagedUiRuntimeRequest } from './packaged-ui-routing.mjs';
import { RUNTIME_CONFIG_SCRIPT, RUNTIME_CONFIG_SCRIPT_PATHNAME, createRuntimeConfigGate, injectRuntimeConfig, isRuntimeConfigFrame } from './packaged-runtime-config.mjs';
import { settleMainProcessCompileCache } from './compile-cache.mjs';
import { probeDirectHostWithRetry } from './host-probe-policy.mjs';
import { probeElectronHostWithDeadline } from './electron-host-probe.mjs';
import { ensureDesktopLocalClientToken, shouldBootstrapPackagedLocalAuth } from './desktop-local-auth.mjs';
import { readLinuxPackageType } from './updater-capability.mjs';
import { relaunchAfterExit } from './linux-relaunch.mjs';
import { shouldRefreshLoginItemSettings } from './login-item-settings.mjs';
import { menuLabel, normalizeMenuLocale } from './menu-locales.mjs';
import { readDesktopKeepAwakeStatus, setDesktopKeepAwakeActive } from './keep-awake.mjs';
import { registerDesktopContextMenu } from './context-menu-registration.mjs';
import { createBrowserPanelPopups } from './browser-panel-popups.mjs';
import {
  readLinuxAutostartEnabled,
  setLinuxAutostartEnabled,
} from './linux-autostart.mjs';
import { reconcileAppImageDesktopEntry } from './linux-desktop-entry.mjs';
import { unsupportedAppSpecificOpenError, validateLocalPath } from './path-open-utils.mjs';
import { keepSessionCookies } from './browser-panel-cookies.mjs';
import {
  applyBrowserPanelUserAgent,
  browserPanelPermissionAuditDetails,
  shouldAllowBrowserPanelCertificateError,
  shouldAllowBrowserPanelPermission,
} from './browser-panel-security.mjs';
import { attachWindowNavigationGuards } from './window-navigation-guards.mjs';
import { createRelayDevTunnelBridge } from './relay-dev-tunnel.mjs';
import { parsePairingDeepLink } from './pairing-deep-link.mjs';
import { attachRendererRecovery, takeSafeStart } from './renderer-recovery.mjs';
import { createLoadFailureWarningFilter } from './load-failure-warnings.mjs';
import { createBrowserDriveCommandHandlers } from './browser-drive-commands.mjs';
import { mintOutsideFileGrant } from 'ohpichamber/server/lib/fs/routes.js';
import { applyConnectAttemptTimeout } from 'ohpichamber/server/lib/network-defaults.js';
import { assignInjectedEnv } from 'ohpichamber/server/lib/injected-env.js';

import { createInstalledAppCommands } from './installed-app-commands.mjs';
import { createDesktopUpdates } from './desktop-updates.mjs';
import { createApplicationMenu } from './application-menu.mjs';
import { createTrayNotifications } from './tray-notifications.mjs';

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

const DEFAULT_DESKTOP_PORT = 57123;
const LOOPBACK_BIND_HOST = '127.0.0.1';
const LAN_BIND_HOST = '0.0.0.0';
const MINI_CHAT_WINDOW_WIDTH = 520;
const MINI_CHAT_WINDOW_HEIGHT = 760;
const MINI_CHAT_MIN_WINDOW_WIDTH = 360;
const MINI_CHAT_MIN_WINDOW_HEIGHT = 480;
const MAX_CAPTURE_PAGE_RECT_AREA = 4_000_000;
const LOCAL_DESKTOP_CLIENT_KIND = 'desktop-local';
const LOCAL_DESKTOP_CLIENT_DEDUPE_KEY = 'desktop-local';
// Remote hosts get a regular 'desktop' client (NOT 'desktop-local' — that kind
// grants whole-server device management and must never be issued to a desktop
// connecting to someone else's server).
const REMOTE_DESKTOP_CLIENT_KIND = 'desktop';
const ENV_OVERRIDE_HOST_ID = '__env';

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

const quitRisk = {
  hasActiveTunnel: false,
  hasRunningScheduledTasks: false,
  hasEnabledScheduledTasks: false,
  runningScheduledTasksCount: 0,
  enabledScheduledTasksCount: 0,
};

const shouldRequireQuitConfirmation = () =>
  quitRisk.hasActiveTunnel
  || quitRisk.hasRunningScheduledTasks
  || quitRisk.hasEnabledScheduledTasks;

const quitConfirmationMessage = () => {
  const reasons = [];
  if (quitRisk.hasActiveTunnel) {
    reasons.push('an active tunnel');
  }
  if (quitRisk.runningScheduledTasksCount > 0) {
    reasons.push(`${quitRisk.runningScheduledTasksCount} running scheduled task${quitRisk.runningScheduledTasksCount === 1 ? '' : 's'}`);
  }
  if (quitRisk.enabledScheduledTasksCount > 0) {
    reasons.push(`${quitRisk.enabledScheduledTasksCount} enabled scheduled task${quitRisk.enabledScheduledTasksCount === 1 ? '' : 's'}`);
  }
  if (reasons.length === 0) {
    return 'Background processes (sidecar, SSH sessions) will be stopped.';
  }
  return `OhPiChamber detected ${reasons.join(', ')}. Quitting now will stop sidecar/background processes and may interrupt pending work.`;
};

const shutdownBackgroundServices = () => {
  if (!state.backgroundShutdownPromise) {
    setDesktopKeepAwakeActive(state, false);
    shellEnvironmentAbort.abort();
    state.backgroundShutdownPromise = Promise.all([
      startShellEnvironmentProbe().catch(() => { }),
      killSidecar(),
      shutdownSshSessions(),
    ]).finally(() => {
      state.backgroundShutdownComplete = true;
    });
  }
  return state.backgroundShutdownPromise;
};

const shutdownSshSessions = async () => {
  if (state.sshShutdownPromise) {
    await state.sshShutdownPromise;
    return;
  }

  state.sshShutdownPromise = sshManager.shutdownAll().catch((error) => {
    log.warn('[electron] failed to stop SSH sessions:', error);
  }).finally(() => {
    state.sshShutdownPromise = null;
  });

  await state.sshShutdownPromise;
};

const RENDERER_STORAGE_FLUSH_TIMEOUT_MS = 500;

/**
 * Quitting ends in app.exit(), which skips Chromium's normal shutdown and the
 * pages' unload handlers. Pages hold throttled cache writes in memory, and
 * Chromium holds localStorage writes it has not committed yet; both would be
 * lost, and the next launch would paint from an older session cache. Ask each
 * page to write what it holds, then commit storage to disk.
 */
const flushRendererStorage = async () => {
  const pages = BrowserWindow.getAllWindows()
    .filter((window) => !window.isDestroyed())
    .map((window) => window.webContents
      .executeJavaScript(FLUSH_WINDOW_STATE)
      .catch(() => undefined));
  // The browser panel's logins: session cookies get an expiry so they outlive
  // the quit (browser-panel-cookies.mjs), and Chromium writes cookies to disk
  // on a timer, so a sign-in shortly before quitting would be lost with the rest.
  const panelSession = session.fromPartition(BROWSER_PANEL_PARTITION);
  const panelCookies = keepSessionCookies(panelSession.cookies, {
    onError: (error) => log.warn('[electron] could not keep a browser panel session cookie:', error instanceof Error ? error.message : error),
  })
    .then(() => panelSession.cookies.flushStore())
    .catch((error) => {
      log.warn('[electron] browser panel cookie flush before quit failed:', error);
    });
  await Promise.race([
    Promise.all([...pages, panelCookies]),
    new Promise((resolve) => setTimeout(resolve, RENDERER_STORAGE_FLUSH_TIMEOUT_MS)),
  ]);
  for (const storageSession of [session.defaultSession, panelSession]) {
    try {
      storageSession.flushStorageData();
    } catch (error) {
      log.warn('[electron] storage flush before quit failed:', error);
    }
  }
};

const prepareForQuit = () => {
  void idleUpdateController.stop();
  state.quitRequested = true;
  state.quitConfirmed = true;
  state.installingUpdate = false;
  state.quitConfirmationPending = false;

  if (state.trayController) {
    try {
      state.trayController.destroy();
    } catch {
      void 0;
    }
    state.trayController = null;
  }
  if (state.trayFocusListener) {
    app.removeListener('browser-window-focus', state.trayFocusListener);
    state.trayFocusListener = null;
  }
  try {
    globalShortcut.unregisterAll();
  } catch {
    void 0;
  }
  if (state.miniChatFocusListener) {
    app.removeListener('browser-window-focus', state.miniChatFocusListener);
    state.miniChatFocusListener = null;
  }

  if (state.mainWindow && !state.mainWindow.isDestroyed()) {
    try {
      debounceWindowStatePersist(state.mainWindow, true);
    } catch {
      void 0;
    }
  }

  setDesktopKeepAwakeActive(state, false);

  return Promise.all([flushRendererStorage(), shutdownBackgroundServices()]);
};

// An installed .deb or .rpm updates through pkexec, which app.relaunch()'s
// no_new_privs process can no longer run; see linux-relaunch.mjs.
const isLinuxPackageInstall = () => process.platform === 'linux'
  && app.isPackaged
  && ['deb', 'rpm'].includes(readLinuxPackageType());

// `electron:dev` owns the HMR server and tears it down when Electron exits, and
// app.relaunch() would rerun the relative `./entry.mjs` from the home directory
// this process chdirs to. Under that script a relaunch exits with the code it
// passes in, and the script starts Electron again.
const devRelaunchExitCode = Number(process.env.OHPICHAMBER_ELECTRON_DEV_RELAUNCH_EXIT_CODE) || null;

/** Arranges the next launch and returns the exit code to quit with. */
const relaunchApp = () => {
  if (devRelaunchExitCode) return devRelaunchExitCode;
  if (isLinuxPackageInstall()) relaunchAfterExit();
  else app.relaunch();
  return 0;
};

const systemShutdown = createSystemShutdownTracker({ onCommitted: () => { state.quitRequested = true; } });
const installAllowedOnQuit = (candidate, relaunch) => canInstallOnQuit({
  candidate, current: state.pendingUpdate, relaunch, shutdown: systemShutdown, enabled: automaticDesktopUpdatesEnabled,
});

const performConfirmedQuit = async ({ relaunch = false, applyAutomaticUpdate = true } = {}) => {
  if (state.updateInstallPending) {
    log.info('[electron] quit suppressed: update install owns the exit');
    return;
  }
  if (state.quitInProgress) return;
  if (applyAutomaticUpdate && installAllowedOnQuit(state.pendingUpdate, relaunch)) {
    await installDownloadedUpdate({ automatic: true, relaunch }).catch(() => { });
    return;
  }
  state.quitInProgress = true;

  try {
    await prepareForQuit();
  } catch (error) {
    log.warn('[electron] background shutdown failed:', error);
  } finally {
    app.exit(relaunch ? relaunchApp() : 0);
  }
};

// Hard-stop signals (`Ctrl+C` on `electron:dev`, an external `kill`/SIGTERM,
// terminal close) bypass the normal app-quit flow — which would orphan the
// in-process web server and its supervised Agent Service child. Run the same background
// teardown the quit path uses (which kills the sidecar), then exit. The startup
// reaper remains the backstop for an unhandled hard crash (SIGKILL).
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    systemShutdown.commit();
    void performConfirmedQuit({ applyAutomaticUpdate: false });
  });
}

const requestQuitWithConfirmation = async () => {
  await refreshQuitRiskFlags();

  if (!shouldRequireQuitConfirmation()) {
    performConfirmedQuit();
    return;
  }

  if (state.quitConfirmationPending) {
    return;
  }
  state.quitConfirmationPending = true;

  const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
  const visible = windows.find((window) => window.isVisible());
  if (!visible) {
    const hidden = windows.find((window) => !window.isVisible());
    if (hidden) {
      showWindow(hidden);
      hidden.focus();
    }
  }

  try {
    const result = await dialog.showMessageBox({
      type: 'warning',
      title: 'Quit OhPiChamber?',
      message: 'Quit OhPiChamber?',
      detail: quitConfirmationMessage(),
      buttons: ['Quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    state.quitConfirmationPending = false;
    if (result.response === 0) {
      performConfirmedQuit();
    }
  } catch (error) {
    state.quitConfirmationPending = false;
    log.warn('[electron] quit confirmation dialog failed:', error);
  } finally {
    if (!state.quitConfirmed && !state.updateInstallPending && !state.installingUpdate && !systemShutdown.isCommitted()) state.quitRequested = false;
  }
};

const refreshQuitRiskFlags = async () => {
  if (state.serverHandle && typeof state.serverHandle.getQuitRiskStatus === 'function') {
    try {
      const status = /** @type {import('ohpichamber/server/index.js').QuitRiskStatus | null | undefined} */ (await state.serverHandle.getQuitRiskStatus());
      const scheduled = status?.scheduledTasks;
      if (scheduled && typeof scheduled === 'object') {
        const enabledCount = Number(scheduled.enabledScheduledTasksCount ?? 0);
        const runningCount = Number(scheduled.runningScheduledTasksCount ?? 0);
        quitRisk.enabledScheduledTasksCount = Number.isFinite(enabledCount) ? enabledCount : 0;
        quitRisk.runningScheduledTasksCount = Number.isFinite(runningCount) ? runningCount : 0;
        quitRisk.hasEnabledScheduledTasks = Boolean(scheduled.hasEnabledScheduledTasks) || quitRisk.enabledScheduledTasksCount > 0;
        quitRisk.hasRunningScheduledTasks = Boolean(scheduled.hasRunningScheduledTasks) || quitRisk.runningScheduledTasksCount > 0;
      }
      quitRisk.hasActiveTunnel = Boolean(status?.tunnel?.active);
      return;
    } catch {
      void 0;
    }
  }

  const base = typeof state.sidecarUrl === 'string' ? state.sidecarUrl.trim().replace(/\/$/, '') : '';
  if (!base) return;

  const scheduledUrl = `${base}/api/ohpichamber/scheduled-tasks/status`;
  const tunnelUrl = `${base}/api/ohpichamber/tunnel/status`;

  const fetchJson = async (url) => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  };

  const [scheduled, tunnel] = await Promise.all([fetchJson(scheduledUrl), fetchJson(tunnelUrl)]);

  if (scheduled && typeof scheduled === 'object') {
    const enabledCount = Number(scheduled.enabledScheduledTasksCount ?? 0);
    const runningCount = Number(scheduled.runningScheduledTasksCount ?? 0);
    quitRisk.enabledScheduledTasksCount = Number.isFinite(enabledCount) ? enabledCount : 0;
    quitRisk.runningScheduledTasksCount = Number.isFinite(runningCount) ? runningCount : 0;
    quitRisk.hasEnabledScheduledTasks = Boolean(scheduled.hasEnabledScheduledTasks) || quitRisk.enabledScheduledTasksCount > 0;
    quitRisk.hasRunningScheduledTasks = Boolean(scheduled.hasRunningScheduledTasks) || quitRisk.runningScheduledTasksCount > 0;
  }

  if (tunnel && typeof tunnel === 'object') {
    quitRisk.hasActiveTunnel = Boolean(tunnel.active);
  }
};

const sshManager = new ElectronSshManager({
  settingsFilePath: settingsFilePath(),
  appVersion: APP_VERSION,
  emit: (event, detail) => emitToAllWindows(event, detail),
});

const writeJsonFile = async (filePath, data) => {
  const directory = path.dirname(filePath);
  // Tighten only a directory this write created: an existing one keeps the
  // permissions and ACLs an administrator gave it.
  const created = await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
  if (created && process.platform !== 'win32') await fsp.chmod(directory, 0o700);
  // Atomic: write to a temp file then rename. Readers never see a partial
  // JSON file that could parse-error and get coerced to {}.
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') await fsp.chmod(tmp, 0o600);
    await replaceFileWithRetry(tmp, filePath);
    if (process.platform !== 'win32') await fsp.chmod(filePath, 0o600);
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => { });
    throw error;
  }
};

// Serializes read-modify-write of the settings file within this process.
// Multiple call sites (spawnLocalServer, writeDesktopHostsConfig, theme
// preference saves, ssh manager imports, etc.) would otherwise have their
// RMW pairs interleave across awaits, letting one writer's stale copy
// overwrite another writer's just-persisted changes.
let settingsMutationChain = Promise.resolve();
const mutateSettingsRoot = (mutator) => {
  const next = settingsMutationChain.then(async () => {
    const current = await readJsonObjectForUpdate(settingsFilePath());
    const result = await mutator(current);
    const nextRoot = result ?? current;
    await writeJsonFile(settingsFilePath(), nextRoot);
  });
  // Keep the chain alive even if one mutator throws.
  settingsMutationChain = next.catch(() => { });
  return next;
};

// Stable per-install identifier for this desktop, persisted in settings. Used as
// the client dedupe key on remote hosts so re-authenticating (e.g. after a login
// session expires) reuses the same "OhPiChamber Desktop" record instead of
// piling up a new one each time. Different desktops get different ids.
// Display-only device metadata shown in a server's device list ("macOS",
// app version). Never used for auth decisions.
const desktopDeviceMetadata = () => {
  const platformMap = { darwin: 'macos', win32: 'windows', linux: 'linux' };
  const devicePlatform = platformMap[process.platform];
  let appVersion;
  try {
    appVersion = app.getVersion();
  } catch {
    appVersion = undefined;
  }
  return {
    ...(devicePlatform ? { devicePlatform } : {}),
    ...(appVersion ? { appVersion } : {}),
  };
};

const getOrCreateDesktopInstallId = async () => {
  const existing = readSettingsRoot().desktopInstallId;
  if (typeof existing === 'string' && existing.trim()) return existing.trim();
  const generated = globalThis.crypto.randomUUID();
  await mutateSettingsRoot((root) => {
    // Race guard: keep an id another writer may have already persisted.
    if (typeof root.desktopInstallId === 'string' && root.desktopInstallId.trim()) return root;
    root.desktopInstallId = generated;
    return root;
  });
  const after = readSettingsRoot().desktopInstallId;
  return typeof after === 'string' && after.trim() ? after.trim() : generated;
};

const sameOrigin = (left, right) => {
  if (!left || !right) return false;
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
};

const shouldUseSameOriginDevProxy = (uiUrl, apiBaseUrl) => (
  isDev
  && uiUrl
  && apiBaseUrl
  && !shouldUsePackagedUi()
  && !sameOrigin(uiUrl, apiBaseUrl)
  && isLocalRuntimeUrl(apiBaseUrl)
);

const buildRendererRuntimeConfig = (uiUrl, runtimeConfig = {}) => {
  const apiBaseUrl = typeof runtimeConfig.apiBaseUrl === 'string' ? runtimeConfig.apiBaseUrl : (state.apiBaseUrl || '');
  const clientToken = typeof runtimeConfig.clientToken === 'string' ? runtimeConfig.clientToken : (state.clientToken || '');
  const requestHeaders = sanitizeRuntimeRequestHeaders(runtimeConfig.requestHeaders || state.requestHeaders || {});
  // Relay-capable hosts have no injectable HTTP base: the renderer reads this
  // host id, probes the direct leg, and falls back to the E2EE tunnel itself.
  const relayHostId = typeof runtimeConfig.relayHostId === 'string' ? runtimeConfig.relayHostId : '';
  if (shouldUseSameOriginDevProxy(uiUrl, apiBaseUrl)) {
    return { apiBaseUrl: '', clientToken: '', requestHeaders: {}, relayHostId };
  }
  return { apiBaseUrl, clientToken, requestHeaders, relayHostId };
};

const readDesktopLocalClientToken = () => {
  return sanitizeClientTokenForStorage(readSettingsRoot().desktopLocalClientToken) || '';
};

const isMachineLocalHostname = (hostname) => {
  const clean = String(hostname || '').replace(/^\[|\]$/g, '');
  if (!clean) return false;
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '0.0.0.0' || clean === '::') {
    return true;
  }
  try {
    return Object.values(os.networkInterfaces()).some((entries) =>
      (entries || []).some((entry) => entry?.address === clean));
  } catch {
    return false;
  }
};

const isLocalRuntimeUrl = (targetUrl) => {
  const localUrl = state.sidecarUrl || state.localOrigin || '';
  if (!localUrl) return false;
  if (sameOrigin(targetUrl, localUrl)) return true;
  // The embedded server bound to 0.0.0.0 for LAN access is still THIS
  // machine's server when addressed via any of its own interfaces on the same
  // port — the minted client token must carry the desktop-local kind, or the
  // server's client-create gate rejects it (the "Local — Auth required" +
  // unreachable-screen regression).
  try {
    const target = new URL(targetUrl);
    const local = new URL(localUrl);
    const portOf = (url) => url.port || (url.protocol === 'https:' ? '443' : '80');
    return portOf(target) === portOf(local) && isMachineLocalHostname(target.hostname);
  } catch {
    return false;
  }
};

const readDesktopHostsConfig = () => {
  const root = readSettingsRoot();
  const hostsRaw = Array.isArray(root.desktopHosts) ? root.desktopHosts : [];
  const hosts = hostsRaw
    .map(buildStoredHostEntry)
    .filter(Boolean);

  return {
    hosts,
    defaultHostId: typeof root.desktopDefaultHostId === 'string' && root.desktopDefaultHostId.trim()
      ? root.desktopDefaultHostId.trim()
      : null,
    initialHostChoiceCompleted: root.desktopInitialHostChoiceCompleted === true,
  };
};

const writeDesktopHostsConfig = async (config) => {
  await mutateSettingsRoot((root) => {
    root.desktopHosts = Array.isArray(config?.hosts)
      ? config.hosts
        .map(buildStoredHostEntry)
        .filter(Boolean)
      : [];
    root.desktopDefaultHostId = typeof config?.defaultHostId === 'string' && config.defaultHostId.trim()
      ? config.defaultHostId.trim()
      : null;
    if (typeof config?.initialHostChoiceCompleted === 'boolean') {
      root.desktopInitialHostChoiceCompleted = config.initialHostChoiceCompleted;
    }
    if (Object.prototype.hasOwnProperty.call(config || {}, 'localClientToken')) {
      const localClientToken = sanitizeClientTokenForStorage(config.localClientToken);
      if (localClientToken) {
        root.desktopLocalClientToken = localClientToken;
      } else {
        delete root.desktopLocalClientToken;
      }
    }
  });
};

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

const buildHealthUrl = (url) => {
  try {
    const parsed = new URL(url);
    parsed.pathname = `${parsed.pathname.replace(/\/$/, '') || ''}/health`;
    return parsed.toString();
  } catch {
    return null;
  }
};

/**
 * @param {string} url
 * @param {number} timeoutMs
 * @param {string} [clientToken]
 * @param {Record<string, string>} [requestHeaders]
 * @param {string} [expectedServerId]
 * @returns {Promise<import('./electron-types.d.ts').HostProbeResult>}
 */
const probeHostWithTimeout = async (url, timeoutMs, clientToken = '', requestHeaders = {}, expectedServerId = '') => {
  return probeElectronHostWithDeadline({
    url,
    timeoutMs,
    clientToken,
    requestHeaders,
    expectedServerId,
    chromiumFetch: (requestUrl, options) => electronNet.fetch(requestUrl, options),
    isReady: () => app.isReady(),
  });
};

const resolveStoredClientTokenForUrl = (targetUrl, config = readDesktopHostsConfig()) => {
  const normalizedTarget = normalizeHostUrl(targetUrl);
  if (!normalizedTarget) return '';
  if (isLocalRuntimeUrl(normalizedTarget)) {
    return readDesktopLocalClientToken();
  }
  for (const host of config.hosts || []) {
    const hostUrl = normalizeHostUrl(host?.url || '');
    const apiUrl = normalizeHostUrl(host?.apiUrl || host?.url || '');
    if (normalizedTarget === hostUrl || normalizedTarget === apiUrl) {
      return sanitizeClientTokenForStorage(host?.clientToken);
    }
  }
  return '';
};

const waitForHealth = async (url, timeoutMs = 20_000, initialPollMs = 250, maxPollMs = 2000) => {
  const deadline = Date.now() + timeoutMs;
  let pollMs = initialPollMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(buildHealthUrl(url) || url, { signal: AbortSignal.timeout(Math.min(pollMs * 4, 1500)) });
      if (response.ok) {
        return true;
      }
    } catch {
      void 0;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    pollMs = Math.min(pollMs * 2, maxPollMs);
  }
  return false;
};

const pickUnusedPort = async (host = '127.0.0.1') => {
  const net = await import('node:net');
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
};

const isPortFree = async (port, host = '127.0.0.1') => {
  if (!Number.isFinite(port) || port <= 0) return false;
  const net = await import('node:net');
  return await new Promise((resolve) => {
    const test = net.createServer();
    const done = (value) => {
      try { test.close(); } catch { void 0; }
      resolve(value);
    };
    test.once('error', () => done(false));
    test.listen(port, host, () => done(true));
  });
};

// Return the LAN IPv4 of the interface that routes to the public internet.
// UDP "connect" is a kernel-side route lookup — no packet actually goes out —
// and it picks the same interface as a real outbound connection, which is what
// a phone on the same Wi-Fi needs to reach us. Falls back to scanning
// os.networkInterfaces() if the socket trick fails (e.g. no default route).
const detectLanIPv4Address = async () => {
  const ip = await new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const finish = (value) => {
      try { socket.close(); } catch { void 0; }
      resolve(value);
    };
    socket.once('error', () => finish(null));
    try {
      socket.connect(80, '8.8.8.8', () => {
        try {
          const addr = socket.address();
          finish(addr && typeof addr.address === 'string' ? addr.address : null);
        } catch {
          finish(null);
        }
      });
    } catch {
      finish(null);
    }
  });
  if (ip && ip !== '0.0.0.0' && !ip.startsWith('127.')) return ip;

  for (const entries of Object.values(os.networkInterfaces() || {})) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        return entry.address;
      }
    }
  }
  return null;
};

const buildLocalUrl = (port) => `http://127.0.0.1:${port}`;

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

const injectRuntimeConfigIntoHtml = (html) => injectRuntimeConfig(html, { pending: runtimeConfigGate.isHeld() });

/**
 * The browser panel's own session, kept separate from OhPiChamber's.
 *
 * Every page the user opens in the panel shares this partition, which is what
 * lets a dev-server login persist between sessions without touching the app's
 * own storage.
 */
const BROWSER_PANEL_PARTITION = 'persist:ohpichamber-browser';

/**
 * Denies device and location access to pages shown in the browser panel.
 *
 * Electron grants permission requests by default when no handler is set. The
 * panel loads whatever address the user types, so that default would hand a
 * page the camera, the microphone, or the user's location without anything
 * being asked or shown — a browser people would not tolerate.
 *
 * This denies rather than prompts: a prompt is the right end state, but a
 * silent grant is the one outcome that must not stay. Denials are logged so a
 * page that legitimately needs something is diagnosable rather than mysterious.
 */
/**
 * Resolves a web contents id to a browser-panel view, or refuses.
 *
 * These commands take an id from the renderer, and an id is guessable. Without
 * this a compromised renderer could point capture or the debugger at another
 * window's contents. Membership of the panel's own session is the proof: only
 * views created with that partition have it, and nothing else in the app does.
 */
const resolveBrowserPanelContents = (rawId) => {
  const id = Number.isFinite(rawId) ? Math.trunc(rawId) : null;
  if (id === null || id < 0) throw new Error('webContentsId is required');
  const target = webContents.fromId(id);
  if (!target || target.isDestroyed()) throw new Error('WebContents not found');
  if (!isPanelSession(target.session)) {
    throw new Error('That view is not a browser panel page');
  }
  return target;
};

/** The session of the browser panel. Membership is what the panel commands check. */
const panelSessions = new Set();
const isPanelSession = (candidate) => panelSessions.has(candidate);

const hardenPanelSession = (panelSession) => {
  if (panelSessions.has(panelSession)) return;
  panelSessions.add(panelSession);
  applyBrowserPanelUserAgent(panelSession, process.versions.electron);

  panelSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const requestingUrl = details?.requestingUrl || '';
    const allowed = shouldAllowBrowserPanelPermission({
      permission,
      requestingUrl,
      isFocused: contents.isFocused(),
    });
    if (allowed) {
      callback(true);
      return;
    }
    log.info('[electron] browser panel denied a permission request', browserPanelPermissionAuditDetails({
      permission,
      requestingUrl,
    }));
    callback(false);
  });

  // Asked before some features even request; answering here keeps a page from
  // reporting a capability it would then be denied.
  panelSession.setPermissionCheckHandler((contents, permission, requestingOrigin) => (
    shouldAllowBrowserPanelPermission({
      permission,
      requestingUrl: requestingOrigin,
      isFocused: contents?.isFocused() === true,
    })
  ));

  // Serial, HID and USB device pickers.
  panelSession.setDevicePermissionHandler(() => false);
};

const hardenBrowserPanelSession = () => {
  const panelSession = session.fromPartition(BROWSER_PANEL_PARTITION);
  hardenPanelSession(panelSession);
  panelSession.registerPreloadScript({ type: 'frame', filePath: resolveBrowserPanelPreloadPath() });

  app.on('certificate-error', (event, contents, url, error, _certificate, callback) => {
    if (isPanelSession(contents.session) && shouldAllowBrowserPanelCertificateError({ url, error })) {
      event.preventDefault();
      callback(true);
      return;
    }
    callback(false);
  });
};

/**
 * Every view the page attaches runs in the panel session, and nothing else. A
 * view that names no partition would share the app's own session, cookies and
 * all, with whatever page it loads.
 */
const guardAttachedWebviews = (contents) => {
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    delete webPreferences.preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    const partition = String(webPreferences.partition || params?.partition || '');
    if (partition === BROWSER_PANEL_PARTITION) return;
    log.warn('[electron] refused a webview outside the browser panel sessions');
    event.preventDefault();
  });
};

const registerPackagedUiProtocol = () => {
  if (!shouldUsePackagedUi()) return;
  installPackagedUiRequestHandler(async (request) => {
    if (isPackagedUiRuntimeRequest(request.url)) {
      // Runtime requests must already target the per-window injected HTTP base.
      // A shared protocol handler cannot infer which window/runtime owns a
      // relative request, so fail closed instead of serving the app shell or
      // forwarding credentials to the wrong host.
      return Response.json(
        { error: { code: 'runtime_unavailable' } },
        { status: 503, headers: { 'x-ohpichamber-error': 'runtime-unavailable' } },
      );
    }

    if (new URL(request.url).pathname === RUNTIME_CONFIG_SCRIPT_PATHNAME) {
      await runtimeConfigGate.whenReleased();
      return new Response(RUNTIME_CONFIG_SCRIPT, {
        headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    const distPath = resolveWebDistDir();
    let requestedPath = '/index.html';
    try {
      const url = new URL(request.url);
      requestedPath = decodeURIComponent(url.pathname || '/index.html');
    } catch {
      requestedPath = '/index.html';
    }
    const normalized = path.normalize(requestedPath).replace(/^([/\\])+/, '');
    const candidate = path.join(distPath, normalized || 'index.html');
    const relative = path.relative(distPath, candidate);
    const isInsideDist = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    const filePath = isInsideDist ? candidate : path.join(distPath, 'index.html');
    try {
      const info = await fsp.stat(filePath);
      if (info.isFile()) {
        if (filePath.endsWith('.html')) {
          const html = await fsp.readFile(filePath, 'utf8');
          const body = injectRuntimeConfigIntoHtml(html);
          // index.html must never be cached: it names the hashed asset
          // bundles, and a cached copy keeps a freshly installed build
          // loading the previous version's UI from the renderer disk cache.
          return new Response(body, {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          });
        }
        return electronNet.fetch(pathToFileURL(filePath).toString());
      }
    } catch {
      void 0;
    }
    const indexPath = path.join(distPath, 'index.html');
    const html = await fsp.readFile(indexPath, 'utf8');
    const body = injectRuntimeConfigIntoHtml(html);
    return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  });
};

import { pathLooksUserConfigured, mergePathValues } from 'ohpichamber/server/lib/host/path-utils.js';
import { provideLoginShellEnvSnapshot } from 'ohpichamber/server/lib/host/login-shell-env.js';

// Merge the user's login-shell env (PATH, etc.) into this process before we
// import/start the server in-process. The server and its children (Agent Service,
// git, etc.) inherit process.env directly now — there is no sidecar
// subprocess to hand a custom env to.
const inheritUserShellEnv = async () => {
  const shellEnv = await startShellEnvironmentProbe();
  // The server would otherwise snapshot the same shell again, synchronously,
  // on this thread. Windows keeps the server's own registry-based snapshot:
  // the desktop loader only knows PATH there.
  if (process.platform !== 'win32') provideLoginShellEnvSnapshot(shellEnv);
  if (!shellEnv) return;

  const homeDir = os.homedir();
  const currentPath = process.env.PATH || '';
  const delimiter = process.platform === 'win32' ? ';' : ':';
  const currentPathLooksUserConfigured = pathLooksUserConfigured(currentPath, homeDir, delimiter);

  for (const [key, value] of Object.entries(shellEnv)) {
    if (key === 'PATH' || key === 'ARGV0') continue;
    if (typeof process.env[key] === 'undefined') {
      process.env[key] = value;
    }
  }

  const shellPath = typeof shellEnv.PATH === 'string' ? shellEnv.PATH : '';
  if ((process.platform === 'win32' || !currentPathLooksUserConfigured) && shellPath) {
    process.env.PATH = mergePathValues(shellPath, currentPath, delimiter);
  }
};

const shouldSkipLocalServer = async () => {
  await inheritUserShellEnv();
  return process.env.OHPICHAMBER_SKIP_LOCAL_SERVER === '1';
};

const spawnLocalServer = async () => {
  const serverStartedAt = performance.now();
  recordElectronStartupPerformance('electron.server.start');
  await inheritUserShellEnv();

  const settings = readSettingsRoot();
  const storedPort = Number.isFinite(settings.desktopLocalPort) ? settings.desktopLocalPort : null;
  // When the user enables "Desktop Network Access" we bind on all interfaces
  // so phones/tablets on the same Wi-Fi can reach the app. UI shows a clear
  // warning and persists the flag via /api/config/settings.
  const lanAccessEnabled = settings.desktopLanAccessEnabled === true;
  setDesktopKeepAwakeActive(state, settings.desktopKeepAwakeEnabled === true);
  const desktopUiPassword = typeof settings.desktopUiPassword === 'string' ? settings.desktopUiPassword.trim() : '';
  const effectiveLanAccessEnabled = lanAccessEnabled;
  const bindHost = effectiveLanAccessEnabled ? LAN_BIND_HOST : LOOPBACK_BIND_HOST;
  if (effectiveLanAccessEnabled && !desktopUiPassword) {
    log.info('[desktop] LAN access enabled without a desktop UI password.');
  }

  // Probe before starting the server — main() in the server module sets up a
  // lot of global state before binding, and calling it twice after a listen
  // failure would double-wire runtimes. Pick a known-free port in one shot.
  const candidates = [storedPort, DEFAULT_DESKTOP_PORT].filter((v) => Number.isFinite(v) && v > 0);
  let chosenPort = 0;
  for (const candidate of candidates) {
    if (await isPortFree(candidate, bindHost)) {
      chosenPort = candidate;
      break;
    }
  }
  if (chosenPort === 0) {
    chosenPort = await pickUnusedPort(bindHost);
  }

  // The server module reads ENV_DESKTOP_NOTIFY / OHPICHAMBER_DIST_DIR /
  // OHPICHAMBER_RUNTIME at import time (top-level const), so these must be
  // set before the first import. After this point, the same env is used by
  // both the Electron main and the server running inside it.
  // They are recorded as injected, so a shell opened from this app (the
  // integrated terminal, an agent) can tell them from the user's own exports.
  delete process.env.OHPICHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON;
  if (!desktopUiPassword) {
    delete process.env.OHPICHAMBER_UI_PASSWORD;
  }
  assignInjectedEnv(process.env, {
    OHPICHAMBER_HOST: bindHost,
    OHPICHAMBER_DESKTOP_LAN_ACCESS_ACTIVE: effectiveLanAccessEnabled ? 'true' : 'false',
    OHPICHAMBER_DESKTOP_LAN_ACCESS_BLOCKED_REASON: undefined,
    OHPICHAMBER_DIST_DIR: resolveWebDistDir(),
    OHPICHAMBER_RUNTIME: 'desktop',
    OHPICHAMBER_DESKTOP_NOTIFY: 'true',
    OHPICHAMBER_UI_PASSWORD: desktopUiPassword || undefined,
    OHPICHAMBER_SKIP_API_COMPRESSION: process.env.OHPICHAMBER_SKIP_API_COMPRESSION || 'true',
    NO_PROXY: process.env.NO_PROXY || 'localhost,127.0.0.1',
    no_proxy: process.env.no_proxy || 'localhost,127.0.0.1',
  });

  const agentRuntime = resolveAgentRuntime(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'));
  state.agentRuntime = agentRuntime;
  if (!agentRuntime.env?.BUN_BE_BUN) delete process.env.BUN_BE_BUN;
  assignInjectedEnv(process.env, {
    OHPICHAMBER_BUN: agentRuntime.bunPath,
    OHPICHAMBER_AGENT_SERVICE_ENTRYPOINT: agentRuntime.entrypoint,
    BUN_BE_BUN: agentRuntime.env?.BUN_BE_BUN,
  });
  if (app.isPackaged && agentRuntime.root) {
    const { registerStandaloneLoader } = await import('ohpichamber/scripts/standalone-loader.mjs');
    registerStandaloneLoader({ runtimeRoot: agentRuntime.root });
  }

  startOmpCommandInstall({ getAgentRuntime: () => state.agentRuntime, log });

  const { startWebUiServer } = await import('ohpichamber/server/index.js');

  const handle = await startWebUiServer({
    port: chosenPort,
    host: bindHost,
    uiPassword: desktopUiPassword || null,
    attachSignals: false,
    exitOnShutdown: false,
    apiOnly: false,
    // The in-process server's notifications belong to the local instance.
    onDesktopNotification: (payload) => maybeShowNativeNotification({ ...payload, runtimeKey: 'local' }),
    getIsWindowFocused: isAnyWindowFocused,
    getDesktopRuntimeConfig: () => ({
      apiBaseUrl: state.apiBaseUrl || '',
      requestHeaders: sanitizeRuntimeRequestHeaders(state.requestHeaders || {}),
    }),
  });

  const port = handle.getPort();
  const url = buildLocalUrl(port);

  state.serverHandle = handle;
  state.sidecarUrl = url;
  recordElectronStartupPerformance('electron.server.ready', {
    durationMs: performance.now() - serverStartedAt,
  });

  await mutateSettingsRoot((root) => {
    root.desktopLocalPort = port;
  }).catch((error) => log.warn('[electron] could not save the local server port:', error));

  return url;
};

const killSidecar = async () => {
  const handle = state.serverHandle;
  state.serverHandle = null;
  state.sidecarUrl = null;
  if (!handle) return;

  await stopEmbeddedServer(handle, {
    warn: (error) => log.warn('[electron] embedded server shutdown failed:', error),
  });
};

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

/**
 * @param {object} input
 * @param {string} [input.envTargetUrl]
 * @param {import('./electron-types.d.ts').HostProbeResult | null} [input.probe]
 * @param {import('./electron-types.d.ts').DesktopHostsConfig} input.config
 * @param {boolean} input.localAvailable
 * @returns {import('./electron-types.d.ts').BootOutcome}
 */
const computeBootOutcome = ({ envTargetUrl, probe, config, localAvailable }) => {
  const availability = { localAvailable };
  if (envTargetUrl) {
    const status = probe?.status === 'unreachable'
      ? 'unreachable'
      : probe?.status === 'incompatible'
        ? 'incompatible'
        : probe?.status === 'wrong-service'
          ? 'wrong-service'
          : 'ok';
    return { target: 'remote', status, hostId: ENV_OVERRIDE_HOST_ID, url: envTargetUrl, ...availability };
  }

  const defaultId = config.defaultHostId || '';
  if (!defaultId) {
    return { target: null, status: 'not-configured', ...availability };
  }

  if (defaultId === LOCAL_HOST_ID) {
    return localAvailable
      ? { target: 'local', status: 'ok', ...availability }
      : { target: 'local', status: 'unreachable', ...availability };
  }

  const host = config.hosts.find((entry) => entry.id === defaultId);
  if (!host) {
    return { target: 'remote', status: 'missing', hostId: defaultId, ...availability };
  }

  const status = probe?.status === 'unreachable'
    ? 'unreachable'
    : probe?.status === 'incompatible'
      ? 'incompatible'
      : probe?.status === 'wrong-service'
        ? 'wrong-service'
        : 'ok';
  // A relay-capable host is not a recovery case just because its stored
  // direct URL failed the http probe — that URL is often the pairing
  // creator's own loopback (unreachable here, or worse, someone else's
  // service). The relay leg is activated in the renderer's relay restore,
  // which cannot run from a recovery screen: boot to main on the local
  // substrate and let it pick direct-or-relay.
  if (status !== 'ok' && sanitizeHostRelayForStorage(host.relay)) {
    return { target: 'remote', status: 'ok', hostId: host.id, url: host.apiUrl || host.url, ...availability };
  }
  return { target: 'remote', status, hostId: host.id, url: host.apiUrl || host.url, ...availability };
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

const extractCookieHeader = (response) => {
  const getSetCookie = typeof response.headers?.getSetCookie === 'function'
    ? response.headers.getSetCookie.bind(response.headers)
    : null;
  const cookies = getSetCookie ? getSetCookie() : [];
  const rawCookies = cookies.length > 0
    ? cookies
    : String(response.headers?.get?.('set-cookie') || '').split(/,(?=\s*[^;,=]+=[^;,]+)/);
  return rawCookies
    .map((cookie) => String(cookie || '').split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
};

const loginRemoteAndIssueClientToken = async ({ url, password, trustDevice, requestHeaders }) => {
  const baseUrl = normalizeHostUrl(String(url || ''));
  const candidatePassword = typeof password === 'string' ? password : '';
  const safeRequestHeaders = sanitizeRuntimeRequestHeaders(requestHeaders || {});
  if (!baseUrl) throw new Error('Invalid URL');
  if (!candidatePassword) throw new Error('Password is required');

  // Stable client identity so re-login reuses the same device record. Local
  // uses the fixed desktop-local identity; remote uses this install's id with a
  // regular 'desktop' kind.
  const clientIdentity = isLocalRuntimeUrl(baseUrl)
    ? { clientKind: LOCAL_DESKTOP_CLIENT_KIND, dedupeKey: LOCAL_DESKTOP_CLIENT_DEDUPE_KEY, ...desktopDeviceMetadata() }
    : { clientKind: REMOTE_DESKTOP_CLIENT_KIND, dedupeKey: `desktop:${await getOrCreateDesktopInstallId()}`, ...desktopDeviceMetadata() };

  // Keep a sub-path prefix (https://host/ohpichamber); new URL('/auth/session', base) would drop it.
  const loginUrl = new URL(baseUrl);
  loginUrl.pathname = `${loginUrl.pathname.replace(/\/+$/, '')}/auth/session`;
  loginUrl.search = '';
  const loginResponse = await fetch(loginUrl.toString(), {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      ...safeRequestHeaders,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      password: candidatePassword,
      trustDevice: trustDevice === true,
      issueClientToken: true,
      clientLabel: 'OhPiChamber Desktop',
      ...clientIdentity,
    }),
  });
  if (!loginResponse.ok) {
    return { ok: false, status: loginResponse.status };
  }

  const loginPayload = await loginResponse.json().catch(() => null);
  if (typeof loginPayload?.clientToken === 'string' && loginPayload.clientToken.trim()) {
    return { ok: true, token: loginPayload.clientToken.trim() };
  }

  const cookie = extractCookieHeader(loginResponse);
  if (!cookie) {
    return { ok: false, status: 401 };
  }

  const tokenResponse = await fetch(new URL('/api/client-auth/clients', `${baseUrl}/`).toString(), {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      ...safeRequestHeaders,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Cookie: cookie,
    },
    body: JSON.stringify({
      label: 'OhPiChamber Desktop',
      ...clientIdentity,
    }),
  });
  if (!tokenResponse.ok) {
    return { ok: false, status: tokenResponse.status };
  }
  const tokenPayload = await tokenResponse.json().catch(() => null);
  const token = typeof tokenPayload?.token === 'string' ? tokenPayload.token.trim() : '';
  return token ? { ok: true, token } : { ok: false, status: 500 };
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
const pendingDeepLinks = [];
let pendingMarkAllRead = process.platform === 'win32' && process.argv.includes('--mark-all-read');
let mainWindowTrayActionsReady = false;
const PENDING_SESSION_LINK_FALLBACK_MS = 10_000;

// A session link (`ohpichamber://session/<id>`) can also name the message to
// show (`?message=<id>`) and the saved host that owns the session
// (`?host=<id>`). The renderer validates the IDs and opens a session of
// another host in that host's window, as for a notification click.
const sessionDeepLinkTarget = (link) => {
  const target = { sessionId: link.value };
  if (readDeepLinkQueryParam(link.raw, 'source') === 'jump-list') target.requireKnownSession = true;
  const messageId = readDeepLinkQueryParam(link.raw, 'message');
  if (messageId) target.messageId = messageId;
  const runtimeKey = runtimeKeyForDeepLinkHost(readDeepLinkQueryParam(link.raw, 'host'));
  if (runtimeKey) target.runtimeKey = runtimeKey;
  return target;
};

// Hands the main window's renderer the session links that arrived before it
// could listen, as { sessionId, messageId?, runtimeKey? }.
const takePendingSessionDeepLinks = () => {
  const taken = [];
  for (let index = pendingDeepLinks.length - 1; index >= 0; index -= 1) {
    const link = pendingDeepLinks[index];
    if (link.type !== 'session' || !link.value) continue;
    pendingDeepLinks.splice(index, 1);
    taken.unshift(sessionDeepLinkTarget(link));
  }
  return taken;
};

const parseDeepLink = (raw) => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== `${DEEP_LINK_PROTOCOL}:`) return null;
    const type = url.hostname;
    if (!type) return null;
    const segments = url.pathname.split('/').filter(Boolean);
    const value = segments.length > 0
      ? decodeURIComponent(segments.join('/'))
      : '';
    if (url.searchParams.get('source') === 'jump-list'
      && (type !== 'session' || !isJumpListSessionId(value) || segments.length !== 1)) return null;
    return { type, value, raw: trimmed };
  } catch {
    return null;
  }
};

const readDeepLinkQueryParam = (raw, name) => {
  if (typeof raw !== 'string') return null;
  try {
    const value = new URL(raw).searchParams.get(name);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
};

// Host work the main window's renderer does itself (desktop_take_pending_host_actions):
// redeeming a pairing link the user confirmed, and activating a host with a
// relay leg. Both need the E2EE relay client, which lives in the renderer; it
// probes the direct address first and falls back to the tunnel, like the host
// switcher. Pairing links carry the one-time secret: they leave this queue only
// to that renderer and are never logged.
const pendingHostActions = [];

const queueHostAction = (action) => {
  pendingHostActions.push(action);
  emitToWindow(state.mainWindow, 'ohpichamber:host-actions-ready');
};

const switchToHostById = async (rawId) => {
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id) return;
  const config = readDesktopHostsConfig();
  /** @type {string | null} */
  let targetUrl = null;
  /** @type {string | null} */
  let apiBaseUrl = null;
  let clientToken = '';
  let requestHeaders = {};
  if (id === LOCAL_HOST_ID) {
    targetUrl = shouldUsePackagedUi() ? buildPackagedUiUrl('/index.html') : (state.sidecarUrl || state.localOrigin);
    apiBaseUrl = state.sidecarUrl;
    clientToken = readDesktopLocalClientToken();
    requestHeaders = {};
  } else {
    const host = config.hosts.find((entry) => entry.id === id);
    if (!host) {
      log.warn('[electron] deep-link host not found:', id);
      return;
    }
    if (sanitizeHostRelayForStorage(host.relay)) {
      // A fixed apiBaseUrl would strand the window when the direct address is
      // unreachable; the renderer picks direct or relay.
      log.info('[electron] activating relay-capable host in renderer', { id });
      queueHostAction({ type: 'host', hostId: id });
      return;
    }
    targetUrl = shouldUsePackagedUi() ? buildPackagedUiUrl('/index.html') : host.url;
    apiBaseUrl = host.apiUrl || host.url;
    clientToken = host.clientToken || '';
    requestHeaders = sanitizeRuntimeRequestHeaders(host.requestHeaders || {});
  }
  if (!targetUrl || !apiBaseUrl) {
    log.warn('[electron] deep-link host has no target URL:', id);
    return;
  }
  const bootOutcome = id === LOCAL_HOST_ID
    ? { target: 'local', status: 'ok' }
    : { target: 'remote', status: 'ok', hostId: id, url: apiBaseUrl };
  log.info('[electron] switching to host', { id, bootOutcome });
  await activateMainWindow(targetUrl, state.localOrigin, bootOutcome, { apiBaseUrl, clientToken, requestHeaders, explicitRuntime: true });
};

const confirmConnectDeepLink = async (payload) => {
  // A connect deep-link can be triggered from a browser/email/chat with no
  // in-app interaction. Importing it stores a client token and points all of
  // this app's API traffic at the given server, so require explicit consent
  // BEFORE writing anything to the hosts config. Never surface the token.
  const visible = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.isVisible());
  if (visible) {
    showWindow(visible);
    visible.focus();
  }
  /** @type {import('electron').MessageBoxOptions} */
  const options = {
    type: 'warning',
    title: 'Connect to OhPiChamber server?',
    message: `Connect to "${payload.label}"?`,
    detail:
      `This will add ${payload.serverUrl} as a remote instance and route this app's activity ` +
      'through it. Only continue if you trust this server and started the connection yourself.',
    buttons: ['Connect', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  };
  try {
    const result = visible
      ? await dialog.showMessageBox(visible, options)
      : await dialog.showMessageBox(options);
    return result.response === 0;
  } catch (error) {
    log.warn('[electron] connect deep-link confirmation failed:', error);
    return false;
  }
};

const dispatchDeepLink = (link) => {
  if (!link) return;
  log.info('[electron] dispatching deep-link', { type: link.type, valueLen: link.value?.length || 0 });
  if (link.type === 'connect') {
    const pairing = parsePairingDeepLink(link.raw, { protocol: DEEP_LINK_PROTOCOL });
    if (pairing) {
      void confirmConnectDeepLink({
        serverUrl: pairing.target,
        label: pairing.fingerprint ? `${pairing.label} (${pairing.fingerprint})` : pairing.label,
      }).then((confirmed) => {
        if (!confirmed) {
          log.info('[electron] connect pairing deep-link declined by user');
          return;
        }
        queueHostAction({ type: 'pairing', link: link.raw.trim() });
      });
      return;
    }
    log.warn('[electron] invalid connect deep-link payload');
    return;
  }
  // Sent by the MCP OAuth callback page after it completes authorization in
  // the system browser. The work is already done server-side; all this has to
  // do is bring the app back to the front, since the user's attention is in a
  // browser tab at that moment.
  if (link.type === 'focus') {
    const target = state.mainWindow && !state.mainWindow.isDestroyed()
      ? state.mainWindow
      : BrowserWindow.getAllWindows().find((window) => !window.isDestroyed());
    if (target) {
      if (target.isMinimized()) target.restore();
      showWindow(target);
      target.focus();
    }
    emitToAllWindows('ohpichamber:deep-link-focus', { reason: link.value || null });
    return;
  }

  if (link.type === 'session' && link.value) {
    // The session opens in the main window, so raise it: on macOS the link
    // brings the app forward with whichever window was used last. A session of
    // another host then opens in that host's window, which comes up on top,
    // as for a notification click.
    focusForegroundWindow();
    emitToPrimaryWindow('ohpichamber:open-session', sessionDeepLinkTarget(link));
    return;
  }
  if (link.type === 'host' && link.value) {
    void switchToHostById(link.value);
    return;
  }
  log.warn('[electron] unknown deep-link action:', link.type);
};

// Session links wait for the renderer to take them (desktop_take_pending_session_links)
// once its listener is mounted: an event sent when the page has merely loaded
// reached no listener on a cold start and the link was lost. The gate's fallback
// still delivers them to a renderer that never asks (a remote page).
const flushPendingDeepLinks = ({ includeSessions }) => {
  const kept = [];
  while (pendingDeepLinks.length > 0) {
    const link = pendingDeepLinks.shift();
    if (link.type === 'session' && !includeSessions) {
      kept.push(link);
      continue;
    }
    dispatchDeepLink(link);
  }
  pendingDeepLinks.push(...kept);
};

const mainWindowSessionLinkGate = createSessionLinkGate({
  fallbackMs: PENDING_SESSION_LINK_FALLBACK_MS,
  onFallback: () => {
    flushPendingDeepLinks({ includeSessions: true });
    handoffs.flush(state.mainWindow);
  },
});

const isMainWindowReadyForDeepLink = () => {
  const mainWindow = state.mainWindow;
  if (!mainWindow) return false;
  return !mainWindow.isDestroyed() && !lifecycle.isClosing(mainWindow) && !mainWindow.webContents.isLoading();
};

const handleDeepLinks = (urls) => {
  for (const raw of urls) {
    const parsed = parseDeepLink(raw);
    if (!parsed) continue;
    if (isMainWindowReadyForDeepLink() && (parsed.type !== 'session' || mainWindowSessionLinkGate.isListening())) {
      dispatchDeepLink(parsed);
    } else {
      pendingDeepLinks.push(parsed);
    }
  }
};

const extractInitialDeepLinks = () =>
  process.argv.filter((arg) => typeof arg === 'string' && arg.startsWith(`${DEEP_LINK_PROTOCOL}://`));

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

// A session (and message) to open in a new window, from a link. IDs end up in
// the window URL and the renderer's DOM selectors, so only plain identifier
// characters pass.
const SESSION_ROUTE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * @param {unknown} rawSessionId
 * @param {unknown} rawMessageId
 * @returns {import('./electron-types.d.ts').SessionRoute | null}
 */
const parseSessionRoute = (rawSessionId, rawMessageId) => {
  const sessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : '';
  if (!SESSION_ROUTE_ID_RE.test(sessionId)) return null;
  const messageId = typeof rawMessageId === 'string' ? rawMessageId.trim() : '';
  return SESSION_ROUTE_ID_RE.test(messageId) ? { sessionId, messageId } : { sessionId };
};

/**
 * @param {string} raw
 * @returns {import('./electron-types.d.ts').SessionRoute | null}
 */
const sessionRouteFromUrl = (raw) => {
  try {
    const url = new URL(raw);
    return parseSessionRoute(url.searchParams.get('session'), url.searchParams.get('message'));
  } catch {
    return null;
  }
};

// The window URL carries the route like the web does (`?session=&message=`);
// the renderer's router opens it once the instance answers.
const withSessionRoute = (windowUrl, route) => {
  if (!route) return windowUrl;
  try {
    const url = new URL(windowUrl);
    url.searchParams.set('session', route.sessionId);
    if (route.messageId) url.searchParams.set('message', route.messageId);
    return url.toString();
  } catch {
    return windowUrl;
  }
};

// The configured desktop host a web address belongs to, if any.
const findConfiguredHostForUrl = (raw) => {
  let origin;
  try {
    origin = new URL(raw).origin;
  } catch {
    return null;
  }
  // Custom schemes (vscode://, relay://) have the opaque origin "null", which
  // would match any relay-only host and open it instead of the app link.
  if (origin === 'null') return null;
  const hosts = readDesktopHostsConfig()?.hosts || [];
  return hosts.find((entry) => [entry?.url, entry?.apiUrl].some((candidate) => {
    if (typeof candidate !== 'string' || !candidate) return false;
    try {
      return new URL(candidate).origin === origin;
    } catch {
      return false;
    }
  })) || null;
};

// Opens a saved host in a new app window with its own credentials, optionally
// on a session. Hosts with a relay leg boot the LOCAL UI and let the renderer
// pick the transport (direct first, E2EE tunnel fallback) via the injected
// relay host id — a fixed apiBaseUrl would strand the window when the direct
// leg is unreachable.
const hostRoutingContext = () => ({
  hosts: readDesktopHostsConfig()?.hosts || [],
  localUrl: state.sidecarUrl || null,
  localClientToken: readDesktopLocalClientToken(),
});

/**
 * @param {import('./electron-types.d.ts').DesktopHostEntry} host
 * @param {import('./electron-types.d.ts').SessionRoute | null} [route]
 * @param {object} [options]
 * @param {boolean} [options.reuseOpenWindow]
 * @returns {Promise<void>}
 */
const openHostWindow = (host, route = null, { reuseOpenWindow = false } = {}) => reuseOpenWindow
  ? lifecycle.reuseHost(host.id, () => openHostWindowOnce(host, route, true))
  : openHostWindowOnce(host, route, false);

const openHostWindowOnce = async (host, route, reuseOpenWindow) => {
  // A link to a host already open in a window lands in that window: brought
  // to the front and moved to the session there, instead of one more window
  // per click. "New window" from the switcher always opens one.
  //
  // A window is identified by the instance its renderer reports (boot and every
  // switch), which a window that was opened for another instance and switched
  // since no longer claims through its creation-time tag. A window that has not
  // reported yet (still booting) falls back to the tag it was created with.
  if (reuseOpenWindow && mainWindowOpening) await mainWindowOpening;
  if (state.quitRequested || state.quitInProgress) return;
  const allWindows = reuseOpenWindow ? BrowserWindow.getAllWindows() : [];
  const reusableIndex = reuseOpenWindow
    ? findReusableHostWindowIndex(
      allWindows.map((window) => (window.isDestroyed() ? null : {
        runtimeKey: window.__ocRuntimeKey,
        hostWindowId: window.__ocHostWindowId,
      })),
      host.id,
      {
        hosts: readDesktopHostsConfig()?.hosts || [],
        localUrl: state.sidecarUrl || null,
        localClientToken: readDesktopLocalClientToken(),
      },
    )
    : -1;
  const existing = reusableIndex >= 0 ? allWindows[reusableIndex] : null;
  if (existing) {
    // macOS: raising a window does not activate a backgrounded app, so a click
    // or a link that lands here can leave the window behind another app.
    // Activate first, the same way focusForegroundWindow does.
    if (process.platform === 'darwin') app.focus({ steal: true });
    if (existing.isMinimized()) existing.restore();
    showWindow(existing);
    existing.focus();
    if (!route) return;
    if (existing === state.mainWindow) return handoffs.deliver(existing, route);
    // A window still booting has no listener yet; it reloads on the route.
    if (existing.webContents.isLoading() && existing.__ocHostWindowId === host.id && existing.__ocHostWindowBaseUrl) {
      await navigateWindow(existing, withSessionRoute(existing.__ocHostWindowBaseUrl, route), { allowAbort: true });
      return;
    }
    emitToWindow(existing, 'ohpichamber:open-session', route);
    return;
  }

  let windowUrl;
  let runtimeConfig;
  if (host.relay) {
    windowUrl = shouldUsePackagedUi() ? buildPackagedUiUrl('/index.html') : (state.sidecarUrl || state.localOrigin);
    runtimeConfig = {
      apiBaseUrl: '',
      clientToken: host.clientToken || '',
      requestHeaders: sanitizeRuntimeRequestHeaders(host.requestHeaders || {}),
      relayHostId: host.id,
    };
  } else {
    const targetUrl = normalizeHostUrl(host.apiUrl || host.url);
    if (!targetUrl) throw new Error('Invalid URL');
    windowUrl = shouldUsePackagedUi() ? buildPackagedUiUrl('/index.html') : targetUrl;
    runtimeConfig = {
      apiBaseUrl: targetUrl,
      clientToken: host.clientToken || '',
      requestHeaders: sanitizeRuntimeRequestHeaders(host.requestHeaders || {}),
    };
  }
  const browserWindow = await createAdditionalWindow(withSessionRoute(windowUrl, route), { ...runtimeConfig, explicitRuntime: true });
  if (browserWindow) {
    browserWindow.__ocHostWindowId = host.id;
    browserWindow.__ocHostWindowBaseUrl = windowUrl;
  }
};

/**
 * @param {string} url
 * @param {import('./electron-types.d.ts').RuntimeConfigInput} [runtimeConfig]
 * @returns {Promise<import('electron').BrowserWindow | null>}
 */
const createAdditionalWindow = async (url, runtimeConfig = {}) => {
  if (!state.startupResolved || !url) {
    return null;
  }
  const apiBaseUrl = typeof runtimeConfig.apiBaseUrl === 'string' ? runtimeConfig.apiBaseUrl : (state.apiBaseUrl || '');
  const requestedToken = typeof runtimeConfig.clientToken === 'string' ? runtimeConfig.clientToken : '';
  const clientToken = await ensurePackagedLocalRuntimeAuth(url, apiBaseUrl, requestedToken);
  const browserWindow = createBrowserWindow({
    label: nextWindowLabel(),
    restoreGeometry: false,
    url,
    runtimeConfig: { ...runtimeConfig, apiBaseUrl, clientToken },
  });
  return browserWindow;
};

const buildMiniChatUrl = ({ mode, sessionId, directory, projectId }) => {
  const base = shouldUsePackagedUi()
    ? buildPackagedUiUrl('/mini-chat.html')
    : state.localUiUrl || state.localOrigin || state.sidecarUrl;
  if (!base) {
    throw new Error('Local UI is not available');
  }

  const url = new URL(shouldUsePackagedUi() ? base : '/mini-chat.html', base);
  url.searchParams.set('mode', mode === 'session' ? 'session' : 'draft');
  if (sessionId) url.searchParams.set('sessionId', sessionId);
  if (directory) url.searchParams.set('directory', directory);
  if (projectId) url.searchParams.set('projectId', projectId);
  return url.toString();
};

const miniChatSessionWindowKey = (runtimeConfig, sessionId) => {
  const runtimeKey = runtimeConfig?.relayHostId
    ? `host:${runtimeConfig.relayHostId}`
    : normalizeHostUrl(runtimeConfig?.apiBaseUrl || state.apiBaseUrl || state.localOrigin || state.sidecarUrl || '') || 'local';
  return `${runtimeKey}\n${sessionId}`;
};

const getWindowRuntimeConfig = (browserWindow) => {
  const fallback = {
    apiBaseUrl: state.apiBaseUrl || state.localOrigin || state.sidecarUrl || '',
    clientToken: state.clientToken || '',
    requestHeaders: state.requestHeaders || {},
  };
  if (!browserWindow || browserWindow.isDestroyed()) return fallback;
  const config = browserWindow.__ocRuntimeConfig;
  return {
    apiBaseUrl: typeof config?.apiBaseUrl === 'string' ? config.apiBaseUrl : fallback.apiBaseUrl,
    clientToken: typeof config?.clientToken === 'string' ? config.clientToken : fallback.clientToken,
    requestHeaders: sanitizeRuntimeRequestHeaders(config?.requestHeaders || fallback.requestHeaders),
  };
};

/**
 * @param {object} [input]
 * @param {string} [input.mode]
 * @param {string} [input.sessionId]
 * @param {string} [input.directory]
 * @param {string} [input.projectId]
 * @param {import('./electron-types.d.ts').RuntimeConfigInput} [input.runtimeConfig]
 * @returns {Promise<import('electron').BrowserWindow>}
 */
const createMiniChatWindow = async ({ mode, sessionId = '', directory = '', projectId = '', runtimeConfig = {} } = {}) => {
  const relayHostId = typeof runtimeConfig.relayHostId === 'string' ? runtimeConfig.relayHostId : '';
  // A relay-target window resolves its own transport from the host id, so the
  // app's startup runtime (another instance) must not stand in for any of it.
  /** @type {{ apiBaseUrl: string, clientToken: string, requestHeaders: Record<string, string>, relayHostId: string }} */
  const effectiveRuntimeConfig = relayHostId
    ? {
      apiBaseUrl: '',
      clientToken: sanitizeClientTokenForStorage(runtimeConfig.clientToken || '') || '',
      requestHeaders: sanitizeRuntimeRequestHeaders(runtimeConfig.requestHeaders || {}),
      relayHostId,
    }
    : {
      apiBaseUrl: normalizeHostUrl(runtimeConfig.apiBaseUrl || state.apiBaseUrl || state.localOrigin || state.sidecarUrl || '') || '',
      clientToken: sanitizeClientTokenForStorage(runtimeConfig.clientToken || state.clientToken || '') || '',
      requestHeaders: sanitizeRuntimeRequestHeaders(runtimeConfig.requestHeaders || state.requestHeaders || {}),
      relayHostId: '',
    };
  const miniChatUrl = buildMiniChatUrl({ mode, sessionId, directory, projectId });
  effectiveRuntimeConfig.clientToken = await ensurePackagedLocalRuntimeAuth(
    miniChatUrl,
    effectiveRuntimeConfig.apiBaseUrl,
    effectiveRuntimeConfig.clientToken,
  );
  const sessionWindowKey = mode === 'session' && sessionId ? miniChatSessionWindowKey(effectiveRuntimeConfig, sessionId) : '';
  if (mode === 'session' && sessionId) {
    await lifecycle.waitForClose();
    const existing = state.miniChatWindowsBySession.get(sessionWindowKey);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      showWindow(existing);
      existing.focus();
      return existing;
    }
    state.miniChatWindowsBySession.delete(sessionWindowKey);
  }

  const desktopLocalOrigin = state.localOrigin || '';
  const desktopApiBaseUrl = effectiveRuntimeConfig.apiBaseUrl || '';
  const desktopClientToken = effectiveRuntimeConfig.clientToken || '';
  const desktopRequestHeaders = effectiveRuntimeConfig.requestHeaders || {};
  const browserWindow = new BrowserWindow({
    title: 'OhPiChamber Mini Chat',
    width: MINI_CHAT_WINDOW_WIDTH,
    height: MINI_CHAT_WINDOW_HEIGHT,
    minWidth: MINI_CHAT_MIN_WINDOW_WIDTH,
    minHeight: MINI_CHAT_MIN_WINDOW_HEIGHT,
    icon: getWindowIconPath(),
    show: false,
    backgroundColor: resolveSplashBackgroundColor(),
    frame: usesFramelessChrome() ? false : undefined,
    autoHideMenuBar: process.platform !== 'darwin',
    titleBarStyle: process.platform === 'darwin' || usesFramelessChrome() ? 'hidden' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? macTrafficLightPosition() : undefined,
    acceptFirstMouse: true,
    webPreferences: {
      additionalArguments: buildRendererAdditionalArguments({
        localOrigin: desktopLocalOrigin,
        apiBaseUrl: desktopApiBaseUrl,
        clientToken: desktopClientToken,
        requestHeaders: desktopRequestHeaders,
        relayHostId: effectiveRuntimeConfig.relayHostId || '',
        explicitRuntime: true,
      }),
      preload: resolvePreloadPath(),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      // sandbox must stay off
      sandbox: false,
    },
  });
  browserWindow.__ocLabel = nextWindowLabel();
  browserWindow.__ocRuntimeConfig = effectiveRuntimeConfig;
  browserWindow.__ocInitScript = buildInitScript(desktopLocalOrigin, state.bootOutcome, desktopApiBaseUrl, desktopClientToken, desktopRequestHeaders);
  browserWindow.__ocMiniChat = true;
  browserWindow.__ocMiniChatSessionId = sessionWindowKey;
  // A mini chat is for keeping a chat in view while working elsewhere, so it
  // opens on top of other windows; the pin button unpins this window only.
  setMiniChatPinned(browserWindow, true);

  attachRendererRecovery(browserWindow, { log, label: 'mini chat' });
  attachDevWindowTape(app, browserWindow);

  if (sessionWindowKey) {
    state.miniChatWindowsBySession.set(sessionWindowKey, browserWindow);
  }

  browserWindow.on('close', (event) => lifecycle.trackClose(event, browserWindow));
  browserWindow.on('closed', () => {
    if (browserWindow.__ocMiniChatSessionId) {
      const existing = state.miniChatWindowsBySession.get(browserWindow.__ocMiniChatSessionId);
      if (existing?.id === browserWindow.id) {
        state.miniChatWindowsBySession.delete(browserWindow.__ocMiniChatSessionId);
      }
    }
  });

  if (process.platform === 'darwin') {
    const refreshTrafficLights = () => {
      if (browserWindow.isDestroyed()) return;
      try {
        browserWindow.setWindowButtonVisibility(true);
        browserWindow.setTrafficLightPosition?.(macTrafficLightPosition());
      } catch { void 0; }
    };
    browserWindow.on('show', refreshTrafficLights);
    browserWindow.on('focus', refreshTrafficLights);
  }

  browserWindow.once('ready-to-show', () => {
    showWindow(browserWindow);
    browserWindow.focus();
  });

  attachWindowNavigationGuards({
    webContents: browserWindow.webContents,
    uiProtocol: UI_PROTOCOL,
    getAllowedOrigins: () => [shouldUsePackagedUi() ? packagedUiOrigin() : (state.localOrigin || state.sidecarUrl)],
    findConfiguredHostForUrl,
    sessionRouteFromUrl,
    openHostWindow,
    onOpenSession: () => { },
    openExternal: (target) => shell.openExternal(target),
    log,
    routeLinks: false,
    isOpaqueFrameAppOrigin: (raw) => {
      try {
        const target = new URL(raw);
        if (target.protocol === 'devtools:' || target.protocol === `${UI_PROTOCOL}:`) return true;
        if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
        try {
          if (new URL(browserWindow.webContents.getURL()).origin === target.origin) return true;
        } catch {
          void 0;
        }
        const apiBaseUrl = effectiveRuntimeConfig.apiBaseUrl;
        return Boolean(apiBaseUrl) && target.origin === new URL(apiBaseUrl).origin;
      } catch {
        return false;
      }
    },
  });
  browserWindow.webContents.on('dom-ready', () => {
    const initScript = browserWindow.__ocInitScript;
    if (initScript) {
      void browserWindow.webContents.executeJavaScript(initScript).catch(() => { });
    }
  });


  await navigateWindow(browserWindow, miniChatUrl);
  return browserWindow;
};

const setMiniChatPinned = (browserWindow, pinned) => {
  if (!browserWindow || browserWindow.isDestroyed()) {
    throw new Error('Window is not available');
  }
  if (browserWindow.__ocMiniChat !== true) {
    throw new Error('Pinning is only available for Mini Chat windows');
  }
  const nextPinned = pinned === true;
  browserWindow.__ocPinned = nextPinned;
  if (nextPinned) {
    browserWindow.setAlwaysOnTop(true, 'floating');
  } else {
    browserWindow.setAlwaysOnTop(false);
    if (process.platform === 'darwin') {
      browserWindow.setVisibleOnAllWorkspaces(false);
    }
  }
  return { pinned: nextPinned };
};

/** @returns {import('./electron-types.d.ts').RuntimeConfigInput} */
const resolveMiniChatRuntimeConfig = (browserWindow, args = {}) => {
  const windowConfig = getWindowRuntimeConfig(browserWindow);
  const argApiBaseUrl = typeof args.apiBaseUrl === 'string' ? args.apiBaseUrl : '';
  const targetUrl = normalizeHostUrl(argApiBaseUrl || windowConfig.apiBaseUrl || state.apiBaseUrl || state.localOrigin || state.sidecarUrl || '');

  // The parent window's runtime key names the instance it is on. A relay-capable
  // host has no injectable HTTP base (its base is the window origin on the
  // tunnel, and the direct leg can move), so the mini chat reopens that host's
  // own transport: the restore probes direct first and falls back to the
  // tunnel, instead of pinning one leg or the renderer's default-host restore.
  const runtimeKey = typeof args.runtimeKey === 'string' ? args.runtimeKey.trim() : '';
  const hostId = runtimeKey.startsWith('host:') ? runtimeKey.slice('host:'.length) : '';
  const relayHost = hostId
    ? (readDesktopHostsConfig().hosts || []).find((entry) => entry.id === hostId && entry.relay) || null
    : null;
  if (relayHost) {
    return {
      apiBaseUrl: '',
      clientToken: sanitizeClientTokenForStorage(relayHost.clientToken) || '',
      requestHeaders: sanitizeRuntimeRequestHeaders(relayHost.requestHeaders || {}),
      relayHostId: relayHost.id,
    };
  }

  const providedToken = sanitizeClientTokenForStorage(args.clientToken);
  const storedToken = targetUrl ? resolveStoredClientTokenForUrl(targetUrl) : '';
  const windowToken = targetUrl && sameOrigin(windowConfig.apiBaseUrl, targetUrl) ? windowConfig.clientToken : '';
  const windowHeaders = targetUrl && sameOrigin(windowConfig.apiBaseUrl, targetUrl) ? windowConfig.requestHeaders : {};
  return {
    apiBaseUrl: targetUrl || '',
    clientToken: providedToken || windowToken || storedToken || '',
    requestHeaders: sanitizeRuntimeRequestHeaders(args.requestHeaders || windowHeaders || {}),
    relayHostId: '',
  };
};

// A line of text under the splash logo, for a startup step the user waits
// on (the default remote or SSH instance). The splash is a plain document
// owned by main, so the text is added from here; the app replaces the page.
const showSplashStatus = (text) => {
  const mainWindow = state.mainWindow;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isStartupSplashUrl(mainWindow.webContents.getURL())) return;
  const script = `(() => {
    const show = () => {
    const stack = document.querySelector('.stack');
    if (!stack) return;
    let line = document.getElementById('oc-splash-status');
    if (!line) {
      line = document.createElement('div');
      line.id = 'oc-splash-status';
      line.style.cssText = 'margin-top:16px;font-size:13px;opacity:0.7;max-width:80vw;text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      stack.appendChild(line);
    }
    line.textContent = ${JSON.stringify(text)};
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, { once: true });
    else show();
  })();`;
  mainWindow.webContents.executeJavaScript(script).catch(() => { });
};

const showSplashConnecting = (hostLabel) => {
  showSplashStatus(menuLabel(normalizeMenuLocale(readPreferredLocale()), 'splash.connectingTo').replace('{host}', hostLabel));
};

// A launch that will open on the local server: no server URL from the
// environment and no remote or SSH default instance. Those keep the splash
// until resolved, because it reports the connection attempt.
const isPlainLocalBoot = () => {
  if (normalizeHostUrl(process.env.OHPICHAMBER_SERVER_URL || '')) return false;
  const { defaultHostId } = readDesktopHostsConfig();
  return !defaultHostId || defaultHostId === LOCAL_HOST_ID;
};

/**
 * @param {object} [options]
 * @param {(url: string) => void} [options.onPlainLocalBoot]
 */
const resolveInitialUrl = async ({ onPlainLocalBoot = undefined } = {}) => {
  const hmrApiPort = process.env.OHPICHAMBER_HMR_API_PORT || '3901';
  const hmrUiPort = process.env.OHPICHAMBER_HMR_UI_PORT || '5173';
  const hmrApiUrl = `http://127.0.0.1:${hmrApiPort}`;
  const hmrUiUrl = `http://127.0.0.1:${hmrUiPort}`;
  const usePackagedUi = shouldUsePackagedUi();
  const skipLocalServer = await shouldSkipLocalServer();
  for (const line of describeStartupEnvironmentOverrides({
    skipLocalServer,
    serverUrl: process.env.OHPICHAMBER_SERVER_URL,
  })) {
    log.warn(`[startup] ${line}`);
  }
  const startupProbePlan = resolveStartupUrlProbePlan({
    development: isDev,
    packagedUi: usePackagedUi,
    skipLocalServer,
  });
  if (onPlainLocalBoot && usePackagedUi && !skipLocalServer && isPlainLocalBoot()) {
    onPlainLocalBoot(buildPackagedUiUrl('/index.html'));
  }
  const localUrl = skipLocalServer
    ? null
    : startupProbePlan.probeHmrApi && await waitForHealth(hmrApiUrl, 5_000, 100)
      ? hmrApiUrl
      : await spawnLocalServer();

  const localUiUrl = usePackagedUi
    ? buildPackagedUiUrl('/index.html')
    : startupProbePlan.probeHmrUi && await waitForHealth(hmrUiUrl, 8_000, 100)
      ? hmrUiUrl
      : localUrl;

  if (localUiUrl === hmrUiUrl) {
    // The HMR dev script wipes Vite's dependency cache on every start, so the
    // regenerated dependency chunks get new names under the same `?v=` hash.
    // Vite serves those chunks as immutable and Chromium's disk cache survives
    // app restarts, so a stale chunk set keeps answering 504 "Outdated
    // Optimize Dep" and the splash never clears. Drop the cache before the
    // first navigation so the renderer fetches the current chunk set.
    await session.defaultSession.clearCache();
  }

  state.sidecarUrl = localUrl;
  state.localUiUrl = localUiUrl;
  const localAvailable = Boolean(localUrl);

  const localOrigin = localUrl ? new URL(localUrl).origin : null;
  let initialUrl = localUiUrl;
  let apiBaseUrl = localUrl || '';
  let clientToken = localUrl ? readDesktopLocalClientToken() : '';
  let requestHeaders = {};
  /** @type {import('./electron-types.d.ts').HostProbeResult | null} */
  let remoteProbe = null;

  const envTarget = normalizeHostUrl(process.env.OHPICHAMBER_SERVER_URL || '');
  let config = readDesktopHostsConfig();
  // A default SSH instance is reachable only through its tunnel: open it
  // before the probe, and boot Local when it cannot be opened.
  /** @type {string | null} */
  let sshStartupFallbackHostId = null;
  const defaultSshInstanceId = envTarget
    ? null
    : resolveDefaultSshInstanceId(config.defaultHostId, sshManager.readInstances().instances);
  if (defaultSshInstanceId) {
    const sshHostLabel = config.hosts.find((entry) => entry.id === defaultSshInstanceId)?.label
      || sshManager.readInstances().instances.find((entry) => entry?.id === defaultSshInstanceId)?.nickname
      || defaultSshInstanceId;
    showSplashConnecting(sshHostLabel);
    const connected = await connectDefaultSshInstanceAtStartup({ sshManager, instanceId: defaultSshInstanceId });
    if (connected.ok) {
      config = readDesktopHostsConfig();
    } else if (localAvailable) {
      console.warn(`[startup] default SSH instance did not connect (${connected.reason}); opening Local`);
      sshStartupFallbackHostId = defaultSshInstanceId;
    }
  }
  if (envTarget) {
    apiBaseUrl = envTarget;
    clientToken = '';
    requestHeaders = {};
    initialUrl = usePackagedUi ? localUiUrl : envTarget;
  } else if (config.defaultHostId && config.defaultHostId !== LOCAL_HOST_ID && !sshStartupFallbackHostId) {
    const host = config.hosts.find((entry) => entry.id === config.defaultHostId);
    if (host?.url) {
      apiBaseUrl = host.apiUrl || host.url;
      clientToken = host.clientToken || '';
      requestHeaders = sanitizeRuntimeRequestHeaders(host.requestHeaders || {});
      initialUrl = usePackagedUi ? localUiUrl : host.url;
    }
  }

  const defaultHostRelayCapable = Boolean(
    config.defaultHostId
    && config.defaultHostId !== LOCAL_HOST_ID
    && sanitizeHostRelayForStorage(config.hosts.find((entry) => entry.id === config.defaultHostId)?.relay),
  );
  if (apiBaseUrl && apiBaseUrl !== localUrl) {
    // The probe can take up to twelve seconds against a slow or absent host.
    const remoteLabel = envTarget
      ? null
      : config.hosts.find((entry) => entry.id === config.defaultHostId)?.label;
    let remoteHostName = '';
    try {
      remoteHostName = new URL(apiBaseUrl).host;
    } catch {
      // A malformed stored URL fails the probe below; the label is cosmetic.
    }
    showSplashConnecting(remoteLabel || remoteHostName || apiBaseUrl);
    /** @type {import('./electron-types.d.ts').HostProbeResult} */
    const firstProbe = await probeHostWithTimeout(apiBaseUrl, 2_000, clientToken, requestHeaders);
    /** @type {import('./electron-types.d.ts').HostProbeResult} */
    const probe = firstProbe.status === 'unreachable' && !defaultHostRelayCapable
      ? await probeHostWithTimeout(apiBaseUrl, 10_000, clientToken, requestHeaders)
      : firstProbe;
    remoteProbe = probe;
    // The renderer's relay restore owns transport selection for relay-capable
    // hosts; any failed direct probe falls back to the local substrate.
    if (probe.status !== 'ok' && defaultHostRelayCapable) {
      apiBaseUrl = localUrl || '';
      clientToken = localUrl ? readDesktopLocalClientToken() : '';
      requestHeaders = {};
      initialUrl = localUiUrl;
    } else if (probe.status === 'unreachable') {
      state.unreachableHosts.add(apiBaseUrl);
      apiBaseUrl = localUrl || '';
      clientToken = localUrl ? readDesktopLocalClientToken() : '';
      requestHeaders = {};
      initialUrl = localUiUrl;
    }
  }

  if (!initialUrl && apiBaseUrl && remoteProbe?.status !== 'unreachable') {
    initialUrl = apiBaseUrl;
  }
  if (!initialUrl) {
    throw new Error(
      'OHPICHAMBER_SKIP_LOCAL_SERVER=1 requires bundled UI, a running desktop HMR UI, or a reachable remote instance.',
    );
  }

  /** @type {import('./electron-types.d.ts').BootOutcome} */
  const bootOutcome = sshStartupFallbackHostId
    ? { target: 'local', status: 'ok', localAvailable, sshStartupFallbackHostId }
    : computeBootOutcome({
      envTargetUrl: envTarget || undefined,
      probe: remoteProbe,
      config,
      localAvailable,
    });

  return { initialUrl, localOrigin, localUiUrl, bootOutcome, apiBaseUrl, clientToken, requestHeaders };
};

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
  hostRoutingContext, resourceRoot, revealMainWindow, debounceWindowStatePersist,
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
  'desktop_capture_page_rect': async (browserWindow, args) => {
    if (!browserWindow || browserWindow.isDestroyed()) {
      throw new Error('Window is not available');
    }

    const bounds = browserWindow.getContentBounds();
    const x = Math.max(0, Math.floor(args.x));
    const y = Math.max(0, Math.floor(args.y));
    const width = Math.max(1, Math.floor(args.width));
    const height = Math.max(1, Math.floor(args.height));
    const clampedX = Math.min(x, Math.max(0, bounds.width - 1));
    const clampedY = Math.min(y, Math.max(0, bounds.height - 1));
    const rect = {
      x: clampedX,
      y: clampedY,
      width: Math.min(width, Math.max(1, bounds.width - clampedX)),
      height: Math.min(height, Math.max(1, bounds.height - clampedY)),
    };
    if (rect.width * rect.height > MAX_CAPTURE_PAGE_RECT_AREA) {
      throw new Error('Capture area is too large');
    }

    const image = await browserWindow.webContents.capturePage(rect);
    const buffer = image.toJPEG(82);
    return {
      mime: 'image/jpeg',
      base64: buffer.toString('base64'),
      width: image.getSize().width,
      height: image.getSize().height,
    };
  },
  'desktop_save_markdown_file': async (browserWindow, args) => {
    const defaultPath = args.defaultFileName;

    const content = args.content ?? '';
    const result = await dialog.showSaveDialog(browserWindow || undefined, {
      defaultPath,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }

    await fsp.writeFile(result.filePath, content, 'utf8');
    return result.filePath;
  },
  'desktop_read_file': async (_browserWindow, args) => {
    const rawPath = args.path;
    // Defense in depth behind the IPC origin gate: even our own UI (or a
    // prompt-injected agent) can't read credential stores. Resolve the
    // path, require it under $HOME or tmpdir, and refuse known secret dirs
    // / dotfiles commonly holding keys.
    const filePath = path.resolve(rawPath);
    const home = os.homedir() || '';
    const tmp = os.tmpdir() || '';
    const underHome = home && (filePath === home || filePath.startsWith(home + path.sep));
    const underTmp = tmp && (filePath === tmp || filePath.startsWith(tmp + path.sep));
    if (!underHome && !underTmp) {
      throw new Error('File is outside the allowed workspace');
    }
    const DENIED_SEGMENTS = ['.ssh', '.aws', '.gnupg', '.gpg', '.config/gh', '.config/ohpichamber/credentials'];
    const relFromHome = underHome ? filePath.slice(home.length + 1) : '';
    const relNormalized = relFromHome.split(path.sep).join('/');
    if (DENIED_SEGMENTS.some((segment) => relNormalized === segment || relNormalized.startsWith(`${segment}/`))) {
      throw new Error('Access to this path is not allowed');
    }
    const basename = path.basename(filePath).toLowerCase();
    if (basename === '.env' || basename.startsWith('.env.') || basename.endsWith('.pem') || basename.endsWith('.key')) {
      throw new Error('Access to this path is not allowed');
    }
    const stats = await fsp.stat(filePath);
    if (stats.size > 50 * 1024 * 1024) {
      throw new Error('File is too large. Maximum size is 50MB.');
    }
    const bytes = await fsp.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mime = ({
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml',
      '.bmp': 'image/bmp',
      '.ico': 'image/x-icon',
      '.pdf': 'application/pdf',
      '.txt': 'text/plain',
      '.md': 'text/markdown',
      '.json': 'application/json',
      '.js': 'text/javascript',
      '.ts': 'text/typescript',
      '.tsx': 'text/typescript-jsx',
      '.jsx': 'text/javascript-jsx',
      '.html': 'text/html',
      '.css': 'text/css',
      '.py': 'text/x-python',
    })[ext] || 'application/octet-stream';
    return { mime, base64: bytes.toString('base64'), size: bytes.length };
  },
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

// All desktop_* IPC and dialog:open run with full Electron main privileges
// (fs access, shell.openPath, spawn, app.relaunch, …). The preload shim is
// injected into every webContents in the window, including remote hosts the
// user switches to via DesktopHostSwitcher. Without a gate, a malicious
// remote page could read arbitrary local files, open arbitrary apps, etc.
//
// Strategy: commands fall into two buckets by capability, not by origin.
// Window/host-switcher operations (probe a URL, open a new window, set
// title, read the hosts list) are safe for any renderer. Filesystem,
// shell.openPath, installed-app scans, app relaunch, and file dialogs
// are gated to local senders — even the user's own remote UI shouldn't
// need them, and a compromised remote can't use them either.
const isLocalSender = (webContents) => {
  try {
    const raw = typeof webContents?.getURL === 'function' ? webContents.getURL() : '';
    if (!raw) return false;
    const url = new URL(raw);
    if (url.protocol === `${UI_PROTOCOL}:` && url.hostname === 'app') return true;
    // Electron dev renders from Vite while the local API is served on a
    // separate port. This exact loopback HMR origin is trusted only in dev.
    if (isDev && url.origin === `http://127.0.0.1:${process.env.OHPICHAMBER_HMR_UI_PORT || '5173'}`) return true;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (state.localOrigin) {
      try {
        const allowed = new URL(state.localOrigin);
        if (allowed.origin === url.origin) return true;
      } catch {
        void 0;
      }
    }
    if (state.sidecarUrl) {
      try {
        const allowed = new URL(state.sidecarUrl);
        if (allowed.origin === url.origin) return true;
      } catch {
        void 0;
      }
    }
    return false;
  } catch {
    return false;
  }
};

ipcMain.handle('ohpichamber:invoke', async (event, command, args) => {
  if (!isLocalSender(event.sender) && !isRemoteSafeCommand(command, desktopCommands.remoteSafeCommands)) {
    log.warn(`[ipc] rejected ${command} from non-local origin: ${event.sender?.getURL?.() || '(unknown)'}`);
    throw new Error('IPC not available for this origin');
  }
  const local = isLocalSender(event.sender);
  const browserWindow = BrowserWindow.fromWebContents(event.sender);
  const result = await handleInvoke(browserWindow, command, args);
  return !local && command === 'desktop_hosts_get' ? redactHostsConfigForRemote(result) : result;
});

// Sync, because preload must know before the page's scripts restore their
// layout. The answer is about the asking page only, so any origin may ask.
ipcMain.on('ohpichamber:take-safe-start', (event) => {
  event.returnValue = takeSafeStart(event.sender);
});

// Sync, because the document's own scripts read these values as they run.
ipcMain.on('ohpichamber:read-runtime-config', (event) => {
  event.returnValue = isRuntimeConfigFrame(event.senderFrame)
    ? {
      localOrigin: state.localOrigin || state.sidecarUrl || '',
      apiBaseUrl: state.apiBaseUrl || state.sidecarUrl || '',
      clientToken: state.clientToken || '',
      // The asking window's own: a window opened for another host must not
      // send the main window's headers there.
      requestHeaders: sanitizeRuntimeRequestHeaders(BrowserWindow.fromWebContents(event.sender)?.__ocRuntimeConfig?.requestHeaders || {}),
    }
    : null;
});

ipcMain.handle('ohpichamber:dialog:open', async (event, options) => {
  // Native file dialogs expose absolute local paths; never grant to remote.
  if (!isLocalSender(event.sender)) {
    log.warn(`[ipc] rejected dialog:open from non-local origin: ${event.sender?.getURL?.() || '(unknown)'}`);
    throw new Error('IPC not available for this origin');
  }
  const browserWindow = BrowserWindow.fromWebContents(event.sender);
  /** @type {import('electron').OpenDialogOptions} */
  const dialogOptions = {
    title: typeof options?.title === 'string' ? options.title : undefined,
    defaultPath: typeof options?.defaultPath === 'string' && options.defaultPath.trim().length > 0
      ? options.defaultPath.trim()
      : undefined,
    filters: Array.isArray(options?.filters)
      ? options.filters
        .filter((filter) => filter && typeof filter === 'object')
        .map((filter) => ({
          name: typeof filter.name === 'string' && filter.name.trim().length > 0 ? filter.name : 'Files',
          extensions: Array.isArray(filter.extensions)
            ? filter.extensions.filter((extension) => typeof extension === 'string' && extension.trim().length > 0)
            : [],
        }))
      : undefined,
    properties: /** @type {NonNullable<import('electron').OpenDialogOptions['properties']>} */ ([
      options?.directory ? 'openDirectory' : 'openFile',
      options?.multiple ? 'multiSelections' : null,
      'createDirectory',
    ].filter(Boolean)),
  };
  const result = browserWindow
    ? await dialog.showOpenDialog(browserWindow, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions);
  if (result.canceled) return null;
  const grantFilePath = async (filePath) => {
    if (options?.directory) return { path: filePath };
    try {
      const grant = await mintOutsideFileGrant(filePath, { scopes: ['stat', 'read', 'raw'], fsPromises: fsp, path });
      return { path: grant.path, outsideFileGrant: grant.outsideFileGrant, expiresAt: grant.expiresAt };
    } catch (error) {
      log.warn(`[ipc] failed to mint outside file grant: ${error instanceof Error ? error.message : String(error)}`);
      return { path: filePath };
    }
  };
  if (options?.returnGrant) {
    if (options?.multiple) {
      return Promise.all(result.filePaths.map((filePath) => grantFilePath(filePath)));
    }
    return result.filePaths[0] ? grantFilePath(result.filePaths[0]) : null;
  }
  if (options?.multiple) return result.filePaths;
  return result.filePaths[0] || null;
});

ipcMain.handle('ohpichamber:file:grant-existing', async (event, filePath) => {
  if (!isLocalSender(event.sender)) {
    log.warn(`[ipc] rejected file:grant-existing from non-local origin: ${event.sender?.getURL?.() || '(unknown)'}`);
    throw new Error('IPC not available for this origin');
  }

  const targetPath = typeof filePath === 'string' ? filePath.trim() : '';
  if (!targetPath) {
    throw new Error('Path is required');
  }

  const grant = await mintOutsideFileGrant(targetPath, { scopes: ['stat', 'read', 'raw'], fsPromises: fsp, path });
  return {
    path: grant.path,
    outsideFileGrant: grant.outsideFileGrant,
    expiresAt: grant.expiresAt,
  };
});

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
