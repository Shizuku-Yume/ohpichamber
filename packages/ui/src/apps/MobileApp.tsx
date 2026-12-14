import { lazyWithChunkRecovery } from '@/lib/chunkLoadRecovery';
import { connectMobileWorkspaceOpener } from '@/lib/mobileWorkspaceTabs';
import { flushSync } from 'react-dom';
import type { MobileChangesCommitRequest } from './mobileChangesCommitRequest';
import React from 'react';

import { Button } from '@/components/ui/button';
import { OhPiChamberLogo } from '@/components/ui/OhPiChamberLogo';
import { AppStartupOverlay } from '@/components/ui/AppStartupOverlay';
import { LegacyDataNotice } from '@/components/onboarding/LegacyDataNotice';
import { ChatView } from '@/components/views/ChatView';
import { PlanView } from '@/components/views/PlanView';
import { AppLinkConfirmDialog } from '@/components/chat/AppLinkConfirmDialog';
import { SharedTrustConfirmDialog } from '@/components/projects/SharedTrustConfirmDialog';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { RunOverview } from '@/components/multirun/RunOverview';
import { RuntimeAPIProvider } from '@/contexts/RuntimeAPIProvider';
import { TooltipProvider } from '@/components/ui/tooltip';
import { MobileToaster } from './MobileToaster';
import { useTerminalSessionKeepalive } from '@/hooks/useTerminalSessionKeepalive';
import type { RuntimeAPIs } from '@/lib/api/types';
import type { ProjectRef } from '@/lib/projectContextApi';
import { readTabletLayout, useOrientation, useTabletLayout } from '@/lib/device';
import { useHardwareKeyboard } from '@/lib/hardwareKeyboard';
import { useI18n } from '@/lib/i18n';
import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { cn } from '@/lib/utils';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { toast } from '@/components/ui';
import { canonicalClient } from '@/api/canonicalClient';
import { fileNameOf, sessionLineage } from './mobileFileRequest';
import { useUIStore } from '@/stores/useUIStore';
import { useChatWidthAttribute } from '@/hooks/useChatWidthAttribute';
import { closeTopmostBackLayer } from '@/lib/mobileBackLayers';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { SyncProvider } from '@/sync/sync-context';

import { SyncAppEffects } from './AppEffects';
import type { MobileChangesInitialDiff } from '@/hooks/useMobileChangesNavigation';
import { BusyDots } from '@/components/chat/message/parts/BusyDots';
import { MobileConnectionWelcome } from './MobileConnectionWelcome';
import { MobileHeader } from './MobileHeader';
import { MobileInstancesSurface } from './MobileInstancesSurface';
import { MobileSettingsSurface } from './MobileSettingsSurface';
import { MobileSessionsSheet } from './MobileSessionsSheet';
import { MobileFullscreenSurface } from './MobileFullscreenSurface';
import { UsageStatsView } from '@/components/views/usage/UsageStatsView';
import { ArchiveSessionsView } from '@/components/views/ArchiveView';
import { MobileSourceBoard } from '@/components/sourceBoard/SourceBoardView';
import { ScheduledTasksView, type ScheduledTasksLeaveReason } from '@/components/session/ScheduledTasksDialog';
import { MobileWorkspaceDrawer } from './MobileWorkspaceDrawer';
import { shownMobileWorkspaceTabs, type MobileWorkspaceTab } from '@/lib/mobileWorkspaceTabs';
import { DedicatedMobileAppProvider, useMobileSettingsSurfaceOpener, type MobileAppActions } from './mobileAppContext';
import { connectMobileSettingsNavigation, MOBILE_SETTINGS_PAGES, type MobileSettingsStage } from './mobileSettingsNavigation';
import { getAutoConnectTargetLabel } from './mobileConnections';
import { isCapacitorMobileApp, useMobileWebBackButton, useMobileBackHandlers, useAndroidParentSessionBack } from './mobileNativeChrome';
import { useMobileAppLifecycle, type MobileAppLifecycleProps } from './useMobileAppLifecycle';
import { useMobileDeepLinkHandlers } from './useMobileDeepLinkHandlers';
import { useMobilePairingConfirmation } from './useMobilePairingConfirmation';
import { useEdgeSwipe } from './useEdgeSwipe';
import { IpadSidebarResizeHandle } from './IpadSidebarResizeHandle';
import {
  IPAD_LEFT_SIDEBAR_WIDTH,
  IPAD_RIGHT_SIDEBAR_WIDTH,
  IPAD_WORKSPACE_SIDEBAR_MAX_WIDTH,
  useIpadSidebarResize,
} from './ipadSidebarResize';

