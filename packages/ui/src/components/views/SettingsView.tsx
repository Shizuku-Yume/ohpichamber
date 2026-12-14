import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { cn } from '@/lib/utils';
import {
  formatShortcutForDisplay,
  getEffectiveShortcutCombo,
} from '@/lib/shortcuts';
import { useUIStore } from '@/stores/useUIStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { Button } from '@/components/ui/button';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { SettingsSplitStage } from '@/components/views/SettingsSplitStage';
import { SettingsScrollbarTopClearanceContext } from '@/components/sections/shared/settingsScrollbarClearance';
import {
  SettingsAvailabilityProvider,
  SettingsBadge,
} from '@/components/sections/shared/SettingsSection';
import { useDeviceInfo } from '@/lib/device';
import { isDesktopLocalOriginActive, isDesktopPlatform, isDesktopShell, isWebRuntime } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { Icon } from "@/components/icon/Icon";
import {
  SETTINGS_PAGE_METADATA,
  getSettingsPageMeta,
  resolveSettingsSlug,
  type SettingsPageSlug,
  type SettingsRuntimeContext,
} from '@/lib/settings/metadata';
import { settingsPageTitleKey } from '@/lib/settings/pageTitle';
import { acknowledgeNewSettingPage, getNewSettingPages } from '@/lib/settings/newSettings';
import { MOBILE_HEADER_BUTTON_CLASS, MOBILE_HEADER_CLASS, MOBILE_HEADER_TITLE_CLASS } from '@/components/ui/mobileHeader';
import { SettingsNavigation } from './SettingsNavigation';
import { SettingsPageBody, SettingsPageSidebar } from './SettingsPageBody';
import { isPageAvailable, useSettingsPageData } from './useSettingsPageData';
import { useSettingsMobileHistory, type MobileStage } from './useSettingsMobileHistory';
import { useSettingsSearch } from './useSettingsSearch';

const SETTINGS_SPLIT_SIDEBAR_WIDTH = 280;
const SETTINGS_CLOSE_BUTTON_CLEARANCE = 32;

interface SettingsViewProps {
  onClose?: () => void;
  forceMobile?: boolean;
  isWindowed?: boolean;
  visiblePageSlugs?: SettingsPageSlug[];
  registerBackHandler?: (handler: (() => boolean) | null) => void;
  initialMobileStage?: MobileStage;
}

const pageOrder: SettingsPageSlug[] = [
  'general',
  'appearance',
  'chat',
  'notifications',
  'sessions',
  'shortcuts',
  'voice',
  'integrations',
  'usage',
  'about',
  'projects',
  'remote-instances',
  'tunnel',
  'git',
  // 'agent' group
  'providers',
  'web-search',
  'tools',
  'memory',
  'model-roles',
  'omp',
  'behavior',
  'agents',
  'commands',
  'mcp',
  'plugins',
  'magic-prompts',
  'snippets',
  'skills.installed',
  'skills.catalog',
];

function buildRuntimeContext(isDesktop: boolean, isMobile: boolean): SettingsRuntimeContext {
  const isWeb = !isDesktop && isWebRuntime();
  return { isWeb, isDesktop, isMobile };
}

