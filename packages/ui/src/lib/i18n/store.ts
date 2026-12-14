import { create } from 'zustand';

import { captureRuntimeInstance } from '../runtime-switch';
import { dict as enDict, type I18nKey } from './messages/en';
import { timelineNoticesI18n } from './messages/timeline-notices.i18n';
import { DEFAULT_LOCALE, detectInitialLocale, type Locale, writeStoredLocale } from './runtime';
import { formatTemplate, type I18nParams } from './format';

export type I18nDictionary = Record<I18nKey, string>;

type I18nState = {
  locale: Locale;
  dictionary: I18nDictionary;
  loadingLocale: Locale | null;
  setLocale: (locale: Locale) => Promise<boolean>;
  selectLocale: (locale: Locale, onApplied?: () => void) => Promise<boolean>;
  restoreLocale: () => Promise<boolean>;
};

const dictionaries = new Map<Locale, I18nDictionary>([[DEFAULT_LOCALE, enDict]]);

type DictionaryImporter = (locale: Locale) => Promise<I18nDictionary>;
let importDictionary: DictionaryImporter = loadDictionary;

export function resetI18nDictionaryCacheForTests(importer: DictionaryImporter = loadDictionary): void {
  importDictionary = importer;
  dictionaries.clear();
  dictionaries.set(DEFAULT_LOCALE, enDict);
}

/** One dictionary module; every locale file exports its strings as `dict`. */
type I18nModule = { readonly dict: Partial<I18nDictionary> };

// A total map rather than a switch, so the module contract is checked at each
// import instead of asserted after a union of import results.
const DICTIONARY_LOADERS = {
  en: () => import('./messages/en'),
  'zh-CN': () => import('./messages/zh-CN'),
} satisfies Record<Locale, () => Promise<I18nModule>>;

async function loadDictionary(locale: Locale): Promise<I18nDictionary> {
  const mod = await DICTIONARY_LOADERS[locale]();

  return { ...enDict, ...mod.dict, ...timelineNoticesI18n[locale] };
}

export const useI18nStore = create<I18nState>()((set, get) => {
  let latestSelection = 0;
  let latestProfile = 0;
  let selectionRevision = 0;
  let profileRevision = 0;
  let pendingLoad: symbol | undefined;
  type Selection = { current: () => boolean; settled: Promise<void>; release: () => void };
  let pendingSelection: Selection | undefined;

  const apply = async (
    locale: Locale,
    source: 'startup' | 'profile' | 'selection',
    current: () => boolean,
  ): Promise<boolean> => {
    const request = Symbol();
    let dictionary = dictionaries.get(locale);
    try {
      if (!dictionary) {
        pendingLoad = request;
        set({ loadingLocale: locale });
        dictionary = await importDictionary(locale);
      }
      while (source !== 'selection' && current() && pendingSelection?.current()) {
        await pendingSelection.settled;
      }
      if (!current()) return false;
      if (source === 'selection') selectionRevision++;
      if (source === 'profile') profileRevision++;
      dictionaries.set(locale, dictionary);
      if (source !== 'startup' || get().locale !== locale) writeStoredLocale(locale);
      if (source !== 'startup' || pendingLoad === request) pendingLoad = undefined;
      set({ locale, dictionary, loadingLocale: pendingLoad ? get().loadingLocale : null });
      return true;
    } catch (error) {
      if (current()) console.error(`[i18n] failed to load locale ${locale}`, error);
      return false;
    } finally {
      if (pendingLoad === request) {
        pendingLoad = undefined;
        set({ loadingLocale: null });
      }
    }
  };

  return {
    locale: DEFAULT_LOCALE,
    dictionary: enDict,
    loadingLocale: null,
    selectLocale: async (locale, onApplied) => {
      const isCurrentRuntime = captureRuntimeInstance();
      const request = ++latestSelection;
      let release = () => {};
      const settled = new Promise<void>((resolve) => { release = resolve; });
      const current = () => request === latestSelection && isCurrentRuntime();
      pendingSelection?.release();
      pendingSelection = { current, settled, release };
      try {
        const applied = await apply(locale, 'selection', current);
        if (applied && current()) onApplied?.();
        return applied;
      } finally {
        if (request === latestSelection) pendingSelection = undefined;
        release();
      }
    },
    setLocale: (locale) => {
      const isCurrentRuntime = captureRuntimeInstance();
      const request = ++latestProfile;
      const selection = selectionRevision;
      return apply(locale, 'profile', () => request === latestProfile && selection === selectionRevision && isCurrentRuntime());
    },
    restoreLocale: () => {
      const selection = selectionRevision;
      const profile = profileRevision;
      return apply(detectInitialLocale(), 'startup', () => selection === selectionRevision && profile === profileRevision);
    },
  };
});

export function initializeLocale(): void {
  void useI18nStore.getState().restoreLocale();
}

export function formatMessage(dictionary: I18nDictionary, key: I18nKey, params?: I18nParams): string {
  return formatTemplate(dictionary[key] ?? enDict[key] ?? key, params);
}

export type { I18nKey, I18nParams, Locale };
