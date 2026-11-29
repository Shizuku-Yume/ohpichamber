import { describe, expect, test } from 'bun:test';
import { integrateConflictI18n } from './integrate-conflict.i18n';

const locales = ['de', 'fr', 'nl', 'es', 'ja', 'pt-BR', 'uk', 'ko', 'pl', 'zh-CN', 'zh-TW', 'tr', 'ar', 'he'] as const;

describe('integrate conflict i18n coverage', () => {
  test('every locale has every key, translated', () => {
    const english = Object.entries(integrateConflictI18n.en);
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(integrateConflictI18n[locale]));
      expect([...dictionary.keys()].sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, englishText] of english) {
        expect(dictionary.get(key)?.trim()).toBeTruthy();
        expect(`${locale} ${key}: ${dictionary.get(key)}`).not.toBe(`${locale} ${key}: ${englishText}`);
      }
    }
  });

  test('sessionsHeld explains the server keeps trying in every locale', () => {
    for (const locale of ['en', ...locales] as const) {
      const text = integrateConflictI18n[locale]['gitView.integrate.conflict.sessionsHeld'];
      expect(text).toBeTruthy();
      expect(text).toContain('OpenChamber');
    }
  });
});
