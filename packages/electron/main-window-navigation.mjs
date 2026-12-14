import log from 'electron-log/main.js';
import os from 'node:os';
import { macosMajorVersion, shouldUsePackagedUi, takeEarlyWindow } from './early-startup.mjs';
import { navigateWindow } from './desktop-browser-window.mjs';
import { showWindow } from './window-hide.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { ensureDesktopLocalClientToken, shouldBootstrapPackagedLocalAuth } from './desktop-local-auth.mjs';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>} deps.hostServices
 * @param {ReturnType<typeof import('./packaged-runtime-config.mjs').createRuntimeConfigGate>} deps.runtimeConfigGate
 * @param {() => string} deps.packagedUiOrigin
 * @param {import('./ssh-manager.mjs').ElectronSshManager} deps.sshManager
 * @param {(input: Parameters<typeof import('./desktop-browser-window.mjs').createDesktopBrowserWindow>[0]) => import('electron').BrowserWindow} deps.createBrowserWindow
 */
export const createMainWindowNavigation = ({
  state, hostServices, runtimeConfigGate, packagedUiOrigin, sshManager, createBrowserWindow,
}) => {
  const {
    buildRendererRuntimeConfig, isLocalRuntimeUrl, readDesktopLocalClientToken, mutateSettingsRoot,
  } = hostServices;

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

  return {
    buildInitScript, syncMainWindowInitScript, ensurePackagedLocalRuntimeAuth,
    startEarlyMainNavigation, showMainWindowWithSplash, activateMainWindow,
  };
};
