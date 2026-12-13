import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { MOBILE_HEADER_BUTTON_CLASS, MOBILE_HEADER_CLASS, MOBILE_HEADER_TITLE_CLASS } from '@/components/ui/mobileHeader';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { MobileFullscreenSurface } from './MobileFullscreenSurface';
import { MOBILE_SETTINGS_PAGES, type MobileSettingsStage } from './mobileSettingsNavigation';

const SettingsView = React.lazy(() => import('@/components/views/SettingsView').then((module) => ({ default: module.SettingsView })));

export const MobileSettingsSurface: React.FC<{
  variant: 'fullscreen' | 'dialog';
  initialMobileStage: MobileSettingsStage;
  registerBackHandler: (handler: (() => boolean) | null) => void;
  onClose: () => void;
}> = ({ variant, initialMobileStage, registerBackHandler, onClose }) => {
  const { t } = useI18n();
  const loadingHeader = (
    <header className={MOBILE_HEADER_CLASS}>
      <span role="status" className={cn('min-w-0 flex-1 truncate px-1', MOBILE_HEADER_TITLE_CLASS)}>
        {t('common.loading')}
      </span>
      <Button variant="ghost" size="icon" className={MOBILE_HEADER_BUTTON_CLASS} aria-label={t('settings.view.actions.closeSettings')} onClick={onClose}>
        <Icon name="close" className="size-5" />
      </Button>
    </header>
  );

  return (
    <MobileFullscreenSurface open variant={variant} dialogAlign="app" onClose={onClose} ariaLabel={t('mobile.menu.settings')} headerless>
      <ErrorBoundary>
        <React.Suspense fallback={loadingHeader}>
          <SettingsView
            forceMobile
            isWindowed
            initialMobileStage={initialMobileStage}
            registerBackHandler={registerBackHandler}
            visiblePageSlugs={[...MOBILE_SETTINGS_PAGES]}
            onClose={onClose}
          />
        </React.Suspense>
      </ErrorBoundary>
    </MobileFullscreenSurface>
  );
};
