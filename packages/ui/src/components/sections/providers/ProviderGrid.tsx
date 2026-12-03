import React from 'react';
import type { Model, Provider } from '@ohpichamber/agent-contract';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsProjectSelector } from '@/components/sections/shared/SettingsProjectSelector';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import {
  SETTINGS_CARD_GRID_CLASS,
  SettingsAddCard,
  SettingsCard,
  SettingsCardPill,
  SettingsCardSearch,
} from '@/components/sections/shared/SettingsCards';
import {
  SETTINGS_ICON_BUTTON_CLASS,
  SETTINGS_WIDTH_SHORT_TEXT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import {
  getProviderCardStatus,
  type ProviderCardStatus,
  type ProviderEnvironmentStatus,
} from './providerAuth';

const EnvironmentPill: React.FC<{ environment: ProviderEnvironmentStatus | null }> = ({ environment }) => {
  const { t } = useI18n();
  const label = environment?.variable
    ? t('settings.providers.card.status.environmentVariable', { variable: environment.variable })
    : t('settings.providers.card.status.environment');
  return <SettingsCardPill tone="neutral">{label}</SettingsCardPill>;
};

const StatusPill: React.FC<{ status: ProviderCardStatus }> = ({ status }) => {
  const { t } = useI18n();
  if (status.kind === 'environment') {
    return <EnvironmentPill environment={status.environment} />;
  }
  return (
    <>
      <SettingsCardPill tone={status.kind === 'connected' ? 'success' : 'warning'}>
        {status.kind === 'connected'
          ? t('settings.providers.card.status.connected')
          : t('settings.providers.card.status.signInNeeded')}
      </SettingsCardPill>
      {status.environment ? <EnvironmentPill environment={status.environment} /> : null}
    </>
  );
};

interface ProviderGridProps {
  providers: readonly Provider[];
  models: readonly Model[];
  /** Providers whose environment credential a saved key would outrank. */
  keyProviders: ReadonlySet<string>;
  onSelect: (providerId: string) => void;
  onConnect: () => void;
  onAddKey: (providerId: string) => void;
  loadFailed?: boolean;
  onRetry?: () => void;
}

/** Browse view of the Providers page: one card per provider the workspace reports. */
export const ProviderGrid: React.FC<ProviderGridProps> = ({
  providers,
  models,
  keyProviders,
  onSelect,
  onConnect,
  onAddKey,
  loadFailed = false,
  onRetry,
}) => {
  const { t } = useI18n();
  const [query, setQuery] = React.useState('');
  const modelCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const model of models) counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
    return counts;
  }, [models]);
  const alphabetical = React.useMemo(() => [...providers].sort((a, b) =>
    (a.name || a.providerId).localeCompare(b.name || b.providerId, undefined, { sensitivity: 'base' })), [providers]);
  const filtered = rankByQuery(alphabetical, query, (provider) => [provider.name || provider.providerId, provider.providerId]);
  const hasQuery = query.trim().length > 0;
  return (
    <SettingsPageLayout
      title={t('settings.page.providers.title')}
      description={t('settings.providers.native.description')}
      headerEnd={<SettingsProjectSelector className={SETTINGS_WIDTH_SHORT_TEXT_CLASS} />}
    >
      {loadFailed ? (
        <div className="mb-4 flex flex-col gap-2">
          <p role="alert" className="typography-meta text-[var(--status-error)]">{t('settings.providers.page.state.unableToLoadProviderList')}</p>
          {onRetry ? (
            <Button variant="outline" size="xs" className="!font-normal" onClick={onRetry}>
              {t('settings.providers.page.actions.tryAgain')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {providers.length > 0 ? (
        <SettingsCardSearch value={query} onChange={setQuery} placeholder={t('settings.providers.grid.searchPlaceholder')} />
      ) : null}

      {providers.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.providers.grid.empty')}</p>
      ) : filtered.length === 0 ? (
        <p className="py-6 typography-meta text-muted-foreground">{t('settings.providers.grid.noMatches', { query: query.trim() })}</p>
      ) : null}

      <div className={SETTINGS_CARD_GRID_CLASS}>
        {hasQuery ? null : (
          <SettingsAddCard
            label={t('settings.providers.grid.connect')}
            hint={t('settings.providers.grid.connectHint')}
            onClick={onConnect}
            settingsItem="providers.connect"
          />
        )}
        {filtered.map((provider) => {
          const status = getProviderCardStatus(provider);
          const count = modelCounts.get(provider.providerId) ?? 0;
          // An environment-backed credential can still be outranked by a key
          // saved here, so those cards offer the key form directly.
          const offerKey = keyProviders.has(provider.providerId);
          const name = provider.name || provider.providerId;
          return (
            <SettingsCard
              key={provider.providerId}
              icon={<ProviderLogo providerId={provider.providerId} className="size-5" />}
              title={name}
              badges={status ? <StatusPill status={status} /> : null}
              footer={(
                <span
                  className="inline-flex items-center gap-1"
                  aria-label={t('settings.providers.card.models', { count })}
                >
                  <Icon name="stack" className="size-3.5 opacity-70" aria-hidden />
                  <span className="tabular-nums">{count}</span>
                </span>
              )}
              control={offerKey ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className={SETTINGS_ICON_BUTTON_CLASS}
                  aria-label={t('settings.providers.page.actions.addKeyFor', { provider: name })}
                  title={t('settings.providers.page.actions.addKeyFor', { provider: name })}
                  onClick={() => onAddKey(provider.providerId)}
                >
                  <Icon name="key" className="size-4" />
                </Button>
              ) : undefined}
              onOpen={() => onSelect(provider.providerId)}
            />
          );
        })}
      </div>
    </SettingsPageLayout>
  );
};
