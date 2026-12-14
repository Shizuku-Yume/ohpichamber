import React from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipTrigger } from '@/components/ui/tooltip';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { SettingsBadge } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { Icon } from "@/components/icon/Icon";
import { McpIcon } from '@/components/icons/McpIcon';
import {
  getSettingsNavIcon,
  type SettingsPageSlug,
  type SettingsPageMeta,
} from '@/lib/settings/metadata';
import type { useSettingsSearch } from './useSettingsSearch';

const NAV_GROUP_ORDER = ['general', 'projects', 'agent', 'content'] as const;

interface SettingsNavigationProps {
  isMobile: boolean;
  settingsSlug: SettingsPageSlug;
  sortedFilteredPages: SettingsPageMeta[];
  newSettingPages: SettingsPageSlug[];
  getPageTitle: (slug: SettingsPageSlug) => string;
  openPage: (slug: SettingsPageSlug) => void;
  search: ReturnType<typeof useSettingsSearch>;
}

export const SettingsNavigation: React.FC<SettingsNavigationProps> = ({
  isMobile, settingsSlug, sortedFilteredPages, newSettingPages, getPageTitle, openPage, search,
}) => {
  const { t } = useI18n();
  const {
    settingsSearchQuery, setSettingsSearchQuery, settingsSearchResults, groupedSettingsSearchResults,
    activeSearchResultIndex, setActiveSearchResultIndex, searchResultRefs, openSearchResult, handleSettingsSearchKeyDown,
  } = search;
  const navSearch = settingsSearchQuery.trim();
  const navMemoryKey = isMobile
    ? `settings-nav:${getRuntimeKey()}${navSearch ? `:search:${navSearch}` : ''}`
    : null;

  const hasSearchQuery = navSearch.length > 0;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className={isMobile ? 'px-2 pt-1' : 'px-4 pt-3'}>
        <div className={isMobile
          ? 'flex h-9 items-center gap-2 border-b border-edge-muted px-2.5 text-muted-foreground'
          : 'oc-surface-elevated oc-raised oc-field flex h-7 items-center gap-1.5 rounded-md bg-[var(--surface-elevated)] ps-2 pe-1 text-muted-foreground'}
        >
          <Icon name="search" className="size-3.5 shrink-0" />
          <input
            value={settingsSearchQuery}
            onChange={(event) => setSettingsSearchQuery(event.target.value)}
            onKeyDown={handleSettingsSearchKeyDown}
            placeholder={t('settings.view.search.placeholder')}
            aria-label={t('settings.view.search.aria')}
            data-settings-search=""
            className={cn(isMobile && 'typography-meta', 'min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground')}
          />
          {hasSearchQuery && (
            <Button variant="ghost" size="xs" onClick={() => setSettingsSearchQuery('')}
              aria-label={t('settings.view.search.clear')}
              className="text-muted-foreground"
            >
              <Icon name="close" className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      <ScrollableOverlay memoryKey={navMemoryKey} outerClassName="flex-1 min-h-0" disableHorizontal>
        <div className="flex flex-col gap-0.5 px-4 pt-4 pb-2">
          {hasSearchQuery ? (
            settingsSearchResults.length > 0 ? (() => {
              let resultIndex = 0;
              return groupedSettingsSearchResults.map((group) => (
                <div key={group.page} className="space-y-0.5">
                  <div className="px-2 pb-0.5 pt-2 typography-micro font-medium text-muted-foreground">
                    {group.pageTitle}
                  </div>
                  {group.results.map((result) => {
                    const currentIndex = resultIndex;
                    resultIndex += 1;
                    const active = currentIndex === activeSearchResultIndex;
                    const hasDescription = Boolean(result.description);
                    return (
                      <Button
                        key={result.id}
                        variant="ghost"
                        type="button"
                        ref={(element) => {
                          searchResultRefs.current[currentIndex] = element;
                        }}
                        onMouseMove={() => setActiveSearchResultIndex(currentIndex)}
                        onClick={() => openSearchResult(result)}
                        className={cn(
                          'flex h-auto w-full flex-col items-stretch justify-start gap-0 whitespace-normal rounded-md px-2 text-start font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          'transition-[background-color,color] duration-150 ease-out motion-reduce:transition-none',
                          hasDescription ? 'min-h-11 py-1.5' : 'py-2',
                          active ? 'oc-selected' : 'hover:bg-interactive-hover'
                        )}
                      >
                        <span className="typography-ui-label text-foreground truncate">{result.title}</span>
                        {hasDescription && (
                          <span className="typography-micro text-muted-foreground line-clamp-2">{result.description}</span>
                        )}
                      </Button>
                    );
                  })}
                </div>
              ));
            })() : (
              <div className="px-2 py-6 text-center text-muted-foreground">
                {t('settings.view.search.noResults')}
              </div>
            )
          ) : (() => {
            const pagesByGroup = new Map<string, typeof sortedFilteredPages>();
            for (const page of sortedFilteredPages) {
              const group = page.group;
              const existing = pagesByGroup.get(group);
              if (existing) {
                existing.push(page);
              } else {
                pagesByGroup.set(group, [page]);
              }
            }

            const visibleGroups = NAV_GROUP_ORDER
              .map((group) => ({ group, pages: pagesByGroup.get(group) ?? [] }))
              .filter((entry) => entry.pages.length > 0);

            return visibleGroups.map(({ group, pages }, groupIndex) => (
              <div key={group} className="space-y-0.5">
                <div
                  className={cn(
                    'px-3 pb-1 text-muted-foreground sm:px-2 sm:pb-0.5',
                    isMobile ? 'typography-micro font-semibold uppercase tracking-wide' : 'typography-ui-label font-medium',
                    groupIndex === 0 ? 'pt-1' : 'pt-4 sm:pt-3',
                  )}
                >
                  {t(`settings.view.nav.group.${group}`)}
                </div>
                {pages.map((page) => {
                  const selected = settingsSlug === page.slug && !isMobile;
                  const iconName = getSettingsNavIcon(page.slug);
                  if (!iconName && page.slug !== 'mcp') return null;

                  return (
                    <Tooltip key={page.slug}>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          type="button"
                          onClick={() => openPage(page.slug)}
                          aria-current={selected ? 'page' : undefined}
                          className={cn(
                            'flex h-11 w-full items-center justify-start gap-2.5 rounded-md px-3 overflow-hidden has-[>svg]:px-3 sm:h-8 sm:gap-2 sm:px-2 sm:has-[>svg]:px-2',
                            'transition-[background-color,color] duration-150 ease-out motion-reduce:transition-none',
                            selected
                              ? 'oc-selected text-foreground'
                              : 'text-foreground hover:bg-interactive-hover'
                          )}
                        >
                          {page.slug === 'mcp'
                            ? <McpIcon className="size-[18px] shrink-0 sm:size-4" />
                            : <Icon name={iconName!} className="size-[18px] shrink-0 sm:size-4" />}
                          <span className="flex items-center gap-1.5 whitespace-nowrap overflow-hidden transition-opacity duration-150 opacity-100">
                            <span className="typography-ui-label font-normal truncate">{getPageTitle(page.slug)}</span>
                            {page.slug === 'tunnel' && (
                              <SettingsBadge>{t('settings.view.badge.beta')}</SettingsBadge>
                            )}
                            {newSettingPages.includes(page.slug) && (
                              <SettingsBadge>{t('settings.view.badge.new')}</SettingsBadge>
                            )}
                          </span>
                        </Button>
                      </TooltipTrigger>
                    </Tooltip>
                  );
                })}
              </div>
            ));
          })()}
        </div>
      </ScrollableOverlay>
    </div>
  );
};
