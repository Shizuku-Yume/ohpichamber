import React from 'react';
import type { InstalledPluginEntry, PluginMutationResult, PluginLifecycleState, PluginScope } from '@ohpichamber/agent-contract';
import { CanonicalApiError } from '@/api/canonicalClient';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Icon } from '@/components/icon/Icon';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsBackButton, SettingsCardChip } from '@/components/sections/shared/SettingsCards';
import {
  SETTINGS_SPACE_ROW_CLASS,
  SettingsCheckboxRow,
  SettingsChipGroup,
  SettingsControlGroup,
  SettingsFieldRow,
  SETTINGS_ICON_BUTTON_CLASS,
  SettingsSection,
} from '@/components/sections/shared/SettingsSection';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useI18n } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { cn } from '@/lib/utils';
import { usePluginsStore } from '@/stores/usePluginsStore';
import { AddPluginDialog } from './AddPluginDialog';
import { MarketplaceSourcesDialog } from './MarketplaceSourcesDialog';
import { ExtensionControlCenter } from './ExtensionControlCenter';
import { filterPluginCapabilities } from './pluginCapabilities';
import { formatMarketplaceProblem } from './marketplaceError';
import { PluginSettingsEditor } from './PluginSettingsEditor';
import { LocalExtensionEditor } from './LocalExtensionEditor';
import { MarketplaceDetailsSection, ScopeChip } from './PluginManifest';
import { InstalledPlugins, type PluginSelection } from './InstalledPlugins';
import { PluginMarketplace } from './PluginMarketplace';
import { marketplaceEntryFor, updateFor } from './pluginMarketplaceEntries';
import { usePluginMarketplace } from './usePluginMarketplace';
import { usePluginMutations, type DeleteTarget } from './usePluginMutations';

const PluginConfiguration: React.FC<{
  plugin: InstalledPluginEntry; revision: string; workspaceId: string; disabled: boolean;
  run: (perform: () => Promise<PluginMutationResult>) => Promise<void>;
}> = ({ plugin, revision, workspaceId, disabled, run }) => {
  const { t } = useI18n();
  const [scope, setScope] = React.useState<PluginScope>('global');
  const [lifecycle, setLifecycle] = React.useState<PluginLifecycleState | null>(null);
  React.useEffect(() => {
    let active = true;
    void usePluginsStore.getState().readPluginLifecycle().then(result => {
      if (active) setLifecycle(result);
    }, () => {
      if (active) setLifecycle(null);
    });
    return () => { active = false; };
  }, [revision, workspaceId]);

  const details = lifecycle?.workspaceId === workspaceId ? lifecycle.plugins.find(entry => entry.id === plugin.id) : undefined;
  const ready = lifecycle?.revision === revision && details !== undefined;
  const projectWritable = lifecycle?.projectWritable === true && details?.workspaceWritable === true;
  const activeScope = projectWritable ? scope : 'global';
  const selection = activeScope === 'global' ? details?.globalFeatures : details?.workspaceFeatures;
  const available = details?.availableFeatures ?? [];
  const selected = selection ?? (activeScope === 'workspace' ? details?.globalFeatures : null)
    ?? available.filter(feature => feature.defaultEnabled).map(feature => feature.name);
  const featureWrite = (enabledFeatures: string[] | null) => void run(() => usePluginsStore.getState().configurePlugin({
    target: plugin.target, settingsScope: activeScope, enabledFeatures
  }));

  return (
    <div className={SETTINGS_SPACE_ROW_CLASS}>
      {projectWritable ? (
        <SettingsFieldRow label={t('settings.plugins.page.field.scope')}>
          <SettingsChipGroup<PluginScope>
            aria-label={t('settings.plugins.page.field.scope')}
            value={activeScope}
            onChange={setScope}
            options={[
              { value: 'global', label: t('settings.plugins.scope.global'), disabled },
              { value: 'workspace', label: t('settings.plugins.scope.project'), disabled: disabled || !ready }
            ]}
          />
        </SettingsFieldRow>
      ) : null}
      {ready && lifecycle?.projectWriteBlock === 'registry-root-change' ? (
        <p className="typography-meta text-muted-foreground">{t('settings.plugins.projectOverrides.registryRootChange')}</p>
      ) : null}
      {available.length > 0 && (activeScope === 'workspace' || details?.globalFeaturesWritable) ? (
        <SettingsControlGroup title={t('settings.plugins.section.features')}>
          {available.map(feature => (
            <SettingsCheckboxRow key={feature.name} label={feature.name} ariaLabel={feature.name} info={feature.description}
              checked={selected.includes(feature.name)} disabled={disabled || !ready}
              onChange={checked => {
                const next = new Set(selected);
                if (checked) next.add(feature.name);
                else next.delete(feature.name);
                featureWrite(available.filter(item => next.has(item.name)).map(item => item.name));
              }}
            />
          ))}
          <Button variant="outline" disabled={disabled || !ready || selection == null} onClick={() => featureWrite(null)}>
            {t('settings.common.actions.reset')}
          </Button>
        </SettingsControlGroup>
      ) : null}
      <div hidden={activeScope !== 'global'}>
        <PluginSettingsEditor plugin={plugin} disabled={disabled} scope="global" values={plugin.globalSettings} />
      </div>
      {projectWritable && details ? (
        <div hidden={activeScope !== 'workspace'}>
          <PluginSettingsEditor plugin={plugin} disabled={disabled || !ready} scope="workspace" values={details.projectSettings} />
        </div>
      ) : null}
    </div>
  );
};

