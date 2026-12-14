import React from 'react';
import type { MarketplaceEntry, PluginCatalogState } from '@ohpichamber/agent-contract';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import { usePluginsStore } from '@/stores/usePluginsStore';
import type { usePluginMutations } from './usePluginMutations';

// Keep filters and pending refreshes scoped to the page, including while a detail editor replaces the grid.
export const usePluginMarketplace = (catalog: PluginCatalogState | null, run: ReturnType<typeof usePluginMutations>['run']) => {
  const { t } = useI18n();
  const [marketplaceRefreshing, setMarketplaceRefreshing] = React.useState(false);
  const [marketplaceScope, setMarketplaceScope] = React.useState<'user' | 'project'>('project');
  const [marketplaceQuery, setMarketplaceQuery] = React.useState('');
  const [marketplaceCategory, setMarketplaceCategory] = React.useState<string | null>(null);

  const marketplaceEntries = React.useMemo(
    () => rankByQuery(catalog?.marketplace ?? [], marketplaceQuery, entry => [
      entry.name, entry.description, entry.marketplace,
      entry.details?.category ?? '', ...(entry.details?.keywords ?? []), entry.details?.author?.name ?? '',
    ]).filter(entry => marketplaceCategory === null || [entry.details?.category, ...(entry.details?.tags ?? [])].includes(marketplaceCategory)),
    [catalog, marketplaceQuery, marketplaceCategory],
  );
  const marketplaceCategories = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of catalog?.marketplace ?? []) {
      const categories = [entry.details?.category, ...(entry.details?.tags ?? [])].filter((value): value is string => Boolean(value));
      for (const category of new Set(categories)) counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    return [...counts].sort(([left, leftCount], [right, rightCount]) => rightCount - leftCount || left.localeCompare(right));
  }, [catalog]);
  // A category the catalog no longer has would filter out every plugin and hide the chip row that holds the reset, so it is cleared.
  React.useEffect(() => {
    if (marketplaceCategory !== null && !marketplaceCategories.some(([category]) => category === marketplaceCategory)) setMarketplaceCategory(null);
  }, [marketplaceCategories, marketplaceCategory]);
  // A marketplace entry is installed only in the scope it was installed into:
  // the same plugin can be installed globally and again for one project.
  const installedMarketplaceKeys = React.useMemo(() => new Set((catalog?.plugins ?? []).flatMap(entry => (
    entry.target.kind === 'marketplace'
      ? [`${entry.target.name}@${entry.target.marketplace}@${entry.scope === 'global' ? 'user' : 'project'}`]
      : []
  ))), [catalog]);

  const installFromMarketplace = (entry: MarketplaceEntry) => {
    void run(async () => {
      await usePluginsStore.getState().installPlugin({
        kind: 'marketplace',
        name: entry.name,
        marketplace: entry.marketplace,
        scope: marketplaceScope,
      });
      toast.success(t('settings.plugins.marketplace.toast.installed', { name: entry.name }));
    });
  };
  const refreshMarketplace = async () => {
    setMarketplaceRefreshing(true);
    await run(() => usePluginsStore.getState().loadMarketplace());
    setMarketplaceRefreshing(false);
  };

  return {
    marketplaceRefreshing, refreshMarketplace, marketplaceScope, setMarketplaceScope,
    marketplaceQuery, setMarketplaceQuery, marketplaceCategory, setMarketplaceCategory,
    marketplaceEntries, marketplaceCategories, installedMarketplaceKeys, installFromMarketplace,
  };
};
