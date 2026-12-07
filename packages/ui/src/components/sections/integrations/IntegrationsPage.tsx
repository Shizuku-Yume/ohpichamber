import React from 'react';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SettingsSection, SETTINGS_SPACE_ROW_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { useSourceControlProviders } from '@/lib/source-control/providers/registry';
import { SourceControlProviderCard } from './SourceControlProviderCard';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { useDeviceInfo } from '@/lib/device';
import { useUIStore } from '@/stores/useUIStore';

export const IntegrationsPage: React.FC = () => {
  const { t } = useI18n();
  const sourceControlProviders = useSourceControlProviders();
  const hasBuiltIn = sourceControlProviders.length > 0;
  const { isMobile } = useDeviceInfo();
  const canBrowseCatalog = !isMobile && !isMobileSurfaceRuntime();
  const openCatalog = () => {
    const ui = useUIStore.getState();
    ui.setSettingsDialogOpen(false);
    ui.setIntegrationsCatalogOpen(true);
  };

  return (
    <SettingsPageLayout
      title={t('settings.page.integrations.title')}
      description={t('settings.page.integrations.description')}
      showSaveStatus
      headerEnd={canBrowseCatalog ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 shrink-0 gap-1.5"
          data-settings-item="integrations.browse"
          title={t('settings.integrations.browse.hint')}
          onClick={openCatalog}
        >
          <Icon name="apps-2-add" className="size-4" />
          {t('settings.integrations.browse.label')}
        </Button>
      ) : null}
    >
      {hasBuiltIn ? (
        <SettingsSection
          title={t('settings.integrations.firstParty.title')}
          info={t('settings.integrations.firstParty.info')}
          settingsItem="integrations.first-party"
          contentClassName={SETTINGS_SPACE_ROW_CLASS}
        >
          {sourceControlProviders.map((descriptor) => (
            <SourceControlProviderCard key={descriptor.id} descriptor={descriptor} startsOpen={sourceControlProviders.length === 1} />
          ))}
        </SettingsSection>
      ) : null}
    </SettingsPageLayout>
  );
};
