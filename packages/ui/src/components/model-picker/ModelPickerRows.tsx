import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { formatEffortLabel, persistentEffortCopy } from '@/components/chat/mobileControlsUtils';
import { useI18n } from '@/lib/i18n';
import { getReasoningEffortLevels } from '@/lib/modelThinkingLevels';
import { formatCompactNumber } from '@/lib/numberFormat';
import { cn } from '@/lib/utils';
import type { ModelMetadata } from '@/types';
import { entryOf, getModelDisplayName, type NavigationItem, type ModelPickerEntry, type ModelPickerListProps, type ModelPickerModel, type ModelPickerProvider } from './modelPicker';
import { ModelPickerRowTooltip } from './ModelPickerRowTooltip';
import type { PickerDragHandle } from './SortablePickerItems';
import type { IndexSelectionStore, PickerNavigation } from './useModelPickerNavigation';

const formatModelContextTokens = (value?: number | null) => {
  if (value == null || Number.isNaN(value)) return '';
  if (value === 0) return '0';
  const formatted = formatCompactNumber(value);
  return formatted.endsWith('.0') ? formatted.slice(0, -2) : formatted;
};

const ModelPickerRowHighlight: React.FC<{
  store: IndexSelectionStore;
  index: number;
  renderVersion?: number;
  children: (isHighlighted: boolean) => React.ReactNode;
}> = React.memo(({ store, index, children }) => {
  const [isHighlighted, setIsHighlighted] = React.useState(() => store.getSnapshot() === index);

  React.useEffect(() => {
    const sync = () => setIsHighlighted(store.getSnapshot() === index);
    sync();
    return store.subscribeIndex(index, sync);
  }, [index, store]);

  return <>{children(isHighlighted)}</>;
});

function InlineEffort({ levels, disabled, step }: {
  levels: string[];
  disabled?: boolean;
  step: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t, locale } = useI18n();
  const label = t('chat.modelControls.thinking');
  const choices = levels.map((level) => {
    if (level === 'off') return t('chat.modelControls.off');
    if (level === 'persistent') {
      const { label, description } = persistentEffortCopy(locale);
      return `${label} (${description})`;
    }
    return formatEffortLabel(level, t, locale);
  });
  return (
    <Button
      variant="ghost"
      size="xs"
      data-model-picker-thinking-button="true"
      aria-label={`${label}: ${t('chat.modelControls.keyboardHintSwitchThinking', { shortcut: '→' })}`}
      title={`${label}: ${choices.join(' · ')}`}
      disabled={disabled}
      className="size-6 has-[>svg]:px-0 text-inherit"
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        event.preventDefault();
        step(event);
      }}
    >
      <Icon name="brain-ai-3" className="size-3.5" />
    </Button>
  );
}

export const ModelPickerFooter = <TModel extends ModelPickerModel>({ store, navigationList, footerContent, fallback }: {
  store: IndexSelectionStore;
  navigationList: NavigationItem<TModel>[];
  footerContent: ModelPickerListProps<TModel>['footerContent'];
  fallback: React.ReactNode;
}) => {
  const selectedIndex = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const activeEntry = entryOf(navigationList[selectedIndex]);
  return <>{typeof footerContent === 'function' ? footerContent(activeEntry) : (footerContent ?? fallback)}</>;
};

