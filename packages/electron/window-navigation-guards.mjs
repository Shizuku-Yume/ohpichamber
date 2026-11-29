import { parseAutoOpenableExternalUrl } from './external-url-policy.mjs';
import { registerGuestFrameNavigationGuard } from './guest-frame-navigation.mjs';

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
  isGuestFrameAppOrigin = undefined,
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
        }
      }
      for (const candidate of getAllowedOrigins()) {
        if (!candidate) continue;
        try {
          if (new URL(candidate).origin === url.origin) return true;
        } catch {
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

  registerGuestFrameNavigationGuard(webContents, isGuestFrameAppOrigin ?? isAllowedNavigationUrl, (host) => {
    log.warn(`[guests] refused an extension frame navigating to ${host}`);
  });
};
