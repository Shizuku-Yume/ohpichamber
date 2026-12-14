import React from 'react';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';
import {
  CATALOG_CATEGORY_ORDER,
  CATALOG_ENTRIES,
  CATALOG_FEATURED_IDS,
  getCatalogEntry,
  type CatalogCategory,
  type CatalogEntry,
} from '@/lib/integrations-catalog/registry';
import { BrandTile, SectionHeading } from './CatalogPresentation';
import { CATEGORY_LABEL_KEY, statusTextClass, type CatalogInventory } from './useCatalogInventory';
import type { CatalogInstallation } from './useCatalogInstallation';

type CatalogBrowseProps = {
  query: string;
  setQuery: (query: string) => void;
  category: CatalogCategory | null;
  setCategory: (category: CatalogCategory | null) => void;
  showEntry: (id: string) => void;
  inventory: Pick<CatalogInventory, 'statusOf' | 'isEntryInstalled'>;
  installation: Pick<CatalogInstallation, 'busyId' | 'requestInstall'>;
};

export function CatalogBrowse({
  query, setQuery, category, setCategory, showEntry, inventory, installation,
}: CatalogBrowseProps): React.ReactNode {
  const { t } = useI18n();
  const { statusOf, isEntryInstalled } = inventory;
  const { busyId, requestInstall } = installation;
  const searchResults = React.useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return null;
    return rankByQuery([...CATALOG_ENTRIES], normalizedQuery, (entry) => [
      entry.name,
      entry.publisher,
      t(entry.descriptionKey),
    ]);
  }, [query, t]);

  const renderRowAction = (entry: CatalogEntry): React.ReactNode => {
    if (busyId === entry.id) {
      return (
        <span className="flex size-8 shrink-0 items-center justify-center" aria-label={t('integrationsCatalog.action.installing')}>
          <Icon name="loader-4" className="size-4 animate-spin text-muted-foreground" />
        </span>
      );
    }
    const status = statusOf(entry);
    if (status.tone === 'warning') {
      return <span className={cn('shrink-0 typography-micro', statusTextClass(status.tone))}>{status.label}</span>;
    }
    if (!isEntryInstalled(entry)) {
      return (
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
          aria-label={t('integrationsCatalog.action.installNamed', { name: entry.name })}
          title={t('integrationsCatalog.action.install')}
          onClick={() => requestInstall(entry)}
        >
          <Icon name="add" className="size-5" />
        </Button>
      );
    }
    if (status.tone === 'success') {
      return (
        <span className="flex size-8 shrink-0 items-center justify-center" title={status.label}>
          <Icon name="check" className="size-4 text-[var(--status-success-text)]" aria-label={status.label} />
        </span>
      );
    }
    return <span className={cn('shrink-0 typography-micro', statusTextClass(status.tone))}>{status.label}</span>;
  };

  const renderRows = (entries: readonly CatalogEntry[]): React.ReactNode => (
    <div className="mt-2 grid gap-x-10 [grid-template-columns:repeat(auto-fill,minmax(min(100%,18rem),1fr))]">
      {entries.map((entry) => (
        <div key={entry.id} className="flex min-w-0 items-center gap-2 py-2">
          <Button
            variant="ghost"
            size="lg"
            className="h-auto min-w-0 flex-1 justify-start gap-3 text-start focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => showEntry(entry.id)}
          >
            <BrandTile entry={entry} size="md" />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-sm font-medium text-foreground">{entry.name}</span>
                {entry.status === 'beta' ? (
                  <span className="shrink-0 rounded-full bg-muted px-1.5 typography-micro text-muted-foreground">{t('integrationsCatalog.status.beta')}</span>
                ) : null}
              </span>
              <span className="block truncate text-sm font-normal text-muted-foreground group-hover:text-foreground/80">{t(entry.descriptionKey)}</span>
            </span>
          </Button>
          {renderRowAction(entry)}
        </div>
      ))}
    </div>
  );

  const entriesIn = (target: CatalogCategory): CatalogEntry[] =>
    CATALOG_ENTRIES.filter((entry) => entry.categories.includes(target));

  const renderBrowseSections = (): React.ReactNode => {
    if (searchResults) {
      return searchResults.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">{t('integrationsCatalog.empty.noMatches', { query: query.trim() })}</p>
      ) : (
        <section>
          <SectionHeading title={t('integrationsCatalog.section.results')} count={searchResults.length} />
          {renderRows(searchResults)}
        </section>
      );
    }
    if (category) {
      const entries = entriesIn(category);
      return (
        <section>
          <SectionHeading title={t(CATEGORY_LABEL_KEY[category])} count={entries.length} />
          {renderRows(entries)}
        </section>
      );
    }
    const featured = CATALOG_FEATURED_IDS.flatMap((id) => {
      const entry = getCatalogEntry(id);
      return entry ? [entry] : [];
    });
    return (
      <div className="flex flex-col gap-10">
        <section>
          <SectionHeading title={t('integrationsCatalog.section.featured')} />
          {renderRows(featured)}
        </section>
        {CATALOG_CATEGORY_ORDER.map((target) => {
          const entries = entriesIn(target);
          if (entries.length === 0) return null;
          return (
            <section key={target}>
              <h2 className="border-b border-border pb-2.5">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setCategory(target)}
                  className="group/heading font-semibold focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t(CATEGORY_LABEL_KEY[target])}
                  <span className="ms-1 text-sm font-normal text-muted-foreground">{entries.length}</span>
                  <Icon name="arrow-right-s" className="size-4 text-muted-foreground transition-transform group-hover/heading:translate-x-0.5 rtl:group-hover/heading:-translate-x-0.5" />
                </Button>
              </h2>
              {renderRows(entries)}
            </section>
          );
        })}
      </div>
    );
  };

  return (
    <div className="mx-auto w-full max-w-[920px] px-8 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="min-w-0 text-2xl font-semibold text-foreground">{t('integrationsCatalog.page.title')}</h1>
        <div className="relative w-full max-w-xs">
          <Icon
            name="search"
            className="pointer-events-none absolute inset-s-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('integrationsCatalog.search.placeholder')}
            aria-label={t('integrationsCatalog.search.placeholder')}
            className="ps-8"
          />
        </div>
      </div>

      {searchResults ? null : (
        <div className="mt-4 flex flex-wrap gap-1.5" role="group" aria-label={t('integrationsCatalog.info.category')}>
          <Button variant="chip" size="sm" className="rounded-full" aria-pressed={category === null} onClick={() => setCategory(null)}>
            {t('integrationsCatalog.category.all')}
          </Button>
          {CATALOG_CATEGORY_ORDER.map((target) => (
            <Button
              key={target}
              variant="chip"
              size="sm"
              className="rounded-full"
              aria-pressed={category === target}
              onClick={() => setCategory(category === target ? null : target)}
            >
              {t(CATEGORY_LABEL_KEY[target])}
            </Button>
          ))}
        </div>
      )}

      <div className="mt-8">{renderBrowseSections()}</div>
    </div>
  );
}
