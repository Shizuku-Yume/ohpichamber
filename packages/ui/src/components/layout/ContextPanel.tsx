import type { FileTabSelectionGuard } from '@/components/views/files/fileTabSelectionGuard';
import { hasFileDraft } from '@/components/views/files/view/useFileSaving';
import type { FileTabCloseGuard } from '@/components/views/FilesView';
import React from 'react';
import { ReceivedPagesTab } from '@/components/chat/sharePages/received/ReceivedPagesTab';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { PullRequestView } from '@/components/views/PullRequestView';
import { TrackerItemView } from '@/components/views/TrackerItemView';
import { ProjectContextPanel } from './RightSidebarTabs';
import { WorkflowsPanel } from '@/components/chat/workflows/WorkflowsPanel';
import { SubagentsPanel } from '@/components/chat/subagents/SubagentsPanel';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';
import { useUIStore, type ContextPanelMode } from '@/stores/useUIStore';
import { useContextZoneCloseAction } from './useContextZoneCloseAction';
import { ContextPanelContent } from './ContextSidebarTab';
import { Icon } from '@/components/icon/Icon';
import { LAYOUT_ANIMATION_EASING } from '@/lib/layoutAnimation';
import { setWorkStatusHost, useRightSlotStore } from './rightSlot';
import { ContextPanelHeaderSlotProvider } from './contextPanelHeaderSlot';
import { CLOSED_ZONE_VIEW, getZoneView, isZoneShown, resolveZoneActiveTab, type ContextZone } from '@/lib/workspace/zones';
import { useClosingZoneTab } from './useClosingZoneTab';
import { setZoneBody, setZoneHeaderSlot } from './zoneHosts';
import { useOpenUntilSettled, useOpenWhenSettled } from './useOpenUntilSettled';
import { isZoneExposed } from './zoneInteractiveContext';
import { DockedPanelSurfaceContext } from '@/hooks/usePageColors';
import { ContextZoneWindowButtons } from './ContextZoneWindowButtons';
import { useContextPanelSize } from './useContextPanelSize';
import { getModeLabel, useContextPanelTabs } from './useContextPanelTabs';
import { useContextPanelTabActions } from './useContextPanelTabActions';

const normalizeDirectoryKey = (value: string): string => {
  if (!value) return '';

  const raw = value.replace(/\\/g, '/');
  const hadUncPrefix = raw.startsWith('//');
  let normalized = raw.replace(/\/+$/g, '');
  normalized = normalized.replace(/\/+/g, '/');

  if (hadUncPrefix && !normalized.startsWith('//')) {
    normalized = `/${normalized}`;
  }

  if (normalized === '') {
    return raw.startsWith('/') ? '/' : '';
  }

  return normalized;
};

const isRemountedSurface = (mode: ContextPanelMode): boolean => (
  mode === 'context' || mode === 'pr' || mode === 'notes' || mode === 'workflows'
);

