import React from 'react';
import { TerminalTabsBar } from '@/components/terminal/TerminalTabsBar';
import { Spinner } from '@/components/ui/spinner';
import { focusChatInput } from '@/components/chat/composer/editor/dom';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui';
import { copyTextToClipboard } from '@/lib/clipboard';
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu';
import { TerminalTabRenameDialog } from '@/components/terminal/TerminalTabRenameDialog';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { useI18n } from '@/lib/i18n';
import { PROJECT_ACTION_ICONS } from '@/lib/projectActions';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { ContextPanelHeaderToolbar } from '@/components/layout/contextPanelHeaderSlot';
import { useInContextPanelHeader } from '@/components/layout/contextPanelHeaderSlotContext';
import { ZoneSurfaceDragContext } from '@/components/layout/zoneSurfaceDragContext';
import { ZoneMoveMenuItems } from '@/components/layout/ZoneMoveMenuItems';
import type { TerminalController } from '@/components/terminal/TerminalViewport';
import { ACTIVE_PROJECT_ACTION_LIFECYCLES, useTerminalStore, type TerminalTab } from '@/stores/useTerminalStore';

type TerminalViewToolbarProps = {
  terminalDirectory: string;
  contextDirectory: string | null;
  sessionKey: string | null;
  tabs: TerminalTab[];
  activeTab: TerminalTab | undefined;
  activeTabId: string | null;
  terminalControllerRef: React.RefObject<TerminalController | null>;
  isTouchTerminal: boolean;
  inputPaused: boolean;
  isRestarting: boolean;
  onRestart: () => void;
  onCreate: () => void;
  onSelect: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onPaste?: () => void;
};

const resolveTabIconName = (iconKey: string | null): IconName => {
  const matchedIcon = PROJECT_ACTION_ICONS.find((entry) => entry.key === iconKey);
  return matchedIcon?.Icon ?? 'terminal-box';
};

const TerminalTabIcon: React.FC<{ iconName: IconName; active: boolean }> = ({ iconName, active }) => (
  active ? <Spinner className="h-4 w-4 text-muted-foreground" /> : <Icon name={iconName} className="size-4" />
);

