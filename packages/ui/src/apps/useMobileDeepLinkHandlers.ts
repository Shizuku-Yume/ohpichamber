import React from 'react';

import { useReceivedPagesStore } from '@/components/chat/sharePages/received/receivedPagesStore';
import { useI18n } from '@/lib/i18n';
import type { MobileChangesInitialDiff } from '@/hooks/useMobileChangesNavigation';
import { closeAllBackLayers } from '@/lib/mobileBackLayers';
import type { MobileWorkspaceTab } from '@/lib/mobileWorkspaceTabs';
import { useUIStore } from '@/stores/useUIStore';

import { useDeepLinkHandlers } from './deepLinkNavigation';

type MobileShell = {
  isTabletLayout: boolean;
  setSidebarOpen: (open: boolean) => void;
  setSessionsSheetOpen: (open: boolean) => void;
  setWorkspaceTab: (tab: MobileWorkspaceTab) => void;
  setWorkspaceOpen: (open: boolean) => void;
  setOpenReceivedPage: (page: { receivedId: string; title: string } | null) => void;
  openSurface: (surface: 'archive' | 'board' | 'instances' | 'scheduled' | 'settings' | 'usage') => void;
  openFilesSurface: () => void;
  openChangesSurface: (diff: MobileChangesInitialDiff | null) => void;
  openSettingsSurface: (stage: 'nav' | 'page-content') => void;
  closeSurface: () => void;
  closeWorkspace: () => void;
};

type PagesShell = Pick<MobileShell, 'setOpenReceivedPage' | 'setWorkspaceTab' | 'setWorkspaceOpen' | 'setSessionsSheetOpen' | 'closeSurface'>;

export function revealMobilePages(shell: PagesShell, page: { receivedId: string; title: string } | null) {
  closeAllBackLayers();
  shell.setOpenReceivedPage(null);
  shell.closeSurface();
  shell.setSessionsSheetOpen(false);
  shell.setWorkspaceTab('pages');
  shell.setWorkspaceOpen(true);
  if (page && /^rp_[0-9a-f]{32}$/.test(page.receivedId)) shell.setOpenReceivedPage(page);
}

export function useMobileDeepLinkHandlers({
  isTabletLayout,
  setSidebarOpen,
  setSessionsSheetOpen,
  setWorkspaceTab,
  setWorkspaceOpen,
  setOpenReceivedPage,
  openSurface,
  openFilesSurface,
  openChangesSurface,
  openSettingsSurface,
  closeSurface,
  closeWorkspace,
}: MobileShell) {
  const { t } = useI18n();
  const revealPages = React.useCallback((page: { receivedId: string; title: string } | null) => {
    revealMobilePages({ setOpenReceivedPage, closeSurface, setSessionsSheetOpen, setWorkspaceTab, setWorkspaceOpen }, page);
  }, [closeSurface, setOpenReceivedPage, setSessionsSheetOpen, setWorkspaceOpen, setWorkspaceTab]);
  const handlers = React.useMemo(
    () => ({
      showChat: () => {
        closeAllBackLayers();
        setOpenReceivedPage(null);
        closeSurface();
        closeWorkspace();
        setSessionsSheetOpen(false);
        useUIStore.getState().setRunOverviewKey(null);
      },
      openPages: (receivedId?: string) => {
        const target = useReceivedPagesStore.getState().pages?.find((page) => page.receivedId === receivedId);
        revealPages(target ? { receivedId: target.receivedId, title: target.title || t('chat.sharedPage.untitled') } : null);
      },
      openSessions: () => {
        if (isTabletLayout) setSidebarOpen(true);
        else setSessionsSheetOpen(true);
      },
      openView: (target: 'files' | 'mcp' | 'instances') => {
        if (target === 'files') {
          openFilesSurface();
          return;
        }
        if (target === 'mcp') {
          setWorkspaceTab('status');
          setWorkspaceOpen(true);
          return;
        }
        openSurface(target);
      },
      openChanges: ({ path, staged }: { path?: string; staged?: boolean } = {}) => {
        openChangesSurface(path ? { path, staged: staged === true } : null);
      },
      openSettings: (section?: string) => {
        if (section) useUIStore.getState().setSettingsPage(section);
        openSettingsSurface(section ? 'page-content' : 'nav');
      },
    }),
    [
      closeSurface,
      closeWorkspace,
      revealPages,
      t,
      isTabletLayout,
      openChangesSurface,
      openFilesSurface,
      openSettingsSurface,
      openSurface,
      setOpenReceivedPage,
      setSessionsSheetOpen,
      setSidebarOpen,
      setWorkspaceOpen,
      setWorkspaceTab,
    ],
  );
  useDeepLinkHandlers(handlers);
  return revealPages;
}
