import { describe, expect, test } from 'bun:test';
import { sessionCostI18n } from './session-cost.i18n';

const locales = ['en', 'de', 'fr', 'nl', 'es', 'ja', 'pt-BR', 'uk', 'ko', 'pl', 'zh-CN', 'zh-TW', 'tr', 'ar', 'he'] as const;

describe('session cost translations', () => {
  test('every locale translates every key without OpenCode references', () => {
    const english = Object.entries(sessionCostI18n.en);
    expect(Object.keys(sessionCostI18n).sort()).toEqual([...locales].sort());
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(sessionCostI18n[locale]));
      expect([...dictionary.keys()].sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, englishText] of english) {
        const value = dictionary.get(key)?.trim() ?? '';
        expect(value.length).toBeGreaterThan(0);
        expect(value).not.toMatch(/opencode/i);
        if (locale !== 'en') {
          expect(`${locale} ${key}: ${value}`).not.toBe(`${locale} ${key}: ${englishText}`);
        }
      }
    }
  });
});
