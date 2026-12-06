import { describe, expect, test } from 'bun:test';

import { sessionReferencesI18n } from './session-references.i18n';

const locales = ['en', 'zh-CN'] as const;

describe('session reference translations', () => {
  test('provides every key in every supported locale, translated', () => {
    const english: Record<string, string> = sessionReferencesI18n.en;
    const keys = Object.keys(english);
    for (const locale of locales) {
      const translated: Record<string, string> = sessionReferencesI18n[locale];
      expect(Object.keys(translated)).toEqual(keys);
      for (const key of keys) {
        expect(translated[key]).toBeTruthy();
        if (locale !== 'en') expect(translated[key]).not.toBe(english[key]);
      }
    }
  });
});
