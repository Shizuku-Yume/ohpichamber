import React from 'react';
import { useI18n } from '@/lib/i18n';
import { ProviderApiKeyForm } from './ProviderApiKeyForm';

const ignoreKey = async () => { };

export const ProviderAuthMethodsLoading: React.FC<{ reserveApiKey: boolean }> = ({ reserveApiKey }) => {
  const { t } = useI18n();
  return (
    <div className="grid">
      {reserveApiKey ? (
        <div className="invisible col-start-1 row-start-1 min-w-0" aria-hidden="true" inert data-reserved-space>
          <ProviderApiKeyForm writeCanonicalKey={ignoreKey} disabled />
        </div>
      ) : null}
      <p className="col-start-1 row-start-1 py-1.5 typography-meta text-muted-foreground">
        {t('settings.providers.page.auth.loadingMethods')}
      </p>
    </div>
  );
};
