import React from 'react';
import { formatShortcutForDisplay, getEffectiveShortcutCombo } from '@/lib/shortcuts';
import { TooltipLabelWithShortcut } from '@/components/ui/action-toolbar';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useUIStore } from '@/stores/useUIStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { streamPerfCount } from '@/stores/utils/streamDebug';
import { WindowsWindowControls } from '@/components/desktop/WindowsWindowControls';
import { cn } from '@/lib/utils';
import { SessionSwitcherDropdown } from '@/components/session/SessionSwitcherDropdown';
import { SessionTabsStrip } from './SessionTabsStrip';
import { HeaderContextUsage } from './HeaderContextUsage';
import { HeaderProjectControls } from './HeaderProjectControls';
import { HeaderTerminalAction } from './HeaderTerminalAction';
import { Icon } from "@/components/icon/Icon";
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { dropdownTriggerVariants } from '@/components/ui/dropdown-trigger';
import { useMultiRunTitle } from '@/lib/multirun/useMultiRuns';
import { titlebarControlsWidthReaderRef } from './titlebarControlsWidth';
import { useLayoutAnimationMs } from '@/hooks/useLayoutAnimationMs';
import { LAYOUT_ANIMATION_EASING } from '@/lib/layoutAnimation';
import { useHeaderChrome } from './useHeaderChrome';
import { useHeaderSession } from './useHeaderSession';
import { HEADER_ACTION_CLASS, useHeaderSessionActions } from './useHeaderSessionActions';

const DESKTOP_HEADER_ICON_BUTTON_CLASS = cn(buttonVariants({ variant: 'ghost', size: 'xs' }), HEADER_ACTION_CLASS);

