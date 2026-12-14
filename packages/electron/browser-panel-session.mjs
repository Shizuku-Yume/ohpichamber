import { app, session, webContents } from 'electron';
import log from 'electron-log/main.js';
import { resolveBrowserPanelPreloadPath } from './early-startup.mjs';
import {
  applyBrowserPanelUserAgent, browserPanelPermissionAuditDetails,
  shouldAllowBrowserPanelCertificateError, shouldAllowBrowserPanelPermission,
} from './browser-panel-security.mjs';

/**
 * The browser panel's own session, kept separate from OhPiChamber's.
 *
 * Every page the user opens in the panel shares this partition, which is what
 * lets a dev-server login persist between sessions without touching the app's
 * own storage.
 */
export const BROWSER_PANEL_PARTITION = 'persist:ohpichamber-browser';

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
export const resolveBrowserPanelContents = (rawId) => {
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

export const hardenBrowserPanelSession = () => {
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
export const guardAttachedWebviews = (contents) => {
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
