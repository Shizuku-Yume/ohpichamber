import type React from 'react';
import type { PluginCatalogState } from '@ohpichamber/agent-contract';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Icon } from '@/components/icon/Icon';
import { SETTINGS_CARD_GRID_CLASS, SettingsAddCard, SettingsCard, type SettingsCardAction, SettingsCardIcon, SettingsCardPill } from '@/components/sections/shared/SettingsCards';
import { SettingsSection } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { usePluginsStore } from '@/stores/usePluginsStore';
import { CapabilityChips, ScopeChip } from './PluginManifest';
import { marketplaceEntryFor, updateFor } from './pluginMarketplaceEntries';
import type { usePluginMutations } from './usePluginMutations';

export type PluginSelection = { kind: 'plugin'; id: string } | { kind: 'local'; extensionId: string };

interface InstalledPluginsProps {
  catalog: PluginCatalogState;
  disabled: boolean;
  onAdd: () => void;
  setSelection: (selection: PluginSelection) => void;
  mutations: Pick<ReturnType<typeof usePluginMutations>, 'requestDelete' | 'updatePlugin' | 'run'>;
}

export const InstalledPlugins: React.FC<InstalledPluginsProps> = ({ catalog, disabled, onAdd, setSelection, mutations }) => {
  const { t } = useI18n();
  const { requestDelete, updatePlugin, run } = mutations;
  const hasActiveWorkers = catalog.workers.length > 0;
  const installedCount = catalog.plugins.length + catalog.localExtensions.length;
  const updates = catalog.availableUpdates;
  return (
    <SettingsSection
      title={t('settings.plugins.section.installed')}
      description={installedCount > 0 && !hasActiveWorkers ? t('settings.plugins.apply.nextSession') : undefined}
      divider={hasActiveWorkers}
      settingsItem="plugins.installed"
      headerAction={(
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" disabled={disabled} onClick={onAdd}>
            <Icon name="add" className="size-3.5" />
            {t('settings.plugins.sidebar.actions.addTitle')}
          </Button>
        </div>
      )}
    >
      <div className={SETTINGS_CARD_GRID_CLASS}>
        {installedCount === 0 ? (
          <SettingsAddCard
            label={t('settings.plugins.sidebar.actions.addTitle')}
            hint={t('settings.plugins.section.installedEmpty')}
            onClick={onAdd}
            settingsItem="plugins.add"
          />
        ) : null}
        {catalog.plugins.map(entry => {
          const update = updateFor(updates, entry);
          const uninstall: SettingsCardAction = { label: t('settings.plugins.action.uninstall'), icon: 'delete-bin', destructive: true, onSelect: () => requestDelete({ kind: 'plugin', plugin: entry }) };
          const actions: SettingsCardAction[] = update
            ? [{ label: t('settings.plugins.action.update'), icon: 'refresh', onSelect: () => void updatePlugin(entry) }, uninstall]
            : [uninstall];
          return (
            <SettingsCard
              key={entry.id}
              icon={<SettingsCardIcon name="plug" />}
              title={entry.name}
              description={entry.description || undefined}
              muted={!entry.enabled}
              badges={(
                <>
                  {entry.version ? <SettingsCardPill tone="neutral">{entry.version}</SettingsCardPill> : null}
                  {update ? (
                    <SettingsCardPill tone="info">{t('settings.plugins.update.badge', { from: update.from, to: update.to })}</SettingsCardPill>
                  ) : null}
                  <ScopeChip scope={entry.scope} />
                </>
              )}
              footer={<CapabilityChips details={marketplaceEntryFor(catalog.marketplace, entry)?.details} />}
              control={(
                <Switch
                  checked={entry.enabled}
                  disabled={disabled}
                  aria-label={t(entry.enabled ? 'settings.extensions.actions.disable.aria' : 'settings.extensions.actions.enable.aria', { name: entry.name })}
                  onCheckedChange={enabled => void run(() => usePluginsStore.getState().configurePlugin({ target: entry.target, enabled }))}
                />
              )}
              onOpen={() => setSelection({ kind: 'plugin', id: entry.id })}
              actionsLabel={t('settings.plugins.grid.actionsAria', { name: entry.name })}
              actions={actions}
            />
          );
        })}
        {catalog.localExtensions.map(entry => (
          <SettingsCard
            key={entry.extensionId}
            icon={<SettingsCardIcon name="file-code" />}
            title={entry.extensionId}
            description={t('settings.plugins.local.title')}
            badges={<ScopeChip scope="workspace" />}
            onOpen={() => setSelection({ kind: 'local', extensionId: entry.extensionId })}
            actionsLabel={t('settings.plugins.grid.actionsAria', { name: entry.extensionId })}
            actions={[{ label: t('settings.common.actions.delete'), icon: 'delete-bin', destructive: true, onSelect: () => requestDelete({ kind: 'local', extension: entry }) }]}
          />
        ))}
      </div>
    </SettingsSection>
  );
};
