import React from 'react';
import { useI18n } from '@/lib/i18n';
import {
  getSettingsPageMeta,
  resolveSettingsSlug,
  type SettingsPageSlug,
} from '@/lib/settings/metadata';

const SETTINGS_DETAIL_HISTORY_KEY = '__ohpichamberSettingsDetail';

export type MobileStage = 'nav' | 'page-sidebar' | 'page-content';
type SettingsDetailHistoryEntry = {
  page: SettingsPageSlug;
  stage: 'page-content';
};

interface SettingsDetailHistoryCandidate {
  page?: string | null;
  stage?: 'page-content' | null;
}

interface SettingsHistoryState {
  [SETTINGS_DETAIL_HISTORY_KEY]?: SettingsDetailHistoryCandidate | null;
}

function getSettingsDetailHistoryEntry(state: SettingsHistoryState | null): SettingsDetailHistoryEntry | null {
  const detail = state?.[SETTINGS_DETAIL_HISTORY_KEY];
  if (detail?.page == null || detail.stage !== 'page-content') {
    return null;
  }

  return { page: resolveSettingsSlug(detail.page), stage: detail.stage };
}

function getCurrentHistoryState(): SettingsHistoryState {
  const state: SettingsHistoryState | null = window.history.state;
  return state ?? {};
}

interface MobileHistoryOptions {
  isMobile: boolean;
  settingsSlug: SettingsPageSlug;
  mobileStage: MobileStage;
  setMobileStage: React.Dispatch<React.SetStateAction<MobileStage>>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  registerBackHandler?: (handler: (() => boolean) | null) => void;
}

export function useSettingsMobileHistory({
  isMobile, settingsSlug, mobileStage, setMobileStage, containerRef, registerBackHandler,
}: MobileHistoryOptions) {
  const { t } = useI18n();
  const shouldFocusMobilePageContentRef = React.useRef(false);

  const showBackButton = isMobile && mobileStage !== 'nav';
  const backButtonTargetsPageSidebar = isMobile
    && mobileStage === 'page-content'
    && getSettingsPageMeta(settingsSlug)?.kind === 'split';
  const mobileBackButtonLabel = backButtonTargetsPageSidebar
    ? t('settings.view.actions.back')
    : showBackButton
      ? t('settings.view.actions.backToSettings')
      : t('settings.view.actions.closeSettings');

  const pushMobileSplitDetailHistory = React.useCallback((slug: SettingsPageSlug) => {
    if (registerBackHandler) {
      return;
    }

    const currentDetail = getSettingsDetailHistoryEntry(window.history.state);
    if (currentDetail?.page === slug && currentDetail.stage === 'page-content') {
      return;
    }

    window.history.pushState(
      {
        ...getCurrentHistoryState(),
        [SETTINGS_DETAIL_HISTORY_KEY]: { page: slug, stage: 'page-content' },
      },
      '',
      window.location.href,
    );
  }, [registerBackHandler]);

  const handleMobilePageSidebarItemSelect = React.useCallback(() => {
    shouldFocusMobilePageContentRef.current = true;
    setMobileStage('page-content');
    pushMobileSplitDetailHistory(settingsSlug);
  }, [pushMobileSplitDetailHistory, setMobileStage, settingsSlug]);

  React.useEffect(() => {
    if (!isMobile || mobileStage !== 'page-content' || !shouldFocusMobilePageContentRef.current) {
      return;
    }

    shouldFocusMobilePageContentRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      containerRef.current
        ?.querySelector<HTMLElement>('[data-settings-page-heading]')
        ?.focus({ preventScroll: true });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [containerRef, isMobile, mobileStage, settingsSlug]);

  const handleBack = React.useCallback(() => {
    if (backButtonTargetsPageSidebar) {
      const currentDetail = getSettingsDetailHistoryEntry(window.history.state);
      if (currentDetail?.page === settingsSlug) {
        window.history.back();
        return;
      }
      setMobileStage('page-sidebar');
      return;
    }

    setMobileStage('nav');
  }, [backButtonTargetsPageSidebar, setMobileStage, settingsSlug]);

  React.useEffect(() => {
    if (!registerBackHandler) {
      return;
    }
    registerBackHandler(() => {
      if (!isMobile || mobileStage === 'nav') {
        return false;
      }
      handleBack();
      return true;
    });
    return () => registerBackHandler(null);
  }, [handleBack, isMobile, mobileStage, registerBackHandler]);

  React.useEffect(() => {
    if (!isMobile || registerBackHandler) {
      return;
    }

    const handlePopState = (event: PopStateEvent) => {
      if (getSettingsPageMeta(settingsSlug)?.kind !== 'split') {
        return;
      }

      const detail = getSettingsDetailHistoryEntry(event.state);
      if (detail?.page === settingsSlug) {
        setMobileStage('page-content');
        return;
      }

      setMobileStage((stage) => stage === 'page-content' ? 'page-sidebar' : stage);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [isMobile, registerBackHandler, setMobileStage, settingsSlug]);

  return { showBackButton, mobileBackButtonLabel, handleBack, handleMobilePageSidebarItemSelect };
}
