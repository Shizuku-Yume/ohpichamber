import React from 'react';
import { handleDropdownNavigationKey } from '@/components/ui/dropdown-navigation';
import { isIMECompositionEvent } from '@/lib/ime';
import {
  entryOf, LEADING_ACTION_SLOT,
  type ModelPickerListProps, type ModelPickerModel, type NavigationItem,
} from './modelPicker';
import type { VirtualSectionHandle } from './VirtualProviderRows';

export type IndexSelectionStore = {
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
  subscribeIndex: (index: number, listener: () => void) => () => void;
  set: (value: number) => void;
};

const createIndexSelectionStore = (): IndexSelectionStore => {
  let value = 0;
  const listeners = new Set<() => void>();
  const listenersByIndex = new Map<number, Set<() => void>>();
  const notify = (index: number) => {
    const listeners = listenersByIndex.get(index);
    if (!listeners) return;
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeIndex: (index, listener) => {
      let listeners = listenersByIndex.get(index);
      if (!listeners) {
        listeners = new Set();
        listenersByIndex.set(index, listeners);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) listenersByIndex.delete(index);
      };
    },
    set: (nextValue) => {
      if (value === nextValue) return;
      const previousValue = value;
      value = nextValue;
      notify(previousValue);
      notify(nextValue);
      for (const listener of listeners) listener();
    },
  };
};

const scrollIntoView = (container: HTMLElement | null, node: HTMLElement | null, headerHeight: number) => {
  if (!node) return;
  if (!container) {
    node.scrollIntoView({ block: 'nearest' });
    return;
  }

  const containerRect = container.getBoundingClientRect();
  const nodeRect = node.getBoundingClientRect();
  const top = nodeRect.top - containerRect.top + container.scrollTop;
  const bottom = top + nodeRect.height;
  const viewTop = container.scrollTop;
  const viewBottom = viewTop + container.clientHeight;
  const viewTopWithHeader = viewTop + headerHeight;
  const target = top < viewTopWithHeader
    ? top - headerHeight
    : bottom > viewBottom
      ? bottom - container.clientHeight
      : viewTop;
  const max = Math.max(0, container.scrollHeight - container.clientHeight);
  container.scrollTop = Math.max(0, Math.min(target, max));
};

