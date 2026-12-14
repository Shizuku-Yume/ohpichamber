import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '../runtime-switch';
import { DEFAULT_LOCALE, LOCALE_STORAGE_KEY, type Locale } from './runtime';
import { resetI18nDictionaryCacheForTests, useI18nStore, type I18nDictionary } from './store';

const defaultDictionary = useI18nStore.getState().dictionary;

const deferred = () => {
  let resolve!: (dictionary: I18nDictionary) => void;
  const promise = new Promise<I18nDictionary>((done) => { resolve = done; });
  return { promise, resolve };
};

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
  afterEach(resetStore);

  test('keeps the effective dictionary and preference on failure, and accepts a retry', async () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const browser = new Window({ url: 'http://localhost' });
    Object.defineProperty(globalThis, 'window', { value: browser, configurable: true });
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const { selectLocale, restoreLocale } = useI18nStore.getState();
    try {
      window.__OHPICHAMBER_HOST_LANGUAGE__ = 'en-US';
      await restoreLocale();
      expect(browser.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
      await selectLocale('en');
      resetI18nDictionaryCacheForTests(async () => { throw new Error('offline'); });
      let writes = 0;
      const save = () => { writes++; };
      const loading = selectLocale('zh-CN', save);
      expect(useI18nStore.getState().loadingLocale).toBe('zh-CN');
      expect(useI18nStore.getState().locale).toBe('en');
      expect(useI18nStore.getState().dictionary).toBe(defaultDictionary);
      expect(await loading).toBe(false);
      expect(writes).toBe(0);
      expect(useI18nStore.getState().loadingLocale).toBeNull();
      expect(useI18nStore.getState().locale).toBe('en');
      expect(useI18nStore.getState().dictionary).toBe(defaultDictionary);
      expect(browser.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe(JSON.stringify({ locale: 'en' }));

      resetI18nDictionaryCacheForTests();
      expect(await selectLocale('zh-CN', save)).toBe(true);
      expect(writes).toBe(1);
      expect(useI18nStore.getState().locale).toBe('zh-CN');
      expect(useI18nStore.getState().dictionary['chat.fileAttachment.actions.attach']).toBe('附加文件');
      expect(browser.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe(JSON.stringify({ locale: 'zh-CN' }));
    } finally {
      error.mockRestore();
      if (previous) Object.defineProperty(globalThis, 'window', previous);
      else Reflect.deleteProperty(globalThis, 'window');
      await browser.happyDOM.close();
    }
  });

  test('only the last request of the same locale can commit', async () => {
    const { selectLocale } = useI18nStore.getState();
    const first = selectLocale('zh-CN');
    const second = selectLocale('en');
    const third = selectLocale('zh-CN');
    expect(await Promise.all([first, second, third])).toEqual([false, true, true]);
    expect(useI18nStore.getState().locale).toBe('zh-CN');
    expect(useI18nStore.getState().loadingLocale).toBeNull();
  });

  test('a delayed profile cannot overwrite a pending picker choice', async () => {
    const { selectLocale, setLocale } = useI18nStore.getState();
    const selected = selectLocale('zh-CN');
    const profile = setLocale('en');
    expect(await selected).toBe(true);
    expect(await profile).toBe(false);
    expect(useI18nStore.getState().locale).toBe('zh-CN');
  });

  test('a failed selection releases an overlapping profile restore', async () => {
    const { selectLocale, setLocale } = useI18nStore.getState();
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const abandoned = deferred();
      const profile = deferred();
      resetI18nDictionaryCacheForTests(() => abandoned.promise);
      const first = selectLocale('zh-CN');
      resetI18nDictionaryCacheForTests(() => profile.promise);
      const restored = setLocale('zh-CN');
      const translation = { ...defaultDictionary, 'chat.fileAttachment.actions.attach': '附加文件' };
      profile.resolve(translation);
      await Promise.resolve();
      resetI18nDictionaryCacheForTests(async () => { throw new Error('load failed'); });
      expect(await selectLocale('zh-CN')).toBe(false);
      expect(await restored).toBe(true);
      expect(useI18nStore.getState().dictionary).toBe(translation);
      abandoned.resolve(defaultDictionary);
      expect(await first).toBe(false);
      expect(useI18nStore.getState().dictionary).toBe(translation);
    } finally {
      error.mockRestore();
    }
  });

  test('a profile response from a retired runtime is ignored', async () => {
    const previous = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() };
    const restored = useI18nStore.getState().setLocale('zh-CN');
    try {
      switchRuntimeEndpoint({ apiBaseUrl: 'http://second.test' });
      expect(await restored).toBe(false);
      expect(useI18nStore.getState().locale).toBe('en');
      expect(useI18nStore.getState().loadingLocale).toBeNull();
    } finally {
      switchRuntimeEndpoint(previous);
    }
  });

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
