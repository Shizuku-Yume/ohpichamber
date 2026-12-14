import { lazy, useEffect } from 'react';
import { delay } from './timing/delay';
import { detectInitialLocale, type Locale } from './i18n/runtime';

const RETRY_DELAY_MS = 250;

const DYNAMIC_IMPORT_ERROR_PATTERNS = [
  /Importing a module script failed/i,
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Loading chunk \S+ failed/i,
  /ChunkLoadError/i,
  /Unable to preload CSS for/i,
];

function readErrorText(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}\n${error.message}\n${error.stack ?? ''}`;
  }

  if (typeof error === 'string') {
    return error;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function isDynamicImportError(error: unknown): boolean {
  const text = readErrorText(error);
  return DYNAMIC_IMPORT_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

const messages = {
  en: { title: 'Part of OhPiChamber didn’t load. Save your work before reloading.', reload: 'Reload' },
  'zh-CN': { title: 'OhPiChamber 部分内容未能加载。请先保存手头的工作，再重新加载。', reload: '重新加载' },
} satisfies Record<Locale, { title: string; reload: string }>;

const noticeId = 'ohpichamber-chunk-load-failed';
const reload = () => window.location.reload();
const listeners = new Set<() => void>();

type ShowNotice = (title: string, action: { label: string; onClick: () => void }) => void;

export function usePartLoadFailedNotice(locale: Locale, show: ShowNotice): void {
  useEffect(() => subscribePartLoadFailed(locale, show), [locale, show]);
}

export function subscribePartLoadFailed(locale: Locale, show: ShowNotice) {
  const notify = () => show(messages[locale].title, { label: messages[locale].reload, onClick: reload });
  listeners.add(notify);
  const fallback = globalThis.document?.getElementById(noticeId);
  if (fallback) {
    fallback.remove();
    notify();
  }
  return () => { listeners.delete(notify); };
}

function reportPartLoadFailed(): boolean {
  if (!globalThis.window) return false;
  if (listeners.size) {
    for (const notify of listeners) notify();
    return true;
  }

  if (!globalThis.document?.body) return false;
  if (document.getElementById(noticeId)) return true;
  const message = messages[detectInitialLocale()];
  const notice = document.createElement('aside');
  notice.id = noticeId;
  notice.setAttribute('role', 'status');
  notice.className = 'fixed inset-x-4 bottom-4 z-[10000] mx-auto flex max-w-md items-center gap-4 rounded-lg border border-border bg-background p-4 typography-ui-label text-foreground shadow-lg';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'shrink-0 rounded-md border border-border px-3 py-1.5 hover:bg-interactive-hover';
  button.textContent = message.reload;
  button.addEventListener('click', reload);
  notice.append(message.title, button);
  document.body.append(notice);
  return true;
}

async function importWithRetries<T>(load: () => Promise<T>, retries = 1): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (error) {
      if (!isDynamicImportError(error) || attempt >= retries) throw error;
      await delay(RETRY_DELAY_MS * (attempt + 1));
    }
  }
}

export async function importWithChunkRecovery<T>(
  load: () => Promise<T>,
  options: { retries?: number; reloadOnFailure?: boolean } = {},
): Promise<T> {
  try {
    return await importWithRetries(load, options.retries);
  } catch (error) {
    if (options.reloadOnFailure !== false && isDynamicImportError(error)) reportPartLoadFailed();
    throw error;
  }
}

const NotLoaded = () => null;

export const lazyWithChunkRecovery: typeof lazy = (load) => lazy(() => importWithRetries(load).catch((error) => {
  if (!isDynamicImportError(error) || !reportPartLoadFailed()) throw error;
  // SAFETY: This fallback reads no props and renders nothing, preserving sibling views.
  return { default: NotLoaded as never };
}));
