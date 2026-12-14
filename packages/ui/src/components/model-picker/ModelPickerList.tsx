import React from 'react';
import { modelRefInstanceKey, type Model } from '@ohpichamber/agent-contract';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { cn } from '@/lib/utils';
import { useConfigStore } from '@/stores/useConfigStore';
import type { ModelPickerEntry, ModelPickerListProps, ModelPickerModel, PickerSection } from './modelPicker';
import { ModelPickerFooter, ModelPickerRow } from './ModelPickerRows';
import { ModelPickerSectionRail } from './ModelPickerSectionRail';
import { SortablePickerItems, type PickerDragHandle } from './SortablePickerItems';
import { useModelPickerNavigation } from './useModelPickerNavigation';
import { useModelPickerSectionRail } from './useModelPickerSectionRail';
import { useModelPickerSections } from './useModelPickerSections';
import { VirtualProviderRows, VIRTUAL_SECTION_MIN_ROWS } from './VirtualProviderRows';

export type { ModelPickerEntry, ModelPickerProvider } from './modelPicker';

function SectionIdentity({ section }: { section: PickerSection<ModelPickerModel> }) {
  return (
    <>
      {section.providerId
        ? <ProviderLogo providerId={section.providerId} alt="" className="size-4 shrink-0" />
        : <Icon name={section.sectionKey === 'favorites' ? 'star-fill' : 'time'} className="size-4" />}
      <span className="min-w-0 truncate">{section.label}</span>
    </>
  );
}

