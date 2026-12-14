import { hasFileDraft } from '@/components/views/files/view/useFileSaving';
import type { FileTabCloseGuard } from '@/components/views/FilesView';
import React from 'react';
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu';
import { isBrowserClientRuntime } from '@/lib/desktop';
import { getRelativePathLabel } from './contextPanelPaths';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { toast } from '@/components/ui';
import { getRevealLabelKey } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';
import { isTrackerBranchTab, useUIStore } from '@/stores/useUIStore';
import { Icon } from '@/components/icon/Icon';
import type { ContextZone } from '@/lib/workspace/zones';
import { registerCloseTabTarget } from '@/lib/closeTabTarget';
import { ZoneMoveMenuItems } from './ZoneMoveMenuItems';
import { beginZoneDrag, cancelZoneDrag, finishZoneDrag, startZoneDragGesture, updateZoneDrag } from './zoneDrag';
import { getModeLabel, type PanelTabs } from './useContextPanelTabs';

const HEADER_DRAG_DISTANCE_PX = 8;
const HEADER_DRAG_EXCLUDED = 'button, a, input, textarea, select, label, [role="button"], [role="tab"], [role="combobox"], [role="switch"], [role="slider"], [data-sortable-tab-id], [contenteditable="true"]';

type TabActions = PanelTabs & {
  zone: ContextZone;
  tabT: ReturnType<typeof useI18n>['t'];
  showsEditor: boolean;
  isMultiInstanceMode: boolean;
  panelRef: React.RefObject<HTMLElement | null>;
  fileTabCloseGuard: React.RefObject<FileTabCloseGuard | null>;
};

