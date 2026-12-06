import { describe, expect, test } from 'bun:test';

import { autocompleteScopeI18n } from './autocomplete-scope.i18n';

const locales = ['en', 'zh-CN'] as const;
// Product names stay as written in every locale, and so does a word some languages share with English.
const sameAsEnglish = (key: string) => key.endsWith('.omp') || key.endsWith('.ohpichamber');

describe('autocomplete scope translations', () => {
  test('provides every key in every supported locale, translated', () => {
    const english: Record<string, string> = autocompleteScopeI18n.en;
    const keys = Object.keys(english);
    for (const locale of locales) {
      const translated: Record<string, string> = autocompleteScopeI18n[locale];
      expect(Object.keys(translated)).toEqual(keys);
      for (const key of keys) {
        expect(translated[key]).toBeTruthy();
        if (locale !== 'en' && !sameAsEnglish(key)) expect(translated[key]).not.toBe(english[key]);
      }
    }
  });
});
