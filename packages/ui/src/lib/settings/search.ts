import type { I18nKey } from '@/lib/i18n/store';
import type { SettingsPageSlug, SettingsRuntimeContext } from './metadata';
import { getSettingsPageMeta } from './metadata';
import { ENGINE_SEARCH_ITEMS, ENGINE_FEATURE_SEARCH_ITEMS } from './search-engine-features';
import { APPEARANCE_CHAT_SEARCH_ITEMS } from './search-appearance-chat';
import { SESSION_TOOL_SEARCH_ITEMS } from './search-session-tools';
import { WORKSPACE_CATALOG_SEARCH_ITEMS } from './search-workspace-catalog';

export { shortcutSearchItemId } from './search-workspace-catalog';

export interface SettingsSearchItem {
  id: string;
  page: SettingsPageSlug;
  titleKey: I18nKey;
  descriptionKey?: I18nKey;
  keywords?: string[];
  isAvailable?: (ctx: SettingsSearchAvailabilityContext) => boolean;
}

export interface SettingsSearchResult extends SettingsSearchItem {
  title: string;
  description: string | null;
  pageTitle: string;
}

export interface SettingsSearchAvailabilityContext extends SettingsRuntimeContext {
  overviewFeatureAvailable?: boolean;
  isMobile: boolean;
  isDesktopLocalOrigin: boolean;
  isMac: boolean;
  isWindows: boolean;
  isLinux: boolean;
}

/**
 * The settings search index. Every `titleKey`/`descriptionKey` must exist in the
 * English dictionary: a key with no copy resolves to the key itself and shows a
 * raw `settings.…` string, so an entry without copy is dead weight, not a row.
 * `search.test.ts` holds that invariant.
 */
export const SETTINGS_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  ...ENGINE_SEARCH_ITEMS,
  ...APPEARANCE_CHAT_SEARCH_ITEMS,
  ...SESSION_TOOL_SEARCH_ITEMS,
  ...WORKSPACE_CATALOG_SEARCH_ITEMS,
  ...ENGINE_FEATURE_SEARCH_ITEMS,
];

const SETTINGS_SEARCH_ITEMS_BY_ID = new Map(SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item] as const));

export const isSettingsAnchorAvailable = (anchorId: string, ctx: SettingsSearchAvailabilityContext): boolean => {
  const item = SETTINGS_SEARCH_ITEMS_BY_ID.get(anchorId);
  if (!item) return false;
  const page = getSettingsPageMeta(item.page);
  return Boolean(page) && (!page?.isAvailable || page.isAvailable(ctx)) && (!item.isAvailable || item.isAvailable(ctx));
};

interface BuildSettingsSearchResultsOptions {
  query: string;
  runtimeCtx: SettingsSearchAvailabilityContext;
  visiblePageSlugs?: SettingsPageSlug[];
  t: (key: I18nKey) => string;
  getPageTitle: (slug: SettingsPageSlug) => string;
}

function normalizeSearchText(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function buildSettingsSearchResults({
  query,
  runtimeCtx,
  visiblePageSlugs,
  t,
  getPageTitle,
}: BuildSettingsSearchResultsOptions): SettingsSearchResult[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) {
    return [];
  }

  const allowedPages = visiblePageSlugs ? new Set<SettingsPageSlug>(visiblePageSlugs) : null;
  const terms = normalizedQuery.split(/\s+/).filter(Boolean);

  return SETTINGS_SEARCH_ITEMS.flatMap((item) => {
    if (allowedPages && !allowedPages.has(item.page)) {
      return [];
    }

    const pageMeta = getSettingsPageMeta(item.page);
    if (!pageMeta || (pageMeta.isAvailable && !pageMeta.isAvailable(runtimeCtx)) || (item.isAvailable && !item.isAvailable(runtimeCtx))) {
      return [];
    }

    const title = t(item.titleKey);
    const description = item.descriptionKey ? t(item.descriptionKey) : null;
    const haystack = normalizeSearchText([
      title,
      description,
      getPageTitle(item.page),
      ...(item.keywords ?? []),
    ].filter(Boolean).join(' '));

    if (!terms.every((term) => haystack.includes(term))) {
      return [];
    }

    return [{
      ...item,
      title,
      description,
      pageTitle: getPageTitle(item.page),
    }];
  });
}

/** Static anchors used to seed the first-install baseline. */
export const SETTINGS_ANCHOR_PAGES: ReadonlyMap<string, SettingsPageSlug> = new Map(
  SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item.page] as const),
);

export const getAvailableSettingsAnchorPages = (ctx: SettingsSearchAvailabilityContext): ReadonlyMap<string, SettingsPageSlug> => new Map(
  SETTINGS_SEARCH_ITEMS.filter((item) => {
    const page = getSettingsPageMeta(item.page);
    return page && (!page.isAvailable || page.isAvailable(ctx)) && (!item.isAvailable || item.isAvailable(ctx));
  }).map((item) => [item.id, item.page] as const),
);