export const useContextPanelTabActions = ({
  tabs, activeTab, directoryKey, effectiveDirectory, isOpen, zone, tabT,
  showsEditor, isMultiInstanceMode, panelRef, fileTabCloseGuard,
}: TabActions) => {
  const { t } = useI18n();
  const { files, runtime } = useRuntimeAPIs();
  const setActiveContextPanelTab = useUIStore((state) => state.setActiveContextPanelTab);
  const isFileTabActive = activeTab?.mode === 'file';
  const requestCloseTabs = React.useCallback((tabIds: string[]) => {
    if (!directoryKey) return;
    const { contextPanelByDirectory, closeContextPanelTabs } = useUIStore.getState();
    const commitClose = () => closeContextPanelTabs(directoryKey, tabIds);
    const guard = fileTabCloseGuard.current;
    const hiddenDraft = contextPanelByDirectory[directoryKey]?.tabs.find((tab) =>
      tab.mode === 'file' && tab.targetPath && tabIds.includes(tab.id) && (!guard || tab.id !== activeTab?.id)
      && hasFileDraft(effectiveDirectory, tab.targetPath));
    if (hiddenDraft) {
      setActiveContextPanelTab(directoryKey, hiddenDraft.id);
      toast.warning(t('filesView.unsaved.title'), { description: hiddenDraft.targetPath });
      return;
    }
    if (!guard) {
      commitClose();
      return;
    }
    const paths = (contextPanelByDirectory[directoryKey]?.tabs ?? []).flatMap((tab) => (
      tab.mode === 'file' && tab.targetPath && tabIds.includes(tab.id) ? [tab.targetPath] : []
    ));
    guard(directoryKey, paths, commitClose);
  }, [activeTab?.id, directoryKey, effectiveDirectory, fileTabCloseGuard, setActiveContextPanelTab, t]);

  const editorClosesTab = isFileTabActive && Boolean(activeTab?.targetPath) && showsEditor;
  const shortcutClosableTabId = isOpen && activeTab && isMultiInstanceMode && !editorClosesTab && !isTrackerBranchTab(activeTab)
    ? activeTab.id
    : null;
  React.useEffect(() => {
    if (!directoryKey || !shortcutClosableTabId) return;
    return registerCloseTabTarget(() => requestCloseTabs([shortcutClosableTabId]), panelRef);
  }, [directoryKey, panelRef, requestCloseTabs, shortcutClosableTabId]);

  const renderTabContextMenu = React.useCallback(
    (args: { id: string; index: number; allIds: string[]; close: () => void }): React.ReactNode => {
      if (!directoryKey) {
        return null;
      }
      const { id, index, allIds, close } = args;
      const filePath = tabs.find((tab) => tab.id === id && tab.mode === 'file')?.targetPath;
      const copyPath = (value: string, relative: boolean) => {
        void copyTextToClipboard(value).then((result) => {
          if (result.ok) {
            toast.success(t(relative ? 'filesView.toast.relativePathCopied' : 'sidebarFilesTree.toast.pathCopied'));
          } else {
            toast.error(t('sidebarFilesTree.toast.copyFailed'));
          }
        });
      };
      const closeOthers = () => requestCloseTabs(allIds.filter((tabId) => tabId !== id));
      const before = allIds.slice(0, index);
      const after = allIds.slice(index + 1);
      const closeToLeft = () => requestCloseTabs(before);
      const closeToRight = () => requestCloseTabs(after);
      const closeAll = () => requestCloseTabs(allIds);
      const hasOthers = allIds.length > 1;
      const nothingToLeft = index === 0;
      const nothingToRight = index === allIds.length - 1;
      return (
        <>
          {filePath && (
            <>
              <ContextMenuItem onClick={() => copyPath(filePath, false)}>
                <Icon name="link" className="me-2 size-4" /> {t('sidebarFilesTree.menu.copyPath')}
              </ContextMenuItem>
              <ContextMenuItem onClick={() => copyPath(getRelativePathLabel(filePath, effectiveDirectory), true)}>
                <Icon name="file-copy-2" className="me-2 size-4" /> {t('filesView.tree.menu.copyRelativePath')}
              </ContextMenuItem>
              {files.revealPath && !isBrowserClientRuntime(runtime.platform) && (
                <ContextMenuItem onClick={() => {
                  void files.revealPath?.(filePath).catch(() => toast.error(t('sidebarFilesTree.toast.revealFailed')));
                }}>
                  <Icon name="folder-received" className="me-2 size-4" /> {t(getRevealLabelKey())}
                </ContextMenuItem>
              )}
              <ContextMenuSeparator />
            </>
          )}
          <ContextMenuItem onClick={close}>
            <Icon name="close" className="me-2 size-4" />
            {t('contextPanel.tab.menu.close')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={closeOthers} disabled={!hasOthers}>
            <Icon name="expand-horizontal" className="me-2 size-4" />
            {t('contextPanel.tab.menu.closeOthers')}
          </ContextMenuItem>
          <ContextMenuItem onClick={closeToLeft} disabled={nothingToLeft}>
            <Icon name="expand-left" className="me-2 size-4" />
            {t('contextPanel.tab.menu.closeToLeft')}
          </ContextMenuItem>
          <ContextMenuItem onClick={closeToRight} disabled={nothingToRight}>
            <Icon name="expand-right" className="me-2 size-4" />
            {t('contextPanel.tab.menu.closeToRight')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={closeAll} disabled={!hasOthers}>
            <Icon name="close-circle" className="me-2 size-4" />
            {t('contextPanel.tab.menu.closeAll')}
          </ContextMenuItem>
          {activeTab ? (
            <>
              <ContextMenuSeparator />
              <ZoneMoveMenuItems mode={activeTab.mode} />
            </>
          ) : null}
        </>
      );
    },
    [activeTab, directoryKey, effectiveDirectory, files, requestCloseTabs, runtime.platform, t, tabs],
  );

  const handleTabDragOut = React.useCallback((tabId: string, isOutside: (point: { x: number; y: number }) => boolean) => {
    const tab = tabs.find((entry) => entry.id === tabId);
    if (!tab) return null;
    const gesture = startZoneDragGesture({ mode: tab.mode, label: getModeLabel(tab.mode, tabT), from: zone }, isOutside);
    return { finish: () => gesture.finish(directoryKey), cancel: gesture.cancel };
  }, [directoryKey, tabT, tabs, zone]);

  const [headerEl, setHeaderEl] = React.useState<HTMLElement | null>(null);
  const handleHeaderPointerDown = React.useCallback((event: PointerEvent) => {
    if (!activeTab || event.button !== 0 || event.pointerType === 'touch') return;
    if (event.target instanceof Element && event.target.closest(HEADER_DRAG_EXCLUDED)) return;
    const mode = activeTab.mode;
    const label = getModeLabel(mode, tabT);
    const start = { x: event.clientX, y: event.clientY };
    let dragging = false;
    const onMove = (moveEvent: PointerEvent) => {
      const point = { x: moveEvent.clientX, y: moveEvent.clientY };
      if (!dragging) {
        if (Math.hypot(point.x - start.x, point.y - start.y) < HEADER_DRAG_DISTANCE_PX) return;
        dragging = beginZoneDrag({ mode, label, from: zone });
        if (!dragging) return;
      }
      updateZoneDrag(point);
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
    };
    const onUp = () => {
      stop();
      if (dragging) finishZoneDrag(directoryKey);
    };
    const onCancel = () => {
      stop();
      if (dragging) cancelZoneDrag();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
  }, [activeTab, directoryKey, tabT, zone]);
  React.useEffect(() => {
    if (!headerEl) return undefined;
    headerEl.addEventListener('pointerdown', handleHeaderPointerDown);
    return () => headerEl.removeEventListener('pointerdown', handleHeaderPointerDown);
  }, [handleHeaderPointerDown, headerEl]);

  return { setActiveContextPanelTab, isFileTabActive, requestCloseTabs, renderTabContextMenu, handleTabDragOut, setHeaderEl };
};
