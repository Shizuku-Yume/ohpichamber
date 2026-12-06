import { describe, expect, test } from 'bun:test';

import { snippetsI18n } from './snippets.i18n';

const locales = ['en', 'zh-CN'] as const;

describe('snippet translations', () => {
  test('every locale has every key, translated', () => {
    const english = Object.entries(snippetsI18n.en);
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(snippetsI18n[locale]));
      expect([...dictionary.keys()].sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, englishText] of english) {
        expect(dictionary.get(key)?.trim()).toBeTruthy();
        if (locale !== 'en') {
          expect(`${locale} ${key}: ${dictionary.get(key)}`).not.toBe(`${locale} ${key}: ${englishText}`);
        }
      }
    }
  });
});