export const Header: React.FC = () => {
  streamPerfCount('ui.header.render');
  const { t } = useI18n();
  const isSidebarOpen = useUIStore((state) => state.isSidebarOpen);
  const layoutAnimationMs = useLayoutAnimationMs();
  const sessionTabsEnabled = useUIStore((state) => state.sessionTabsEnabled);

  const session = useHeaderSession(t);
  const {
    currentSessionId,
    currentSessionTitle,
    isNewSessionDraftOpen,
    activeProjectLabel,
    currentBranchLabel,
    isCurrentSessionAiRenaming,
    worktreeBadgeKind,
    worktreeBadge,
    showHeaderMetaRow,
    openDirectory,
    handleOpenCurrentMiniChat,
  } = session;
  const {
    isMobile,
    headerRef,
    hasElectronDesktopIPC,
    windowControlsSide,
    endEdgeOwnedByInWindowControls,
    headerInsetSpacerWidth,
    headerControlsSpacerWidth,
    macosHeaderSizeClass,
    headerChromeStyle,
    handleDragStart,
  } = useHeaderChrome(isSidebarOpen);

  const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
  const workStatusPanelEnabled = useUIStore((state) => state.workStatusPanelEnabled);
  const setWorkStatusPanelEnabled = useUIStore((state) => state.setWorkStatusPanelEnabled);
  const workStatusPanelFits = useUIStore((state) => state.workStatusPanelFits);
  const workStatusOverlayOpen = useUIStore((state) => state.workStatusOverlayOpen);
  const setWorkStatusOverlayOpen = useUIStore((state) => state.setWorkStatusOverlayOpen);

  const workStatusPanelShownInline = workStatusPanelEnabled && workStatusPanelFits;
  const workStatusToggleActive = workStatusPanelShownInline || workStatusOverlayOpen;
  const handleWorkStatusToggle = React.useCallback(() => {
    if (workStatusPanelEnabled && !workStatusPanelFits) {
      setWorkStatusOverlayOpen(!workStatusOverlayOpen);
      return;
    }
    setWorkStatusPanelEnabled(!workStatusPanelEnabled);
  }, [setWorkStatusOverlayOpen, setWorkStatusPanelEnabled, workStatusOverlayOpen, workStatusPanelEnabled, workStatusPanelFits]);

  const {
    headerRenameForm,
    renderHeaderSessionMenu,
    isRenamingHeaderSession,
    menuReturnsFocus,
    onMenuOpenChangeComplete,
    renderSessionTabMenu,
    moveDialog,
    exportDialog,
    deleteDialog,
  } = useHeaderSessionActions({ session, isMobile, sessionTabsEnabled, t });

  const isScheduledSurfaceOpen = useUIStore((state) => state.isScheduledTasksDialogOpen);
  const isArchiveSurfaceOpen = useUIStore((state) => state.isArchivePageOpen);
  const isIntegrationsCatalogSurfaceOpen = useUIStore((state) => state.isIntegrationsCatalogOpen);
  const isUsageStatsSurfaceOpen = useUIStore((state) => state.isUsageStatsPageOpen);
  const isSourceBoardSurfaceOpen = useUIStore((state) => state.isSourceBoardOpen);
  const isOverviewSurfaceOpen = useUIStore((state) => state.isOverviewOpen);
  const worktreesSurfaceProjectId = useUIStore((state) => state.worktreesPageProjectId);
  const runOverviewKey = useUIStore((state) => state.runOverviewKey);
  const overviewRunTitle = useMultiRunTitle(runOverviewKey);
  const surfaceProjectLabel = useProjectsStore((state) => {
    if (!worktreesSurfaceProjectId) return null;
    const project = state.projects.find((entry) => entry.id === worktreesSurfaceProjectId);
    return project?.label?.trim() || project?.path?.split('/').pop() || null;
  });
  const activeSurfaceHeader = React.useMemo<{ title: string; subtitle: string | null } | null>(() => {
    if (isScheduledSurfaceOpen) {
      return { title: t('sessions.scheduledTasks.dialog.title'), subtitle: null };
    }
    if (isArchiveSurfaceOpen) {
      return { title: t('sessions.archivePage.title'), subtitle: null };
    }
    if (isIntegrationsCatalogSurfaceOpen) {
      return { title: t('integrationsCatalog.page.title'), subtitle: null };
    }
    if (isUsageStatsSurfaceOpen) {
      return { title: t('usageStats.title'), subtitle: null };
    }
    if (isSourceBoardSurfaceOpen) {
      return { title: t('sourceBoard.title'), subtitle: null };
    }
    if (isOverviewSurfaceOpen) {
      return { title: t('overview.title'), subtitle: null };
    }
    if (worktreesSurfaceProjectId) {
      return {
        title: t('sessions.worktreesPage.title', { project: surfaceProjectLabel ?? '' }),
        subtitle: null,
      };
    }
    if (runOverviewKey) {
      return { title: overviewRunTitle ?? t('multirun.overview.headerTitle'), subtitle: t('multirun.overview.headerTitle') };
    }
    return null;
  }, [isArchiveSurfaceOpen, isIntegrationsCatalogSurfaceOpen, overviewRunTitle, runOverviewKey, isScheduledSurfaceOpen, isSourceBoardSurfaceOpen, isOverviewSurfaceOpen, isUsageStatsSurfaceOpen, surfaceProjectLabel, t, worktreesSurfaceProjectId]);

  const showMiniChatHeaderAction = hasElectronDesktopIPC && (isNewSessionDraftOpen || Boolean(currentSessionId));

  const renderDesktop = () => (
    <div
      onMouseDown={handleDragStart}
      className={cn(
        'app-region-drag relative flex h-12 select-none items-center',
        endEdgeOwnedByInWindowControls ? 'pe-0' : 'pe-2.5',
        macosHeaderSizeClass
      )}
      style={headerChromeStyle}
      role="tablist"
      aria-label={t('header.navigation.mainAria')}
    >
      <div
        aria-hidden
        className="shrink-0 self-stretch transition-[width] motion-reduce:transition-none"
        style={{ width: headerInsetSpacerWidth, transitionDuration: `${layoutAnimationMs}ms`, transitionTimingFunction: LAYOUT_ANIMATION_EASING }}
      />
      <div
        ref={titlebarControlsWidthReaderRef}
        aria-hidden
        className="app-region-no-drag shrink-0 self-stretch transition-[width] motion-reduce:transition-none"
        style={{ width: headerControlsSpacerWidth, transitionDuration: `${layoutAnimationMs}ms`, transitionTimingFunction: LAYOUT_ANIMATION_EASING }}
      />
      <div className="flex min-w-0 flex-1 items-center">
        {activeSurfaceHeader ? (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="xs"
                  className={cn(HEADER_ACTION_CLASS, 'me-1')}
                  aria-label={t('header.mainSurface.backToChat')}
                  onClick={() => useUIStore.getState().closeMainSurfaces()}
                >
                  <Icon name="arrow-left" className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('header.mainSurface.backToChat')}</TooltipContent>
            </Tooltip>
            <div className="me-3 flex min-w-0 flex-col items-start px-1 py-0.5 -my-0.5 text-start">
              <span className="truncate typography-ui-label text-[0.875rem] font-normal leading-tight text-foreground max-w-full">
                {activeSurfaceHeader.title}
              </span>
              {activeSurfaceHeader.subtitle ? (
                <span className="truncate typography-micro text-[0.65625rem] font-normal leading-tight text-muted-foreground max-w-full">
                  {activeSurfaceHeader.subtitle}
                </span>
              ) : null}
            </div>
          </>
        ) : !sessionTabsEnabled ? (
          <div className="app-region-no-drag me-3 flex min-w-0 max-w-full items-center gap-0.5 py-0.5 -my-0.5 text-start">
            {isCurrentSessionAiRenaming ? <Icon name="loader-4" className="me-1 size-3 shrink-0 animate-spin text-primary" aria-label={t('sessions.aiRename.generating')} /> : null}
            {!isSidebarOpen ? (
              <Tooltip>
                <SessionSwitcherDropdown align="start">
                  <TooltipTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className={dropdownTriggerVariants()}
                      aria-label={t('sessions.switcher.openAria')}
                    >
                      <Icon name="history" className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                </SessionSwitcherDropdown>
                <TooltipContent side="bottom"><TooltipLabelWithShortcut label={t('sessions.switcher.openAria')} shortcut={formatShortcutForDisplay(getEffectiveShortcutCombo('open_session_list', shortcutOverrides), '')} /></TooltipContent>
              </Tooltip>
            ) : null}
            <div className="flex min-w-0 flex-col justify-center px-1">
              {headerRenameForm ?? (isNewSessionDraftOpen ? null : (
                <span dir="auto" className="oc-ui-start-align truncate typography-ui-label text-[0.875rem] font-normal leading-tight text-foreground max-w-full">
                  {currentSessionTitle}
                </span>
              ))}
              {showHeaderMetaRow ? (
                <span className={cn(
                  'flex min-w-0 max-w-full items-center gap-1.5 truncate font-normal leading-tight',
                  isNewSessionDraftOpen
                    ? 'typography-ui-label text-[0.875rem] text-foreground'
                    : 'typography-micro text-[0.65625rem] text-muted-foreground',
                )}>
                  {activeProjectLabel ? <span dir="auto" className="truncate">{activeProjectLabel}</span> : null}
                  {currentBranchLabel ? (
                    <span className="inline-flex min-w-0 items-center gap-0.5">
                      <Icon name="git-branch" className={cn('flex-shrink-0 text-muted-foreground', isNewSessionDraftOpen ? 'h-3.5 w-3.5' : 'h-3 w-3')} />
                      <span dir="ltr" className={cn('truncate', isNewSessionDraftOpen && 'text-muted-foreground')}>{currentBranchLabel}</span>
                    </span>
                  ) : null}
                  {!isNewSessionDraftOpen && worktreeBadgeKind ? (
                    <span className={cn(
                      "inline-flex min-w-0 items-center gap-0.5",
                      worktreeBadgeKind === 'attention' || worktreeBadgeKind === 'invalid' || worktreeBadgeKind === 'missing' ? 'text-status-warning' : 'text-muted-foreground'
                    )}>
                      <Icon name="alert" className="h-3 w-3 flex-shrink-0" />
                      <span className="truncate">{worktreeBadge}</span>
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>
            <div className="shrink-0">
              {renderHeaderSessionMenu()}
            </div>
          </div>
        ) : (
          <div className="flex h-full min-w-0 flex-1 items-center gap-0.5 text-start">
            <SessionTabsStrip
              renderMenu={renderSessionTabMenu}
              suppressActiveTabControls={isRenamingHeaderSession}
              menuReturnsFocus={menuReturnsFocus}
              onMenuOpenChangeComplete={onMenuOpenChangeComplete}
            >
              <div className="flex min-w-0 flex-col justify-center">
                {headerRenameForm ?? (
                  <span dir="auto" className="block overflow-hidden whitespace-nowrap oc-ui-start-align text-[0.8125rem] font-medium leading-4 text-foreground max-w-full">
                    {isNewSessionDraftOpen ? t('sessions.switcher.draftTitle') : currentSessionTitle}
                  </span>
                )}
              </div>
            </SessionTabsStrip>
          </div>
        )}

        {activeSurfaceHeader || !sessionTabsEnabled ? <div className="flex-1" /> : null}

        <div className="flex shrink-0 items-center gap-2">
          {!activeSurfaceHeader ? (
            <>
              <HeaderContextUsage buttonClassName={DESKTOP_HEADER_ICON_BUTTON_CLASS} />
              <HeaderTerminalAction directory={openDirectory} className="pe-1" />
              <HeaderProjectControls buttonClassName={DESKTOP_HEADER_ICON_BUTTON_CLASS} />
            </>
          ) : null}
          {showMiniChatHeaderAction ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={isNewSessionDraftOpen ? t('header.actions.newMiniChatAria') : t('header.actions.openSessionMiniChatAria')}
                  onClick={handleOpenCurrentMiniChat}
                  className={HEADER_ACTION_CLASS}
                >
                  <Icon name="picture-in-picture-2" className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <TooltipLabelWithShortcut label={isNewSessionDraftOpen ? t('header.actions.newMiniChat') : t('header.actions.openSessionMiniChat')} shortcut={isNewSessionDraftOpen ? formatShortcutForDisplay(getEffectiveShortcutCombo('new_mini_chat', shortcutOverrides), '') : undefined} />
              </TooltipContent>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                data-work-status-toggle="true"
                aria-pressed={workStatusToggleActive}
                aria-label={t('header.workStatusPanel.toggleAria')}
                onClick={handleWorkStatusToggle}
                className={cn(
                  HEADER_ACTION_CLASS,
                  workStatusToggleActive && 'oc-selected text-interactive-selection-foreground hover:text-interactive-selection-foreground',
                )}
              >
                <Icon name="panel-card" className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {workStatusPanelEnabled && !workStatusPanelFits
                ? (workStatusOverlayOpen
                  ? t('header.workStatusPanel.hide')
                  : t('header.workStatusPanel.showOverlay'))
                : workStatusPanelEnabled
                  ? t('header.workStatusPanel.hide')
                  : t('header.workStatusPanel.show')}
            </TooltipContent>
          </Tooltip>

          <WindowsWindowControls visible={endEdgeOwnedByInWindowControls} position={windowControlsSide} />
        </div>
      </div>
    </div>
  );

  const headerClassName = 'header-safe-area relative z-10 bg-background';

  return (
    <>
      <header
        ref={headerRef}
        className={headerClassName}
        style={{ ['--padding-scale' as string]: '1' } as React.CSSProperties}
      >
        {renderDesktop()}
      </header>
      {moveDialog}
      {exportDialog}
      {deleteDialog}
    </>
  );
};
