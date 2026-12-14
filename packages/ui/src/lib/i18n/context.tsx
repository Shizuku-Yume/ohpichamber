import React from 'react';

import { useI18nStore, formatMessage, type I18nKey, type I18nParams } from './store';
import { I18nContext, type I18nContextValue } from './react-context';
import { LOCALE_LABELS, LOCALES } from './runtime';
import { invokeDesktop } from '../desktop';

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const locale = useI18nStore((state) => state.locale);
  const dictionary = useI18nStore((state) => state.dictionary);
  const loading = useI18nStore((state) => state.loadingLocale !== null);
  const setLocale = useI18nStore((state) => state.selectLocale);

  React.useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    document.documentElement.lang = locale;
  }, [locale]);

  React.useEffect(() => {
    if (loading) return;
    invokeDesktop('desktop_set_locale', { locale }).catch((error) => {
      console.warn('[i18n] failed to sync locale to desktop shell', error);
    });
    invokeDesktop('desktop_set_tray_locale', { locale }).catch((error) => {
      console.warn('[i18n] failed to sync locale to desktop tray', error);
    });
  }, [locale, loading]);

  const value = React.useMemo<I18nContextValue>(() => {
    const t = (key: I18nKey, params?: I18nParams) => formatMessage(dictionary, key, params);
    return {
      locale,
      locales: LOCALES,
      setLocale,
      label: (targetLocale) => LOCALE_LABELS[targetLocale],
      t,
    };
  }, [dictionary, locale, setLocale]);

  return (
    <I18nContext.Provider value={value}>
      {children}
    </I18nContext.Provider>
  );
};
