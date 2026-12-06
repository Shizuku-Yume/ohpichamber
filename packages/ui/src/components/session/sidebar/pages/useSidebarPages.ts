import React from 'react';
import type { IconName } from '@/components/icon/icons';
import { useI18n } from '@/lib/i18n';
import type { ShortcutActionId } from '@/lib/shortcuts';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { useUIStore } from '@/stores/useUIStore';
import { orderSidebarPages } from './sidebarPageOrder';

type BuiltinPageId = 'overview' | 'source-board' | 'scheduled' | 'archive' | 'stats' | 'integrations';

function builtinPageIcon(id: BuiltinPageId): IconName {
  switch (id) {
    case 'overview': return 'compass-3';
    case 'source-board': return 'git-pull-request';
    case 'scheduled': return 'calendar-schedule';
    case 'archive': return 'archive';
    case 'stats': return 'bar-chart';
    case 'integrations': return 'apps-2-add';
  }
}

export type SidebarPage = {
  id: string;
  label: string;
  icon: IconName;
  open: boolean;
  toggle: () => void;
  shortcut: ShortcutActionId | null;
};

export const useSidebarPages = (enabled: boolean): readonly SidebarPage[] => {
  const pages = useArrangedSidebarPages(enabled);
  const hiddenPages = useSessionDisplayStore((state) => state.hiddenPages);
  return React.useMemo(() => {
    if (hiddenPages.length === 0) return pages;
    const hidden = new Set(hiddenPages);
    return pages.filter((page) => !hidden.has(page.id));
  }, [hiddenPages, pages]);
};

export const useArrangedSidebarPages = (enabled: boolean): readonly SidebarPage[] => {
  const pages = useAvailableSidebarPages(enabled);
  const pageOrder = useSessionDisplayStore((state) => state.pageOrder);
  return React.useMemo(() => (pageOrder.length === 0 ? pages : orderSidebarPages(pages, pageOrder)), [pageOrder, pages]);
};

const useAvailableSidebarPages = (enabled: boolean): readonly SidebarPage[] => {
  const { t } = useI18n();
  const overviewAvailable = useUIStore((state) => state.overviewFeatureAvailable);
  const isOverviewOpen = useUIStore((state) => state.isOverviewOpen);
  const isSourceBoardOpen = useUIStore((state) => state.isSourceBoardOpen);
  const isScheduledOpen = useUIStore((state) => state.isScheduledTasksDialogOpen);
  const isArchiveOpen = useUIStore((state) => state.isArchivePageOpen);
  const isUsageOpen = useUIStore((state) => state.isUsageStatsPageOpen);
  const isIntegrationsCatalogOpen = useUIStore((state) => state.isIntegrationsCatalogOpen);

  return React.useMemo((): readonly SidebarPage[] => {
    if (!enabled) return [];
    const ui = useUIStore.getState;
    const builtin = (id: BuiltinPageId, label: string, open: boolean, set: (open: boolean) => void, shortcut: ShortcutActionId | null = null): SidebarPage => (
      { id, label, icon: builtinPageIcon(id), open, toggle: () => set(!open), shortcut }
    );
    const pages: SidebarPage[] = [];
    if (overviewAvailable) {
      pages.push(builtin('overview', t('overview.title'), isOverviewOpen, (open) => ui().setOverviewOpen(open), 'open_overview'));
    }
    pages.push(
      builtin('source-board', t('sourceBoard.title'), isSourceBoardOpen, (open) => ui().setSourceBoardOpen(open), 'toggle_source_board'),
      builtin('scheduled', t('sessions.sidebar.header.actions.scheduledTasks'), isScheduledOpen, (open) => ui().setScheduledTasksDialogOpen(open)),
      builtin('archive', t('sessions.sidebar.nav.archive'), isArchiveOpen, (open) => ui().setArchivePageOpen(open), 'open_archive'),
      builtin('stats', t('usageStats.openAction'), isUsageOpen, (open) => ui().setUsageStatsPageOpen(open)),
    );
    pages.push(builtin('integrations', t('integrationsCatalog.sidebar.open'), isIntegrationsCatalogOpen, (open) => ui().setIntegrationsCatalogOpen(open)));
    return pages;
  }, [enabled, isArchiveOpen, isIntegrationsCatalogOpen, isOverviewOpen, isScheduledOpen, isSourceBoardOpen, isUsageOpen, overviewAvailable, t]);
};
