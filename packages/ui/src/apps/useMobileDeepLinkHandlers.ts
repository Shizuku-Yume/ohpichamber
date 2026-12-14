import React from 'react';

import { reloadReceivedPages, useReceivedPagesStore } from '@/components/chat/sharePages/received/receivedPagesStore';
import { useI18n } from '@/lib/i18n';
import type { MobileChangesInitialDiff } from '@/hooks/useMobileChangesNavigation';
import { closeAllBackLayers } from '@/lib/mobileBackLayers';
import type { MobileWorkspaceTab } from '@/lib/mobileWorkspaceTabs';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { useUIStore } from '@/stores/useUIStore';

import { isReceivedPageId } from './deepLinks';
import { useDeepLinkHandlers } from './deepLinkNavigation';

type OpenPage = { receivedId: string; title: string };
type PendingPage = { receivedId: string; current: () => boolean; before: ReturnType<typeof useReceivedPagesStore.getState> };

type MobileShell = {
  pagesVisible: boolean;
  isTabletLayout: boolean;
  setSidebarOpen: (open: boolean) => void;
  setSessionsSheetOpen: (open: boolean) => void;
  setWorkspaceTab: (tab: MobileWorkspaceTab) => void;
  setWorkspaceOpen: (open: boolean) => void;
  openSurface: (surface: 'archive' | 'board' | 'instances' | 'scheduled' | 'settings' | 'usage') => void;
  openFilesSurface: () => void;
  openChangesSurface: (diff: MobileChangesInitialDiff | null) => void;
  openSettingsSurface: (stage: 'nav' | 'page-content') => void;
  closeSurface: () => void;
  closeWorkspace: () => void;
};

type PagesShell = Pick<MobileShell, 'setWorkspaceTab' | 'setWorkspaceOpen' | 'setSessionsSheetOpen' | 'closeSurface'> & {
  setOpenReceivedPage: (page: OpenPage | null) => void;
};

export function revealMobilePages(shell: PagesShell, page: OpenPage | null) {
  closeAllBackLayers();
  shell.setOpenReceivedPage(null);
  shell.closeSurface();
  shell.setSessionsSheetOpen(false);
  shell.setWorkspaceTab('pages');
  shell.setWorkspaceOpen(true);
  if (page && isReceivedPageId(page.receivedId)) shell.setOpenReceivedPage(page);
}

export function useMobileDeepLinkHandlers({
  pagesVisible,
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
}: MobileShell) {
  const { t } = useI18n();
  const [request, setOpenReceivedPage] = React.useState<OpenPage | PendingPage | null>(null);
  const pending = request && 'before' in request ? request : null;
  const pages = useReceivedPagesStore((state) => pending ? state.pages : null);
  const error = useReceivedPagesStore((state) => pending ? state.error : null);
  if (pending) {
    if (!pagesVisible || !pending.current() || (error && error !== pending.before.error)) {
      setOpenReceivedPage(null);
    } else if (pages !== pending.before.pages) {
      const target = pages?.find((page) => page.receivedId === pending.receivedId);
      setOpenReceivedPage(target ? { receivedId: target.receivedId, title: target.title || t('chat.sharedPage.untitled') } : null);
    }
  }
  const revealPages = React.useCallback((page: OpenPage | null) => {
    revealMobilePages({ setOpenReceivedPage, closeSurface, setSessionsSheetOpen, setWorkspaceTab, setWorkspaceOpen }, page);
  }, [closeSurface, setSessionsSheetOpen, setWorkspaceOpen, setWorkspaceTab]);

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
        const before = useReceivedPagesStore.getState();
        const target = before.pages?.find((page) => page.receivedId === receivedId);
        revealPages(target ? { receivedId: target.receivedId, title: target.title || t('chat.sharedPage.untitled') } : null);
        if (receivedId && !target && isReceivedPageId(receivedId)) {
          setOpenReceivedPage({ receivedId, current: captureRuntimeInstance(), before });
          reloadReceivedPages();
        }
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
      setSessionsSheetOpen,
      setSidebarOpen,
      setWorkspaceOpen,
      setWorkspaceTab,
    ],
  );
  useDeepLinkHandlers(handlers);
  const openReceivedPage = request && 'title' in request ? request : null;
  const closeReceivedPage = React.useCallback(() => setOpenReceivedPage(null), []);
  return { revealPages, openReceivedPage, closeReceivedPage };
}
