import type { MouseEvent, RefObject } from 'react';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { BrowseRow } from './directoryExplorerPaths';

interface DirectoryExplorerRowsProps {
  rows: BrowseRow[];
  highlightedIndex: number;
  rowRefs: RefObject<Map<string, HTMLElement>>;
  isCloneMode: boolean;
  selectedPaths: string[];
  onHighlight: (index: number) => void;
  onNavigate: (row: BrowseRow) => void;
  onToggleSelection: (path: string) => void;
  onQuickAdd: (event: MouseEvent, path: string) => void;
}

export function DirectoryExplorerRows({
  rows, highlightedIndex, rowRefs, isCloneMode, selectedPaths,
  onHighlight, onNavigate, onToggleSelection, onQuickAdd,
}: DirectoryExplorerRowsProps) {
  const { t } = useI18n();
  return (
    <div className="space-y-0.5">
      {rows.map((row, index) => {
        const isActive = index === highlightedIndex;
        return (
          <div
            key={row.value}
            ref={(node) => {
              if (node) {
                rowRefs.current.set(row.value, node);
              } else {
                rowRefs.current.delete(row.value);
              }
            }}
            role="button"
            tabIndex={0}
            onMouseEnter={() => onHighlight(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onNavigate(row)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              onNavigate(row);
            }}
            className={cn(
              'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              isActive && 'bg-interactive-selection text-interactive-selection-foreground',
              !isActive && 'hover:bg-interactive-hover/50'
            )}
          >
            {row.type === 'up' ? (
              <Icon name="arrow-left-s" className="h-4 w-4 flex-shrink-0 text-muted-foreground/80" />
            ) : (
              <Icon name="folder-6" className="h-4 w-4 flex-shrink-0 text-muted-foreground/80" />
            )}
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className="truncate typography-ui-label text-foreground">{row.name}</span>
            </span>
            {row.type === 'directory' && row.added ? (
              <span className="rounded-full border border-border/60 px-2 py-0.5 typography-meta text-muted-foreground">
                {t('directoryExplorerDialog.browse.addedBadge')}
              </span>
            ) : row.type === 'directory' && !isCloneMode ? (
              <>
                <button
                  type="button"
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => { event.stopPropagation(); onToggleSelection(row.path); }}
                  title={t('directoryExplorerDialog.browse.selectForAdd')}
                  aria-label={t('directoryExplorerDialog.browse.selectForAdd')}
                  aria-pressed={selectedPaths.includes(row.path)}
                  className="flex-shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-interactive-hover/60 hover:text-foreground"
                >
                  <Icon name={selectedPaths.includes(row.path) ? 'checkbox' : 'checkbox-blank'} className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => onQuickAdd(event, row.path)}
                  className="flex-shrink-0 rounded-full p-1 text-muted-foreground transition-colors hover:bg-interactive-hover/60 hover:text-foreground"
                  title={t('directoryExplorerDialog.browse.quickAdd')}
                >
                  <Icon name="add" className="h-3.5 w-3.5" />
                </button>
              </>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
