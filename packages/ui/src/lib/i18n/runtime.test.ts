import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { detectInitialLocale, LOCALE_STORAGE_KEY, normalizeLocale } from './runtime';

describe('i18n runtime', () => {
  test('maps every zh locale to zh-CN and everything else to en', () => {
    expect(normalizeLocale("zh-TW")).toBe('zh-CN');
    expect(normalizeLocale('zh-HK')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hant')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hant-HK')).toBe('zh-CN');
    expect(normalizeLocale('zh-MO')).toBe('zh-CN');
    expect(normalizeLocale('zh')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(normalizeLocale('en-GB')).toBe('en');
    expect(normalizeLocale('en_US')).toBe('en');
    expect(normalizeLocale('de-DE')).toBe('en');
    expect(normalizeLocale("fr")).toBe('en');
    expect(normalizeLocale('ru-RU')).toBe('en');
    expect(normalizeLocale(undefined)).toBe('en');
  });

  test('a persisted language no longer offered falls back to automatic detection', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const win = new Window({ url: 'http://localhost' });
    Object.defineProperty(win.navigator, 'languages', { value: ["zh-TW"], configurable: true });
    Object.defineProperty(globalThis, 'window', { value: win, configurable: true });
    try {
      win.localStorage.setItem(LOCALE_STORAGE_KEY, JSON.stringify({ locale: "de" }));
      expect(detectInitialLocale()).toBe('zh-CN');

      win.localStorage.setItem(LOCALE_STORAGE_KEY, JSON.stringify({ locale: "fr" }));
      Object.defineProperty(win.navigator, 'languages', { value: ['en-US'], configurable: true });
      expect(detectInitialLocale()).toBe('en');

      win.localStorage.setItem(LOCALE_STORAGE_KEY, JSON.stringify({ locale: "zh-TW" }));
      expect(detectInitialLocale()).toBe('zh-CN');

      win.localStorage.setItem(LOCALE_STORAGE_KEY, JSON.stringify({ locale: 'en' }));
      expect(detectInitialLocale()).toBe('en');

      win.localStorage.setItem(LOCALE_STORAGE_KEY, '{broken');
      Object.defineProperty(win.navigator, 'languages', { value: ['zh-HK'], configurable: true });
      expect(detectInitialLocale()).toBe('zh-CN');
    } finally {
      if (previous) Object.defineProperty(globalThis, 'window', previous);
      else Reflect.deleteProperty(globalThis, 'window');
      void win.happyDOM.close();
    }
  });

  test('uses the first supported browser language after any unsupported choices', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const win = new Window({ url: 'http://localhost' });
    Object.defineProperty(globalThis, 'window', { value: win, configurable: true });
    try {
      Object.defineProperty(win.navigator, 'languages', { value: ['ru-RU', 'de-DE', 'zh-Hant-HK'], configurable: true });
      expect(detectInitialLocale()).toBe('zh-CN');
      window.__OHPICHAMBER_HOST_LANGUAGE__ = 'zh-Hant';
      expect(detectInitialLocale()).toBe('zh-CN');
      window.__OHPICHAMBER_HOST_LANGUAGE__ = 'unsupported';
      Object.defineProperty(win.navigator, 'languages', { value: ['de-DE'], configurable: true });
      expect(detectInitialLocale()).toBe('en');
      Object.defineProperty(win.navigator, 'languages', { value: [], configurable: true });
      expect(detectInitialLocale()).toBe('en');
      delete window.__OHPICHAMBER_HOST_LANGUAGE__;
    } finally {
      if (previous) Object.defineProperty(globalThis, 'window', previous);
      else Reflect.deleteProperty(globalThis, 'window');
      void win.happyDOM.close();
    }
  });
});
