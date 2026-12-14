import type React from 'react';
import type { InstalledPluginEntry, MarketplaceEntry, MarketplacePluginDetails } from '@ohpichamber/agent-contract';
import { SettingsCardChip } from '@/components/sections/shared/SettingsCards';
import { SettingsFieldRow, SettingsSection } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';

/** Counts a declared capability without expanding its shape: a string is one item, a list/map is its length. */
const capabilityCount = (value: MarketplacePluginDetails[keyof MarketplacePluginDetails]): number => {
  if (typeof value === 'string') return 1;
  if (Array.isArray(value)) return value.length;
  if (value !== null && typeof value === 'object') return Object.keys(value).length;
  return 0;
};
const detailList = (value: MarketplacePluginDetails[keyof MarketplacePluginDetails]): string[] => {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  return [];
};

const ExternalDetailLink: React.FC<{ href: string; label: string }> = ({ href, label }) => (
  <a
    href={href}
    target="_blank"
    rel="noopener noreferrer"
    className="flex min-w-0 items-center gap-1 typography-meta text-[var(--status-info)] hover:underline"
    title={href}
  >
    <span className="shrink-0">{label}</span>
    <span className="truncate font-mono typography-micro">{href}</span>
  </a>
);

const CAPABILITY_LABEL = {
  commands: 'settings.plugins.details.commands',
  agents: 'settings.plugins.details.agents',
  hooks: 'settings.plugins.details.hooks',
  mcpServers: 'settings.plugins.details.mcpServers',
  lspServers: 'settings.plugins.details.lspServers',
  dapAdapters: 'settings.plugins.details.dapAdapters',
} as const;

const CAPABILITY_KEYS = ['commands', 'agents', 'hooks', 'mcpServers', 'lspServers', 'dapAdapters'] as const;

/** Declared capability counts as label and number chips. A capability the manifest does not declare is not shown. */
export const CapabilityChips: React.FC<{ details: MarketplacePluginDetails | undefined }> = ({ details }) => {
  const { t } = useI18n();
  if (!details) return null;
  const counted = CAPABILITY_KEYS.map(key => ({ key, count: capabilityCount(details[key]) })).filter(({ count }) => count > 0);
  if (counted.length === 0) return null;
  // A shrinkable wrapping row: a card footer with many kinds wraps them instead of running into the enable control.
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {counted.map(({ key, count }) => (
        <SettingsCardChip key={key}>
          <span>{t(CAPABILITY_LABEL[key])}</span>
          <span className="tabular-nums">{count}</span>
        </SettingsCardChip>
      ))}
    </div>
  );
};

/** Manifest details published by the marketplace catalog; absent details stay absent rather than invented. */
export const MarketplaceDetailsSection: React.FC<{ entry: MarketplaceEntry | undefined }> = ({ entry }) => {
  const { t } = useI18n();
  const details = entry?.details;
  if (!details) {
    return (
      <SettingsSection title={t('settings.plugins.details.title')}>
        <p className="typography-meta text-muted-foreground">{t('settings.plugins.details.none')}</p>
      </SettingsSection>
    );
  }
  const categories = [details.category, ...(details.tags ?? [])].filter((value): value is string => Boolean(value));
  // A capability the manifest does not declare is not a row: the list states
  // what the plugin carries, not what it lacks.
  const capabilities = ([
    ['commands', details.commands], ['agents', details.agents], ['hooks', details.hooks],
    ['mcpServers', details.mcpServers], ['lspServers', details.lspServers], ['dapAdapters', details.dapAdapters],
  ] as const).filter(([, value]) => capabilityCount(value) > 0);

  return (
    <SettingsSection title={t('settings.plugins.details.title')}>
      {details.author ? (
        <SettingsFieldRow label={t('settings.plugins.details.author')}>
          <span className="min-w-0 truncate typography-meta text-foreground">
            {details.author.name}
            {details.author.email ? ` · ${details.author.email}` : ''}
          </span>
        </SettingsFieldRow>
      ) : null}
      {details.license ? (
        <SettingsFieldRow label={t('settings.plugins.details.license')}>
          <span className="typography-meta text-foreground">{details.license}</span>
        </SettingsFieldRow>
      ) : null}
      {details.repository ? (
        <SettingsFieldRow label={t('settings.plugins.details.repository')}>
          <ExternalDetailLink href={details.repository} label={t('settings.plugins.details.repository')} />
        </SettingsFieldRow>
      ) : null}
      {details.homepage ? (
        <SettingsFieldRow label={t('settings.plugins.details.homepage')}>
          <ExternalDetailLink href={details.homepage} label={t('settings.plugins.details.homepage')} />
        </SettingsFieldRow>
      ) : null}
      {categories.length > 0 ? (
        <SettingsFieldRow label={t('settings.plugins.details.category')} alignEnd>
          <span className="flex min-w-0 flex-wrap justify-end gap-1">
            {categories.map(category => (
              <SettingsCardChip key={category}>{category}</SettingsCardChip>
            ))}
          </span>
        </SettingsFieldRow>
      ) : null}
      {(details.keywords ?? []).length > 0 ? (
        <SettingsFieldRow label={t('settings.plugins.details.keywords')} alignEnd>
          <span className="flex min-w-0 flex-wrap justify-end gap-1">
            {(details.keywords ?? []).slice(0, 12).map(keyword => (
              <SettingsCardChip key={keyword}>{keyword}</SettingsCardChip>
            ))}
          </span>
        </SettingsFieldRow>
      ) : null}
      {capabilities.map(([key, value]) => (
        <SettingsFieldRow
          key={key}
          label={t(CAPABILITY_LABEL[key])}
          description={detailList(value).slice(0, 6).join(', ') || undefined}
        >
          <span className="typography-meta tabular-nums text-foreground">{capabilityCount(value)}</span>
        </SettingsFieldRow>
      ))}
    </SettingsSection>
  );
};

export const ScopeChip: React.FC<{ scope: InstalledPluginEntry['scope'] }> = ({ scope }) => {
  const { t } = useI18n();
  return (
    <SettingsCardChip>
      {t(scope === 'workspace' ? 'settings.plugins.scope.workspace' : 'settings.plugins.scope.global')}
    </SettingsCardChip>
  );
};