export const TerminalViewToolbar: React.FC<TerminalViewToolbarProps> = ({
  terminalDirectory, contextDirectory, sessionKey, tabs, activeTab, activeTabId, terminalControllerRef,
  isTouchTerminal, inputPaused, isRestarting, onRestart, onCreate, onSelect, onClose, onPaste,
}) => {
  const { t } = useI18n();
  const inPanelHeader = useInContextPanelHeader();
  const setTabLabel = useTerminalStore((s) => s.setTabLabel);
  const moveTab = useTerminalStore((s) => s.moveTab);
  const addContextDraft = useInlineCommentDraftStore((s) => s.addDraft);

  const openContextPreview = useUIStore((state) => state.openContextPreview);
  const isActionTab = activeTab?.purpose.type === 'project-action';
  const previewUrl = activeTab?.previewUrl ?? null;

  const terminalTabItems = React.useMemo(() => {
    return tabs.map((tab) => ({
      icon: (
        <TerminalTabIcon
          iconName={resolveTabIconName(tab.iconKey)}
          active={tab.purpose.type === 'project-action' && ACTIVE_PROJECT_ACTION_LIFECYCLES.has(tab.lifecycle)}
        />
      ),
      id: tab.id,
      label: tab.label,
      title: tab.label,
      closeLabel: t('terminalView.tabs.closeTabTitle'),
      renamable: tab.purpose.type === 'terminal',
    }));
  }, [tabs, t]);

  const handleAttachSelection = React.useCallback(() => {
    const selection = terminalControllerRef.current?.getSelection();
    if (!selection || !sessionKey || !activeTab || !contextDirectory) return;
    addContextDraft({ directory: contextDirectory, sessionKey }, {
      source: 'terminal',
      fileLabel: activeTab.label,
      startLine: selection.startLine,
      endLine: selection.endLine,
      code: selection.text,
      language: '',
      terminalId: activeTab.terminalSessionId ?? activeTab.id,
      text: '',
    });
    queueMicrotask(focusChatInput);
  }, [activeTab, addContextDraft, contextDirectory, sessionKey, terminalControllerRef]);

  // Touch hosts have no keyboard shortcut for copy, so the toolbar offers the
  // same action the desktop gets from Cmd/Ctrl+C on a selection.
  const handleCopySelection = React.useCallback(() => {
    const selection = terminalControllerRef.current?.getSelection();
    if (!selection?.text) return;
    void copyTextToClipboard(selection.text).then((result) => {
      if (result.ok) toast.success(t('terminalView.toast.selectionCopied'));
      else toast.error(t('terminalView.toast.copyFailed'));
    });
  }, [t, terminalControllerRef]);

  const handleReorderTab = React.useCallback(
    (tabId: string, overTabId: string) => {
      moveTab(terminalDirectory, tabId, overTabId);
    },
    [moveTab, terminalDirectory]
  );

  const [renamingTabId, setRenamingTabId] = React.useState<string | null>(null);
  const renamingTab = renamingTabId ? tabs.find((tab) => tab.id === renamingTabId) : undefined;

  const handleRenameTab = React.useCallback(
    (label: string) => {
      if (!renamingTabId) return;
      setTabLabel(terminalDirectory, renamingTabId, label);
    },
    [renamingTabId, setTabLabel, terminalDirectory]
  );

  // Project action tabs are named by their action and renamed on every run,
  // so only plain terminals offer Rename.
  const zoneDragOut = React.useContext(ZoneSurfaceDragContext);
  const handleTabDragOut = React.useMemo(
    () => (zoneDragOut ? (_tabId: string, isOutside: (point: { x: number; y: number }) => boolean) => zoneDragOut(isOutside) : undefined),
    [zoneDragOut],
  );
  const renderTabContextMenu = React.useCallback(
    ({ id, close }: { id: string; close: () => void }): React.ReactNode => {
      const tab = tabs.find((entry) => entry.id === id);
      if (!tab) return null;
      return (
        <>
          {tab.purpose.type === 'terminal' ? (
            <ContextMenuItem onClick={() => setRenamingTabId(id)}>
              <Icon name="edit" className="me-2 size-4" />
              {t('terminalView.tabs.menu.rename')}
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem onClick={close}>
            <Icon name="close" className="me-2 size-4" />
            {t('terminalView.tabs.closeTabTitle')}
          </ContextMenuItem>
          {/* In a zone, a tab moves the whole terminal, like a zone's own tabs. */}
          {zoneDragOut ? (
            <>
              <ContextMenuSeparator />
              <ZoneMoveMenuItems mode="terminal" />
            </>
          ) : null}
        </>
      );
    },
    [tabs, t, zoneDragOut]
  );

  return (
    <>
      <TerminalTabRenameDialog
        currentLabel={renamingTab?.label ?? null}
        onRename={handleRenameTab}
        onClose={() => setRenamingTabId(null)}
      />
      <ContextPanelHeaderToolbar>
        <div className={cn(
          'app-region-no-drag flex min-w-0 items-center gap-2 text-xs',
          inPanelHeader ? 'flex-1 pe-1' : cn(
            'oc-terminal-chrome sticky top-0 z-20 shrink-0 bg-[var(--surface-background)]',
            isTouchTerminal ? 'px-4 py-1.5' : 'ps-4 pe-2.5 py-1',
          ),
        )}>
          <TerminalTabsBar
            tabs={terminalTabItems}
            activeId={activeTabId}
            inPanelHeader={inPanelHeader}
            onSelect={onSelect}
            onClose={onClose}
            onReorder={handleReorderTab}
            onRename={setRenamingTabId}
            onCreate={onCreate}
            tabContextMenu={renderTabContextMenu}
            onTabDragOut={handleTabDragOut}
          />

          <div className="flex shrink-0 items-center gap-1 overflow-visible">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={onRestart}
              disabled={isRestarting || isActionTab || activeTab?.mode === 'command'}
              title={t('terminalView.actions.restart')}
              aria-label={t('terminalView.actions.restart')}
            >
              <Icon name="restart" className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={handleAttachSelection}
              title={t('terminalView.actions.attachSelection')}
              aria-label={t('terminalView.actions.attachSelection')}
            >
              <Icon name="attachment-2" className="size-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              onClick={handleCopySelection}
              title={t('terminalView.actions.copySelection')}
              aria-label={t('terminalView.actions.copySelection')}
            >
              <Icon name="file-copy" className="size-4" />
            </Button>
            {onPaste ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={onPaste}
                disabled={inputPaused}
                title={t('terminalView.actions.paste')}
                aria-label={t('terminalView.actions.paste')}
              >
                <Icon name="clipboard" className="size-4" />
              </Button>
            ) : null}
            {previewUrl ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  if (!contextDirectory) return;
                  openContextPreview(contextDirectory, previewUrl);
                }}
                title={t('terminalView.preview.openTitle')}
              >
                <Icon name="global" className="size-3.5 shrink-0" />
                <span className="whitespace-nowrap">{t('terminalView.preview.open')}</span>
              </Button>
            ) : null}
          </div>
        </div>
      </ContextPanelHeaderToolbar>
    </>
  );
};