export const SettingsView: React.FC<SettingsViewProps> = ({ onClose, forceMobile, isWindowed, visiblePageSlugs, initialMobileStage = 'nav', registerBackHandler }) => {
  const { t } = useI18n();
  const deviceInfo = useDeviceInfo();
  const isMobile = forceMobile ?? deviceInfo.isMobile;

  const settingsPageRaw = useUIStore((state) => state.settingsPage);
  const isSettingsDialogOpen = useUIStore((state) => state.isSettingsDialogOpen);
  const setSettingsPage = useUIStore((state) => state.setSettingsPage);
  const openSettingsShortcutOverride = useUIStore((state) => state.shortcutOverrides.open_settings);
  const settingsSlug = resolveSettingsSlug(settingsPageRaw);

  const [, refreshNewSettings] = React.useReducer((revision: number) => revision + 1, 0);
  const [mobileStage, setMobileStage] = React.useState<MobileStage>(initialMobileStage);
  const autoNavSlugRef = React.useRef<string>(settingsSlug);

  React.useEffect(() => {
    if (!isMobile && settingsSlug === 'home') {
      setSettingsPage('general');
    }
  }, [isMobile, setSettingsPage, settingsSlug]);

  const containerRef = React.useRef<HTMLDivElement>(null);

  const isDesktopApp = React.useMemo(() => {
    return isDesktopShell();
  }, []);
  const isDesktopLocalOrigin = React.useMemo(() => {
    return isDesktopShell() && isDesktopLocalOriginActive();
  }, []);
  const isMac = React.useMemo(() => {
    return isDesktopShell() && isDesktopPlatform('darwin');
  }, []);
  const isWindows = React.useMemo(() => {
    return isDesktopShell() && isDesktopPlatform('win32');
  }, []);
  const isLinux = React.useMemo(() => {
    return isDesktopShell() && isDesktopPlatform('linux');
  }, []);

  const runtimeCtx = React.useMemo(
    () => buildRuntimeContext(isDesktopApp, isMobile),
    [isDesktopApp, isMobile],
  );

  const visiblePages = React.useMemo(() => {
    const allowedPages = visiblePageSlugs ? new Set<SettingsPageSlug>(visiblePageSlugs) : null;
    return SETTINGS_PAGE_METADATA
      .filter((page) => page.slug !== 'home')
      .filter((page) => !allowedPages || allowedPages.has(page.slug))
      .filter((page) => isPageAvailable(page, runtimeCtx))
      .filter((page) => !(isMobile && page.slug === 'shortcuts'));
  }, [runtimeCtx, isMobile, visiblePageSlugs]);

  const sortedFilteredPages = React.useMemo(() => {
    const rank = new Map<SettingsPageSlug, number>(pageOrder.map((s, i) => [s, i]));
    return visiblePages
      .slice()
      .sort((a, b) => (rank.get(a.slug) ?? 999) - (rank.get(b.slug) ?? 999));
  }, [visiblePages]);

  const voiceSettings = useConfigStore(useShallow((state) => ({
    showMessageTTSButtons: state.showMessageTTSButtons,
    autoReadAloudEnabled: state.autoReadAloudEnabled,
    voiceProvider: state.voiceProvider,
    dictationEnabled: state.dictationEnabled,
    sttProvider: state.sttProvider,
  })));
  const overviewFeatureAvailable = useUIStore((state) => state.overviewFeatureAvailable);
  const searchAvailabilityCtx = React.useMemo(
    () => ({ ...runtimeCtx, isDesktopLocalOrigin, isMac, isWindows, isLinux, voiceSettings, overviewFeatureAvailable }),
    [runtimeCtx, isDesktopLocalOrigin, isMac, isWindows, isLinux, voiceSettings, overviewFeatureAvailable],
  );
  const newSettingPages = getNewSettingPages(searchAvailabilityCtx);
  const hasNewSettings = newSettingPages.some((page) => visiblePages.some((visible) => visible.slug === page));

  React.useEffect(() => {
    if (isMobile && mobileStage === 'nav') return;
    if (!newSettingPages.includes(settingsSlug)) return;
    if (!visiblePages.some((visible) => visible.slug === settingsSlug)) return;
    acknowledgeNewSettingPage(settingsSlug, searchAvailabilityCtx);
    refreshNewSettings();
  }, [isMobile, mobileStage, newSettingPages, settingsSlug, visiblePages, searchAvailabilityCtx]);

  useSettingsPageData(settingsSlug, isSettingsDialogOpen, isWindowed);

  const openPage = React.useCallback((slug: SettingsPageSlug) => {
    setSettingsPage(slug);
    autoNavSlugRef.current = slug;
    if (!isMobile) {
      return;
    }
    const def = getSettingsPageMeta(slug);
    if (!def || def.slug === 'home') {
      setMobileStage('nav');
      return;
    }
    setMobileStage(def.kind === 'split' ? 'page-sidebar' : 'page-content');
  }, [isMobile, setSettingsPage]);

  const activePageMeta = React.useMemo(() => {
    return getSettingsPageMeta(settingsSlug);
  }, [settingsSlug]);

  const getPageTitle = React.useCallback((slug: SettingsPageSlug): string => (
    slug === 'omp' ? t('settings.page.omp.title') : t(settingsPageTitleKey(slug))
  ), [t]);

  const search = useSettingsSearch({
    settingsSlug, containerRef, searchAvailabilityCtx, visiblePageSlugs, getPageTitle, openPage, isMobile, setMobileStage,
  });

  React.useEffect(() => {
    if (!isMobile) {
      return;
    }
    if (mobileStage !== 'nav') {
      return;
    }
    if (settingsSlug === 'home') {
      return;
    }
    if (autoNavSlugRef.current === settingsSlug) {
      return;
    }
    const def = getSettingsPageMeta(settingsSlug);
    if (!def || def.slug === 'home') {
      return;
    }
    autoNavSlugRef.current = settingsSlug;
    setMobileStage(def.kind === 'split' ? 'page-sidebar' : 'page-content');
  }, [isMobile, mobileStage, settingsSlug]);

  const { showBackButton, mobileBackButtonLabel, handleBack, handleMobilePageSidebarItemSelect } = useSettingsMobileHistory({
    isMobile, settingsSlug, mobileStage, setMobileStage, containerRef, registerBackHandler,
  });

  const openSettingsCombo = getEffectiveShortcutCombo(
    'open_settings',
    openSettingsShortcutOverride === undefined ? undefined : { open_settings: openSettingsShortcutOverride },
  );
  const closeSettingsTitle = openSettingsCombo
    ? t('settings.view.actions.closeSettingsWithShortcut', {
      shortcut: formatShortcutForDisplay(openSettingsCombo),
    })
    : t('settings.view.actions.closeSettings');

  const navigation = (
    <SettingsNavigation
      isMobile={isMobile}
      settingsSlug={settingsSlug}
      sortedFilteredPages={sortedFilteredPages}
      newSettingPages={newSettingPages}
      getPageTitle={getPageTitle}
      openPage={openPage}
      search={search}
    />
  );

  const renderMobileStage = () => {
    if (mobileStage === 'nav') {
      return (
        <div className="flex-1 min-h-0 overflow-hidden bg-background">
          <div className="flex h-full min-h-0 flex-col">
            <ErrorBoundary>{navigation}</ErrorBoundary>
          </div>
        </div>
      );
    }

    if (!activePageMeta) {
      return <div className="flex-1 bg-background" />;
    }

    if (activePageMeta.kind === 'split') {
      const showsContent = mobileStage === 'page-content';
      return (
        <SettingsSplitStage
          showSidebar={!showsContent}
          sidebar={<SettingsPageSidebar slug={settingsSlug} onItemSelect={handleMobilePageSidebarItemSelect} />}
          content={showsContent ? <SettingsPageBody slug={settingsSlug} runtimeCtx={runtimeCtx} /> : null}
        />
      );
    }

    const content = <SettingsPageBody slug={settingsSlug} runtimeCtx={runtimeCtx} />;

    return (
      <ScrollableOverlay outerClassName="flex-1 min-h-0" className="bg-background" disableHorizontal>
        <ErrorBoundary>{content}</ErrorBoundary>
      </ScrollableOverlay>
    );
  };

  const renderDesktopContent = () => {
    if (!activePageMeta || settingsSlug === 'home') {
      return null;
    }

    const scrollbarTopClearance = onClose ? SETTINGS_CLOSE_BUTTON_CLEARANCE : 0;
    const content = (
      <SettingsScrollbarTopClearanceContext.Provider value={scrollbarTopClearance}>
        <ErrorBoundary><SettingsPageBody slug={settingsSlug} runtimeCtx={runtimeCtx} /></ErrorBoundary>
      </SettingsScrollbarTopClearanceContext.Provider>
    );

    if (activePageMeta.kind === 'split') {
      return (
        <div className="flex h-full min-h-0 overflow-hidden">
          <div className="border-r bg-background" style={{ width: SETTINGS_SPLIT_SIDEBAR_WIDTH, minWidth: SETTINGS_SPLIT_SIDEBAR_WIDTH, borderColor: 'var(--interactive-border)' }}>
            <ErrorBoundary><SettingsPageSidebar slug={settingsSlug} /></ErrorBoundary>
          </div>
          <ScrollableOverlay outerClassName="flex-1 min-h-0" className="bg-background" disableHorizontal verticalTrackStart={scrollbarTopClearance}>
            {content}
          </ScrollableOverlay>
        </div>
      );
    }

    return (
      <ScrollableOverlay outerClassName="h-full min-h-0" className="bg-background" disableHorizontal verticalTrackStart={scrollbarTopClearance}>
        {content}
      </ScrollableOverlay>
    );
  };

  const closeButton = onClose ? (
    <Button
      variant="ghost"
      size={isMobile ? 'icon' : 'xs'}
      onClick={onClose}
      aria-label={t('settings.view.actions.closeSettings')}
      title={closeSettingsTitle}
      className={isMobile ? MOBILE_HEADER_BUTTON_CLASS : 'text-muted-foreground'}
    >
      <Icon name="close" className="size-5" />
    </Button>
  ) : null;

  return (
    <SettingsAvailabilityProvider value={searchAvailabilityCtx}>
      <div ref={containerRef} data-settings-view="true" className={cn('relative flex h-full min-h-0 flex-col overflow-hidden bg-background')}>
        {isMobile ? (
          <div
            className={cn(
              MOBILE_HEADER_CLASS,
              mobileStage !== 'nav' && 'border-b border-edge',
              'bg-background'
            )}
          >
            {showBackButton ? (
              <Button variant="ghost" size="icon" onClick={handleBack}
                aria-label={mobileBackButtonLabel}
                className={MOBILE_HEADER_BUTTON_CLASS}
              >
                <Icon name="arrow-left" className="size-5" />
              </Button>
            ) : null}

            <div className={cn('flex min-w-0 flex-1 items-center gap-2 truncate px-1', MOBILE_HEADER_TITLE_CLASS)}>
              <span className="truncate">
                {mobileStage === 'nav'
                  ? t('settings.view.home.title')
                  : (activePageMeta ? getPageTitle(activePageMeta.slug) : t('settings.view.home.title'))}
              </span>
              {(mobileStage === 'nav' && hasNewSettings) && (
                <SettingsBadge>{t('settings.view.badge.new')}</SettingsBadge>
              )}
            </div>

            {closeButton}
          </div>
        ) : (
          <>
            {showBackButton && (
              <div className={cn('absolute left-3 z-50', isWindowed ? 'top-2' : 'top-3')}>
                <Button variant="ghost" size="icon" onClick={handleBack}
                  aria-label={t('settings.view.actions.back')}
                  className="text-muted-foreground"
                >
                  <Icon name="arrow-left-s" className="size-5" />
                </Button>
              </div>
            )}

            {closeButton && (
              <div className={cn('absolute right-0.5 z-50', isWindowed ? 'top-0.5' : 'top-1')}>
                {closeButton}
              </div>
            )}
          </>
        )}

        <div className="flex flex-1 min-h-0 overflow-hidden">
          {isMobile ? (
            renderMobileStage()
          ) : (
            <>
              <div
                className="relative flex h-full min-h-0 w-36 min-w-36 flex-col overflow-hidden border-r bg-sidebar sm:w-64 sm:min-w-64"
                style={{
                  borderColor: 'var(--interactive-border)',
                }}
              >
                <ErrorBoundary>
                  {navigation}
                </ErrorBoundary>
              </div>

              <div className="flex-1 overflow-hidden bg-background">
                {renderDesktopContent()}
              </div>
            </>
          )}
        </div>
      </div>
    </SettingsAvailabilityProvider>
  );
};
