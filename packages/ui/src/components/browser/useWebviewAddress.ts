import React from 'react';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';
import { BLANK_URL, normalizeBrowserUrl } from '@/lib/browser/url';
import {
  acceptsBrowserTabLoadRequest,
  forgetBrowserTabOpenedWithAddress,
  subscribeBrowserTabLoadRequests,
  wasBrowserTabOpenedWithAddress,
  type BrowserTabReferrer,
} from '@/lib/browser/devServerWait';
import { browserTabRequestSchema, openBrowserTabFromLink, useBrowserTabReferrer } from '@/hooks/useBrowserTabReferrer';
import { openBrowserTabForSession } from '@/lib/browser/controlClient';
import { suggestFromHistory } from '@/lib/browser/history';
import { selectBrowserHistory, useBrowserHistoryStore } from '@/stores/useBrowserHistoryStore';
import {
  DevTunnelUnavailableError,
  resolveBrowsableUrl,
  shouldTunnelLoopbackUrl,
  toDisplayUrl,
} from '@/lib/browser/devTunnel';
import { useDevServerWait } from '@/hooks/useDevServerWait';
import { readEventPayload, useWebviewNavigation } from './useWebviewNavigation';
import type { BrowserPaneProps } from './BrowserPane';

const BROWSER_OPEN_TAB_EVENT = 'ohpichamber:browser-panel-open-tab';

type AddressOptions = Pick<BrowserPaneProps, 'initialUrl' | 'directory' | 'siteDirectory' | 'tabID' | 'ownerSessionId' | 'visible'> & {
  webviewElement: WebviewElement | null;
  webviewRef: React.RefObject<WebviewElement | null>;
  agentDriven: boolean;
};

