import { app } from 'electron';
import log from 'electron-log/main.js';
import { isNativeWindowVisible } from './window-events.mjs';
import { shouldUsePackagedUi } from './early-startup.mjs';
import { showWindow } from './window-hide.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { LOCAL_HOST_ID, normalizeHostUrl, sanitizeClientTokenForStorage } from './desktop-hosts-storage.mjs';
import { resolveHostEntryForRuntimeKey } from './notification-host-routing.mjs';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>} deps.hostServices
 * @param {ReturnType<typeof import('./host-windows.mjs').createHostWindows>} deps.hostWindows
 * @param {ReturnType<typeof import('./mini-chat-windows.mjs').createMiniChatWindows>} deps.miniChatWindows
 * @param {ReturnType<typeof import('./desktop-deep-links.mjs').createDesktopDeepLinks>} deps.deepLinks
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createMainWindowHandoffs>} deps.handoffs
 * @param {(pathname?: string) => string} deps.buildPackagedUiUrl
 * @param {ReturnType<typeof import('./tray-notifications.mjs').createTrayNotifications>['focusMainWindowWithSession']} deps.focusMainWindowWithSession
 */
export const createDesktopWindowCommands = ({
  state, hostServices, hostWindows, miniChatWindows, deepLinks, handoffs, buildPackagedUiUrl,
  focusMainWindowWithSession,
}) => {
  const { readDesktopHostsConfig, readDesktopLocalClientToken, resolveStoredClientTokenForUrl } = hostServices;
  const { openHostWindow, parseSessionRoute, createAdditionalWindow, flushTrackerItem } = hostWindows;
  const { createMiniChatWindow, resolveMiniChatRuntimeConfig, setMiniChatPinned } = miniChatWindows;
  const { mainWindowSessionLinkGate, pendingHostActions, takePendingSessionDeepLinks } = deepLinks;
  return {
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
  };
};
