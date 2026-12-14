import React from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { ModelPickerEntry, ModelPickerModel } from './modelPicker';

// A provider section this long mounts only the rows near the viewport.
// Aggregators (OpenRouter, Kilo) list hundreds of models, and with every row
// mounted each highlight change restyles all of them (#4003). Shorter sections
// keep plain rendering.
export const VIRTUAL_SECTION_MIN_ROWS = 40;
// The row height at the default font size. The measured height is kept for
// the next mount, so a section that opens again is laid out right at once and
// a row revealed below it is not pushed away by estimated rows growing.
let lastMeasuredRowHeight = 31;

export interface VirtualSectionHandle {
  base: number;
  count: number;
  scrollToIndex: (index: number) => void;
}

export const VirtualProviderRows = <TModel extends ModelPickerModel>({ sectionKey, entries, base, sections, renderRow }: {
  sectionKey: string;
  entries: ModelPickerEntry<TModel>[];
  base: number;
  sections: Map<string, VirtualSectionHandle>;
  renderRow: (entry: ModelPickerEntry<TModel>, rowIndex: number) => React.ReactNode;
}) => {
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = React.useState(0);
  // Rows are single-line and share one height, which follows the UI font
  // size. One mounted row is measured instead of observing every row: per-row
  // observers re-measured the whole window on each frame of the menu's open
  // animation and cost more than the rows they saved.
  const [rowHeight, setRowHeight] = React.useState(lastMeasuredRowHeight);
  // Found from the DOM: the overlay publishes its ref only after this
  // section's first layout pass, and waiting for it would re-render the list.
  const getScrollElement = React.useCallback(
    () => listRef.current?.closest<HTMLElement>('.overlay-scrollbar-target') ?? null,
    [],
  );
  const virtualizer = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: entries.length,
    getScrollElement,
    estimateSize: () => rowHeight,
    overscan: 10,
    scrollMargin,
    getItemKey: (index) => `${entries[index]?.providerId}-${entries[index]?.modelId}`,
  });

  // The list's offset inside the scroller moves when sections above it
  // collapse, filter or reorder: all of those resize the scroller's content or
  // change this section's first index. Reading it on every render instead
  // forces a layout per render while the menu opens.
  React.useLayoutEffect(() => {
    const list = listRef.current;
    const scrollElement = getScrollElement();
    const content = scrollElement?.firstElementChild;
    if (!list || !scrollElement) return;
    const measure = () => {
      const next = list.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top + scrollElement.scrollTop;
      setScrollMargin((previous) => (Math.abs(previous - next) < 0.5 ? previous : next));
      const row = list.firstElementChild?.firstElementChild;
      const height = row instanceof HTMLElement ? row.offsetHeight : 0;
      if (height > 0) {
        lastMeasuredRowHeight = height;
        setRowHeight(height);
      }
    };
    measure();
    if (!content || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [base, getScrollElement]);

  React.useLayoutEffect(() => {
    sections.set(sectionKey, {
      base,
      count: entries.length,
      scrollToIndex: (index) => virtualizer.scrollToIndex(index, { align: 'auto' }),
    });
    return () => { sections.delete(sectionKey); };
  }, [base, entries.length, sectionKey, sections, virtualizer]);

  React.useLayoutEffect(() => { virtualizer.measure(); }, [rowHeight, virtualizer]);

  return (
    <div ref={listRef} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map((item) => {
        const entry = entries[item.index];
        if (!entry) return null;
        return (
          <div
            key={item.key}
            className="absolute inset-s-0 top-0 w-full"
            style={{ height: item.size, transform: `translateY(${item.start - scrollMargin}px)` }}
          >
            {renderRow(entry, item.index)}
          </div>
        );
      })}
    </div>
  );
};
