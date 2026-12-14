import { BrowserWindow, dialog } from 'electron';
import log from 'electron-log/main.js';
import { isJumpListSessionId } from './dock-menu.mjs';
import { createSessionLinkGate } from './session-link-gate.mjs';
import { showWindow } from './window-hide.mjs';
import { DEEP_LINK_PROTOCOL, shouldUsePackagedUi } from './early-startup.mjs';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';
import { LOCAL_HOST_ID, sanitizeHostRelayForStorage } from './desktop-hosts-storage.mjs';
import { runtimeKeyForDeepLinkHost } from './notification-host-routing.mjs';
import { parsePairingDeepLink } from './pairing-deep-link.mjs';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['readDesktopLocalClientToken']} deps.readDesktopLocalClientToken
 * @param {ReturnType<typeof import('./desktop-host-services.mjs').createDesktopHostServices>['readDesktopHostsConfig']} deps.readDesktopHostsConfig
 * @param {(pathname?: string) => string} deps.buildPackagedUiUrl
 * @param {(window: import('electron').BrowserWindow | null, event: string, detail?: unknown) => void} deps.emitToWindow
 * @param {(event: string, detail?: unknown) => void} deps.emitToAllWindows
 * @param {(event: string, detail?: unknown) => void} deps.emitToPrimaryWindow
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createWindowLifecycle>} deps.lifecycle
 * @param {ReturnType<typeof import('./window-lifecycle.mjs').createMainWindowHandoffs>} deps.handoffs
 * @param {(url: string, origin: string | null, boot: import('./electron-types.d.ts').BootOutcome, runtime: import('./electron-types.d.ts').RuntimeConfigInput) => Promise<unknown>} deps.activateMainWindow
 * @param {() => void} deps.focusForegroundWindow
 */
export const createDesktopDeepLinks = ({
  state, readDesktopLocalClientToken, readDesktopHostsConfig, buildPackagedUiUrl, emitToWindow,
  emitToAllWindows, emitToPrimaryWindow, lifecycle, handoffs, activateMainWindow,
  focusForegroundWindow,
}) => {
  const pendingDeepLinks = [];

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
    /** @type {import('./electron-types.d.ts').BootOutcome} */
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

  return {
    pendingDeepLinks, takePendingSessionDeepLinks, pendingHostActions, switchToHostById,
    flushPendingDeepLinks, mainWindowSessionLinkGate, isMainWindowReadyForDeepLink, handleDeepLinks,
    extractInitialDeepLinks,
  };
};
