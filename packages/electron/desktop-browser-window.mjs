import { app, BrowserWindow, shell } from 'electron';
import log from 'electron-log/main.js';
import {
  UI_PROTOCOL, buildMainWindowOptions, buildRendererAdditionalArguments, buildStartupSplashUrl,
  isStartupSplashUrl, isMacMenuBarEnabled, macTrafficLightPosition, readSettingsRoot,
  resolveMainWindowBounds, resolveSplashBackgroundColor,
} from './early-startup.mjs';
import { attachWindowEvents } from './window-events.mjs';
import { isLastVisibleMacWindow } from './window-lifecycle.mjs';
import { classifyStartupDocument, recordElectronStartupPerformance } from './desktop-startup-log.mjs';
import { attachDevWindowTape } from './dev-window-tape.mjs';
import { showWindow } from './window-hide.mjs';
import { attachWindowNavigationGuards } from './window-navigation-guards.mjs';
import { attachRendererRecovery } from './renderer-recovery.mjs';

// Close-to-tray gate. The persisted key is still `desktopMinimizeToTrayEnabled`
// (settings written by earlier versions), but the behavior it controls is the
// window close path only; minimize stays a normal taskbar/dock minimize.
const shouldHideMainWindowToTray = (browserWindow, state) => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return false;
  if (!state.trayController) return false;
  if (!browserWindow || browserWindow.isDestroyed()) return false;
  if (browserWindow.__ocMiniChat === true || browserWindow.__ocContextWindowOwnerId) return false;
  return readSettingsRoot().desktopMinimizeToTrayEnabled === true;
};

// Whether a main-frame navigation lands on this app's own UI. Pages served by
// the app keep the runtime a window reported; any other page drops it.
const isAppUiNavigationTarget = (raw, state) => {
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
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['buildRendererRuntimeConfig']} deps.buildRendererRuntimeConfig
 * @param {() => string} deps.nextWindowLabel
 * @param {ReturnType<typeof import('./main-window-navigation.mjs').createMainWindowNavigation>['buildInitScript']} deps.buildInitScript
 * @param {(window: import('electron').BrowserWindow, event: string, detail?: unknown) => void} deps.emitToWindow
 * @param {import('./electron-types.d.ts').WindowGeometryState} deps.windowGeometryState
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createWindowLifecycle>} deps.lifecycle
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createMainWindowHandoffs>} deps.handoffs
 * @param {ReturnType<typeof import('./host-windows.mjs').createHostWindows>} deps.hostWindows
 * @param {ReturnType<typeof import('./desktop-deep-links.mjs').createDesktopDeepLinks>} deps.deepLinks
 * @param {ReturnType<typeof import('./application-menu.mjs').createApplicationMenu>['shouldHideMainWindowToQuake']} deps.shouldHideMainWindowToQuake
 * @param {ReturnType<typeof import('./application-menu.mjs').createApplicationMenu>['persistAndHideWindow']} deps.persistAndHideWindow
 * @param {ReturnType<typeof import('./browser-panel-popups.mjs').createBrowserPanelPopups>['isBrowserPanelPopup']} deps.isBrowserPanelPopup
 * @param {(window: import('electron').BrowserWindow) => void} deps.onMainClosing
 * @param {() => void} deps.onMainDocumentReset
 * @param {() => void} deps.quitAfterLastWindow
 */
export const createDesktopBrowserWindow = ({ label, restoreGeometry, url, runtimeConfig = {}, adopt = null }, {
  state, buildRendererRuntimeConfig, nextWindowLabel, buildInitScript, emitToWindow,
  windowGeometryState, lifecycle, handoffs, hostWindows, deepLinks,
  shouldHideMainWindowToQuake, persistAndHideWindow, isBrowserPanelPopup,
  onMainClosing, onMainDocumentReset, quitAfterLastWindow,
}) => {
  const { findConfiguredHostForUrl, sessionRouteFromUrl, openHostWindow } = hostWindows;
  const { mainWindowSessionLinkGate, pendingDeepLinks, flushPendingDeepLinks } = deepLinks;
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
    windowGeometryState.schedule(browserWindow, false);
  });
  browserWindow.on('maximize', () => {
    emitToWindow(browserWindow, 'ohpichamber:window-maximized-changed', { maximized: true });
    windowGeometryState.schedule(browserWindow, false);
  });
  browserWindow.on('unmaximize', () => {
    emitToWindow(browserWindow, 'ohpichamber:window-maximized-changed', { maximized: false });
    windowGeometryState.schedule(browserWindow, false);
  });
  browserWindow.on('move', () => {
    windowGeometryState.schedule(browserWindow, false);
  });
  browserWindow.on('close', (event) => {
    if (!state.quitRequested && (shouldHideMainWindowToTray(browserWindow, state) || shouldHideMainWindowToQuake(browserWindow)
      || isLastVisibleMacWindow(process.platform, browserWindow, BrowserWindow.getAllWindows(), isBrowserPanelPopup))) {
      event.preventDefault();
      persistAndHideWindow(browserWindow, { restoreFullScreen: false });
      return;
    }
    windowGeometryState.schedule(browserWindow, true);
    if (!state.quitRequested) {
      lifecycle.trackClose(event, browserWindow);
      if (browserWindow === state.mainWindow) onMainClosing(browserWindow);
    }
  });
  browserWindow.on('closed', () => {
    windowGeometryState.cancel(browserWindow);
    state.focusedWindowIds.delete(browserWindow.id);
    if (state.mainWindow && browserWindow.id === state.mainWindow.id) {
      onMainDocumentReset();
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
    if (!isAppUiNavigationTarget(url, state)) browserWindow.__ocRuntimeKey = null;
    // On commit: a navigation that only started can still leave this document in place.
    if (browserWindow === state.mainWindow) mainWindowSessionLinkGate.documentReplaced();
  });
  browserWindow.webContents.on('did-start-navigation', (details) => {
    if (browserWindow === state.mainWindow && details.isMainFrame && !details.isSameDocument) {
      onMainDocumentReset();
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

export const navigateWindow = async (browserWindow, url, { allowAbort = false } = {}) => {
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
