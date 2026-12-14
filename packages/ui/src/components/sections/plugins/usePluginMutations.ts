import React from 'react';
import type { InstalledPluginEntry, LocalExtensionEntry, PluginCatalogState, PluginMutationResult } from '@ohpichamber/agent-contract';
import { CanonicalApiError } from '@/api/canonicalClient';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { usePluginsStore } from '@/stores/usePluginsStore';
import { formatMarketplaceProblem } from './marketplaceError';

export type DeleteTarget = { kind: 'plugin'; plugin: InstalledPluginEntry } | { kind: 'local'; extension: LocalExtensionEntry };

export const usePluginMutations = (catalog: PluginCatalogState | null, onRemoved: () => void) => {
  const { t } = useI18n();
  const [deleteTarget, setDeleteTarget] = React.useState<DeleteTarget | null>(null);
  const [pending, setPending] = React.useState(false);
  const [operationError, setOperationError] = React.useState<string | null>(null);
  const [upgradingAll, setUpgradingAll] = React.useState(false);

  const run = async (perform: () => Promise<void | PluginMutationResult>) => {
    setPending(true);
    setOperationError(null);
    try {
      await perform();
    } catch (error) {
      setOperationError(formatMarketplaceProblem(error instanceof CanonicalApiError ? error.problem : null, t));
    } finally {
      setPending(false);
    }
  };

  const requestDelete = (target: DeleteTarget) => {
    setOperationError(null);
    setDeleteTarget(target);
  };

  /**
   * Extension switches live in native settings, so a refused revision has to
   * surface as an operation error instead of quietly re-reading a new one.
   */
  const toggleExtensionProvider = (providerId: string, enabled: boolean) => run(async () => {
    await usePluginsStore.getState().toggleExtensionProvider(providerId, enabled);
  });
  const toggleExtensionItem = (providerId: string, extensionId: string, enabled: boolean) => run(async () => {
    await usePluginsStore.getState().toggleExtensionItem(providerId, extensionId, enabled);
  });
  const remove = () => {
    void run(async () => {
      const target = deleteTarget;
      if (!target) return;
      const name = target.kind === 'plugin' ? target.plugin.name : target.extension.extensionId;
      if (target.kind === 'plugin') await usePluginsStore.getState().uninstallPlugin(target.plugin.target);
      else await usePluginsStore.getState().deleteLocalExtension(target.extension.extensionId);
      setDeleteTarget(null);
      onRemoved();
      toast.success(t('settings.plugins.sidebar.toast.deleted', { name }));
    });
  };
  const updatePlugin = async (entry: InstalledPluginEntry) => {
    await run(async () => {
      await usePluginsStore.getState().updatePlugin(entry.target);
      toast.success(t('settings.plugins.update.toast.done', { name: entry.name }));
    });
  };
  const upgradeAll = async () => {
    setUpgradingAll(true);
    await run(async () => {
      const updates = catalog?.availableUpdates ?? [];
      const result = await usePluginsStore.getState().upgradeAllPlugins();
      if (updates.length === 0) toast.success(t('settings.plugins.upgradeAll.toast.none'));
      else toast.success(t('settings.plugins.upgradeAll.toast.done', { count: updates.length }));
      return result;
    });
    setUpgradingAll(false);
  };

  return {
    pending, operationError, run, deleteTarget, requestDelete, cancelDelete: () => setDeleteTarget(null), remove,
    upgradingAll, upgradeAll, updatePlugin, toggleExtensionProvider, toggleExtensionItem,
  };
};
