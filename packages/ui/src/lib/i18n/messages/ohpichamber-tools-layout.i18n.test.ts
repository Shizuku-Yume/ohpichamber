import { describe, expect, test } from 'bun:test';

import { LOCALES } from '../runtime';
import { ohpichamberToolsLayoutI18n } from './ohpichamber-tools-layout.i18n';

describe('OhPiChamber Tools layout translations', () => {
  test('every locale has every key, filled in', () => {
    const englishKeys = Object.keys(ohpichamberToolsLayoutI18n.en).sort();
    for (const locale of LOCALES) {
      const dictionary: Record<string, string> = ohpichamberToolsLayoutI18n[locale];
      expect(Object.keys(dictionary).sort()).toEqual(englishKeys);
      for (const key of englishKeys) {
        expect(dictionary[key]?.trim()).toBeTruthy();
      }
    }
  });

  test('group headings are translated, not copied from English', () => {
    for (const locale of LOCALES) {
      if (locale === 'en') continue;
      for (const key of ['settings.ohpichamber.tools.group.work', 'settings.ohpichamber.tools.group.chat', 'settings.ohpichamber.tools.group.knowledge'] as const) {
        expect(`${locale} ${ohpichamberToolsLayoutI18n[locale][key]}`).not.toBe(`${locale} ${ohpichamberToolsLayoutI18n.en[key]}`);
      }
    }
  });
});
