# Locale runtime

## Ownership

This module owns locale selection, message formatting, and locale loading. Message catalogs own translated strings; components own the layout that consumes translated text.

## Invariants

- The app ships exactly two locales: English (`en`) and Simplified Chinese (`zh-CN`). `Locale` is `'en' | 'zh-CN'` and `LOCALES` holds both; the language picker iterates `LOCALES` and labels each language in its own script from the fixed `LOCALE_LABELS` map (`English`, `简体中文`) rather than a translatable message key, so the picker reads the same in either language.
- Detection maps every `zh*` language tag (`zh-TW`, `zh-HK`, `zh-MO`, `zh-Hant`, …) to `zh-CN` and every other tag to `en`. Host language applies before browser languages, and a stored user choice applies before both.
- A persisted language that is no longer offered is ignored on read: the stored value passes through the same detection mapping, so a retired tag either maps onto a shipped locale (`zh-TW` → `zh-CN`) or drops out and detection continues with host and browser languages. No validation error, no rewrite of the stored value.
- Numeric display uses Western digits alongside code, token counts and identifiers.

## Reactive integration

1. **Reactive Text Resolution**: UI strings are resolved dynamically within React components via `useI18n()` (`const { t, locale } = useI18n()`). Do not resolve translations at module scope.
2. **Fallback Chain**: `formatMessage(dictionary, key, params)` looks up keys in `dictionary[key]`, then falls back to `enDict[key]`, then returns the literal `key`.
3. **Dictionary Code Splitting**: The default English dictionary is bundled synchronously; `zh-CN` is loaded on demand via `useI18nStore.setLocale(locale)`.
4. **Build-time locale slices**: the all-locale `messages/*.i18n.ts` aggregates hold every language in one module. Under Vite, `packages/web/vite-locale-slices.ts` resolves each locale dictionary's aggregate imports to a virtual module holding only that locale's object, so a dictionary chunk carries one language. A sliced module that is not a single exported locale-keyed object fails the build. Type-checks and the key-parity tests read the unsliced sources; `store.ts` keeps the full timeline-notices aggregate because it indexes it by the runtime locale.
