import { describe, expect, it } from 'vitest';

import {
  NOTIFICATION_TEXT_BY_LOCALE,
  defaultNotificationTemplates,
  normalizeNotificationLocale,
  notificationTexts,
  withTemplateDefaults,
} from './template-locales.js';

const locales = Object.keys(NOTIFICATION_TEXT_BY_LOCALE);
const textFields = Object.keys(NOTIFICATION_TEXT_BY_LOCALE.en);

describe('notification template locales', () => {
  it('gives every locale the same fields and no empty ones', () => {
    for (const locale of locales) {
      const texts = NOTIFICATION_TEXT_BY_LOCALE[locale];
      expect(Object.keys(texts).sort()).toEqual([...textFields].sort());
      for (const field of textFields) {
        expect(texts[field].trim().length, `${locale}.${field}`).toBeGreaterThan(0);
      }
    }
  });

  it('keeps the notification template variables in every language', () => {
    for (const locale of locales) {
      const texts = NOTIFICATION_TEXT_BY_LOCALE[locale];
      expect(texts.readyTitle, locale).toContain('{agent_name}');
      expect(texts.readyMessage, locale).toContain('{model_name}');
    }
  });

  it('matches a language tag the way a runtime reports it', () => {
    expect(normalizeNotificationLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeNotificationLocale('zh-cn')).toBe('zh-CN');
    expect(normalizeNotificationLocale('en-US')).toBe('en');
    expect(normalizeNotificationLocale('en_GB')).toBe('en');
  });

  it('maps every Chinese regional tag to Simplified Chinese', () => {
    expect(normalizeNotificationLocale('zh_TW')).toBe('zh-CN');
    expect(normalizeNotificationLocale('zh-HK')).toBe('zh-CN');
    expect(normalizeNotificationLocale('zh-Hant')).toBe('zh-CN');
    expect(normalizeNotificationLocale('zh')).toBe('zh-CN');
  });

  it('falls back to English for a tag it does not know when the system speaks no Chinese', () => {
    expect(normalizeNotificationLocale('')).toBe('en');
    expect(normalizeNotificationLocale(undefined)).toBe('en');
    expect(normalizeNotificationLocale('xx-YY', [])).toBe('en');
    expect(normalizeNotificationLocale('xx-YY', ['en-US'])).toBe('en');
    expect(normalizeNotificationLocale('xx-YY', ['de-DE'])).toBe('en');
  });

  it('resolves a retired stored locale through system-locale detection', () => {
    expect(normalizeNotificationLocale('de', ['zh-CN'])).toBe('zh-CN');
    expect(normalizeNotificationLocale('de', ['zh-Hant-TW'])).toBe('zh-CN');
    expect(normalizeNotificationLocale('fr', ['zh-HK', 'en-US'])).toBe('zh-CN');
    expect(normalizeNotificationLocale('de', ['en-US'])).toBe('en');
    expect(normalizeNotificationLocale('de', [])).toBe('en');
    expect(notificationTexts('de', ['zh_TW'])).toBe(NOTIFICATION_TEXT_BY_LOCALE['zh-CN']);
    expect(notificationTexts('de', ['en-GB'])).toBe(NOTIFICATION_TEXT_BY_LOCALE.en);
  });

  it('builds the four templates from the language of the caller', () => {
    const zh = defaultNotificationTemplates('zh-CN');
    expect(zh.completion).toEqual({ title: '{agent_name} 已完成', message: '{model_name} 已完成任务' });
    expect(zh.subtask).toEqual(zh.completion);
    expect(zh.error).toEqual({ title: '工具错误', message: '{last_message}' });
    expect(zh.question).toEqual({ title: '需要输入', message: '{last_message}' });
  });

  it('takes the default for an empty field and keeps the one the user wrote', () => {
    const defaults = defaultNotificationTemplates('zh-CN');
    expect(withTemplateDefaults({ title: '', message: '' }, defaults.completion)).toEqual(defaults.completion);
    expect(withTemplateDefaults({ title: 'Done', message: '' }, defaults.completion))
      .toEqual({ title: 'Done', message: defaults.completion.message });
    expect(withTemplateDefaults({ title: '   ', message: 'Mine' }, defaults.completion))
      .toEqual({ title: defaults.completion.title, message: 'Mine' });
    expect(withTemplateDefaults(undefined, defaults.error)).toEqual(defaults.error);
  });
});

describe('notification defaults match the settings page', () => {
  // Compare the dictionaries the settings page uses with the server defaults.
  const readUiDefaults = async (locale) => {
    const { settingsDict } = await import(`../../../../ui/src/lib/i18n/messages/${locale}.settings.ts`);
    const value = (key) => settingsDict[`settings.notifications.page.template.defaults.${key}`];
    return {
      completion: { title: value('completion.title'), message: value('completion.message') },
      subtask: { title: value('subtask.title'), message: value('subtask.message') },
      errorTitle: value('error.title'),
      questionTitle: value('question.title'),
    };
  };

  it('sends the text the placeholder promises, in every language', async () => {
    for (const locale of Object.keys(NOTIFICATION_TEXT_BY_LOCALE)) {
      const ui = await readUiDefaults(locale);
      const server = defaultNotificationTemplates(locale);
      expect(server.completion, locale).toEqual(ui.completion);
      expect(server.subtask, locale).toEqual(ui.subtask);
      expect(server.error, locale).toEqual({ title: ui.errorTitle, message: '{last_message}' });
      expect(server.question, locale).toEqual({ title: ui.questionTitle, message: '{last_message}' });
    }
  });
});
