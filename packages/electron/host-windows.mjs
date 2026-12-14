import { app, BrowserWindow } from 'electron';
import { showWindow } from './window-hide.mjs';
import { shouldUsePackagedUi } from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { normalizeHostUrl } from './desktop-hosts-storage.mjs';
import { createTrackerItemHandoffs, findReusableHostWindowIndex, resolveHostEntryForRuntimeKey } from './notification-host-routing.mjs';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['readDesktopLocalClientToken']} deps.readDesktopLocalClientToken
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['readDesktopHostsConfig']} deps.readDesktopHostsConfig
 * @param {(pathname?: string) => string} deps.buildPackagedUiUrl
 * @param {(window: import('electron').BrowserWindow, url: string, options?: {allowAbort?: boolean}) => Promise<unknown>} deps.navigateWindow
 * @param {(window: import('electron').BrowserWindow | null, event: string, detail?: unknown) => void} deps.emitToWindow
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createWindowLifecycle>} deps.lifecycle
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createMainWindowHandoffs>} deps.handoffs
 * @param {() => string} deps.nextWindowLabel
 * @param {(input: {label: string, restoreGeometry: boolean, url: string, runtimeConfig: import('./electron-types.d.ts').RuntimeConfigInput}) => import('electron').BrowserWindow} deps.createBrowserWindow
 * @param {(url: string, base: string, token: string) => Promise<string>} deps.ensurePackagedLocalRuntimeAuth
 * @param {() => Promise<unknown> | null} deps.getMainWindowOpening
 */
export const createHostWindows = ({
  state, readDesktopLocalClientToken, readDesktopHostsConfig, buildPackagedUiUrl, navigateWindow,
  emitToWindow, lifecycle, handoffs, nextWindowLabel, createBrowserWindow,
  ensurePackagedLocalRuntimeAuth, getMainWindowOpening,
}) => {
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

  const tracker = createTrackerItemHandoffs({ hostRoutingContext, emitToWindow });
  const openTrackerItem = async ({ url, runtimeKey }) => {
    const host = resolveHostEntryForRuntimeKey(runtimeKey, hostRoutingContext());
    if (!host) return;
    await lifecycle.reuseHost(host.id, () => openHostWindowOnce(host, null, true, url));
  };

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

  const openHostWindowOnce = async (host, route, reuseOpenWindow, trackerUrl = '') => {
    // A link to a host already open in a window lands in that window: brought
    // to the front and moved to the session there, instead of one more window
    // per click. "New window" from the switcher always opens one.
    //
    // A window is identified by the instance its renderer reports (boot and every
    // switch), which a window that was opened for another instance and switched
    // since no longer claims through its creation-time tag. A window that has not
    // reported yet (still booting) falls back to the tag it was created with.
    const opening = reuseOpenWindow && getMainWindowOpening();
    if (opening) await opening;
    if (state.quitRequested || state.quitInProgress) return;
    const allWindows = reuseOpenWindow ? BrowserWindow.getAllWindows().filter((window) =>
      !trackerUrl || !(window.__ocMiniChat || window.__ocContextWindowOwnerId || window.__ocIdleUpdate)) : [];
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
      if (trackerUrl) return tracker.deliver(existing, host.id, trackerUrl);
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
      if (trackerUrl) tracker.deliver(browserWindow, host.id, trackerUrl);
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

  return {
    openTrackerItem, flushTrackerItem: tracker.flush,
    parseSessionRoute, sessionRouteFromUrl, findConfiguredHostForUrl, hostRoutingContext, openHostWindow,
    createAdditionalWindow,
  };
};
