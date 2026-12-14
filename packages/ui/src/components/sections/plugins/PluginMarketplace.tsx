import type { PluginCatalogState } from '@ohpichamber/agent-contract';
import type React from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SettingsCardChip, SettingsCardPill, SettingsCardToolbar } from '@/components/sections/shared/SettingsCards';
import { SETTINGS_SELECT_TRIGGER_CLASS, SETTINGS_HELPER_CLASS, SETTINGS_SPACE_ROW_CLASS, SettingsSection } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { CapabilityChips } from './PluginManifest';
import type { usePluginMarketplace } from './usePluginMarketplace';

interface PluginMarketplaceProps {
  catalog: PluginCatalogState;
  disabled: boolean;
  marketplace: ReturnType<typeof usePluginMarketplace>;
  onOpenSources: () => void;
}

export const PluginMarketplace: React.FC<PluginMarketplaceProps> = ({ catalog, disabled, marketplace, onOpenSources }) => {
  const { t } = useI18n();
  const {
    marketplaceRefreshing, refreshMarketplace, marketplaceScope, setMarketplaceScope,
    marketplaceQuery, setMarketplaceQuery, marketplaceCategory, setMarketplaceCategory,
    marketplaceEntries, marketplaceCategories, installedMarketplaceKeys, installFromMarketplace,
  } = marketplace;

  return (
    <SettingsSection
      title={t('settings.plugins.marketplace.title')}
      settingsItem="plugins.marketplace"
      headerAction={(
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => void refreshMarketplace()}>
            <Icon name="refresh" className={cn('size-3.5', marketplaceRefreshing && 'animate-spin')} />
            {t('settings.plugins.action.refresh')}
          </Button>
          <Button variant="ghost" size="sm" disabled={disabled} onClick={onOpenSources}>
            <Icon name="settings-3" className="size-3.5" />
            {t('settings.plugins.marketplace.sourcesButton')}
          </Button>
        </div>
      )}
      contentClassName={SETTINGS_SPACE_ROW_CLASS}
    >
      {/* The configured sources, or a line saying none is: the button that
          edits them sits in this section's header, so an absent row left
          the filter looking broken rather than empty. */}
      {catalog.marketplaceSources.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {catalog.marketplaceSources.map(source => (
            <SettingsCardChip key={source.name}>{source.name}</SettingsCardChip>
          ))}
        </div>
      ) : (
        <p className={SETTINGS_HELPER_CLASS}>{t('settings.plugins.marketplace.sources.empty')}</p>
      )}
      <SettingsCardToolbar
        className="mb-0"
        search={{
          value: marketplaceQuery,
          onChange: setMarketplaceQuery,
          placeholder: t('settings.plugins.grid.searchPlaceholder'),
        }}
        actions={(
          <Select
            value={marketplaceScope}
            onValueChange={value => {
              if (value === 'user' || value === 'project') setMarketplaceScope(value);
            }}
          >
            <SelectTrigger className={SETTINGS_SELECT_TRIGGER_CLASS} aria-label={t('settings.plugins.page.field.scope')}>
              <SelectValue>
                {marketplaceScope === 'user' ? t('settings.plugins.scope.user') : t('settings.plugins.scope.project')}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="project">{t('settings.plugins.scope.project')}</SelectItem>
              <SelectItem value="user">{t('settings.plugins.scope.user')}</SelectItem>
            </SelectContent>
          </Select>
        )}
      />

      {marketplaceCategories.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="chip" size="xs" aria-pressed={marketplaceCategory === null} onClick={() => setMarketplaceCategory(null)}>
            {t('settings.plugins.marketplace.allCategories')}
          </Button>
          {marketplaceCategories.map(([category, count]) => (
            <Button
              key={category}
              variant="chip"
              size="xs"
              aria-pressed={marketplaceCategory === category}
              onClick={() => setMarketplaceCategory(category)}
            >
              {category}
              <span className="tabular-nums">{count}</span>
            </Button>
          ))}
        </div>
      ) : null}

      {catalog.marketplace.length === 0 ? (
        <p className="py-2 typography-meta text-muted-foreground">
          {catalog.marketplaceSources.length === 0
            ? t('settings.plugins.marketplace.empty')
            : t('settings.plugins.marketplace.emptyInSources')}
        </p>
      ) : marketplaceEntries.length === 0 ? (
        <p className="py-2 typography-meta text-muted-foreground">
          {t('settings.plugins.grid.noMatches', { query: marketplaceQuery.trim() })}
        </p>
      ) : null}

      <div className="space-y-1">
        {marketplaceEntries.map(entry => {
          const installed = installedMarketplaceKeys.has(`${entry.name}@${entry.marketplace}@${marketplaceScope}`);
          return (
            <div key={`${entry.marketplace}:${entry.name}`} className="flex min-w-0 flex-col gap-2 py-3 @xl:flex-row @xl:items-start @xl:gap-4">
              <div className="min-w-0 flex-1 break-words">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <p className="max-w-full truncate typography-ui-label text-foreground" title={entry.name}>{entry.name}</p>
                  <span className="max-w-full shrink-0 truncate font-mono typography-micro text-muted-foreground" title={entry.version ?? undefined}>{entry.version ?? '—'}</span>
                  <SettingsCardChip className="max-w-full truncate" title={entry.marketplace}>{entry.marketplace}</SettingsCardChip>
                  {installed ? (
                    <span className="max-w-full truncate"><SettingsCardPill tone="success">{t('settings.plugins.marketplace.installed')}</SettingsCardPill></span>
                  ) : null}
                </div>
                {entry.description ? <p className="line-clamp-2 typography-micro text-muted-foreground">{entry.description}</p> : null}
                <div className="mt-1 flex flex-wrap items-center gap-1.5 typography-micro text-muted-foreground">
                  <CapabilityChips details={entry.details} />
                </div>
              </div>
              <Button
                variant={installed ? 'ghost' : 'outline'}
                size="sm"
                className="max-w-full shrink-0 self-start whitespace-normal break-words"
                disabled={disabled || installed}
                onClick={() => installFromMarketplace(entry)}
              >
                {installed ? t('settings.plugins.marketplace.installed') : t('settings.plugins.action.install')}
              </Button>
            </div>
          );
        })}
      </div>
    </SettingsSection>
  );
};
