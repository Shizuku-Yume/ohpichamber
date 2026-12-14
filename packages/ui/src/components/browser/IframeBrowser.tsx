import React from 'react';
import { useI18n } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';
import { BLANK_URL, browserUrlLabel, normalizeBrowserUrl } from '@/lib/browser/url';
import { forgetBrowserTabOpenedWithAddress } from '@/lib/browser/devServerWait';
import { suggestFromHistory } from '@/lib/browser/history';
import { selectBrowserHistory, useBrowserHistoryStore } from '@/stores/useBrowserHistoryStore';
import {
  isRemoteWebLoopbackUrl,
  resolveBrowsableUrl,
  resolveIframeBrowserUrl,
} from '@/lib/browser/devTunnel';
import { isCapacitorApp } from '@/lib/platform';
import { isPreviewFrameGuard, pushPreviewFrameGuard } from '@/lib/router/backGuard';
import { Spinner } from '@/components/ui/spinner';
import { BrowserToolbar } from './BrowserToolbar';
import { BrowserEmptyState } from './BrowserEmptyState';
import { BrowserFrame } from './BrowserFrame';
import type { BrowserPaneProps } from './BrowserPane';

export const IframeBrowser: React.FC<BrowserPaneProps> = ({ initialUrl, directory: tabsDirectory, siteDirectory: directory, tabID, visible, showHome = false, registerBackHandler }) => {
  const { t } = useI18n();
  const setContextPanelTabTargetPath = useUIStore((state) => state.setContextPanelTabTargetPath);
  const normalized = normalizeBrowserUrl(initialUrl);
  const startUrl = normalized !== BLANK_URL ? normalized : '';

  const [address, setAddress] = React.useState(startUrl);
  const [loadedUrl, setLoadedUrl] = React.useState(resolveIframeBrowserUrl(startUrl));
  const [unreachableUrl, setUnreachableUrl] = React.useState(
    !isCapacitorApp() && isRemoteWebLoopbackUrl(startUrl) ? startUrl : '',
  );
  const [tunnelFailedUrl, setTunnelFailedUrl] = React.useState('');
  const [resolvingTunnel, setResolvingTunnel] = React.useState(false);
  const navigationId = React.useRef(0);
  const frameGuard = React.useRef<{ id: string; url: string } | null>(null);
  const [history, setHistory] = React.useState<string[]>(startUrl ? [startUrl] : []);
  const [historyIndex, setHistoryIndex] = React.useState(startUrl ? 0 : -1);
  const [reloadNonce, bumpReload] = React.useReducer((value: number) => value + 1, 0);
  React.useEffect(() => {
    forgetBrowserTabOpenedWithAddress(normalizeContextPanelDirectoryKey(tabsDirectory), tabID);
  }, [tabsDirectory, tabID]);

  const persistUrl = React.useCallback((url: string) => {
    if (!url || url === BLANK_URL || !tabsDirectory || !tabID) return;
    setContextPanelTabTargetPath(tabsDirectory, tabID, url);
  }, [tabsDirectory, tabID, setContextPanelTabTargetPath]);

  const visitedAddresses = useBrowserHistoryStore(selectBrowserHistory(directory));
  const recordHistoryVisit = useBrowserHistoryStore((state) => state.recordVisit);
  const forgetHistoryVisit = useBrowserHistoryStore((state) => state.forget);
  const suggestions = React.useMemo(
    () => suggestFromHistory(visitedAddresses, address),
    [visitedAddresses, address],
  );

  const loadAddress = React.useCallback((url: string) => {
    const requestId = ++navigationId.current;
    setLoadedUrl('');
    setUnreachableUrl('');
    setTunnelFailedUrl('');
    setResolvingTunnel(false);
    if (!isCapacitorApp() || !isRemoteWebLoopbackUrl(url)) {
      const resolved = resolveIframeBrowserUrl(url);
      setLoadedUrl(resolved);
      setUnreachableUrl(resolved ? '' : url);
      return;
    }
    setResolvingTunnel(true);
    void resolveBrowsableUrl(url).then((resolved) => {
      if (requestId !== navigationId.current) return;
      setLoadedUrl(resolved);
      setResolvingTunnel(false);
    }).catch(() => {
      if (requestId !== navigationId.current) return;
      setTunnelFailedUrl(url);
      setResolvingTunnel(false);
    });
  }, []);

  React.useEffect(() => {
    if (startUrl && isCapacitorApp() && isRemoteWebLoopbackUrl(startUrl)) {
      loadAddress(startUrl);
    }
    return () => { navigationId.current += 1; };
  }, [directory, loadAddress, startUrl]);

  const navigate = React.useCallback((value: string) => {
    const next = normalizeBrowserUrl(value);
    if (next === BLANK_URL) return;
    setAddress(next);
    loadAddress(next);
    persistUrl(next);
    recordHistoryVisit(directory, { url: next });
    setHistory((current) => {
      const kept = historyIndex >= 0 ? current.slice(0, historyIndex + 1) : [];
      if (kept[kept.length - 1] === next) {
        setHistoryIndex(kept.length - 1);
        return kept;
      }
      setHistoryIndex(kept.length);
      return [...kept, next];
    });
  }, [directory, historyIndex, loadAddress, persistUrl, recordHistoryVisit]);

  const goHome = React.useCallback(() => {
    navigationId.current += 1;
    frameGuard.current = null;
    setAddress('');
    setLoadedUrl('');
    setUnreachableUrl('');
    setTunnelFailedUrl('');
    setResolvingTunnel(false);
    setHistoryIndex(-1);
    if (tabsDirectory && tabID) setContextPanelTabTargetPath(tabsDirectory, tabID, '');
  }, [setContextPanelTabTargetPath, tabID, tabsDirectory]);

  const goTo = React.useCallback((index: number) => {
    const next = history[index];
    if (!next) return;
    setHistoryIndex(index);
    setAddress(next);
    loadAddress(next);
    persistUrl(next);
  }, [history, loadAddress, persistUrl]);

  const stepBack = React.useCallback(() => {
    if (showHome && historyIndex === 0) goHome();
    else goTo(historyIndex - 1);
  }, [goHome, goTo, historyIndex, showHome]);

  const tracksFrameHistory = Boolean(registerBackHandler);
  const stepBackRef = React.useRef(stepBack);
  React.useEffect(() => {
    stepBackRef.current = stepBack;
  }, [stepBack]);

  React.useEffect(() => {
    if (!tracksFrameHistory || !loadedUrl) return;
    const current = frameGuard.current;
    if (current?.url === loadedUrl && isPreviewFrameGuard(current.id)) return;
    const id = crypto.randomUUID();
    pushPreviewFrameGuard(id);
    frameGuard.current = { id, url: loadedUrl };
  }, [loadedUrl, tracksFrameHistory]);

  React.useEffect(() => {
    if (!tracksFrameHistory) return;
    const handlePopState = () => {
      if (!frameGuard.current) return;
      frameGuard.current = null;
      stepBackRef.current();
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [tracksFrameHistory]);

  const goBack = React.useCallback(() => {
    const current = frameGuard.current;
    if (loadedUrl && current && isPreviewFrameGuard(current.id)) {
      window.history.back();
      return;
    }
    stepBack();
  }, [loadedUrl, stepBack]);

  const reload = React.useCallback(() => {
    const current = history[historyIndex];
    if (current && isCapacitorApp() && isRemoteWebLoopbackUrl(current)) loadAddress(current);
    else bumpReload();
  }, [history, historyIndex, loadAddress]);

  React.useEffect(() => {
    if (!registerBackHandler) return;
    registerBackHandler(() => {
      if (historyIndex < 0) return false;
      goBack();
      return true;
    });
    return () => registerBackHandler(null);
  }, [goBack, historyIndex, registerBackHandler]);

  return (
    <div className="absolute inset-0 flex flex-col bg-background">
      <BrowserToolbar
        address={address}
        onAddressChange={setAddress}
        onSubmit={navigate}
        onHome={showHome ? goHome : undefined}
        suggestions={suggestions}
        onForgetSuggestion={(url) => forgetHistoryVisit(directory, url)}
        onBack={goBack}
        onForward={() => goTo(historyIndex + 1)}
        onReload={reload}
        onOpenExternal={() => void openExternalUrl(loadedUrl || address)}
        canOpenExternal={!unreachableUrl && !tunnelFailedUrl && !(isCapacitorApp() && isRemoteWebLoopbackUrl(address))}
        canGoBack={historyIndex > 0 || (showHome && historyIndex === 0)}
        canGoForward={historyIndex < history.length - 1}
        isLoading={false}
      />
      <div className="relative min-h-0 flex-1 bg-background">
        {tunnelFailedUrl ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background p-6 text-center">
            <span className="typography-ui-header text-foreground">{t('contextPanel.browser.tunnelFailed')}</span>
            <span className="typography-micro text-muted-foreground">
              {t('contextPanel.browser.tunnelFailedHint', { url: tunnelFailedUrl })}
            </span>
          </div>
        ) : resolvingTunnel ? (
          <div className="absolute inset-0 flex items-center justify-center bg-background">
            <Spinner className="size-5 text-muted-foreground" aria-label={t('common.loading')} />
          </div>
        ) : unreachableUrl ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background p-6 text-center">
            <span className="typography-ui-header text-foreground">
              {t('contextPanel.browser.remoteLoopback.title', { url: browserUrlLabel(unreachableUrl) })}
            </span>
            <span className="typography-micro text-muted-foreground">
              {t('contextPanel.browser.remoteLoopback.hint')}
            </span>
          </div>
        ) : loadedUrl ? (
          <BrowserFrame key={`${loadedUrl}|${reloadNonce}`} src={loadedUrl} title={t('contextPanel.browser.frameTitle')} />
        ) : (
          <BrowserEmptyState onOpen={navigate} directory={directory} visible={visible} />
        )}
      </div>
    </div>
  );
};
