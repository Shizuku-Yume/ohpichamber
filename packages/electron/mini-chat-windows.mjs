import { app, BrowserWindow, shell } from 'electron';
import log from 'electron-log/main.js';
import { attachDevWindowTape } from './dev-window-tape.mjs';
import { showWindow } from './window-hide.mjs';
import {
  UI_PROTOCOL, buildRendererAdditionalArguments, getWindowIconPath, macTrafficLightPosition,
  resolvePreloadPath, resolveSplashBackgroundColor, shouldUsePackagedUi, usesFramelessChrome,
} from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { normalizeHostUrl, sanitizeClientTokenForStorage } from './desktop-hosts-storage.mjs';
import { attachWindowNavigationGuards } from './window-navigation-guards.mjs';
import { attachRendererRecovery } from './renderer-recovery.mjs';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['sameOrigin']} deps.sameOrigin
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['readDesktopHostsConfig']} deps.readDesktopHostsConfig
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['resolveStoredClientTokenForUrl']} deps.resolveStoredClientTokenForUrl
 * @param {() => string} deps.packagedUiOrigin
 * @param {(pathname?: string) => string} deps.buildPackagedUiUrl
 * @param {(origin: string, boot: import('./electron-types.d.ts').BootOutcome | null, base: string, token: string, headers: Record<string,string>) => string} deps.buildInitScript
 * @param {(window: import('electron').BrowserWindow, url: string, options?: {allowAbort?: boolean}) => Promise<unknown>} deps.navigateWindow
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createWindowLifecycle>} deps.lifecycle
 * @param {() => string} deps.nextWindowLabel
 * @param {(url: string, base: string, token: string) => Promise<string>} deps.ensurePackagedLocalRuntimeAuth
 * @param {ReturnType<typeof import('./host-windows.mjs').createHostWindows>['sessionRouteFromUrl']} deps.sessionRouteFromUrl
 * @param {ReturnType<typeof import('./host-windows.mjs').createHostWindows>['findConfiguredHostForUrl']} deps.findConfiguredHostForUrl
 * @param {ReturnType<typeof import('./host-windows.mjs').createHostWindows>['openHostWindow']} deps.openHostWindow
 */
export const createMiniChatWindows = ({
  state, sameOrigin, readDesktopHostsConfig, resolveStoredClientTokenForUrl, packagedUiOrigin,
  buildPackagedUiUrl, buildInitScript, navigateWindow, lifecycle, nextWindowLabel,
  ensurePackagedLocalRuntimeAuth, sessionRouteFromUrl, findConfiguredHostForUrl, openHostWindow,
}) => {
  const MINI_CHAT_WINDOW_WIDTH = 520;
  const MINI_CHAT_WINDOW_HEIGHT = 760;
  const MINI_CHAT_MIN_WINDOW_WIDTH = 360;
  const MINI_CHAT_MIN_WINDOW_HEIGHT = 480;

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

  return { createMiniChatWindow, setMiniChatPinned, resolveMiniChatRuntimeConfig };
};