export const ContextPanel: React.FC<{ zone?: ContextZone; variant?: 'center' | 'side'; fileTabCloseGuard: React.RefObject<FileTabCloseGuard | null>; fileTabSelectionGuard: React.RefObject<FileTabSelectionGuard | null> }> = ({ zone = 'right', variant, fileTabCloseGuard, fileTabSelectionGuard }) => {
  const isVertical = zone === 'bottom';
  const { t } = useI18n();
  const effectiveDirectory = useEffectiveDirectory() ?? '';
  const directoryKey = React.useMemo(() => normalizeDirectoryKey(effectiveDirectory), [effectiveDirectory]);

  const panelState = useUIStore((state) => (directoryKey ? state.contextPanelByDirectory[directoryKey] : undefined));
  const placement = useUIStore((state) => state.contextSurfaceZones);
  const pinContextPanelTab = useUIStore((state) => state.pinContextPanelTab);
  const toggleContextPanelExpanded = useUIStore((state) => state.toggleContextPanelExpanded);
  const reorderContextPanelTabs = useUIStore((state) => state.reorderContextPanelTabs);
  const contextEditorTreeVisible = useUIStore((state) => state.contextEditorTreeVisible);
  const toggleContextEditorTree = useUIStore((state) => state.toggleContextEditorTree);
  const contextEditorVisible = useUIStore((state) => state.contextEditorVisible);
  const toggleContextEditor = useUIStore((state) => state.toggleContextEditor);
  const fileTreeSide = useUIStore((state) => state.fileTreeSide);
  const openNewContextBrowserTab = useUIStore((state) => state.openNewContextBrowserTab);
  const [headerSlotEl, setHeaderSlotEl] = React.useState<HTMLDivElement | null>(null);
  const registerHeaderSlot = React.useCallback((element: HTMLDivElement | null) => {
    setHeaderSlotEl(element);
    setZoneHeaderSlot(zone, element);
  }, [zone]);
  const registerBody = React.useCallback((element: HTMLDivElement | null) => {
    setZoneBody(zone, element);
  }, [zone]);

  const tabs = React.useMemo(() => panelState?.tabs ?? [], [panelState?.tabs]);
  const storedActiveTab = panelState ? resolveZoneActiveTab(panelState, placement, zone) : null;
  const zoneView = panelState ? getZoneView(panelState, zone) : CLOSED_ZONE_VIEW;
  const workStatusReserved = useRightSlotStore((state) => state.workStatusReserved);
  const chatCovered = useRightSlotStore((state) => state.chatCovered);
  const coveredByPage = zone === 'bottom' && chatCovered;
  const isOpen = Boolean(zoneView.isOpen && storedActiveTab) && !coveredByPage;
  const activeTab = useClosingZoneTab(storedActiveTab, isOpen);
  const hasOpenEditorFile = React.useMemo(
    () => tabs.some((tab) => tab.mode === 'file' && tab.targetPath),
    [tabs],
  );
  const showsEditor = hasOpenEditorFile && (contextEditorVisible || !contextEditorTreeVisible);
  const isTreeOnly = !isVertical && activeTab?.mode === 'file' && !showsEditor;
  const isExpanded = Boolean(isOpen && zoneView.expanded && !isTreeOnly && !variant);

  const {
    panelRef, cardRef, geometry, size, slotSize, cardSize, panelOffset, cardBesidePanel,
    handleResizeStart, isResizing, coverChanged, layoutAnimationMs,
  } = useContextPanelSize({ zone, directoryKey, isOpen, isTreeOnly, isExpanded, workStatusReserved, chatCovered });

  const focusSinkRef = React.useRef<HTMLDivElement | null>(null);
  const wasOpenRef = React.useRef(false);

  React.useEffect(() => {
    if (!isOpen || wasOpenRef.current) {
      wasOpenRef.current = isOpen;
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      focusSinkRef.current?.focus({ preventScroll: true });
    });

    wasOpenRef.current = true;
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  const panelTabs = { tabs, activeTab, directoryKey, effectiveDirectory, isOpen };
  const { tabT, isMultiInstanceMode, tabItems, activeIcon } = useContextPanelTabs(panelTabs);
  const {
    setActiveContextPanelTab, isFileTabActive, requestCloseTabs, renderTabContextMenu, handleTabDragOut, setHeaderEl,
  } = useContextPanelTabActions({
    ...panelTabs, zone, tabT, showsEditor, isMultiInstanceMode, panelRef, fileTabCloseGuard,
  });
  const { label: closeButtonLabel, onClose: handleClose } = useContextZoneCloseAction(directoryKey, zone, panelState, placement, getModeLabel, tabT);

  const handleToggleExpanded = React.useCallback(() => {
    if (!directoryKey) {
      return;
    }
    toggleContextPanelExpanded(directoryKey, zone);
  }, [directoryKey, toggleContextPanelExpanded, zone]);

  const activeNonChatContent = activeTab?.mode === 'context'
    ? <ContextPanelHeaderSlotProvider value={headerSlotEl}><ContextPanelContent /></ContextPanelHeaderSlotProvider>
    : activeTab?.mode === 'pr'
      ? (activeTab.targetPath
        ? (
          <TrackerItemView
            key={activeTab.id}
            url={activeTab.targetPath}
            directory={activeTab.targetDirectory ?? effectiveDirectory}
            panelDirectory={effectiveDirectory}
            tabId={activeTab.id}
            foreign={Boolean(activeTab.targetDirectory)}
            visible={isOpen}
          />
        )
        : <PullRequestView />)
      : activeTab?.mode === 'notes'
        ? <ContextPanelHeaderSlotProvider value={headerSlotEl}><ProjectContextPanel visible={isOpen} /></ContextPanelHeaderSlotProvider>
        : activeTab?.mode === 'workflows'
          ? <ContextPanelHeaderSlotProvider value={headerSlotEl}><WorkflowsPanel directory={effectiveDirectory || null} /></ContextPanelHeaderSlotProvider>
          : activeTab?.mode === 'pages' && !activeTab.targetPath
            ? <ReceivedPagesTab />
            : null;

  const header = (
    <header
      ref={setHeaderEl}
      className="group/panel-header flex min-h-10 select-none items-stretch border-b border-border"
    >
      {isMultiInstanceMode ? (
        <SortableTabsStrip
          items={tabItems}
          activeId={activeTab?.id ?? null}
          onSelect={(tabID) => {
            if (!directoryKey) {
              return;
            }
            const select = () => setActiveContextPanelTab(directoryKey, tabID);
            const target = useUIStore.getState().contextPanelByDirectory[directoryKey]?.tabs.find((tab) => tab.id === tabID);
            const guard = fileTabSelectionGuard.current;
            const kept = activeTab?.mode === 'file' && activeTab.targetPath && hasFileDraft(effectiveDirectory, activeTab.targetPath);
            if (guard && !kept) {
              guard(directoryKey, target?.mode === 'file' ? target.targetPath ?? null : null, select);
            } else {
              select();
            }
          }}
          onClose={(tabID) => requestCloseTabs([tabID])}
          onReorder={(activeTabID, overTabID) => {
            if (!directoryKey) {
              return;
            }
            reorderContextPanelTabs(directoryKey, activeTabID, overTabID);
          }}
          onDoubleClickTab={(tabID) => {
            if (directoryKey) pinContextPanelTab(directoryKey, tabID);
          }}
          layoutMode="scrollable"
          scrollWithWheel={isFileTabActive}
          variant="default"
          tabContextMenu={renderTabContextMenu}
          onTabDragOut={handleTabDragOut}
        />
      ) : (
        <>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 px-3 group-has-[[data-context-panel-toolbar]]/panel-header:hidden">
            {activeIcon}
            <span className="truncate typography-ui-label text-foreground">
              {activeTab ? getModeLabel(activeTab.mode, tabT) : null}
            </span>
          </div>
          <div ref={registerHeaderSlot} className="flex min-w-0 flex-1 items-stretch ps-1.5 empty:hidden" />
        </>
      )}
      <div className="flex h-10 shrink-0 items-center gap-1 self-start px-1.5">
        {activeTab?.mode === 'browser' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (!directoryKey) return;
                  openNewContextBrowserTab(directoryKey);
                }}
                className="h-7 w-7 p-0"
                aria-label={t('contextPanel.browser.newTab')}
              >
                <Icon name="add" className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>{t('contextPanel.browser.newTab')}</TooltipContent>
          </Tooltip>
        ) : null}
        {isFileTabActive ? (['left', 'right'] as const).map((side) => {
          const isTree = side === fileTreeSide;
          if (!isTree && !hasOpenEditorFile) return null;
          const label = isTree ? t('contextRail.editorTree.toggle') : t('contextRail.editor.toggle');
          const shown = isTree ? contextEditorTreeVisible : showsEditor;
          const tooltip = isTree
            ? t(shown ? 'contextTooltips.panel.hideFileTree' : 'contextTooltips.panel.showFileTree')
            : t(shown ? 'contextTooltips.panel.hideFileEditor' : 'contextTooltips.panel.showFileEditor');
          return (
            <Tooltip key={side}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={isTree ? toggleContextEditorTree : toggleContextEditor}
                  className="h-7 w-7 p-0"
                  aria-label={label}
                  aria-pressed={shown}
                >
                  <Icon name={side === 'left' ? 'layout-left' : 'layout-right'} className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>{tooltip}</TooltipContent>
            </Tooltip>
          );
        }) : null}
        <ContextZoneWindowButtons expandable={!isTreeOnly && !variant} expanded={isExpanded} onToggleExpanded={handleToggleExpanded} />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClose}
              className="h-7 w-7 p-0"
              aria-label={closeButtonLabel}
            >
              <Icon name="close" className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>{closeButtonLabel}</TooltipContent>
        </Tooltip>
      </div>
    </header>
  );

  const leftZoneShown = zone === 'bottom' && isZoneShown(panelState, placement, 'left');
  const rightSlotFilled = zone === 'bottom' && ((workStatusReserved && !chatCovered) || isZoneShown(panelState, placement, 'right'));

  const contentHidden = !isZoneExposed(isOpen, useOpenWhenSettled(isOpen), activeTab?.mode);
  const contentShown = useOpenUntilSettled(isOpen);
  const panelStyle: React.CSSProperties = {
    ...(variant === 'center' ? null : isVertical
      ? { height: slotSize, maxHeight: '100%' }
      : { width: slotSize, maxWidth: '100%' }),
    transitionDuration: coverChanged || isResizing ? '0ms' : `${layoutAnimationMs}ms`,
    transitionTimingFunction: LAYOUT_ANIMATION_EASING,
  };

  return (
    <aside
      ref={panelRef}
      data-context-panel="true"
      data-context-zone={zone}
      data-right-slot={zone === 'right' ? '' : undefined}
      data-context-panel-open={isOpen ? 'true' : 'false'}
      data-zone-size={size}
      tabIndex={-1}
      className={cn(
        // external: https://developer.mozilla.org/en-US/docs/Web/CSS/overflow A hidden axis also makes clip on the other axis compute to hidden.
        'flex min-h-0 flex-col overflow-clip bg-background',
        'isolate',
        variant === 'center' ? 'relative min-h-0 w-full flex-1' : isVertical ? 'relative w-full flex-shrink-0' : 'relative h-full flex-shrink-0',
        variant === 'center' ? null : isVertical ? 'transition-[height]' : 'transition-[width]',
        'motion-reduce:transition-none',
      )}
      style={panelStyle}
    >
      <div ref={focusSinkRef} tabIndex={-1} className="absolute size-0 overflow-hidden outline-none" />
      {zone === 'right' ? (
        <div ref={setWorkStatusHost} className={cn('absolute inset-y-0 z-0 flex', cardBesidePanel ? 'inset-s-0' : 'inset-e-0', chatCovered && 'invisible')} />
      ) : null}
      {isOpen && variant !== 'center' && (
        <div
          className={geometry.handle}
          style={{ marginInlineStart: panelOffset }}
          onPointerDown={handleResizeStart}
          role="separator"
          aria-orientation={isVertical ? 'horizontal' : 'vertical'}
          aria-label={t('contextPanel.actions.resizePanelAria')}
        />
      )}
      <div
        ref={cardRef}
        data-zone-card=""
        className={cn(
          'relative z-10 flex min-h-0 shrink-0 flex-col motion-reduce:transition-none',
          variant === 'center' ? 'mb-2' : geometry.gutter,
          zone === 'bottom' && (leftZoneShown ? 'ms-0' : 'ms-2'),
          zone === 'bottom' && (rightSlotFilled ? 'me-0' : 'me-1.5'),
          isVertical ? null : 'h-[calc(100%-0.5rem)]',
          'oc-panel-edge overflow-hidden rounded-[10px] bg-background',
          isVertical ? 'transition-[height,opacity]' : 'transition-[width,opacity,margin-inline-start]',
          !isOpen && 'opacity-0',
          contentHidden && 'pointer-events-none select-none'
        )}
        style={{
          ...(isVertical
            ? { height: variant === 'center' ? 'calc(100% - 0.5rem)' : cardSize, width: `calc(100% - ${(leftZoneShown ? 0 : 0.5) + (rightSlotFilled ? 0 : 0.375)}rem)` }
            : { width: cardSize }),
          ...(zone === 'right' ? { marginInlineStart: `calc(0.5rem + ${panelOffset})` } : null),
          transitionDuration: isResizing ? '0ms' : `${layoutAnimationMs}ms`,
          transitionTimingFunction: LAYOUT_ANIMATION_EASING,
        }}
        inert={contentHidden || undefined}
      >
        <DockedPanelSurfaceContext.Provider value>
          {header}
          <div ref={registerBody} className="relative min-h-0 flex-1 overflow-hidden">
            {activeTab?.mode === 'subagents' ? (contentShown ? <SubagentsPanel directory={effectiveDirectory || null} /> : null)
              : activeTab && (isRemountedSurface(activeTab.mode) || (activeTab.mode === 'pages' && !activeTab.targetPath)) ? activeNonChatContent : null}
          </div>
        </DockedPanelSurfaceContext.Provider>
      </div>
    </aside>
  );
};