import { focusChatInput } from '@/components/chat/composer/editor/dom';

const ReceivedPagePanel = lazyWithChunkRecovery(() => import('@/components/chat/sharePages/received/ReceivedPagePanel').then((module) => ({ default: module.ReceivedPagePanel })));

type MobileAppProps = {
  apis: RuntimeAPIs;
};

/** The fullscreen app-level surfaces, reachable from the sessions drawer
    footer. Exactly one can be open at a time — opening another replaces it,
    closing returns to the chat. The sessions drawer and the workspace drawer
    (Changes / Files / Terminal / Notes / MCP) are separate layers. */
type MobileSurface = 'archive' | 'board' | 'instances' | 'scheduled' | 'settings' | 'usage';

const MobileShell: React.FC<{ reconnecting: boolean; onActiveConnectionDeleted: () => void }> = ({ reconnecting, onActiveConnectionDeleted }) => {
  const { t } = useI18n();
  // The mobile root does not mount MainLayout, so it owns its own terminal
  // keepalive: without it, background PTYs (running project actions included)
  // are idle-reaped by the server while the workspace drawer is closed.
  useTerminalSessionKeepalive();
  const [sessionsSheetOpen, setSessionsSheetOpen] = React.useState(false);
  React.useEffect(() => useSessionUIStore.subscribe((state, prev) => {
    if (state.currentSessionId && state.currentSessionId !== prev.currentSessionId) {
      useUIStore.getState().setRunOverviewKey(null);
    }
  }), []);
  const runOverviewOpen = useUIStore((state) => state.runOverviewKey !== null);
  React.useEffect(() => {
    if (runOverviewOpen) setSessionsSheetOpen(false);
  }, [runOverviewOpen]);
  const [activeSurface, setActiveSurface] = React.useState<MobileSurface | null>(null);
  const [workspaceOpen, setWorkspaceOpen] = React.useState(false);
  const [workspaceTab, setWorkspaceTab] = React.useState<MobileWorkspaceTab>(() => {
    const { mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs } = useUIStore.getState();
    return shownMobileWorkspaceTabs(mobileWorkspaceTabOrder, mobileWorkspaceHiddenTabs)[0];
  });
  // A plan opened from the workspace drawer's Notes tab, shown as a fullscreen
  // layer on top of it (back returns to the notes).
  const [openPlan, setOpenPlan] = React.useState<{ id: string; title: string; projectRef: ProjectRef } | null>(null);

  const [settingsInitialMobileStage, setSettingsInitialMobileStage] = React.useState<MobileSettingsStage>('nav');
  // When set, the Changes surface opens directly into the per-file diff for this path.
  const [changesRequest, setChangesRequest] = React.useState<
    { diff: { path: string; staged: boolean; scope?: 'turn' } } | { commit: MobileChangesCommitRequest } | null
  >(null);
  const pendingChangesDiff = changesRequest && 'diff' in changesRequest ? changesRequest.diff : null;
  const pendingChangesCommit = changesRequest && 'commit' in changesRequest ? changesRequest.commit : null;
  const showCapacitorOnlyFeatures = React.useMemo(() => isCapacitorMobileApp(), []);

  const closeSurface = React.useCallback(() => {
    setActiveSurface(null);
    setOpenPlan(null);
  }, []);

  const openSurface = React.useCallback((surface: MobileSurface) => {
    setActiveSurface(surface);
  }, []);

  const closeWorkspace = React.useCallback(() => {
    setWorkspaceOpen(false);
  }, []);

  const openSettingsSurface = useMobileSettingsSurfaceOpener(setSettingsInitialMobileStage, openSurface);

  // Shared entry points still ask for the Settings dialog; the phone opens its surface instead.
  React.useEffect(
    () => connectMobileSettingsNavigation(MOBILE_SETTINGS_PAGES, openSettingsSurface),
    [openSettingsSurface],
  );

  // Tablet: sessions live in a persistent full-height left sidebar instead of
  // the phone's drawer. Everything else — the workspace drawer, the header, the
  // app-level surfaces — is shared with phones.
  //
  // A SIZE class, not a device check: an unfolded book foldable is a tablet
  // until it is folded shut, and the shell keeps running across that change.
  const { enabled: isTabletLayout, roomyForPanels } = useTabletLayout();
  const orientation = useOrientation();
  const isPortrait = orientation === 'portrait';
  const hasHardwareKeyboard = useHardwareKeyboard();
  const [sidebarOpen, setSidebarOpen] = React.useState(() => readTabletLayout().roomyForPanels);

  const toggleSidebar = React.useCallback(() => {
    setSidebarOpen((current: boolean) => !current);
  }, []);

  // Folding shut (or losing the room for a side-by-side layout) must not leave
  // a sidebar open over a phone-width screen.
  React.useEffect(() => {
    if (!isTabletLayout) setSidebarOpen(false);
  }, [isTabletLayout]);

  const openFilesSurface = React.useCallback(() => {
    setChangesRequest(null);
    setWorkspaceTab('files');
    setWorkspaceOpen(true);
  }, []);

  React.useEffect(() => subscribeOhpichamberEvents((event) => {
    if (event.type !== 'file-open-request') return;
    const directory = event.directory ?? useDirectoryStore.getState().currentDirectory;
    if (!directory) return;
    const showFile = () => {
      useUIStore.getState().openContextFile(directory, event.path);
      openFilesSurface();
    };
    const sessionId = event.sessionId;
    if (!sessionId) {
      showFile();
      return;
    }
    const readSession = async (id: string) => useGlobalSessionsStore.getState().entityById.get(id)
      ?? (await canonicalClient.getSession(id).catch(() => null))?.session ?? null;
    void sessionLineage(sessionId, readSession).then((lineage) => {
      const isViewed = () => {
        const { currentSessionId } = useSessionUIStore.getState();
        return currentSessionId === sessionId || lineage.some((session) => session.sessionId === currentSessionId);
      };
      if (isViewed()) {
        showFile();
        return;
      }
      const title = lineage[0]?.title;
      toast.info(fileNameOf(event.path), {
        id: `file-open-${sessionId}:${event.path}`,
        description: title
          ? t('chat.fileOpenRequest.toast.description', { session: title })
          : t('chat.fileOpenRequest.toast.descriptionUntitled'),
        action: {
          label: t('chat.fileOpenRequest.toast.openSession'),
          onClick: () => {
            useUIStore.getState().closeMainSurfaces();
            if (isTabletLayout) setSidebarOpen(true);
            else setSessionsSheetOpen(true);
            void useSessionUIStore.getState().setCurrentSession(sessionId, directory);
            closeSurface();
            // A folder waiting for the user's trust switches later or never, and
            // the drawer of the session still on screen must not get the file.
            if (isViewed()) showFile();
          },
        },
      });
    });
  }), [closeSurface, isTabletLayout, openFilesSurface, t]);

  const openChangesSurface = React.useCallback((diff: MobileChangesInitialDiff | null = null) => {
    setChangesRequest(diff ? { diff } : null);
    setWorkspaceTab('changes');
    setWorkspaceOpen(true);
  }, []);

  const { revealPages, openReceivedPage, closeReceivedPage } = useMobileDeepLinkHandlers({
    pagesVisible: workspaceOpen && workspaceTab === 'pages' && !activeSurface && !sessionsSheetOpen && !openPlan,
    isTabletLayout,
    setSidebarOpen,
    setSessionsSheetOpen,
    setWorkspaceTab,
    setWorkspaceOpen,
    openSurface,
    openFilesSurface,
    openChangesSurface,
    openSettingsSurface,
    closeSurface,
    closeWorkspace,
  });

  React.useEffect(() => connectMobileWorkspaceOpener((request) => {
    if (request.tab === 'pages') {
      revealPages(null);
      return;
    }
    if (request.tab === 'changes' && request.commit) {
      setChangesRequest({ commit: { scope: 'commit', directory: request.commit.directory } });
    }
    setWorkspaceTab(request.tab);
    setWorkspaceOpen(true);
  }), [revealPages]);

  const leftResize = useIpadSidebarResize('left', 'ohpichamber.ipad.leftSidebarWidth', IPAD_LEFT_SIDEBAR_WIDTH);
  const rightResize = useIpadSidebarResize(
    'right',
    'ohpichamber.ipad.rightSidebarWidth',
    IPAD_RIGHT_SIDEBAR_WIDTH,
    IPAD_WORKSPACE_SIDEBAR_MAX_WIDTH,
  );
  // The workspace becomes a real side panel only where the screen can host the
  // sidebar, the panel AND a readable chat at once. Everywhere else — a tablet
  // in portrait, and an unfolded foldable in EITHER orientation, since its long
  // side is barely wider than a tablet's short one — it stays the full-cover
  // drawer, which is the layout that actually works at that width.
  const workspaceAsPanel = roomyForPanels;
  const workspacePanelWidth = workspaceAsPanel && workspaceOpen ? rightResize.width : 0;
  const sidebarWidth = isTabletLayout && sidebarOpen ? leftResize.width : 0;

  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.style.setProperty('--oc-chat-inset-left', `${sidebarWidth}px`);
    root.style.setProperty('--oc-chat-inset-right', `${workspacePanelWidth}px`);
    return () => {
      root.style.removeProperty('--oc-chat-inset-left');
      root.style.removeProperty('--oc-chat-inset-right');
    };
  }, [sidebarWidth, workspacePanelWidth]);

  useChatWidthAttribute();

  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    const keep = isTabletLayout && (isPortrait || hasHardwareKeyboard);
    const root = document.documentElement;
    root.classList.toggle('oc-keep-draft-starters', keep);
    return () => root.classList.remove('oc-keep-draft-starters');
  }, [hasHardwareKeyboard, isTabletLayout, isPortrait]);

  const mobileActions = React.useMemo<MobileAppActions>(
    () => ({
      openChanges: ({ diffPath, staged, scope, turnId, sessionId, directory } = {}) => {
        openChangesSurface(diffPath ? { path: diffPath, staged: staged === true, scope, turnId, sessionId, directory } : null);
      },
      openFiles: () => openFilesSurface(),
      openPlan: setOpenPlan,
      openReceivedPage: revealPages,
      openSettings: () => openSettingsSurface('nav'),
      openSourceBoard: () => openSurface('board'),
    }),
    [openChangesSurface, openFilesSurface, openSettingsSurface, openSurface, revealPages],
  );
  const chatMainRef = React.useRef<HTMLElement>(null);
  useEdgeSwipe(chatMainRef, {
    onLeftEdgeSwipe: () => {
      if (isTabletLayout) setSidebarOpen(true);
      else setSessionsSheetOpen(true);
    },
    onRightEdgeSwipe: () => setWorkspaceOpen(true),
  });

  const { settingsBackRef, previewBackRef, parentSessionBackRef, registerSettingsBackHandler, registerPreviewBackHandler, registerParentSessionBack } = useMobileBackHandlers();
  const workspaceBackRef = React.useRef<(() => boolean) | null>(null);
  const registerWorkspaceBackHandler = React.useCallback((handler: (() => boolean) | null) => {
    workspaceBackRef.current = handler;
  }, []);

  const handleNativeBack = React.useCallback(() => {
    if (closeTopmostBackLayer()) {
      return true;
    }
    if (openReceivedPage) {
      closeReceivedPage();
      return true;
    }
    if (openPlan) {
      setOpenPlan(null);
      return true;
    }
    if (activeSurface === 'settings' && settingsBackRef.current?.()) {
      return true;
    }
    if (activeSurface) {
      closeSurface();
      return true;
    }
    if (workspaceOpen) {
      if (previewBackRef.current?.()) return true;
      if (workspaceBackRef.current?.()) return true;
      closeWorkspace();
      return true;
    }
    if (sessionsSheetOpen) {
      setSessionsSheetOpen(false);
      return true;
    }
    return false;
  }, [activeSurface, closeReceivedPage, closeSurface, closeWorkspace, openPlan, openReceivedPage, sessionsSheetOpen, workspaceOpen, settingsBackRef, previewBackRef]);

  useAndroidParentSessionBack(handleNativeBack, parentSessionBackRef);

  useMobileWebBackButton(handleNativeBack, Boolean(openPlan || openReceivedPage || activeSurface || workspaceOpen || sessionsSheetOpen));

  // Tablets pack the app-level pages (settings, instances, a plan) into a
  // centered dialog instead of covering the whole screen.
  const surfaceVariant = isTabletLayout ? 'dialog' as const : 'fullscreen' as const;

  // App-level footer of the sessions list — the same on a phone drawer and a
  // tablet sidebar: connected instance, settings and the app-level pages.
  const sessionsFooter = React.useMemo(
    () => ({
      instanceLabel: showCapacitorOnlyFeatures ? getAutoConnectTargetLabel() : null,
      onOpenInstances: showCapacitorOnlyFeatures ? () => openSurface('instances') : undefined,
      onOpenSettings: () => openSettingsSurface('nav'),
      onOpenUsage: () => openSurface('usage'),
      onOpenScheduled: () => openSurface('scheduled'),
      onOpenArchive: () => openSurface('archive'),
      onOpenSourceBoard: () => openSurface('board'),
    }),
    [openSettingsSurface, openSurface, showCapacitorOnlyFeatures],
  );

  const leaveScheduledTasks = React.useCallback((reason: ScheduledTasksLeaveReason) => {
    closeSurface();
    setSessionsSheetOpen(false);
    if (reason === 'file') openFilesSurface();
  }, [closeSurface, openFilesSurface]);

  const leaveSourceBoard = React.useCallback(() => {
    closeSurface();
    setSessionsSheetOpen(false);
  }, [closeSurface]);

  // An opened archived session replaces the page: back to the chat, the same
  // way picking a session from the list gives the space back.
  const leaveArchive = React.useCallback(() => {
    closeSurface();
    setSessionsSheetOpen(false);
    if (isTabletLayout && !roomyForPanels) setSidebarOpen(false);
  }, [closeSurface, isTabletLayout, roomyForPanels]);

  const reconnectBanner = reconnecting ? (
    <p role="status" className="shrink-0 border-b border-border/60 bg-muted/40 px-3 py-2 text-center typography-ui-label text-status-warning">
      {t('contextPanel.surface.status.reconnecting')}
    </p>
  ) : null;
  const workspaceCoversChat = workspaceOpen && !workspaceAsPanel;

  return (
    <DedicatedMobileAppProvider actions={mobileActions}>
      <div
        className="oc-mobile-app-shell main-content-safe-area flex h-[100dvh] flex-row bg-background text-foreground"
        data-page-scroll-lock="true"
      >
        {/* The notice lives inside the shell: its Providers action must also switch
            the app-level surface, or SettingsView never mounts on mobile. */}
        <LegacyDataNotice onOpenSettings={openSettingsSurface} />
        {/* iPad: persistent full-height sessions sidebar; the chat column and
            its header butt against it (iPadOS-style split layout). Always
            mounted so open/close animates width, same as the desktop Sidebar. */}
        {isTabletLayout ? (
          <aside
            ref={leftResize.asideRef}
            className={cn(
              // bg-background, not bg-sidebar: the session/worktree/project
              // rows are opaque bg-background (the swipe actions live under
              // them), so a tinted sidebar would show through as row-shaped
              // bands. Same surface as the phone drawer.
              'relative flex h-full shrink-0 flex-col overflow-hidden border-r border-border/70 bg-background will-change-[width] motion-reduce:transition-none',
              !sidebarOpen && 'border-r-0',
            )}
            style={{
              width: sidebarOpen ? leftResize.width : 0,
              minWidth: sidebarOpen ? leftResize.width : 0,
              maxWidth: sidebarOpen ? leftResize.width : 0,
              ['--oc-ipad-sidebar-width' as string]: `${leftResize.width}px`,
              overflowX: 'clip',
              paddingTop: 'var(--oc-safe-area-top, 0px)',
              transitionProperty: leftResize.isResizing ? 'none' : 'width, min-width, max-width',
              transitionDuration: '200ms',
              transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
            }}
            inert={!sidebarOpen}
            data-page-scroll-lock="true"
          >
            <div
              className={cn(
                'flex h-full shrink-0 flex-col transition-opacity duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
                leftResize.isResizing && 'pointer-events-none',
                !sidebarOpen && 'pointer-events-none select-none opacity-0',
              )}
              style={{ width: 'var(--oc-ipad-sidebar-width)', overflowX: 'hidden' }}
            >
              <ErrorBoundary>
                <MobileSessionsSheet
                  open
                  variant="sidebar"
                  onOpenChange={(value) => {
                    if (!value && !roomyForPanels) setSidebarOpen(false);
                  }}
                  footer={sessionsFooter}
                />
              </ErrorBoundary>
            </div>
            {sidebarOpen ? (
              <IpadSidebarResizeHandle
                side="left"
                isResizing={leftResize.isResizing}
                ariaLabel={t('sidebar.resize.leftPanelAria')}
                handleProps={leftResize.handleProps}
              />
            ) : null}
          </aside>
        ) : null}

        <div className="flex h-full min-w-0 flex-1 flex-col" data-page-scroll-lock="true">
          <MobileHeader
            onOpenSessions={() => (isTabletLayout ? toggleSidebar() : setSessionsSheetOpen(true))}
            onOpenWorkspace={() => setWorkspaceOpen(true)}
            compactTitle={isTabletLayout}
          />
          {workspaceCoversChat ? null : reconnectBanner}
          <main ref={chatMainRef} className="relative min-h-0 flex-1 overflow-hidden" data-page-scroll-lock="true">
            <div className="h-full w-full">
              <ErrorBoundary>
                <ChatView registerParentSessionBack={registerParentSessionBack} />
              </ErrorBoundary>
            </div>
            <ErrorBoundary><RunOverview /></ErrorBoundary>
          </main>
        </div>

        {!isTabletLayout ? (
          <MobileSessionsSheet
            open={sessionsSheetOpen}
            onOpenChange={setSessionsSheetOpen}
            footer={sessionsFooter}
          />
        ) : null}

        <aside
          ref={rightResize.asideRef}
          className={cn(
            'relative flex h-full shrink-0 flex-col overflow-hidden border-l border-border/70 bg-background will-change-[width] motion-reduce:transition-none',
            !workspacePanelWidth && 'border-l-0',
          )}
          style={{
            width: workspacePanelWidth,
            minWidth: workspacePanelWidth,
            maxWidth: workspacePanelWidth,
            ['--oc-ipad-sidebar-width' as string]: `${rightResize.width}px`,
            overflowX: 'clip',
            paddingTop: 'var(--oc-safe-area-top, 0px)',
            transitionProperty: rightResize.isResizing ? 'none' : 'width, min-width, max-width',
            transitionDuration: '200ms',
            transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
          }}
          inert={!workspacePanelWidth}
          data-page-scroll-lock="true"
        >
          <div
            className={cn(
              'flex h-full min-h-0 shrink-0 flex-col transition-opacity duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
              rightResize.isResizing && 'pointer-events-none',
              !workspacePanelWidth && 'pointer-events-none select-none opacity-0',
            )}
            style={{ width: 'var(--oc-ipad-sidebar-width)', overflowX: 'hidden' }}
          >
            <ErrorBoundary>
              <MobileWorkspaceDrawer
                open={workspaceOpen}
                closing={!workspaceOpen}
                onClose={closeWorkspace}
                registerBackHandler={registerWorkspaceBackHandler}
                tab={workspaceTab}
                onTabChange={setWorkspaceTab}
                registerPreviewBackHandler={registerPreviewBackHandler}
                pendingChangesDiff={pendingChangesDiff}
                pendingChangesCommit={pendingChangesCommit}
                onOpenPlan={setOpenPlan}
                onOpenReceivedPage={revealPages}
                variant={workspaceAsPanel ? 'panel' : 'drawer'}
                reconnectBanner={workspaceCoversChat ? reconnectBanner : null}
              />
            </ErrorBoundary>
          </div>
          {workspacePanelWidth ? (
            <IpadSidebarResizeHandle
              side="right"
              isResizing={rightResize.isResizing}
              ariaLabel={t('sidebar.resize.rightPanelAria')}
              handleProps={rightResize.handleProps}
            />
          ) : null}
        </aside>

        {openPlan ? (
          <MobileFullscreenSurface
            open
            variant={surfaceVariant}
            onClose={() => setOpenPlan(null)}
            ariaLabel={openPlan.title}
            title={openPlan.title}
          >
            <ErrorBoundary>
              <PlanView
                savedProjectPlan={{ projectRef: openPlan.projectRef, planId: openPlan.id }}
                onNavigatedToChat={() => {
                  closeSurface();
                  closeWorkspace();
                }}
              />
            </ErrorBoundary>
          </MobileFullscreenSurface>
        ) : null}

        {openReceivedPage ? (
          <MobileFullscreenSurface
            open
            variant={surfaceVariant}
            onClose={closeReceivedPage}
            ariaLabel={openReceivedPage.title}
            title={openReceivedPage.title}
          >
            <ErrorBoundary>
              <React.Suspense fallback={null}>
                <ReceivedPagePanel
                  key={openReceivedPage.receivedId}
                  receivedId={openReceivedPage.receivedId}
                  onAddedToChat={() => {
                    flushSync(() => {
                      closeReceivedPage();
                      closeWorkspace();
                    });
                    const pill = document.querySelector<HTMLElement>('[data-composer-morph-prompt="true"]');
                    if (pill) pill.click();
                    else focusChatInput();
                  }}
                />
              </React.Suspense>
            </ErrorBoundary>
          </MobileFullscreenSurface>
        ) : null}

        {activeSurface === 'instances' && showCapacitorOnlyFeatures ? (
          <MobileFullscreenSurface
            open
            variant={surfaceVariant}
            dialogAlign="app"
            onClose={closeSurface}
            ariaLabel={t('mobile.menu.instances')}
            title={t('mobile.menu.instances')}
          >
            <MobileInstancesSurface
              onConnect={closeSurface}
              onActiveConnectionDeleted={onActiveConnectionDeleted}
            />
          </MobileFullscreenSurface>
        ) : null}

        {activeSurface === 'settings' ? (
          <MobileSettingsSurface
            variant={surfaceVariant}
            initialMobileStage={settingsInitialMobileStage}
            registerBackHandler={registerSettingsBackHandler}
            onClose={closeSurface}
          />
        ) : null}

        {activeSurface === 'usage' ? (
          <MobileFullscreenSurface
            open
            variant={surfaceVariant}
            dialogAlign="app"
            onClose={closeSurface}
            ariaLabel={t('usageStats.title')}
            title={t('usageStats.title')}
          >
            <ErrorBoundary>
              <UsageStatsView />
            </ErrorBoundary>
          </MobileFullscreenSurface>
        ) : null}

        {activeSurface === 'scheduled' ? (
          <MobileFullscreenSurface
            open
            variant={surfaceVariant}
            dialogAlign="app"
            onClose={closeSurface}
            ariaLabel={t('sessions.scheduledTasks.dialog.title')}
            title={t('sessions.scheduledTasks.dialog.title')}
          >
            <ErrorBoundary>
              <ScheduledTasksView layout="mobile" onLeave={leaveScheduledTasks} />
            </ErrorBoundary>
          </MobileFullscreenSurface>
        ) : null}

        {activeSurface === 'board' ? (
          <MobileFullscreenSurface
            open
            variant={surfaceVariant}
            dialogAlign="app"
            onClose={closeSurface}
            ariaLabel={t('sourceBoard.title')}
            title={t('sourceBoard.title')}
          >
            <ErrorBoundary>
              <MobileSourceBoard onLeave={leaveSourceBoard} onClose={closeSurface} />
            </ErrorBoundary>
          </MobileFullscreenSurface>
        ) : null}

        {activeSurface === 'archive' ? (
          <MobileFullscreenSurface
            open
            variant={surfaceVariant}
            dialogAlign="app"
            onClose={closeSurface}
            ariaLabel={t('sessions.archivePage.title')}
            title={t('sessions.archivePage.title')}
          >
            <ErrorBoundary>
              <ArchiveSessionsView layout="mobile" onLeave={leaveArchive} />
            </ErrorBoundary>
          </MobileFullscreenSurface>
        ) : null}

      </div>
    </DedicatedMobileAppProvider>
  );
};

