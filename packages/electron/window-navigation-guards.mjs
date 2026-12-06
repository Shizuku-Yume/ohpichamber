import { parseAutoOpenableExternalUrl } from './external-url-policy.mjs';
import { registerPreviewFrameNavigationGuard } from './preview-frame-navigation.mjs';

/**
 * @param {object} input
 * @param {import('electron').WebContents} input.webContents
 * @param {string} input.uiProtocol
 * @param {() => Array<string | null>} input.getAllowedOrigins
 * @param {(raw: string) => import('./electron-types.d.ts').DesktopHostEntry | null} input.findConfiguredHostForUrl
 * @param {(raw: string) => import('./electron-types.d.ts').SessionRoute | null} input.sessionRouteFromUrl
 * @param {(host: import('./electron-types.d.ts').DesktopHostEntry, route: import('./electron-types.d.ts').SessionRoute | null, options?: { reuseOpenWindow?: boolean }) => Promise<unknown>} input.openHostWindow
 * @param {(route: import('./electron-types.d.ts').SessionRoute) => void} input.onOpenSession
 * @param {(target: string) => Promise<unknown>} input.openExternal
 * @param {{ warn: (...args: unknown[]) => void }} input.log
 * @param {boolean} [input.routeLinks]
 * @param {(raw: string) => boolean} [input.isOpaqueFrameAppOrigin]
 */
export const attachWindowNavigationGuards = ({
  webContents,
  uiProtocol,
  getAllowedOrigins,
  findConfiguredHostForUrl,
  sessionRouteFromUrl,
  openHostWindow,
  onOpenSession,
  openExternal,
  log,
  routeLinks = true,
  isOpaqueFrameAppOrigin = undefined,
}) => {
  const isAllowedNavigationUrl = (raw, { includeHosts = true, includeCurrentOrigin = true } = {}) => {
    try {
      const url = new URL(raw);
      if (url.protocol === 'devtools:') return true;
      if (url.protocol === `${uiProtocol}:`) return true;
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      if (includeCurrentOrigin) {
        try {
          if (new URL(webContents.getURL()).origin === url.origin) return true;
        } catch {
          void 0;
        }
      }
      for (const candidate of getAllowedOrigins()) {
        if (!candidate) continue;
        try {
          if (new URL(candidate).origin === url.origin) return true;
        } catch {
          void 0;
        }
      }
      return includeHosts && findConfiguredHostForUrl(raw) !== null;
    } catch {
      return false;
    }
  };

  const openInBrowser = (url) => {
    const external = parseAutoOpenableExternalUrl(url);
    if (external) {
      void openExternal(external.toString()).catch(() => { });
    }
  };

  webContents.setWindowOpenHandler(({ url }) => {
    if (routeLinks) {
      const host = findConfiguredHostForUrl(url);
      if (host) {
        void openHostWindow(host, sessionRouteFromUrl(url), { reuseOpenWindow: true }).catch((error) => {
          log.warn('[electron] failed to open host window from link:', error);
        });
        return { action: 'deny' };
      }
      if (isAllowedNavigationUrl(url, { includeHosts: false })) {
        const route = sessionRouteFromUrl(url);
        if (route) onOpenSession(route);
        return { action: 'deny' };
      }
    }
    openInBrowser(url);
    return { action: 'deny' };
  });

  webContents.on('will-navigate', (event, url) => {
    if (isAllowedNavigationUrl(url, { includeHosts: routeLinks, includeCurrentOrigin: routeLinks })) return;
    event.preventDefault();
    openInBrowser(url);
  });

  registerPreviewFrameNavigationGuard(webContents, isOpaqueFrameAppOrigin ?? isAllowedNavigationUrl, (host) => {
    log.warn(`[electron] refused an opaque frame navigating to ${host}`);
  });
};