export function ModelPickerList<T extends ModelPickerModel = Model>(props: ModelPickerListProps<T>) {
  const {
    labels, searchQuery, onSearchQueryChange, selectedModel, leadingAction, includeNotSelected, onSelectNone,
    disabled, maxHeightClassName = 'max-h-[min(400px,calc(100dvh-12rem))] flex-1', maxHeightStyle,
    sectionHeaderClassName, autoFocus = true, showKeyboardHints = true, footerContent, reorderProviderTitle,
    sectionRail = !props.providersStartCollapsed && Boolean(props.providerOrder || props.onReorderProvider),
  } = props;
  const {
    sections, navigation, providerById, leading, showAction, toggleSection, reorderFavorite, reorderProvider,
  } = useModelPickerSections(props);
  const hasRail = sectionRail && sections.length > 1;
  const sticky = !hasRail && (props.stickyHeaders ?? true);
  const nav = useModelPickerNavigation(props, navigation, sticky);
  const rail = useModelPickerSectionRail(sections, toggleSection, nav, sticky, Boolean(includeNotSelected));
  // getModelMetadata falls back to the provider's own model record for models
  // models.dev does not list. Subscribe to both sources it reads so rows
  // re-render when either arrives.
  const getModelMetadata = useConfigStore((state) => state.getModelMetadata);
  useConfigStore((state) => state.modelsMetadata);
  useConfigStore((state) => state.providers);

  const rowProps = { picker: props, nav, getModelMetadata, hasRail };
  const pinned = sections.filter((section) => !section.providerId);
  const providers = sections.filter((section): section is PickerSection<T> & { providerId: string } => Boolean(section.providerId));
  const active = sections.find((section) => section.sectionKey === rail.activeKey);

  const renderEntries = ({ sectionKey, providerId, entries, base }: PickerSection<T>) => {
    const row = (entry: ModelPickerEntry<T>, index: number, handle?: PickerDragHandle) => (
      <ModelPickerRow
        key={modelRefInstanceKey(entry.providerId, entry.modelId)}
        {...rowProps}
        entry={entry}
        provider={providerById.get(entry.providerId)}
        kind={providerId ? 'provider' : 'saved'}
        rowIndex={base + index}
        dragHandleProps={handle}
      />
    );
    if (sectionKey === 'favorites' && reorderFavorite) {
      return (
        <SortablePickerItems
          items={entries}
          idOf={(entry) => modelRefInstanceKey(entry.providerId, entry.modelId)}
          onMove={reorderFavorite}
        >
          {row}
        </SortablePickerItems>
      );
    }
    if (providerId && entries.length >= VIRTUAL_SECTION_MIN_ROWS) {
      return (
        <VirtualProviderRows
          sectionKey={sectionKey}
          entries={entries}
          base={base}
          sections={nav.virtualSectionsRef.current}
          renderRow={row}
        />
      );
    }
    return entries.map((entry, index) => row(entry, index));
  };

  const renderSection = (section: PickerSection<T>, index: number, drag?: PickerDragHandle) => (
    <React.Fragment key={section.sectionKey}>
      {index > 0 ? <div className="h-px bg-border/40 my-1" /> : null}
      <div
        ref={(element) => rail.register(section.sectionKey, element)}
        data-model-section-key={section.sectionKey}
        className="relative"
        role="group"
        aria-label={section.label}
      >
        <Button
          variant="ghost"
          size="sm"
          ref={drag?.setActivatorNodeRef}
          {...drag?.attributes}
          {...drag?.listeners}
          data-model-picker-sticky-header={sticky ? 'true' : undefined}
          aria-expanded={!section.collapsed}
          aria-disabled={!toggleSection || undefined}
          title={drag && reorderProviderTitle}
          onClick={() => toggleSection?.(section)}
          className={cn(
            'w-full justify-start typography-micro font-semibold text-muted-foreground uppercase tracking-wider',
            sticky && 'sticky top-0 z-20',
            drag && 'touch-none cursor-grab active:cursor-grabbing',
            !toggleSection && 'pointer-events-none',
            sectionHeaderClassName,
          )}
        >
          {drag ? <Icon name="draggable" className="size-3.5" /> : null}
          <SectionIdentity section={section} />
          {toggleSection ? <Icon name={section.collapsed ? 'arrow-right-s' : 'arrow-down-s'} className="ms-auto size-4" /> : null}
        </Button>
        {!section.collapsed && renderEntries(section)}
      </div>
    </React.Fragment>
  );

  return (
    <>
      <div className="px-2 py-1 border-b border-border/40">
        <div className="relative">
          <Icon name="search" className="absolute inset-s-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
          <Input
            ref={nav.searchInputRef}
            type="text"
            placeholder={labels.searchPlaceholder}
            aria-label={labels.searchPlaceholder}
            value={searchQuery}
            onChange={(event) => {
              rail.clearPinned();
              onSearchQueryChange(event.target.value);
            }}
            onKeyDown={(event) => {
              rail.clearPinned();
              nav.handleKeyDown(event);
            }}
            role="combobox"
            aria-expanded
            aria-controls={nav.listboxId}
            aria-autocomplete="list"
            className="h-7 rounded-none bg-transparent ps-8 pe-0 typography-meta ring-0 hover:[&:not(:focus)]:bg-transparent focus:ring-0 focus-visible:ring-0"
            autoFocus={autoFocus}
          />
        </div>
      </div>
      <div className={cn('relative flex min-h-0 flex-1', hasRail && 'ps-11')}>
        {hasRail && (
          <ModelPickerSectionRail
            sections={sections}
            activeSectionKey={rail.activeKey}
            ariaLabel={labels.list}
            onJump={rail.jumpToSection}
            onReorderProvider={reorderProvider}
          />
        )}
        <div
          className="oc-sticky-fade-root relative flex min-w-0 flex-1 [--scroll-shadow-top-size:0px]"
          onPointerDownCapture={rail.blockFade}
          onClickCapture={rail.blockFade}
          onContextMenuCapture={rail.blockFade}
        >
          <ScrollableOverlay
            ref={nav.scrollRef}
            useScrollShadow={sticky}
            hideBottomScrollShadow
            scrollShadowSize={12}
            outerClassName={maxHeightClassName}
            className="oc-sticky-fade-scroller overlay-scrollbar-target--no-gutter"
            style={maxHeightStyle}
            onScroll={(event) => rail.syncScroll(event.currentTarget)}
          >
            <div id={nav.listboxId} role="listbox" aria-label={labels.list} className="px-1">
              {includeNotSelected && (
                <>
                  <Button variant="ghost" size="sm" disabled={disabled} className="w-full justify-start typography-meta text-muted-foreground" onClick={onSelectNone}>
                    <Icon name="close" className="size-3.5" />
                    <span>{labels.notSelected}</span>
                    {!selectedModel && <Icon name="check" className="size-4 ms-auto" />}
                  </Button>
                  <div className="h-px bg-border/40 my-1" />
                </>
              )}
              {!sections.length && !leading && <div className="px-2 py-4 text-center typography-meta text-muted-foreground">{labels.noResults}</div>}
              {leading && <ModelPickerRow {...rowProps} entry={leading} kind="leading" rowIndex={0} />}
              {leadingAction && showAction && <ModelPickerRow {...rowProps} entry={null} kind="action" rowIndex={leading ? 1 : 0} />}
              {(showAction || (leading && sections.length > 0)) && <div className="h-px bg-border/40 my-1" />}
              {pinned.map((section, index) => renderSection(section, index))}
              <SortablePickerItems
                items={providers}
                idOf={(provider) => provider.providerId}
                onMove={!hasRail && reorderProvider ? (from, to) => reorderProvider(from.providerId, to.providerId) : undefined}
              >
                {(section, index, handle) => renderSection(section, index + pinned.length, handle)}
              </SortablePickerItems>
            </div>
          </ScrollableOverlay>
          {sticky && active && (
            <div
              className="oc-sticky-fade-overlay pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center gap-2 px-3 py-1.5 typography-micro font-semibold uppercase tracking-wider text-muted-foreground"
              aria-hidden="true"
            >
              <SectionIdentity section={active} />
            </div>
          )}
        </div>
      </div>
      {showKeyboardHints && (
        <div className="px-3 pt-1 pb-1.5 border-t border-border/40 typography-micro text-muted-foreground">
          <ModelPickerFooter store={nav.selectionStore} navigationList={navigation} footerContent={footerContent} fallback={labels.keyboardHint} />
        </div>
      )}
    </>
  );
}
