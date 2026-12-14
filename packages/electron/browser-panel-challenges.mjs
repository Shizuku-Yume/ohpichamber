import { randomUUID } from 'node:crypto';

import { isRuntimeConfigFrame } from './packaged-runtime-config.mjs';

const AUTH_TIMEOUT_MS = 90_000;
const AUTH_CHANNEL = 'ohpichamber:browser-panel-auth';
const LOCAL_UI_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const navigationUrl = (raw) => {
  const url = URL.parse(raw);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
  url.hash = '';
  return url;
};

const matchesNavigation = (navigation, details, auth) => {
  if (!navigation || details.isRequestForNavigation !== true || auth.isProxy !== false) return false;
  if (auth.scheme !== 'basic' && auth.scheme !== 'digest') return false;
  if (navigationUrl(details.url)?.href !== navigation.href) return false;
  const port = Number(navigation.port || (navigation.protocol === 'https:' ? 443 : 80));
  const host = navigation.hostname.replace(/^\[|\]$/g, '');
  return auth.port === port && (auth.host === host || auth.host === navigation.hostname);
};

const validCredentials = (value) => typeof value?.username === 'string' && value.username.length > 0
  && value.username.length <= 4096 && typeof value.password === 'string' && value.password.length <= 4096;

const notify = (frame, message) => {
  try {
    if (frame.isDestroyed() || frame.detached) return false;
    frame.send(AUTH_CHANNEL, message);
    return true;
  } catch {
    // A frame may detach while Electron is delivering a navigation event.
    return false;
  }
};

// No app-wide login listener or agent command. Only an attached, approved guest
// can create a request, and only its original local main frame can answer it.
export const createBrowserPanelChallenges = ({ isPanelSession, isLocalSender, windowFor }) => {
  const pending = new Map();
  const prompting = new WeakSet();

  const ownsGuest = (contents, host, frame, window) => {
    if (contents.isDestroyed() || contents.getType() !== 'webview' || !isPanelSession(contents.session)) return false;
    if (!host || host.isDestroyed() || contents.hostWebContents !== host || !isLocalSender(host)) return false;
    if (!window || window.isDestroyed() || window.webContents !== host || windowFor(host) !== window) return false;
    if (!window.isVisible() || window.isMinimized()) return false;
    if (!frame || frame !== host.mainFrame || frame.isDestroyed() || frame.detached || frame.parent !== null) return false;
    const url = URL.parse(host.getURL());
    if (!url || url.username || url.password || frame.url !== host.getURL()) return false;
    if (isRuntimeConfigFrame(frame)) return true;
    return LOCAL_UI_HOSTS.has(url.hostname) && (url.protocol === 'http:' || url.protocol === 'https:') && frame.origin === url.origin;
  };

  const answer = (event, webContentsId, requestId, credentials) => {
    const entry = pending.get(requestId);
    if (!entry || entry.webContentsId !== webContentsId || entry.host !== event.sender || entry.frame !== event.senderFrame) return false;
    if (!entry.current() || (credentials !== null && (!entry.window.isFocused() || !validCredentials(credentials)))) {
      entry.finish(null);
      return false;
    }
    return entry.finish(credentials);
  };

  /** @param {import('electron').WebContents} contents */
  const attach = (contents) => {
    if (contents.getType() !== 'webview' || !isPanelSession(contents.session)) return;
    /** @type {URL | null} */
    let navigation = null;
    /** @type {(() => void) | null} */
    let cancel = null;
    const reset = () => {
      navigation = null;
      cancel?.();
    };
    const onNavigation = (details) => {
      if (!details.isMainFrame) {
        // Electron's login event has no frame ID. Decline ambiguous same-URL
        // subframe navigations rather than attributing them to the top page.
        if (navigation && navigationUrl(details.url)?.href === navigation.href) reset();
        return;
      }
      reset();
      if (!details.isSameDocument) navigation = navigationUrl(details.url);
    };
    contents.on('did-start-navigation', onNavigation);
    contents.on('did-redirect-navigation', onNavigation);
    contents.on('did-navigate', reset);
    contents.on('did-fail-load', (_event, _code, _description, url, isMainFrame) => {
      if (isMainFrame && navigation && navigationUrl(url)?.href === navigation.href) reset();
    });
    contents.on('did-stop-loading', reset);
    contents.on('render-process-gone', reset);
    contents.once('destroyed', reset);

    // external: https://www.electronjs.org/docs/latest/api/web-contents#event-login A no-argument callback cancels the challenge.
    contents.on('login', (event, details, auth, callback) => {
      event.preventDefault();
      const destination = navigation;
      if (!destination || !matchesNavigation(destination, details, auth) || cancel) return callback();
      const host = contents.hostWebContents;
      if (!host || host.isDestroyed() || prompting.has(host)) return callback();
      const frame = host.mainFrame;
      const window = windowFor(host);
      const deadline = Date.now() + AUTH_TIMEOUT_MS;
      const current = () => destination === navigation && Date.now() < deadline && ownsGuest(contents, host, frame, window);
      if (!current()) return callback();

      const origin = frame.origin;
      const requestId = randomUUID();
      const webContentsId = contents.id;
      const dismiss = () => finish(null);
      const finish = (credentials) => {
        if (!pending.delete(requestId)) return false;
        cancel = null;
        prompting.delete(host);
        clearTimeout(timer);
        host.removeListener('did-start-navigation', onHostNavigation);
        host.removeListener('render-process-gone', dismiss);
        host.removeListener('destroyed', dismiss);
        window.removeListener('hide', dismiss);
        window.removeListener('minimize', dismiss);
        window.removeListener('closed', dismiss);
        if (!host.isDestroyed() && !frame.isDestroyed() && !frame.detached && host.mainFrame === frame && frame.origin === origin) {
          notify(frame, { kind: 'dismiss', webContentsId, requestId });
        }
        try {
          if (credentials) callback(credentials.username, credentials.password);
          else callback();
          return true;
        } catch {
          // A disposed native callback cannot be retried. Never serialize its
          // error back to the renderer; false produces a generic failure there.
          return false;
        }
      };
      const onHostNavigation = (details) => { if (details.isMainFrame) dismiss(); };
      const timer = setTimeout(dismiss, AUTH_TIMEOUT_MS);
      cancel = dismiss;
      pending.set(requestId, { host, window, frame, webContentsId, current, finish });
      prompting.add(host);
      host.on('did-start-navigation', onHostNavigation);
      host.once('render-process-gone', dismiss);
      host.once('destroyed', dismiss);
      window.once('hide', dismiss);
      window.once('minimize', dismiss);
      window.once('closed', dismiss);

      // No path, query, realm, response headers or credentials on this channel.
      if (!notify(frame, {
        kind: 'request', webContentsId, requestId,
        origin: destination.origin, scheme: auth.scheme, retry: details.firstAuthAttempt === false,
      })) dismiss();
    });
  };

  return { attach, answer };
};
