import {
  app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, nativeTheme, powerMonitor, session,
} from 'electron';
import log from 'electron-log/main.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ElectronSshManager } from './ssh-manager.mjs';
import { persistMainWindowState, getWindowStateSnapshot } from './window-state.mjs';
import { createContextWindowController } from './context-window-controller.mjs';
import { createWindowGeometryState } from './window-geometry-state.mjs';
import { createMainWindowHandoffs, createWindowLifecycle } from './window-lifecycle.mjs';
import { applyDevDockIdentity } from './dev-dock-identity.mjs';
import { showWindow } from './window-hide.mjs';
import {
  DEEP_LINK_PROTOCOL, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, UI_PROTOCOL, isDev,
  readLoginItemSettings, readSettingsRoot, readThemeSource, settingsFilePath, shouldStartInBackground,
  shouldUsePackagedUi, takeDeferredAppEvents, wasEarlyWindowClosed, clampWindowBoundsToVisibleWorkArea,
} from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { LOCAL_HOST_ID, normalizeHostUrl } from './desktop-hosts-storage.mjs';
import { createIpcRegistry } from './ipc-registry.mjs';
import { shellCommandSpecs } from './ipc-commands-shell.mjs';
import { hostCommandSpecs } from './ipc-commands-host.mjs';
import { resolveHostEntryForRuntimeKey, runtimeKeyForDeepLinkHost } from './notification-host-routing.mjs';
import { bindSystemPowerEvents } from './system-power.mjs';
import { createRuntimeConfigGate } from './packaged-runtime-config.mjs';
import { settleMainProcessCompileCache } from './compile-cache.mjs';
import { probeDirectHostWithRetry } from './host-probe-policy.mjs';
import { registerDesktopContextMenu } from './context-menu-registration.mjs';
import { createBrowserPanelAgentActions } from './browser-panel-agent-actions.mjs';
import { createBrowserPanelChallenges } from './browser-panel-challenges.mjs';
import { createBrowserPanelPopups } from './browser-panel-popups.mjs';
import { createDesktopDevPreviews } from './desktop-dev-previews.mjs';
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
import { initializeDesktopLog, recordElectronStartupPerformance } from './desktop-startup-log.mjs';
import {
  launchAtLoginCommands, reconcileLinuxLaunchSettings, refreshPackagedLoginItem, registerDeepLinkProtocol,
} from './desktop-launch-settings.mjs';
import { createDesktopBrowserWindow, navigateWindow } from './desktop-browser-window.mjs';
import { createMainWindowNavigation } from './main-window-navigation.mjs';
import { createDesktopWindowCommands } from './desktop-window-commands.mjs';
import { createDesktopPreferenceCommands } from './desktop-preference-commands.mjs';
import { createDesktopOpenCommands } from './desktop-open-commands.mjs';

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

initializeDesktopLog();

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

const sshManager = new ElectronSshManager({
  settingsFilePath: settingsFilePath(),
  appVersion: APP_VERSION,
  emit: (event, detail) => emitToAllWindows(event, detail),
});

const hostServices = createDesktopHostServices({ state });
const {
  mutateSettingsRoot, getOrCreateDesktopInstallId, sameOrigin, buildRendererRuntimeConfig,
  readDesktopLocalClientToken, isLocalRuntimeUrl, readDesktopHostsConfig, writeDesktopHostsConfig,
  probeHostWithTimeout, resolveStoredClientTokenForUrl, waitForHealth, pickUnusedPort, isPortFree,
  detectLanIPv4Address, buildLocalUrl, loginRemoteAndIssueClientToken,
} = hostServices;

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

// Bind services at window creation time: host windows and deep links call this factory back.
/** @param {Parameters<typeof createDesktopBrowserWindow>[0]} input */
const createBrowserWindow = (input) => createDesktopBrowserWindow(input, {
  state, buildRendererRuntimeConfig, nextWindowLabel, buildInitScript, emitToWindow,
  windowGeometryState, lifecycle, handoffs, hostWindows, deepLinks,
  shouldHideMainWindowToQuake, persistAndHideWindow, isBrowserPanelPopup, quitAfterLastWindow,
  onMainClosing: (window) => {
    previousRuntimeKey = window.__ocRuntimeKey || runtimeKeyForDeepLinkHost(window.__ocHostWindowId);
  },
  onMainDocumentReset: () => { mainWindowTrayActionsReady = false; },
});

