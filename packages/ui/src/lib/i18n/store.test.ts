import { beforeEach, describe, expect, test } from 'bun:test';
import { DEFAULT_LOCALE, type Locale } from './runtime';
import { resetI18nDictionaryCacheForTests, useI18nStore } from './store';

const defaultDictionary = useI18nStore.getState().dictionary;

const resetStore = () => {
  resetI18nDictionaryCacheForTests();
  useI18nStore.setState({
    locale: DEFAULT_LOCALE,
    dictionary: defaultDictionary,
    loadingLocale: null,
  });
};

const waitForLocaleLoadToSettle = async (locale: Locale) => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (useI18nStore.getState().loadingLocale !== locale) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Timed out waiting for ${locale} dictionary load`);
};

describe('i18n store', () => {
  beforeEach(resetStore);

  test('loads translated attachment actions and errors', async () => {
    try {
      useI18nStore.getState().setLocale('zh-CN');
      await waitForLocaleLoadToSettle('zh-CN');
      expect(useI18nStore.getState().dictionary['chat.fileAttachment.actions.attach']).toBe('附加文件');
      expect(useI18nStore.getState().dictionary['chat.fileAttachment.toast.attachFailed']).toBe('无法附加文件。请重试。');
    } finally {
      resetStore();
    }
  });

  test('retries loading the active locale when it is not cached', async () => {
    useI18nStore.setState({
      locale: 'zh-CN',
      dictionary: defaultDictionary,
      loadingLocale: null,
    });

    try {
      useI18nStore.getState().setLocale('zh-CN');

      expect(useI18nStore.getState().loadingLocale).toBe('zh-CN');
      await waitForLocaleLoadToSettle('zh-CN');
    } finally {
      resetStore();
    }
  });

  test('loads the simplified chinese dictionary', async () => {
    try {
      useI18nStore.getState().setLocale('zh-CN');

      expect(useI18nStore.getState().loadingLocale).toBe('zh-CN');
      await waitForLocaleLoadToSettle('zh-CN');
      expect(useI18nStore.getState().dictionary['chat.fileAttachment.actions.attach']).toBe('附加文件');
    } finally {
      resetStore();
    }
  });
});