export function useModelPickerNavigation<T extends ModelPickerModel>(
  { onActiveEntryChange, searchQuery, selectedModel, onActiveKeyDown, disabled, leadingAction, onEscape, onSelect, onVariantKey }: ModelPickerListProps<T>,
  flatModelList: NavigationItem<T>[],
  stickyHeaders: boolean,
) {
  const [selectionStore] = React.useState(createIndexSelectionStore);
  const itemRefs = React.useRef<(HTMLDivElement | null)[]>([]);
  const scrollRef = React.useRef<HTMLElement | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const listboxId = React.useId();
  const optionId = (index: number) => `${listboxId}-option-${index}`;
  const virtualSectionsRef = React.useRef<Map<string, VirtualSectionHandle>>(new Map());
  const keyboardOwnsSelectionRef = React.useRef(false);
  const lastMousePositionRef = React.useRef<{ x: number; y: number } | null>(null);
  const headerHeight = stickyHeaders ? 32 : 0;
  const selectedModelIndex = searchQuery.trim() || !selectedModel ? 0 : flatModelList.findIndex((item) => {
    const entry = entryOf(item);
    return entry?.providerId === selectedModel.providerID && entry.modelId === selectedModel.modelID;
  });
  const initialSelectionIndex = Math.max(0, selectedModelIndex);
  // Scrolling to the current model answers opening the list, a new query, or a
  // new selection, once the model has a row. A star or a collapsed section only
  // shifts rows around the pointer, so it must not scroll again.
  const revealRequest = `${searchQuery}\n${selectedModel?.providerID ?? ''}\n${selectedModel?.modelID ?? ''}`;
  const revealedRequestRef = React.useRef<string | null>(null);

  // A row inside a virtualized section may not be mounted yet: scroll its
  // section there first, then align it once it renders.
  const revealIndex = React.useCallback((index: number) => {
    const node = itemRefs.current[index];
    if (node) {
      scrollIntoView(scrollRef.current, node, headerHeight);
      return;
    }
    for (const section of virtualSectionsRef.current.values()) {
      if (index < section.base || index >= section.base + section.count) continue;
      section.scrollToIndex(index - section.base);
      requestAnimationFrame(() => scrollIntoView(scrollRef.current, itemRefs.current[index] ?? null, headerHeight));
      return;
    }
  }, [headerHeight]);

  React.useLayoutEffect(() => {
    selectionStore.set(initialSelectionIndex);
    // Opening or scrolling the list must not let a stationary pointer replace the current model.
    keyboardOwnsSelectionRef.current = true;
    lastMousePositionRef.current = null;
    if (revealedRequestRef.current === revealRequest) return;
    // Models can load after the list opens: keep the request until the current
    // model's row exists. Until then there is nothing to scroll to.
    if (selectedModelIndex < 0) return;
    revealedRequestRef.current = revealRequest;
    revealIndex(selectedModelIndex);
  }, [initialSelectionIndex, revealIndex, revealRequest, selectedModelIndex, selectionStore]);

  const selectIndex = React.useCallback((index: number) => {
    selectionStore.set(index);
    onActiveEntryChange?.(entryOf(flatModelList[index]));
  }, [flatModelList, onActiveEntryChange, selectionStore]);

  const moveSelection = React.useCallback((direction: 1 | -1) => {
    const total = flatModelList.length;
    if (total === 0) return;
    keyboardOwnsSelectionRef.current = true;
    lastMousePositionRef.current = null;
    const currentIndex = selectionStore.getSnapshot();
    const nextIndex = (currentIndex + direction + total) % total;
    selectIndex(nextIndex);
    requestAnimationFrame(() => revealIndex(nextIndex));
  }, [flatModelList, revealIndex, selectIndex, selectionStore]);

  React.useEffect(() => {
    if (selectionStore.getSnapshot() >= flatModelList.length) selectionStore.set(initialSelectionIndex);
    onActiveEntryChange?.(entryOf(flatModelList[selectionStore.getSnapshot()]));
  }, [flatModelList, initialSelectionIndex, onActiveEntryChange, selectionStore]);

  // Focus stays in the search field, so screen readers learn the highlighted
  // row from aria-activedescendant. It is written to the field directly: the
  // highlight lives outside React state so a key press re-renders two rows,
  // not the list. A row in a virtualized section can be unmounted; the field
  // then points at nothing until the row mounts and calls this again.
  const syncActiveDescendant = React.useCallback(() => {
    const input = searchInputRef.current;
    if (!input) return;
    const id = itemRefs.current[selectionStore.getSnapshot()]?.id;
    if (!id) input.removeAttribute('aria-activedescendant');
    else if (input.getAttribute('aria-activedescendant') !== id) input.setAttribute('aria-activedescendant', id);
  }, [selectionStore]);

  React.useEffect(() => {
    syncActiveDescendant();
    return selectionStore.subscribe(syncActiveDescendant);
  }, [selectionStore, syncActiveDescendant]);

  const setItemRef = (rowIndex: number) => (element: HTMLDivElement | null) => {
    itemRefs.current[rowIndex] = element;
    if (rowIndex !== selectionStore.getSnapshot()) return;
    // A re-render detaches the row's ref and attaches it again in one commit:
    // check once the commit is over, so the field does not lose the row and
    // get it back, which a screen reader would announce twice.
    if (element) syncActiveDescendant();
    else queueMicrotask(syncActiveDescendant);
  };

  const handleKeyDown = React.useCallback((event: React.KeyboardEvent) => {
    if (event.defaultPrevented || isIMECompositionEvent(event)) return;
    if (handleDropdownNavigationKey(event, (navigationKey) => {
      moveSelection(navigationKey === 'ArrowDown' ? 1 : -1);
    })) return;
    event.stopPropagation();
    const activeItem = flatModelList[selectionStore.getSnapshot()];
    const activeEntry = entryOf(activeItem);
    const modified = event.altKey || event.metaKey || event.ctrlKey || event.shiftKey;
    if (!modified && !disabled && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      if (activeEntry && onVariantKey?.(event, activeEntry)) return;
    }
    onActiveKeyDown?.(event, activeEntry);
    if (event.defaultPrevented || modified) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSelection(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSelection(-1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (disabled) return;
      if (activeItem === LEADING_ACTION_SLOT) leadingAction?.onSelect();
      else if (activeEntry) onSelect(activeEntry);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onEscape?.();
    }
  }, [disabled, flatModelList, leadingAction, moveSelection, onActiveKeyDown, onEscape, onSelect, onVariantKey, selectionStore]);

  const highlightOnPointer = (event: React.MouseEvent, rowIndex: number) => {
    const nextPosition = { x: event.clientX, y: event.clientY };
    const previousPosition = lastMousePositionRef.current;
    const pointerMoved = !previousPosition || previousPosition.x !== nextPosition.x || previousPosition.y !== nextPosition.y;
    lastMousePositionRef.current = nextPosition;

    if (keyboardOwnsSelectionRef.current && !previousPosition) return;
    if (keyboardOwnsSelectionRef.current && !pointerMoved) return;
    if (keyboardOwnsSelectionRef.current && pointerMoved) keyboardOwnsSelectionRef.current = false;
    selectIndex(rowIndex);
  };

  return {
    selectionStore, listboxId, scrollRef, searchInputRef, virtualSectionsRef,
    handleKeyDown, highlightOnPointer, selectIndex, optionId, setItemRef,
  };
}

export type PickerNavigation = ReturnType<typeof useModelPickerNavigation>;
