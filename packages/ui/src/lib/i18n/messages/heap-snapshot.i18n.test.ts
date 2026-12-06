import { describe, expect, test } from 'bun:test';

import { heapSnapshotI18n } from './heap-snapshot.i18n';

const locales = ['en', 'zh-CN'] as const;

describe('heap snapshot translations', () => {
  test('every locale has every key, translated', () => {
    const english = Object.entries(heapSnapshotI18n.en);
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(heapSnapshotI18n[locale]));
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