function MobileAppContent(props: MobileAppLifecycleProps) {
  const { t } = useI18n();
  const app = useMobileAppLifecycle(props);

  if (app.stage === 'splash') {
    return (
      <main className="relative flex min-h-dvh items-center justify-center bg-[var(--splash-background,var(--surface-background))] text-foreground">
        <OhPiChamberLogo width={120} height={120} isAnimated variant="splash" />
        {app.label ? (
          <div className="absolute inset-x-0 top-[calc(50%+84px)] flex flex-col items-center gap-0.5 px-6 text-center">
            <p className="text-muted-foreground">{t('mobile.connect.splash.connectingTo')}</p>
            <p className="text-foreground">
              {app.label}
              <BusyDots />
            </p>
          </div>
        ) : null}
      </main>
    );
  }

  if (app.stage === 'welcome') {
    return <MobileConnectionWelcome onConnected={props.onConnectionChanged} notice={app.notice} />;
  }

  if (app.stage === 'recovery') {
    if (app.disconnect) {
      return (
        <main className="flex min-h-dvh items-center justify-center bg-[var(--splash-background,var(--surface-background))] px-6 text-center text-foreground">
          <div className="flex max-w-sm flex-col items-center gap-4">
            <OhPiChamberLogo width={120} height={120} isAnimated={false} variant="splash" />
            <div className="space-y-2">
              <h1 className="typography-h3 text-foreground">{t('sessionAuth.error.networkTitle')}</h1>
              <p className="text-muted-foreground">{t('mobile.connect.recovery.description')}</p>
            </div>
            <Button type="button" variant="outline" onClick={app.disconnect}>
              {t('mobile.connect.cancelPassword')}
            </Button>
          </div>
        </main>
      );
    }
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background px-6 text-center text-foreground">
        <div className="max-w-sm space-y-3">
          <h1 className="typography-h3 text-foreground">{t('sessionAuth.error.networkTitle')}</h1>
          <p className="text-muted-foreground">{t('sessionAuth.error.networkDescription')}</p>
        </div>
      </main>
    );
  }

  return (
    <ErrorBoundary>
      <SyncProvider key={app.runtimeEndpointEpoch} directory={app.currentDirectory || ''}>
        <RuntimeAPIProvider apis={props.apis}>
          <TooltipProvider delayDuration={300} skipDelayDuration={150}>
            <div className="h-full bg-background text-foreground">
              {/* Cold-launch continuity: keep the boot logo up over the shell
                  until the last-session restore decides between session and
                  draft — otherwise the auto-opened draft flashes first. The
                  shell (and sync) still mounts and warms up underneath. */}
              <AppStartupOverlay ready={app.startupReady} animated />
              <SyncAppEffects backgroundWorkEnabled={app.isInitialized} />
              <MobileShell reconnecting={app.showReconnectBanner} onActiveConnectionDeleted={app.onActiveConnectionDeleted} />
              <AppLinkConfirmDialog />
              <SharedTrustConfirmDialog />
            </div>
          </TooltipProvider>
        </RuntimeAPIProvider>
      </SyncProvider>
    </ErrorBoundary>
  );
}

function NativeMobileApp(props: MobileAppLifecycleProps) {
  const { onPairing, pairingConfirmation } = useMobilePairingConfirmation(props.onConnectionChanged);
  return <>
    <MobileAppContent {...props} onPairing={onPairing} />
    {pairingConfirmation}
  </>;
}

export function MobileApp(props: MobileAppProps) {
  const [connectionEpoch, onConnectionChanged] = React.useReducer((epoch: number) => epoch + 1, 0);
  const Root = isCapacitorMobileApp() ? NativeMobileApp : MobileAppContent;
  return <>
    <Root {...props} connectionEpoch={connectionEpoch} onConnectionChanged={onConnectionChanged} />
    <MobileToaster />
  </>;
}
