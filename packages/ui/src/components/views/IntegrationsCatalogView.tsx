import React from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { getCatalogEntry, type CatalogCategory } from '@/lib/integrations-catalog/registry';
import { useUIStore } from '@/stores/useUIStore';
import { BrandTile } from './CatalogPresentation';
import { CatalogBrowse } from './CatalogBrowse';
import { CatalogDetail } from './CatalogDetail';
import { useCatalogInventory, type CatalogInventory } from './useCatalogInventory';
import { useCatalogInstallation } from './useCatalogInstallation';

function CatalogRail({ inventory, selectedId, showEntry }: {
  inventory: Pick<CatalogInventory, 'installedEntries' | 'statusOf'>;
  selectedId: string | null;
  showEntry: (id: string | null) => void;
}): React.ReactNode {
  const { t } = useI18n();
  const { installedEntries, statusOf } = inventory;
  const itemClass = 'w-full justify-start text-start text-muted-foreground aria-pressed:bg-interactive-selection aria-pressed:text-interactive-selection-foreground focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <aside className="flex w-56 shrink-0 flex-col border-e border-border/50">
      <div className="flex-1 overflow-y-auto p-2">
        <Button variant="ghost" size="sm" onClick={() => showEntry(null)} aria-pressed={!selectedId} className={itemClass}>
          <Icon name="compass-3" className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t('integrationsCatalog.rail.discover')}</span>
        </Button>

        <div className="mt-5 flex items-baseline gap-1.5 px-2 pb-1.5 typography-micro font-medium text-muted-foreground">
          {t('integrationsCatalog.filter.installed')}
          <span className="text-muted-foreground/70">{installedEntries.length}</span>
        </div>
        {installedEntries.length === 0 ? (
          <p className="px-2 typography-micro text-muted-foreground/80">{t('integrationsCatalog.rail.installedEmpty')}</p>
        ) : installedEntries.map((entry) => {
          const selected = selectedId === entry.id;
          const status = statusOf(entry);
          return (
            <Button
              key={entry.id}
              variant="ghost"
              size="sm"
              onClick={() => showEntry(entry.id)}
              aria-pressed={selected}
              className={itemClass}
            >
              <BrandTile entry={entry} size="sm" />
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              {status.tone === 'warning' ? (
                <span className="size-1.5 shrink-0 rounded-full bg-[var(--status-warning)]" title={status.label} aria-label={status.label} />
              ) : null}
            </Button>
          );
        })}
      </div>
    </aside>
  );
}

export function IntegrationsCatalogView(): React.ReactNode {
  const open = useUIStore((state) => state.isIntegrationsCatalogOpen);
  return open ? <OpenCatalog /> : null;
}

function OpenCatalog(): React.ReactNode {
  const { t } = useI18n();
  const inventory = useCatalogInventory();
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  /**
   * The entry an install just saved with sign-in still pending. Its panel starts
   * the one sign-in method on mount instead of asking for a second click; a
   * later visit to the same page signs in from the Authorize button.
   */
  const [autoStartEntryId, setAutoStartEntryId] = React.useState<string | null>(null);
  const showEntry = React.useCallback((id: string | null, startAuth = false) => {
    setSelectedId(id);
    setAutoStartEntryId((current) => startAuth ? id : current === id ? current : null);
  }, []);

  const installation = useCatalogInstallation(inventory, showEntry);
  const {
    busyId, confirm, setConfirm, uninstallEntry, scopeDialogState, setScopeDialogState,
    selectedScope, setSelectedScope, installEntry,
  } = installation;
  const scrollerRef = React.useRef<HTMLElement | null>(null);
  const browseScrollTopRef = React.useRef(0);
  React.useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = selectedId ? 0 : browseScrollTopRef.current;
  }, [selectedId]);
  const [query, setQuery] = React.useState('');
  const [category, setCategory] = React.useState<CatalogCategory | null>(null);

  const selectedEntry = selectedId ? getCatalogEntry(selectedId) : undefined;

  return (
    <div className="absolute inset-0 z-10 flex bg-background">
      <CatalogRail inventory={inventory} selectedId={selectedEntry?.id ?? null} showEntry={showEntry} />

      <main
        ref={scrollerRef}
        className="min-w-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          if (!selectedId) browseScrollTopRef.current = event.currentTarget.scrollTop;
        }}
      >
        {selectedEntry ? (
          <CatalogDetail
            entry={selectedEntry}
            inventory={inventory}
            installation={installation}
            onBack={() => showEntry(null)}
            autoStart={autoStartEntryId === selectedEntry.id}
            onAutoStartConsumed={() => setAutoStartEntryId((id) => id === selectedEntry.id ? null : id)}
          />
        ) : (
          <CatalogBrowse
            query={query}
            setQuery={setQuery}
            category={category}
            setCategory={setCategory}
            showEntry={showEntry}
            inventory={inventory}
            installation={installation}
          />
        )}
      </main>

      {confirm ? (
        <Dialog open onOpenChange={(next) => { if (!next) setConfirm(null); }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{t('integrationsCatalog.uninstall.title', { name: confirm.entry.name })}</DialogTitle>
              <DialogDescription>
                {t('integrationsCatalog.uninstall.description', { name: confirm.entry.name })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="ghost" size="sm" onClick={() => setConfirm(null)}>
                {t('settings.common.actions.cancel')}
              </Button>
              <Button variant="destructive" size="sm" disabled={busyId === confirm.entry.id} onClick={() => void uninstallEntry(confirm.entry)}>
                {t('integrationsCatalog.uninstall.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {scopeDialogState ? (
        <Dialog open onOpenChange={(isOpen) => { if (!isOpen) setScopeDialogState(null); }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{t('integrationsCatalog.scopeDialog.title')}</DialogTitle>
              <DialogDescription>{t('integrationsCatalog.scopeDialog.description')}</DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-2">
              <label className="flex items-center gap-3 rounded-lg border border-border p-3 cursor-pointer hover:bg-interactive-hover">
                <input
                  type="radio"
                  name="mcp-install-scope"
                  value="project"
                  checked={selectedScope === 'project'}
                  onChange={() => setSelectedScope('project')}
                  className="size-4"
                />
                <span className="text-sm font-medium text-foreground">{t('integrationsCatalog.scopeDialog.scope.project')}</span>
              </label>
              <label className="flex items-center gap-3 rounded-lg border border-border p-3 cursor-pointer hover:bg-interactive-hover">
                <input
                  type="radio"
                  name="mcp-install-scope"
                  value="user"
                  checked={selectedScope === 'user'}
                  onChange={() => setSelectedScope('user')}
                  className="size-4"
                />
                <span className="text-sm font-medium text-foreground">{t('integrationsCatalog.scopeDialog.scope.user')}</span>
              </label>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setScopeDialogState(null)}>
                {t('settings.common.actions.cancel')}
              </Button>
              <Button
                onClick={() => {
                  const request = scopeDialogState;
                  setScopeDialogState(null);
                  void installEntry(request.entry, request.component, selectedScope);
                }}
              >
                {t('integrationsCatalog.scopeDialog.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