const NativePluginsPage: React.FC<{ directory: string | null }> = ({ directory }) => {
  const { t } = useI18n();
  const catalog = usePluginsStore(state => state.catalog);
  const loadedDirectory = usePluginsStore(state => state.loadedDirectory);
  const loadedRuntimeKey = usePluginsStore(state => state.loadedRuntimeKey);
  const isLoading = usePluginsStore(state => state.isLoading);
  const loadError = usePluginsStore(state => state.error);
  const isMutating = usePluginsStore(state => state.isMutating);
  const extensions = usePluginsStore(state => state.extensions);
  const [selection, setSelection] = React.useState<PluginSelection | null>(null);
  const [addOpen, setAddOpen] = React.useState(false);
  const [sourcesOpen, setSourcesOpen] = React.useState(false);
  const mutations = usePluginMutations(catalog, () => setSelection(null));
  const {
    pending, operationError, run, deleteTarget, requestDelete, cancelDelete, remove,
    upgradingAll, upgradeAll, updatePlugin, toggleExtensionProvider, toggleExtensionItem,
  } = mutations;
  const marketplace = usePluginMarketplace(catalog, run);

  const current = catalog !== null && loadedDirectory === directory && loadedRuntimeKey === getRuntimeKey();
  const disabled = pending || isMutating || !current;

  React.useEffect(() => { void usePluginsStore.getState().loadPlugins({ directory }); }, [directory]);
  React.useEffect(() => {
    const add = () => setAddOpen(true);
    window.addEventListener('ohpichamber:settings-open-plugin-add', add);
    return () => window.removeEventListener('ohpichamber:settings-open-plugin-add', add);
  }, []);

  const plugin = current && selection?.kind === 'plugin'
    ? catalog.plugins.find(entry => entry.id === selection.id)
    : undefined;
  const extension = current && selection?.kind === 'local'
    ? catalog.localExtensions.find(entry => entry.extensionId === selection.extensionId)
    : undefined;
  const deleteName = deleteTarget?.kind === 'plugin' ? deleteTarget.plugin.name : deleteTarget?.extension.extensionId ?? '';

  const dialogs = (
    <>
      <AddPluginDialog open={addOpen && current} onOpenChange={setAddOpen} />
      <MarketplaceSourcesDialog open={sourcesOpen && current} onOpenChange={setSourcesOpen} />
      <Dialog open={deleteTarget !== null} onOpenChange={open => { if (!open && !pending) cancelDelete(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.plugins.sidebar.deleteDialog.title')}</DialogTitle>
            <DialogDescription>{t('settings.plugins.sidebar.deleteDialog.description', { name: deleteName })}</DialogDescription>
          </DialogHeader>
          {operationError ? <p role="alert" className="typography-meta text-[var(--status-error)]">{operationError}</p> : null}
          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={cancelDelete} disabled={pending}>
              {t('settings.common.actions.cancel')}
            </Button>
            <Button size="sm" variant="destructive" onClick={remove} disabled={pending}>
              {pending ? t('settings.plugins.sidebar.actions.deleting') : t('settings.common.actions.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  if (!current) {
    return (
      <>
        <SettingsPageLayout
          title={t('settings.page.plugins.title')}
          description={t('settings.plugins.grid.description')}
          headerEnd={(
            <Button
              variant="ghost"
              size="icon"
              className={SETTINGS_ICON_BUTTON_CLASS}
              onClick={() => void usePluginsStore.getState().loadPlugins({ directory, force: true })}
              disabled={isLoading || !directory}
              aria-label={t('settings.plugins.action.refresh')}
              title={t('settings.plugins.action.refresh')}
            >
              <Icon name="refresh" className={cn('size-4', isLoading && 'animate-spin')} />
            </Button>
          )}
        >
          {isLoading || (!loadError && directory) ? (
            <p role="status" className="flex items-center gap-2 typography-meta text-muted-foreground">
              <Icon name="loader-4" className="size-4 animate-spin" />
              {t('settings.plugins.status.loading')}
            </p>
          ) : null}
          {!directory ? <p className="typography-meta text-muted-foreground">{t('settings.plugins.error.workspaceRequired')}</p> : null}
          {loadError ? (
            <p role="alert" className="typography-meta text-[var(--status-error)]">
              {formatMarketplaceProblem(loadError instanceof CanonicalApiError ? loadError.problem : null, t)}
            </p>
          ) : null}
        </SettingsPageLayout>
        {dialogs}
      </>
    );
  }

  const backButton = <SettingsBackButton label={t('settings.plugins.page.back')} onClick={() => setSelection(null)} />;
  const deleteButton = (target: DeleteTarget) => (
    <Button
      variant="ghost"
      size="xs"
      className="text-[var(--status-error)] hover:text-[var(--status-error)]"
      onClick={() => requestDelete(target)}
      disabled={disabled}
    >
      <Icon name="delete-bin" className="size-3.5" />
      {t('settings.common.actions.delete')}
    </Button>
  );

  const hasActiveWorkers = catalog.workers.length > 0;
  const lifecycleSection = hasActiveWorkers ? (
    <SettingsSection divider={false} contentClassName={SETTINGS_SPACE_ROW_CLASS}>
      <p className="typography-meta text-muted-foreground">{t('settings.plugins.apply.nextSession')}</p>
    </SettingsSection>
  ) : null;

  if (plugin) {
    const details = [plugin.description, ...(plugin.enabledFeatures ?? [])].filter(Boolean).join(' · ');
    const update = updateFor(catalog.availableUpdates, plugin);
    const marketplaceEntry = marketplaceEntryFor(catalog.marketplace, plugin);
    return (
      <>
        <SettingsPageLayout
          title={plugin.name}
          titleLeading={backButton}
          headerEnd={deleteButton({ kind: 'plugin', plugin })}
          titleAccessory={<ScopeChip scope={plugin.scope} />}
        >
          {lifecycleSection}
          <SettingsSection divider={hasActiveWorkers} contentClassName={SETTINGS_SPACE_ROW_CLASS}>
            {operationError ? <p role="alert" className="typography-meta text-[var(--status-error)]">{operationError}</p> : null}
            {update ? (
              <p className="typography-meta text-[var(--status-info)]">
                {t('settings.plugins.update.badge', { from: update.from, to: update.to })}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() => void run(() => usePluginsStore.getState().configurePlugin({ target: plugin.target, enabled: !plugin.enabled }))}
              >
                {t(plugin.enabled ? 'settings.plugins.action.disable' : 'settings.plugins.action.enable')}
              </Button>
              {plugin.target.kind === 'marketplace' ? (
                <Button variant="outline" disabled={disabled} onClick={() => void updatePlugin(plugin)}>
                  {t('settings.plugins.action.update')}
                </Button>
              ) : null}
              <Button variant="destructive" disabled={disabled} onClick={() => requestDelete({ kind: 'plugin', plugin })}>
                {t('settings.plugins.action.uninstall')}
              </Button>
            </div>
            {!hasActiveWorkers ? (
              <p className="typography-meta text-muted-foreground">{t('settings.plugins.apply.nextSession')}</p>
            ) : null}
          </SettingsSection>

          <SettingsSection
            title={t('settings.plugins.page.header.entry')}
            description={details || undefined}
          >
            <SettingsFieldRow label={t('settings.plugins.page.field.spec')}>
              <span className="min-w-0 truncate font-mono typography-meta text-foreground">
                {plugin.target.kind === 'package' ? plugin.target.name : `${plugin.target.name} · ${plugin.target.marketplace}`}
              </span>
            </SettingsFieldRow>
            <SettingsFieldRow label={t('settings.ohpichamber.about.field.version')}>
              <span className="typography-meta text-foreground">{plugin.version || '—'}</span>
            </SettingsFieldRow>
            <SettingsFieldRow label={t('settings.plugins.page.field.scope')}>
              <ScopeChip scope={plugin.scope} />
            </SettingsFieldRow>
          </SettingsSection>

          {plugin.target.kind === 'marketplace' ? <MarketplaceDetailsSection entry={marketplaceEntry} /> : null}

          <SettingsSection
            title={t('settings.plugins.section.configuration')}
            settingsItem="plugins.settings"
          >
            <PluginConfiguration key={JSON.stringify([catalog.workspaceId, plugin.id])} plugin={plugin} revision={catalog.revision}
              workspaceId={catalog.workspaceId} disabled={disabled} run={run} />
          </SettingsSection>
        </SettingsPageLayout>
        {dialogs}
      </>
    );
  }

  if (extension) {
    return (
      <>
        <SettingsPageLayout
          title={t('settings.plugins.page.header.file')}
          titleLeading={backButton}
          headerEnd={deleteButton({ kind: 'local', extension })}
          titleAccessory={(
            <span className="flex items-center gap-1.5">
              <ScopeChip scope="workspace" />
              <SettingsCardChip>{extension.extensionId}</SettingsCardChip>
            </span>
          )}
        >
          {lifecycleSection}
          {operationError ? (
            <SettingsSection divider={hasActiveWorkers} contentClassName={SETTINGS_SPACE_ROW_CLASS}>
              <p role="alert" className="typography-meta text-[var(--status-error)]">{operationError}</p>
            </SettingsSection>
          ) : null}

          <SettingsSection
            title={t('settings.plugins.local.title')}
            divider={hasActiveWorkers || operationError !== null}
          >
            <SettingsFieldRow label={t('settings.plugins.page.field.fileName')}>
              <span className="min-w-0 truncate font-mono typography-meta text-foreground">{extension.relativePath}</span>
            </SettingsFieldRow>
          </SettingsSection>

          <SettingsSection
            title={t('settings.plugins.page.field.content')}
            settingsItem="plugins.content"
          >
            <LocalExtensionEditor key={extension.extensionId} extension={extension} revision={catalog.revision} disabled={disabled} />
          </SettingsSection>
        </SettingsPageLayout>
        {dialogs}
      </>
    );
  }

  const updates = catalog.availableUpdates;

  return (
    <>
      <SettingsPageLayout
        title={t('settings.page.plugins.title')}
        description={t('settings.plugins.grid.description')}
        headerEnd={(
          <div className="flex items-center gap-2">
            {updates.length > 0 ? (
              <Button variant="outline" size="sm" onClick={() => void upgradeAll()} disabled={upgradingAll || disabled}>
                <Icon name="refresh" className={cn('size-3.5', upgradingAll && 'animate-spin')} />
                {upgradingAll ? t('settings.plugins.upgradeAll.running') : t('settings.plugins.action.upgradeAll')}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              className={SETTINGS_ICON_BUTTON_CLASS}
              onClick={() => void usePluginsStore.getState().loadPlugins({ directory, force: true })}
              disabled={isLoading || isMutating}
              aria-label={t('settings.plugins.action.refresh')}
              title={t('settings.plugins.action.refresh')}
            >
              <Icon name="refresh" className={cn('size-4', (isLoading || isMutating) && 'animate-spin')} />
            </Button>
          </div>
        )}
      >
        {operationError ? <p role="alert" className="mb-4 typography-meta text-[var(--status-error)]">{operationError}</p> : null}
        {lifecycleSection}

        <InstalledPlugins
          catalog={catalog}
          disabled={disabled}
          onAdd={() => setAddOpen(true)}
          setSelection={setSelection}
          mutations={mutations}
        />

        {(() => {
          const pluginCapabilities = extensions ? filterPluginCapabilities(extensions) : null;
          if (!pluginCapabilities || pluginCapabilities.items.length === 0) return null;
          return (
            <ExtensionControlCenter
              inventory={pluginCapabilities}
              disabled={disabled}
              onToggleProvider={(providerId, enabled) => void toggleExtensionProvider(providerId, enabled)}
              onToggleItem={(providerId, extensionId, enabled) => void toggleExtensionItem(providerId, extensionId, enabled)}
            />
          );
        })()}

        <PluginMarketplace
          catalog={catalog}
          disabled={disabled}
          marketplace={marketplace}
          onOpenSources={() => setSourcesOpen(true)}
        />
      </SettingsPageLayout>
      {dialogs}
    </>
  );
};

export const PluginsPage: React.FC = () => {
  const directory = useSettingsDirectory();
  return <NativePluginsPage key={JSON.stringify([getRuntimeKey(), directory])} directory={directory} />;
};