const {
  buildInitScript, syncMainWindowInitScript, ensurePackagedLocalRuntimeAuth,
  startEarlyMainNavigation, showMainWindowWithSplash, activateMainWindow,
} = createMainWindowNavigation({
  state, hostServices, runtimeConfigGate, packagedUiOrigin, sshManager, createBrowserWindow,
});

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

const deepLinks = createDesktopDeepLinks({
  state, readDesktopLocalClientToken, readDesktopHostsConfig, buildPackagedUiUrl, emitToWindow,
  emitToAllWindows, emitToPrimaryWindow, lifecycle, handoffs, activateMainWindow,
  focusForegroundWindow: () => focusForegroundWindow(),
});
const {
  switchToHostById, mainWindowSessionLinkGate, isMainWindowReadyForDeepLink,
  handleDeepLinks, extractInitialDeepLinks,
} = deepLinks;

const hostWindows = createHostWindows({
  state, readDesktopLocalClientToken, readDesktopHostsConfig, buildPackagedUiUrl, navigateWindow,
  emitToWindow, lifecycle, handoffs, nextWindowLabel, createBrowserWindow,
  ensurePackagedLocalRuntimeAuth, getMainWindowOpening: () => mainWindowOpening,
});
const { openTrackerItem, sessionRouteFromUrl, findConfiguredHostForUrl, hostRoutingContext, openHostWindow } = hostWindows;

const miniChatWindows = createMiniChatWindows({
  state, sameOrigin, readDesktopHostsConfig, resolveStoredClientTokenForUrl, packagedUiOrigin,
  buildPackagedUiUrl, buildInitScript, navigateWindow, lifecycle, nextWindowLabel,
  ensurePackagedLocalRuntimeAuth, sessionRouteFromUrl, findConfiguredHostForUrl, openHostWindow,
});
const { resolveMiniChatRuntimeConfig } = miniChatWindows;

const { computeBootOutcome, resolveInitialUrl } = createDesktopBoot({
  state, sshManager, readDesktopLocalClientToken, readDesktopHostsConfig, probeHostWithTimeout,
  waitForHealth, buildPackagedUiUrl, shouldSkipLocalServer, spawnLocalServer,
});

const { commands: devPreviewCommands, closeAllDevTunnels } = createDesktopDevPreviews();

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

const browserPanelAgentActions = createBrowserPanelAgentActions();
const desktopCommandHandlers = {
  ...createBrowserDriveCommandHandlers({
    resolveBrowserPanelContents, sshManager,
    getWebPort: () => (state.serverHandle ? state.serverHandle.getPort() : 0),
    agentActions: browserPanelAgentActions,
  }),
  ...menuCommands,
  ...launchAtLoginCommands,
  ...createDesktopPreferenceCommands({ state, mutateSettingsRoot, setupTray }),
  ...createDesktopWindowCommands({
    state, hostServices, hostWindows, miniChatWindows, deepLinks, handoffs,
    buildPackagedUiUrl, focusMainWindowWithSession,
  }),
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
  ...devPreviewCommands,
  ...desktopFileCommands,
  ...trayCommands,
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
  ...createDesktopOpenCommands({ hostWindows, sshManager }),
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
  ...updateCommands,
  'desktop_get_lan_address': async () => await detectLanIPv4Address(),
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
  agentActions: browserPanelAgentActions,
});
const isBrowserPanelPopup = browserPanelPopups.isBrowserPanelPopup;

const { isLocalSender, closeDownloads } = registerDesktopIpc({ state, desktopCommands, handleInvoke });
const browserPanelChallenges = createBrowserPanelChallenges({
  isPanelSession: (candidate) => candidate === session.fromPartition(BROWSER_PANEL_PARTITION),
  isLocalSender,
  windowFor: (host) => BrowserWindow.fromWebContents(host),
});
ipcMain.handle('ohpichamber:browser-panel-auth-answer', browserPanelChallenges.answer);

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'window') {
    guardAttachedWebviews(contents);
    return;
  }
  if (contents.getType() !== 'webview') return;
  browserPanelPopups.attachPopupRouting(contents);
  browserPanelChallenges.attach(contents);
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

  refreshPackagedLoginItem(loginItemSettings);
  if (process.platform === 'linux' && app.isPackaged) {
    await reconcileLinuxLaunchSettings();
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
