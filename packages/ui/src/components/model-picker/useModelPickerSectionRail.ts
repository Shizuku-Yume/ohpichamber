import React from 'react';
import type { ModelPickerModel, PickerSection } from './modelPicker';
import type { PickerNavigation } from './useModelPickerNavigation';

export function useModelPickerSectionRail<T extends ModelPickerModel>(
  sections: PickerSection<T>[],
  toggleSection: ((group: PickerSection<T>) => void) | undefined,
  { searchInputRef, scrollRef, selectIndex }: PickerNavigation,
  stickyHeaders: boolean,
  leadingControl: boolean,
) {
  const groups = React.useRef(new Map<string, HTMLDivElement>());
  const fadeSize = React.useRef(0);
  const pendingJump = React.useRef<string | null>(null);
  const pinned = React.useRef<{ top: number; sectionKey: string } | null>(null);
  const [activeKey, setActiveKey] = React.useState<string | null>(null);

  const register = (key: string, group: HTMLDivElement | null) => {
    if (group) groups.current.set(key, group);
    else groups.current.delete(key);
  };

  const syncScroll = React.useCallback((scroller: HTMLElement) => {
    const top = scroller.scrollTop;
    if (stickyHeaders) {
      const size = top > 1 ? Math.min(36 + top, 52) : 0;
      fadeSize.current = size;
      const root = scroller.closest<HTMLElement>('.oc-sticky-fade-root');
      root?.style.setProperty('--scroll-shadow-top-size', `${size}px`);
      root?.style.setProperty('--scroll-shadow-top-clear-size', `${Math.min(Math.max(size - 8, 0), 28)}px`);
    }
    // Short final sections cannot reach the top. Keep the chosen button
    // active until scrolling moves away from the clamped jump position.
    if (pinned.current?.top === top && groups.current.has(pinned.current.sectionKey)) return;
    pinned.current = null;
    if (top <= 0) {
      setActiveKey(leadingControl ? null : sections[0]?.sectionKey ?? null);
      return;
    }
    const threshold = scroller.getBoundingClientRect().top + 1;
    let lo = 0;
    let hi = sections.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const element = groups.current.get(sections[mid].sectionKey);
      if (element && element.getBoundingClientRect().top <= threshold) lo = mid + 1;
      else hi = mid;
    }
    const index = lo > 0 ? lo - 1 : leadingControl ? -1 : 0;
    setActiveKey(sections[index]?.sectionKey ?? null);
  }, [leadingControl, sections, stickyHeaders]);

  const reveal = (group: PickerSection<T>) => {
    const scroller = scrollRef.current;
    const element = groups.current.get(group.sectionKey);
    if (!scroller || !element) return;
    scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    pinned.current = { top: scroller.scrollTop, sectionKey: group.sectionKey };
    setActiveKey(group.sectionKey);
    selectIndex(group.base);
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const jumpToSection = (key: string) => {
    const group = sections.find((section) => section.sectionKey === key);
    if (!group) return;
    if (!group.collapsed) return reveal(group);
    pendingJump.current = key;
    toggleSection?.(group);
  };

  React.useLayoutEffect(() => {
    // Expand first: both the scroll extent and keyboard offsets must reflect
    // the newly mounted rows, including a virtualized provider.
    const pending = pendingJump.current;
    if (!pending) return;
    pendingJump.current = null;
    const group = sections.find((section) => section.sectionKey === pending);
    if (group && !group.collapsed) reveal(group);
  });

  React.useLayoutEffect(() => {
    if (scrollRef.current) syncScroll(scrollRef.current);
  }, [scrollRef, syncScroll]);

  const clearPinned = () => {
    if (!pinned.current) return;
    pinned.current = null;
    if (scrollRef.current) syncScroll(scrollRef.current);
  };

  const blockFade = (event: React.MouseEvent<HTMLDivElement> | React.PointerEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest('[data-overlay-scrollbar-thumb], [data-model-picker-sticky-header]')) return;
    if (event.type === 'click' && event.detail === 0) return;
    if (event.clientY - event.currentTarget.getBoundingClientRect().top >= fadeSize.current) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return { activeKey, register, jumpToSection, syncScroll, clearPinned, blockFade: stickyHeaders ? blockFade : undefined };
}