export function ModelPickerRow<T extends ModelPickerModel>({
  picker, nav, provider, getModelMetadata, hasRail, entry, kind, rowIndex, dragHandleProps,
}: {
  picker: ModelPickerListProps<T>;
  nav: PickerNavigation;
  provider?: ModelPickerProvider<T>;
  getModelMetadata: (providerId: string, modelId: string) => ModelMetadata | undefined;
  hasRail: boolean;
  entry: ModelPickerEntry<T> | null;
  kind: 'leading' | 'action' | 'provider' | 'saved';
  rowIndex: number;
  dragHandleProps?: PickerDragHandle;
}) {
  const {
    labels, selectionCount, selectedModel, isFavorite, onSelect, onToggleFavorite, onVariantKey, disabled,
    leadingAction, renderRowEnd, renderVersion, tooltipsEnabled = true, rowClassName,
    reorderFavoriteAriaLabel, reorderFavoriteTitle,
  } = picker;
  const { selectionStore, setItemRef, optionId, highlightOnPointer, searchInputRef, selectIndex } = nav;
  const rowHighlightClassName = (isHighlighted: boolean) => cn(
    'w-full text-start px-2 py-1.5 rounded-md typography-meta flex items-center gap-2 cursor-pointer',
    !disabled && (isHighlighted
      ? 'bg-interactive-selection text-interactive-selection-foreground'
      : 'hover:bg-interactive-hover/50'),
    disabled && 'cursor-not-allowed opacity-60',
    rowClassName,
  );

  if (!entry) {
    if (!leadingAction) return null;
    return (
      <ModelPickerRowHighlight store={selectionStore} index={rowIndex} renderVersion={renderVersion}>
        {(isHighlighted) => (
          <div
            ref={setItemRef(rowIndex)}
            id={optionId(rowIndex)}
            role="option"
            aria-selected={false}
            aria-disabled={disabled || undefined}
            tabIndex={-1}
            onClick={() => { if (!disabled) leadingAction.onSelect(); }}
            onMouseEnter={(event) => highlightOnPointer(event, rowIndex)}
            onMouseMove={(event) => highlightOnPointer(event, rowIndex)}
            className={rowHighlightClassName(isHighlighted)}
          >
            <div className="flex items-center gap-1.5 flex-1 min-w-0">
              {leadingAction.icon}
              <span className="font-medium truncate">{leadingAction.label}</span>
            </div>
          </div>
        )}
      </ModelPickerRowHighlight>
    );
  }

  const showProviderLogo = kind === 'saved';
  // Saved rows may outlive the model's advertised capabilities.
  const liveModel = showProviderLogo ? provider?.models?.find((item) => item.modelId === entry.modelId) : entry.model;
  const levels = onVariantKey && kind !== 'leading' && liveModel?.enabled !== false
    ? getReasoningEffortLevels(liveModel) : [];
  const metadata = {
    ...(getModelMetadata(entry.providerId, entry.modelId) ?? {}),
    id: entry.model.modelId,
    providerId: entry.providerId,
    name: entry.model.name,
    limit: { context: entry.model.contextWindow, output: entry.model.maxOutputTokens },
  } satisfies ModelMetadata;
  const contextTokens = formatModelContextTokens(entry.model.contextWindow);
  const count = selectionCount?.(entry) ?? 0;
  const isSelected = selectedModel?.providerID === entry.providerId && selectedModel.modelID === entry.modelId;
  const favorite = isFavorite?.(entry) ?? false;
  // Same name as the provider's section header; the Auto row has no provider.
  const providerName = kind === 'leading' ? null : provider?.name || entry.providerId;

  const handleMouseActivity = (event: React.MouseEvent) => highlightOnPointer(event, rowIndex);
  const rowId = optionId(rowIndex);

  return (
    <ModelPickerRowHighlight store={selectionStore} index={rowIndex} renderVersion={renderVersion}>
      {(isHighlighted) => {
        const rowEnd = renderRowEnd?.(entry, { isHighlighted, isSelected });
        const rowElement = (
          <div
            ref={setItemRef(rowIndex)}
            id={rowId}
            role="option"
            // Named by its text, skipping the logo and the star and drag buttons.
            aria-labelledby={`${rowId}-name ${rowId}-provider ${rowId}-context ${rowId}-count ${rowId}-end`}
            aria-selected={isSelected}
            aria-disabled={disabled || undefined}
            tabIndex={-1}
            onClick={() => { if (!disabled) onSelect(entry); }}
            onKeyDown={(event) => {
              // Keys pressed on a control inside the row (the star, the drag handle)
              // belong to that control, not to choosing the model.
              if (disabled || event.target !== event.currentTarget) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onSelect(entry);
              }
            }}
            onMouseEnter={handleMouseActivity}
            onMouseMove={handleMouseActivity}
            className={rowHighlightClassName(isHighlighted)}
          >
            <div className="flex items-center gap-1.5 flex-1 min-w-0">
              {dragHandleProps ? (
                <Button
                  variant="ghost"
                  size="xs"
                  ref={dragHandleProps.setActivatorNodeRef}
                  {...dragHandleProps.attributes}
                  {...dragHandleProps.listeners}
                  disabled={disabled}
                  onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
                  className="model-favorite-drag-handle size-6 touch-none has-[>svg]:px-0 cursor-grab text-muted-foreground"
                  aria-label={reorderFavoriteAriaLabel}
                  title={reorderFavoriteTitle}
                >
                  <Icon name="draggable" className="size-3.5" />
                </Button>
              ) : null}
              {kind === 'leading' ? <Icon name="ohpichamber" className="h-3.5 w-3.5 flex-shrink-0" /> : null}
              {showProviderLogo ? <ProviderLogo providerId={entry.providerId} className="h-3.5 w-3.5 flex-shrink-0" /> : null}
              <span id={`${rowId}-name`} className="font-medium truncate">{getModelDisplayName(entry.model)}</span>
              {/* Favorites and Recent show the provider as a logo only. */}
              {showProviderLogo && providerName ? <span id={`${rowId}-provider`} className="sr-only">{providerName}</span> : null}
              {contextTokens ? <span id={`${rowId}-context`} className={cn('typography-micro flex-shrink-0', isHighlighted ? 'text-interactive-selection-foreground/70' : 'text-muted-foreground')}>{contextTokens}</span> : null}
            </div>
            {count > 0 ? <span id={`${rowId}-count`} className={cn('typography-micro flex-shrink-0', isHighlighted ? 'text-interactive-selection-foreground/70' : 'text-muted-foreground')}>x{count}</span> : null}
            {/* A flex wrapper keeps the caller's element laid out as a row item. */}
            {rowEnd ? <span id={`${rowId}-end`} className="flex">{rowEnd}</span> : null}
            {onVariantKey && levels.length > 1 ? (
              <InlineEffort
                levels={levels}
                disabled={disabled}
                step={(event) => {
                  selectIndex(rowIndex);
                  onVariantKey({
                    key: 'ArrowRight',
                    preventDefault: () => event.preventDefault(),
                    stopPropagation: () => event.stopPropagation(),
                  }, entry);
                }}
              />
            ) : null}
            {isSelected ? <Icon name="check" className="h-4 w-4 text-inherit flex-shrink-0" /> : null}
            {onToggleFavorite && kind !== 'leading' ? (
              // Unstarring can remove this row. A focused star would take focus with it,
              // and the popup would hand focus to its last button, scrolling the list to
              // the bottom; focus stays in, or returns to, the search field instead.
              <Button
                variant="ghost"
                size="xs"
                disabled={disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.currentTarget === document.activeElement) searchInputRef.current?.focus();
                  onToggleFavorite(entry);
                }}
                className={cn('model-favorite-button size-6 has-[>svg]:px-0', favorite ? 'text-primary' : 'text-muted-foreground')}
                aria-label={favorite ? labels.unfavorite : labels.favorite}
                title={favorite ? labels.unfavorite : labels.favorite}
              >
                <Icon name={favorite ? 'star-fill' : 'star'} className="size-3.5" />
              </Button>
            ) : null}
          </div>
        );

        return <ModelPickerRowTooltip hasRail={hasRail} metadata={metadata} providerName={providerName} active={tooltipsEnabled && isHighlighted} labels={labels}>{rowElement}</ModelPickerRowTooltip>;
      }}
    </ModelPickerRowHighlight>
  );
}
