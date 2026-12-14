import React from 'react';

import { toast } from '@/components/ui';
import { invokeDesktopCommand } from '@/lib/desktopNative';
import { hasElectronRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { cn, isMacOS } from '@/lib/utils';
import { openExternalUrl } from '@/lib/url';
import { useUIStore } from '@/stores/useUIStore';
import { BLANK_URL } from '@/lib/browser/url';
import type { DriveStep } from '@/lib/browser/pageDriver';
import type { JsonValue } from '@ohpichamber/agent-contract';
import { Spinner } from '@/components/ui/spinner';
import { useBrowserAuthRequests } from '@/hooks/useBrowserAuthRequests';
import { BrowserAuthPrompt } from './BrowserAuthPrompt';
import { BrowserToolbar } from './BrowserToolbar';
import { BrowserDeviceBar, type BrowserColorScheme } from './BrowserDeviceBar';
import {
  FILL_VIEWPORT,
  fitViewport,
  type BrowserViewport,
  viewportSize,
} from '@/lib/browser/viewport';
import { BrowserEmptyState } from './BrowserEmptyState';
import { AnnotationDictation } from './AnnotationDictation';
import { useSteadyStage } from './useSteadyStage';
import { problemMessage } from '@/lib/problemMessage';
import { IframeBrowser } from './IframeBrowser';
import { useWebviewAddress } from './useWebviewAddress';
import { useWebviewAnnotation } from './useWebviewAnnotation';
import { useWebviewController } from './useWebviewController';

export type BrowserPaneProps = {
  initialUrl: string;
  directory: string;
  siteDirectory: string;
  tabID: string;
  ownerSessionId: string | null;
  usesUserLogins?: boolean;
  showHome?: boolean;
  registerBackHandler?: (handler: (() => boolean) | null) => void;
  visible: boolean;
  panelOpen?: boolean;
};

const isChromiumHost = (): boolean => hasElectronRuntime();

// external: https://www.electronjs.org/docs/latest/api/web-contents#contentssetzoomlevellevel Chromium maps zoom level to factor as 1.2 ^ level.
const ZOOM_STEP = 0.5;
const ZOOM_MIN = -3;
const ZOOM_MAX = 4;
const BROWSER_PARTITION = 'persist:ohpichamber-browser';

const AGENT_BROWSER_PARTITION = 'persist:ohpichamber-browser-agent';

const browserPartitionOf = (agentProfile = false): string => (
  agentProfile ? AGENT_BROWSER_PARTITION : BROWSER_PARTITION
);

const WebviewBrowser: React.FC<BrowserPaneProps> = (props) => {
  const { directory: tabsDirectory, siteDirectory: directory, tabID, ownerSessionId, usesUserLogins = false, visible, panelOpen = visible } = props;
  const { t } = useI18n();
  const webviewRef = React.useRef<WebviewElement | null>(null);
  const [webviewElement, setWebviewElement] = React.useState<WebviewElement | null>(null);
  const attachWebview = React.useCallback((node: WebviewElement | null) => {
    webviewRef.current = node;
    setWebviewElement(node);
  }, []);
  const agentBrowserSharesLogins = useUIStore((state) => state.agentBrowserSharesLogins);
  const partition = browserPartitionOf(ownerSessionId !== null && !usesUserLogins && !agentBrowserSharesLogins);

  const [zoomLevel, setZoomLevel] = React.useState(0);
  const zoomLevelRef = React.useRef(0);
  const [showDeviceBar, setShowDeviceBar] = React.useState(false);
  const [viewport, setViewport] = React.useState<BrowserViewport>(FILL_VIEWPORT);
  const [colorScheme, setColorScheme] = React.useState<BrowserColorScheme>('system');
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const [agentDriven, setAgentDriven] = React.useState(false);
  const {
    tabDirectory, startUrl, initialSrc, initialReferrer, navigation, address, setAddress,
    loadUrl, loadUrlFromUser, suggestions, forgetHistoryVisit, isWaitingForServer, tunnelFailedUrl,
  } = useWebviewAddress({ ...props, webviewElement, webviewRef, agentDriven });
  const isLoading = navigation.status.kind === 'loading';

  const driveStep: DriveStep = React.useCallback(async (op, args = {}) => {
    const webview = webviewRef.current;
    if (!webview) throw new Error('The browser panel is not ready');
    try {
      return await invokeDesktopCommand<JsonValue>('desktop_browser_drive', { ...args, webContentsId: webview.getWebContentsId(), op });
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error))
        .replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
      if (message.includes('Unknown desktop command')) {
        throw new Error('This OhPiChamber desktop app is older than its server and cannot run this browser action. Update the desktop app.');
      }
      throw new Error(message);
    }
  }, []);

  const { annotationHost, voiceChannel, isAnnotating, handleAnnotate } = useWebviewAnnotation({
    webviewRef, driveStep, tabsDirectory, tabID, panelOpen, pageUrl: navigation.url,
  });
  const agentBusy = React.useRef(false);
  const { request, answer, isAuthPending } = useBrowserAuthRequests(
    webviewElement, visible && panelOpen && ownerSessionId === null, agentBusy,
  );
  useWebviewController({
    agentBusy, isAuthPending,
    tabID, tabDirectory, ownerSessionId, webviewElement, webviewRef, stageRef,
    viewport, setViewport, setShowDeviceBar, setAgentDriven, annotationHost, driveStep, loadUrl,
  });

  const applyZoom = React.useCallback((level: number) => {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, level));
    zoomLevelRef.current = next;
    setZoomLevel(next);
    try {
      webviewRef.current?.setZoomLevel(next);
    } catch {
      // Not attached yet; the next change applies it.
    }
  }, []);

  React.useEffect(() => {
    const handleZoom = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const action = event.detail;
      const webview = webviewRef.current;
      if (!webview || document.activeElement !== webview) return;
      if (action === 'zoom-in') applyZoom(zoomLevelRef.current + ZOOM_STEP);
      else if (action === 'zoom-out') applyZoom(zoomLevelRef.current - ZOOM_STEP);
      else if (action === 'zoom-reset') applyZoom(0);
    };
    window.addEventListener('ohpichamber:zoom', handleZoom);
    return () => window.removeEventListener('ohpichamber:zoom', handleZoom);
  }, [applyZoom]);

  const clearBrowsingData = React.useCallback((what: 'cookies' | 'cache') => {
    void invokeDesktopCommand('desktop_browser_clear_data', {
      partition,
      cookies: what === 'cookies',
      cache: what === 'cache',
    })
      .then(() => {
        toast.success(t(what === 'cookies'
          ? 'contextPanel.browser.clearedCookies'
          : 'contextPanel.browser.clearedCache'));
        try { webviewRef.current?.reloadIgnoringCache(); } catch { /* not attached */ }
      })
      .catch((error) => toast.error(problemMessage(error, t('contextPanel.browser.clearFailed'))));
  }, [partition, t]);

  const applyColorScheme = React.useCallback((scheme: BrowserColorScheme) => {
    setColorScheme(scheme);
    const webview = webviewRef.current;
    if (!webview) return;
    let webContentsId = -1;
    try {
      webContentsId = webview.getWebContentsId();
    } catch {
      return;
    }
    void invokeDesktopCommand('desktop_browser_set_color_scheme', { webContentsId, scheme })
      .catch((error: unknown) => {
        setColorScheme('system');
        toast.error(error instanceof Error ? error.message : t('contextPanel.browser.device.schemeFailed'));
      });
  }, [t]);

  const handleReload = React.useCallback(() => {
    try {
      if (isLoading) webviewRef.current?.stop();
      else webviewRef.current?.reload();
    } catch {
      // Not attached yet.
    }
  }, [isLoading]);

  const failed = navigation.status.kind === 'failed' && !isWaitingForServer ? navigation.status : null;
  const stageSize = useSteadyStage(stageRef, webviewRef, viewportSize(viewport) !== null);
  const layout = fitViewport(viewport, stageSize);

  const handleReloadShortcut = (event: React.KeyboardEvent): void => {
    const mod = isMacOS() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (!mod || event.altKey || event.repeat || event.key.toLowerCase() !== 'r') return;
    event.preventDefault();
    try {
      if (event.shiftKey) webviewRef.current?.reloadIgnoringCache();
      else webviewRef.current?.reload();
    } catch {
      // Not attached yet.
    }
  };

  return (
    <div className="absolute inset-0 flex flex-col bg-background" onKeyDown={handleReloadShortcut}>
      {voiceChannel ? <AnnotationDictation channel={voiceChannel} /> : null}
      <BrowserToolbar
        address={address}
        onAddressChange={setAddress}
        onSubmit={loadUrlFromUser}
        suggestions={suggestions}
        onForgetSuggestion={(url) => forgetHistoryVisit(directory, url)}
        onBack={() => { try { webviewRef.current?.goBack(); } catch { /* not attached */ } }}
        onForward={() => { try { webviewRef.current?.goForward(); } catch { /* not attached */ } }}
        onReload={handleReload}
        onOpenExternal={() => void openExternalUrl(navigation.url || address)}
        canOpenExternal
        canGoBack={navigation.canGoBack}
        canGoForward={navigation.canGoForward}
        isLoading={isLoading}
        onAnnotate={handleAnnotate}
        isAnnotating={isAnnotating}
        onOpenDevTools={() => { try { webviewRef.current?.openDevTools(); } catch { /* not attached */ } }}
        onHardReload={() => { try { webviewRef.current?.reloadIgnoringCache(); } catch { /* not attached */ } }}
        onZoomIn={() => applyZoom(zoomLevel + ZOOM_STEP)}
        onZoomOut={() => applyZoom(zoomLevel - ZOOM_STEP)}
        onZoomReset={() => applyZoom(0)}
        zoomPercent={Math.round(Math.pow(1.2, zoomLevel) * 100)}
        onClearCookies={() => clearBrowsingData('cookies')}
        onClearCache={() => clearBrowsingData('cache')}
        onToggleDeviceBar={() => setShowDeviceBar((current) => !current)}
        isDeviceBarOpen={showDeviceBar}
      />
      {showDeviceBar ? (
        <BrowserDeviceBar
          viewport={viewport}
          onViewportChange={setViewport}
          colorScheme={colorScheme}
          onColorSchemeChange={applyColorScheme}
          scale={layout?.scale ?? 1}
          panelSize={stageSize}
        />
      ) : null}
      <div
        ref={stageRef}
        inert={request !== null}
        className={cn(
          'relative min-h-0 flex-1 overflow-hidden bg-background',
          layout && 'flex items-center justify-center bg-muted',
        )}
      >
        {initialSrc !== null ? (
          <webview
            ref={attachWebview}
            src={initialReferrer ? BLANK_URL : initialSrc}
            partition={partition}
            // @ts-expect-error @types/react's WebViewHTMLAttributes requires boolean, which React omits from the DOM.
            allowpopups="true"
            // external: https://www.electronjs.org/docs/latest/api/browser-window#new-browserwindowoptions Background throttling slows hidden agent pages, so only agent tabs disable it.
            webpreferences={ownerSessionId !== null ? 'backgroundThrottling=no' : undefined}
            className={cn('border-0', layout ? 'flex-none shadow-lg' : 'size-full')}
            style={layout ? {
              width: layout.width,
              height: layout.height,
              transform: `scale(${layout.scale})`,
            } : undefined}
          />
        ) : null}
        {initialSrc !== null && !startUrl && !navigation.url && !isLoading ? (
          <BrowserEmptyState onOpen={loadUrlFromUser} directory={directory} visible={visible} />
        ) : null}
        {isWaitingForServer ? (
          <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background p-6 text-center">
            <Spinner className="mb-1 size-5 text-muted-foreground" aria-hidden />
            <span className="typography-ui-header text-foreground">{t('contextPanel.browser.waitingForServer')}</span>
            <span className="typography-micro text-muted-foreground">{t('contextPanel.browser.waitingForServerHint')}</span>
          </div>
        ) : null}
        {tunnelFailedUrl ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background p-6 text-center">
            <span className="typography-ui-header text-foreground">{t('contextPanel.browser.tunnelFailed')}</span>
            <span className="typography-micro text-muted-foreground">
              {t('contextPanel.browser.tunnelFailedHint', { url: tunnelFailedUrl })}
            </span>
          </div>
        ) : null}
        {failed && !tunnelFailedUrl ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background p-6 text-center">
            <span className="typography-ui-header text-foreground">
              {failed.crashed ? t('contextPanel.browser.crashed') : t('contextPanel.browser.loadFailed')}
            </span>
            <span className="typography-micro text-muted-foreground">
              {failed.crashed
                ? t('contextPanel.browser.crashedHint')
                : failed.description || t('contextPanel.browser.loadFailedUnknown')}
            </span>
          </div>
        ) : null}
        {isLoading ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5 overflow-hidden">
            <div className="h-full w-1/3 bg-primary" />
          </div>
        ) : null}
      </div>
      {request ? <BrowserAuthPrompt key={request.requestId} request={request} answer={answer} /> : null}
    </div>
  );
};

export const BrowserPane: React.FC<BrowserPaneProps> = (props) => {
  const [chromium] = React.useState(isChromiumHost);
  return chromium ? <WebviewBrowser {...props} /> : <IframeBrowser {...props} />;
};
