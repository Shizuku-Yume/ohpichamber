export type Locale = 'en' | 'zh-CN';

export const LOCALES = ['en', 'zh-CN'] as const satisfies readonly Locale[];

export const DEFAULT_LOCALE: Locale = 'en';

export const LOCALE_LABEL_KEYS: Record<Locale, 'common.language.english' | 'common.language.simplifiedChinese'> = {
  en: 'common.language.english',
  'zh-CN': 'common.language.simplifiedChinese',
};

export const LOCALE_STORAGE_KEY = 'ohpichamber.i18n.v1';

type StoredLocale = {
  locale?: unknown;
};

function supportedLocale(value: string | undefined | null): Locale | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.toLowerCase().replace(/_/g, '-');
  if (normalized.startsWith('zh')) {
    return 'zh-CN';
  }
  if (normalized.startsWith('en')) {
    return 'en';
  }
  return undefined;
}

export function normalizeLocale(value: string | undefined | null): Locale {
  return supportedLocale(value) ?? DEFAULT_LOCALE;
}

function readStoredLocale(): Locale | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }

  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (!raw) {
      return undefined;
    }
    const parsed = JSON.parse(raw) as StoredLocale;
    return typeof parsed.locale === 'string' ? supportedLocale(parsed.locale) : undefined;
  } catch {
    return undefined;
  }
}

export function writeStoredLocale(locale: Locale): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, JSON.stringify({ locale }));
  } catch {
    return;
  }
}

declare global {
  interface Window {
    __OHPICHAMBER_HOST_LANGUAGE__?: string;
  }
}

export function detectInitialLocale(): Locale {
  const stored = readStoredLocale();
  if (stored) {
    return stored;
  }

  const hostLanguage = globalThis.window?.__OHPICHAMBER_HOST_LANGUAGE__;
  if (hostLanguage) {
    return normalizeLocale(hostLanguage);
  }

  for (const language of globalThis.window?.navigator.languages ?? []) {
    const locale = supportedLocale(language);
    if (locale) return locale;
  }

  return DEFAULT_LOCALE;
}
