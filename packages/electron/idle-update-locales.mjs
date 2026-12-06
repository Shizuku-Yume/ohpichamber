import { updateIdleI18n } from '../ui/src/lib/i18n/messages/update-idle.i18n.ts';
import { normalizeMenuLocale } from './menu-locales.mjs';

const titles = {
  "en": "Install update",
  "zh-CN": "安装更新",
};

const messages = (locale) => updateIdleI18n[normalizeMenuLocale(locale)];


export const countdownText = (locale, seconds) => {
  const key = seconds === 1 ? 'updateDialog.idle.countingOne' : 'updateDialog.idle.counting';
  return messages(locale)[key].replace('{seconds}', () => String(seconds));
};

export const idleUpdateWindowHtml = ({ locale, seconds }) => {
  const escape = (value) => String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  const normalized = normalizeMenuLocale(locale);
  const title = escape(titles[normalized]);
  const body = escape(countdownText(locale, seconds));
  const cancel = escape(messages(locale)['updateDialog.actions.cancelIdleInstall']);
  return `<!doctype html>
<html lang="${escape(normalized)}">
<meta charset="utf-8">
<title>${title}</title>
<style>
  body { margin: 0; font: 14px/1.4 system-ui, sans-serif; background: #1c1c1c; color: #f4f4f5; }
  main { padding: 20px 22px; display: flex; flex-direction: column; gap: 12px; }
  h1 { margin: 0; font-size: 15px; font-weight: 600; }
  p { margin: 0; color: #d4d4d8; }
  a { align-self: flex-start; color: inherit; text-decoration: none; border: 1px solid #3f3f46; border-radius: 8px; padding: 6px 12px; }
</style>
<main>
  <h1>${title}</h1>
  <p id="countdown">${body}</p>
  <a href="https://idle-update.invalid/cancel">${cancel}</a>
</main>
</html>`;
};
