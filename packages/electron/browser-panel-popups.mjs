import { BrowserWindow, session } from 'electron';

import { browserPanelWindowOpenTarget } from './browser-panel-security.mjs';

const BROWSER_PANEL_POPUP_WEB_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
};

/**
 * @param {object} options
 * @param {string} options.partition
 * @param {(message: string, error: unknown) => void} options.logLoadError
 */
export const createBrowserPanelPopups = ({ partition, logLoadError }) => {
  const browserPanelPopups = new WeakSet();

  const loadUrlInsideWebContents = (contents, rawUrl, loadOptions) => {
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      if (contents.isDestroyed()) return false;
      void contents.loadURL(url.toString(), loadOptions).catch((error) => {
        logLoadError('[webview] failed to load popup URL in place:', error);
      });
      return true;
    } catch {
      return false;
    }
  };

  const openBrowserPanelTab = (contents, { url, background, referrer }) => {
    const host = contents.hostWebContents;
    if (!host || host.isDestroyed()) {
      loadUrlInsideWebContents(contents, url, { httpReferrer: referrer });
      return;
    }
    host.send('ohpichamber:emit', {
      event: 'ohpichamber:browser-panel-open-tab',
      detail: { webContentsId: contents.id, url, background, referrer },
    });
  };

  const trackBrowserPanelPopup = (contents, popup) => {
    browserPanelPopups.add(popup);
    popup.webContents.setWindowOpenHandler(({ url }) => {
      loadUrlInsideWebContents(popup.webContents, url);
      return { action: 'deny' };
    });
    const hostWindow = contents.hostWebContents ? BrowserWindow.fromWebContents(contents.hostWebContents) : null;
    if (!hostWindow) return;
    const closePopup = () => {
      if (!popup.isDestroyed()) popup.close();
    };
    hostWindow.once('closed', closePopup);
    popup.once('closed', () => {
      if (!hostWindow.isDestroyed()) hostWindow.removeListener('closed', closePopup);
    });
  };

  const loadBrowserPanelPopupWithPanelUserAgent = (popup, { url, referrer }) => {
    const contents = popup.webContents;
    contents.once('will-navigate', (event, navigationUrl) => {
      if (navigationUrl !== url) return;
      event.preventDefault();
      setImmediate(() => {
        if (contents.isDestroyed()) return;
        loadUrlInsideWebContents(contents, url, {
          userAgent: contents.session.getUserAgent(),
          httpReferrer: referrer,
        });
      });
    });
  };

  /** @param {import('electron').WebContents} contents */
  const attachPopupRouting = (contents) => {
    const isUserPanelPage = () => contents.session === session.fromPartition(partition);

    contents.setWindowOpenHandler(({ url, disposition, postBody, referrer }) => {
      const target = isUserPanelPage()
        ? browserPanelWindowOpenTarget({ url, disposition, hasPostBody: Boolean(postBody) })
        : 'in-place';
      if (target === 'popup') {
        const hostWindow = contents.hostWebContents ? BrowserWindow.fromWebContents(contents.hostWebContents) : null;
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: hostWindow ?? undefined,
            autoHideMenuBar: true,
            webPreferences: BROWSER_PANEL_POPUP_WEB_PREFERENCES,
          },
          createWindow: (options) => {
            const popup = new BrowserWindow(options);
            trackBrowserPanelPopup(contents, popup);
            if (!postBody) loadBrowserPanelPopupWithPanelUserAgent(popup, { url, referrer });
            return popup.webContents;
          },
        };
      }
      if (target === 'tab' || target === 'background-tab') {
        openBrowserPanelTab(contents, { url, background: target === 'background-tab', referrer });
      } else if (target === 'in-place') {
        loadUrlInsideWebContents(contents, url, { httpReferrer: referrer });
      }
      return { action: 'deny' };
    });
  };

  return {
    attachPopupRouting,
    /** @param {import('electron').BrowserWindow} browserWindow */
    isBrowserPanelPopup: (browserWindow) => browserPanelPopups.has(browserWindow),
  };
};
