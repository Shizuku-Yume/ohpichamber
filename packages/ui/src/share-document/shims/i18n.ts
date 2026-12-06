export { useI18n } from '@/lib/i18n/useI18n';
export type { I18nKey, I18nParams, Locale } from '@/lib/i18n/store';

let intlLocale = 'en-US';

export const getCurrentIntlLocale = (): string => intlLocale;

export const setShareIntlLocale = (locale: string): void => {
  intlLocale = locale;
};