export function useWebviewAddress({
  initialUrl, directory: tabsDirectory, siteDirectory: directory, tabID, ownerSessionId, visible,
  webviewElement, webviewRef, agentDriven,
}: AddressOptions) {
  const setContextPanelTabTargetPath = useUIStore((state) => state.setContextPanelTabTargetPath);
  const initialUrlRef = React.useRef(normalizeBrowserUrl(initialUrl));
  const startUrl = initialUrlRef.current !== BLANK_URL ? initialUrlRef.current : '';
  const [initialSrc, setInitialSrc] = React.useState<string | null>(startUrl ? null : BLANK_URL);
  const [linkTarget, setLinkTarget] = React.useState(startUrl);

  const [address, setAddress] = React.useState(startUrl);
  const tabDirectory = normalizeContextPanelDirectoryKey(tabsDirectory);
  const restoredLoadRef = React.useRef(Boolean(startUrl) && !wasBrowserTabOpenedWithAddress(tabDirectory, tabID));
  React.useEffect(() => {
    forgetBrowserTabOpenedWithAddress(tabDirectory, tabID);
  }, [tabDirectory, tabID]);

  const persistUrl = React.useCallback((url: string) => {
    if (!url || url === BLANK_URL || !tabsDirectory || !tabID) return;
    setContextPanelTabTargetPath(tabsDirectory, tabID, url);
  }, [tabsDirectory, tabID, setContextPanelTabTargetPath]);

  const navigation = useWebviewNavigation(webviewElement, {
    initialUrl: startUrl,
    onUrlChange: React.useCallback((url: string) => {
      const display = toDisplayUrl(url);
      setAddress(display);
      persistUrl(display);
    }, [persistUrl]),
  });

  const [tunnelFailedUrl, setTunnelFailedUrl] = React.useState<string | null>(null);
  const history = useBrowserHistoryStore(selectBrowserHistory(directory));
  const recordHistoryVisit = useBrowserHistoryStore((state) => state.recordVisit);
  const forgetHistoryVisit = useBrowserHistoryStore((state) => state.forget);
  React.useEffect(() => {
    if (navigation.status.kind !== 'ready') return;
    recordHistoryVisit(directory, {
      url: toDisplayUrl(navigation.status.url),
      title: navigation.status.title,
    });
  }, [directory, navigation.status, recordHistoryVisit]);
  const suggestions = React.useMemo(
    () => suggestFromHistory(history, address),
    [history, address],
  );

  const loadUrl = React.useCallback((value: string, referrer?: BrowserTabReferrer) => {
    const next = normalizeBrowserUrl(value);
    if (next === BLANK_URL) return;
    restoredLoadRef.current = false;
    setAddress(next);
    setTunnelFailedUrl(null);
    void resolveBrowsableUrl(next).then((target) => {
      const webview = webviewRef.current;
      if (!webview) {
        setInitialSrc(target);
        return;
      }
      try {
        webview.loadURL(target, referrer ? { httpReferrer: referrer } : undefined);
      } catch {
        setInitialSrc(target);
      }
    }).catch((error: unknown) => {
      if (error instanceof DevTunnelUnavailableError) setTunnelFailedUrl(next);
    });
  }, [webviewRef]);

  React.useEffect(() => {
    if (!startUrl) return;
    let active = true;
    void resolveBrowsableUrl(startUrl)
      .then((target) => { if (active) { setLinkTarget(target); setInitialSrc(target); } })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof DevTunnelUnavailableError) {
          setTunnelFailedUrl(startUrl);
          restoredLoadRef.current = false;
          setInitialSrc(BLANK_URL);
          return;
        }
        setInitialSrc(startUrl);
      });
    return () => { active = false; };
  }, [startUrl]);

  const retunneledUrlsRef = React.useRef(new Set<string>());
  const loadUrlFromUser = React.useCallback((value: string, referrer?: BrowserTabReferrer) => {
    retunneledUrlsRef.current.clear();
    loadUrl(value, referrer);
  }, [loadUrl]);
  const navStatusRef = React.useRef(navigation.status);
  navStatusRef.current = navigation.status;
  const reloadView = React.useCallback(() => {
    try {
      webviewRef.current?.reload();
    } catch {
      // View went away; the next mount starts over.
    }
  }, [webviewRef]);
  const { isWaitingForServer, rearm: rearmServerWait } = useDevServerWait({
    status: navigation.status,
    directory,
    visible,
    watchedOutOfSight: ownerSessionId !== null || agentDriven,
    restoredLoadRef,
    reload: reloadView,
  });
  const initialReferrer = useBrowserTabReferrer(webviewElement, tabDirectory, tabID, initialSrc, linkTarget, rearmServerWait);
  const hasShownPageRef = React.useRef(false);
  if (navigation.status.kind === 'ready' && navigation.status.url) hasShownPageRef.current = true;
  React.useEffect(
    () => subscribeBrowserTabLoadRequests(tabDirectory, tabID, (url, referrer) => {
      if (!acceptsBrowserTabLoadRequest(navStatusRef.current, hasShownPageRef.current)) return;
      rearmServerWait();
      loadUrlFromUser(url, referrer);
    }),
    [loadUrlFromUser, rearmServerWait, tabDirectory, tabID],
  );
  React.useEffect(() => {
    if (!webviewElement) return;

    const onWillNavigate = (event: Event) => {
      const detail = readEventPayload<{ url?: string }>(event);
      const target = typeof detail.url === 'string' ? detail.url : '';
      if (!target || !shouldTunnelLoopbackUrl(target)) return;
      event.preventDefault();
      loadUrl(target);
    };

    const onFailLoad = (event: Event) => {
      const detail = readEventPayload<{
        errorCode?: number;
        validatedURL?: string;
        isMainFrame?: boolean;
      }>(event);
      if (detail.isMainFrame === false) return;
      if (detail.errorCode === -3) return;
      const target = typeof detail.validatedURL === 'string' ? detail.validatedURL : '';
      if (!target || !shouldTunnelLoopbackUrl(target)) return;
      if (retunneledUrlsRef.current.has(target)) return;
      retunneledUrlsRef.current.add(target);
      loadUrl(target);
    };

    webviewElement.addEventListener('will-navigate', onWillNavigate);
    webviewElement.addEventListener('did-fail-load', onFailLoad);
    return () => {
      webviewElement.removeEventListener('will-navigate', onWillNavigate);
      webviewElement.removeEventListener('did-fail-load', onFailLoad);
    };
  }, [directory, loadUrl, webviewElement]);

  React.useEffect(() => {
    if (!webviewElement) return;
    const onOpenTab = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const request = browserTabRequestSchema.safeParse(event.detail);
      if (!request.success) return;
      let ownId = -1;
      try {
        ownId = webviewElement.getWebContentsId();
      } catch {
        return;
      }
      if (request.data.webContentsId !== ownId) return;
      openBrowserTabFromLink(tabDirectory, request.data.referrer, () => (ownerSessionId !== null
        ? openBrowserTabForSession(request.data.url, { directory: tabDirectory, sessionId: ownerSessionId })
        : useUIStore.getState().openContextBrowser(tabDirectory, request.data.url, { reveal: !request.data.background })));
    };
    window.addEventListener(BROWSER_OPEN_TAB_EVENT, onOpenTab);
    return () => window.removeEventListener(BROWSER_OPEN_TAB_EVENT, onOpenTab);
  }, [ownerSessionId, tabDirectory, webviewElement]);

  return {
    tabDirectory, startUrl, initialSrc, initialReferrer, navigation, address, setAddress,
    loadUrl, loadUrlFromUser, suggestions, forgetHistoryVisit, isWaitingForServer, tunnelFailedUrl,
  };
}
