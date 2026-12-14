import React from 'react';
import { clampContextEditorTreeWidth, useUIStore } from '@/stores/useUIStore';
import { CONTEXT_ZONE_DEFAULT_WIDTH, isZoneShown, resolveZoneActiveTab, sideZoneWidth, type ContextZone } from '@/lib/workspace/zones';
import { beginLayoutAnimation, cancelWhenLayoutSettled, holdLayoutAnimation, runWhenLayoutSettled } from '@/lib/layoutAnimation';
import { useLayoutAnimationMs } from '@/hooks/useLayoutAnimationMs';
import { WORK_STATUS_COLUMN_WIDTH } from '@/components/chat/work-status/useWorkStatusVisibility';
import { useRightSlotStore } from './rightSlot';
import { sidebarPendingWidth } from './sidebarPendingWidth';

const CONTEXT_PANEL_MIN_WIDTH = 320;
const CONTEXT_CHAT_MIN_WIDTH = 320;

const clampWidth = (width: number, maxWidth: number): number => {
  if (!Number.isFinite(width)) {
    return CONTEXT_ZONE_DEFAULT_WIDTH;
  }

  return Math.min(maxWidth, Math.max(CONTEXT_PANEL_MIN_WIDTH, Math.round(width)));
};

const maxPanelWidth = (availableWidth: number | null): number => {
  if (availableWidth === null) return Number.POSITIVE_INFINITY;
  return Math.max(CONTEXT_PANEL_MIN_WIDTH, availableWidth - CONTEXT_CHAT_MIN_WIDTH);
};

const CONTEXT_PANEL_DEFAULT_HEIGHT = 320;
const CONTEXT_PANEL_MIN_HEIGHT = 160;
const CONTEXT_CHAT_MIN_HEIGHT = 200;

const ZONE_GEOMETRY = {
  right: {
    axis: 'x',
    gutter: 'mb-2 ms-2 me-1.5',
    gutterSize: '0.875rem',
    handle: 'absolute bottom-2 inset-s-1 top-0 z-50 w-2 cursor-col-resize',
  },
  left: {
    axis: 'x',
    gutter: 'mb-2 ms-1.5 me-2',
    gutterSize: '0.875rem',
    handle: 'absolute bottom-2 inset-e-1 top-0 z-50 w-2 cursor-col-resize',
  },
  bottom: {
    axis: 'y',
    gutter: 'mb-2 mt-2',
    gutterSize: '1rem',
    handle: 'absolute inset-x-0 top-1 z-50 h-2 cursor-row-resize',
  },
} as const;

const clampHeight = (height: number, maxHeight: number): number => {
  if (!Number.isFinite(height)) {
    return CONTEXT_PANEL_DEFAULT_HEIGHT;
  }

  return Math.min(maxHeight, Math.max(CONTEXT_PANEL_MIN_HEIGHT, Math.round(height)));
};

const maxPanelHeight = (availableHeight: number | null): number => {
  if (availableHeight === null) return Number.POSITIVE_INFINITY;
  return Math.max(CONTEXT_PANEL_MIN_HEIGHT, availableHeight - CONTEXT_CHAT_MIN_HEIGHT);
};

type PanelSizing = {
  zone: ContextZone;
  directoryKey: string;
  isOpen: boolean;
  isTreeOnly: boolean;
  isExpanded: boolean;
  workStatusReserved: boolean;
  chatCovered: boolean;
};

export const useContextPanelSize = ({
  zone, directoryKey, isOpen, isTreeOnly, isExpanded, workStatusReserved, chatCovered,
}: PanelSizing) => {
  const geometry = ZONE_GEOMETRY[zone];
  const layoutAnimationMs = useLayoutAnimationMs();
  const isVertical = geometry.axis === 'y';
  const setContextZoneSize = useUIStore((state) => state.setContextZoneSize);
  const setContextZoneExpandedChatSize = useUIStore((state) => state.setContextZoneExpandedChatSize);
  const contextEditorTreeWidth = useUIStore((state) => state.contextEditorTreeWidth);
  const setContextEditorTreeWidth = useUIStore((state) => state.setContextEditorTreeWidth);
  const workStatusBesidePanel = useRightSlotStore((state) => state.workStatusBesidePanel);
  const manualSize = useUIStore((state) => state.contextZoneSizes[zone]);
  const desiredSize = isTreeOnly
    ? contextEditorTreeWidth
    : isVertical
      ? clampHeight(manualSize ?? CONTEXT_PANEL_DEFAULT_HEIGHT, Number.POSITIVE_INFINITY)
      : clampWidth(manualSize ?? CONTEXT_ZONE_DEFAULT_WIDTH, Number.POSITIVE_INFINITY);
  const clampSize = React.useCallback((next: number, available: number | null) => (
    isVertical ? clampHeight(next, maxPanelHeight(available)) : clampWidth(next, maxPanelWidth(available))
  ), [isVertical]);
  const chatMinimum = isVertical ? CONTEXT_CHAT_MIN_HEIGHT : CONTEXT_CHAT_MIN_WIDTH;
  const sidebarWidth = useUIStore((state) => (isVertical ? 0 : state.sidebarWidth));
  const expandedChatManual = useUIStore((state) => state.contextZoneExpandedChatSizes[zone]);
  const expandedChatSize = Math.max(
    chatMinimum,
    expandedChatManual ?? (isVertical ? CONTEXT_CHAT_MIN_HEIGHT : sidebarWidth),
  );

  const otherSide = zone === 'right' ? 'left' : zone === 'left' ? 'right' : null;
  const otherSideWidth = useUIStore((state) => {
    if (!otherSide || !directoryKey) return 0;
    const panel = state.contextPanelByDirectory[directoryKey];
    const tab = panel && isZoneShown(panel, state.contextSurfaceZones, otherSide)
      ? resolveZoneActiveTab(panel, state.contextSurfaceZones, otherSide)
      : null;
    return panel && tab ? sideZoneWidth(panel, tab, otherSide, state) : 0;
  });
  const otherSideReserved = otherSide === 'right' && workStatusReserved && !chatCovered && otherSideWidth === 0
    ? WORK_STATUS_COLUMN_WIDTH
    : otherSideWidth;
  const workStatusColumn = zone === 'right' && workStatusReserved && !chatCovered;
  const cardBesidePanel = workStatusColumn && workStatusBesidePanel && !isExpanded;
  const [measuredArea, setMeasuredArea] = React.useState<number | null>(null);
  const measuredAreaSizeRef = React.useRef<number | null>(null);
  const otherSideRef = React.useRef(otherSideReserved);
  otherSideRef.current = otherSideReserved;
  const isOpenRef = React.useRef(isOpen);
  isOpenRef.current = isOpen;
  const areaDecidesRef = React.useRef<(measured: number) => boolean>(() => false);
  areaDecidesRef.current = (measured) => isExpanded || (!isTreeOnly && measured - otherSideRef.current - chatMinimum < desiredSize);
  const applyAreaSize = React.useCallback(() => {
    let measured = measuredAreaSizeRef.current;
    if (measured !== null && !isVertical && isOpenRef.current) measured += sidebarPendingWidth();
    setMeasuredArea(measured !== null && areaDecidesRef.current(measured) ? measured : null);
  }, [isVertical]);
  const areaSize = measuredArea !== null ? measuredArea - otherSideReserved : null;
  const size = isTreeOnly
    ? desiredSize
    : isExpanded && areaSize !== null
      ? (isVertical ? Math.max(CONTEXT_PANEL_MIN_HEIGHT, areaSize - expandedChatSize) : Math.max(CONTEXT_PANEL_MIN_WIDTH, areaSize - expandedChatSize))
      : clampSize(desiredSize, areaSize);

  const [isResizing, setIsResizing] = React.useState(false);
  const startPointerRef = React.useRef(0);
  const startSizeRef = React.useRef(size);
  const resizingSizeRef = React.useRef<number | null>(null);
  const activeResizePointerIDRef = React.useRef<number | null>(null);
  const panelRef = React.useRef<HTMLElement | null>(null);

  React.useLayoutEffect(() => {
    const parent = isVertical
      ? panelRef.current?.parentElement
      : panelRef.current?.closest<HTMLElement>('[data-workspace-row]');
    if (!parent || typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      const measured = isVertical ? rect?.height : rect?.width;
      measuredAreaSizeRef.current = measured ? Math.round(measured) : null;
      runWhenLayoutSettled(applyAreaSize);
    });
    observer.observe(parent);
    measuredAreaSizeRef.current = (isVertical ? parent.clientHeight : parent.clientWidth) || null;
    applyAreaSize();

    return () => {
      observer.disconnect();
      cancelWhenLayoutSettled(applyAreaSize);
    };
  }, [applyAreaSize, isVertical]);

  const sidebarMovesZone = !isVertical && isOpen && (isExpanded || measuredArea !== null);
  const sidebarOpen = useUIStore((state) => sidebarMovesZone && state.isSidebarOpen);
  React.useLayoutEffect(() => {
    applyAreaSize();
  }, [applyAreaSize, desiredSize, isExpanded, isOpen, otherSideReserved, sidebarOpen]);

  const resizeAvailableSizeRef = React.useRef<number | null>(null);
  const resizeFrameRef = React.useRef<number | null>(null);
  const releaseResizeHoldRef = React.useRef<(() => void) | null>(null);
  const dragShieldRef = React.useRef<HTMLDivElement | null>(null);
  const sizeFromDragRef = React.useRef(false);

  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const besidePanelRef = React.useRef(false);
  const writeDragSize = React.useCallback((next: number) => {
    const panel = panelRef.current;
    const card = cardRef.current;
    if (!panel || !card) return;
    const property = isVertical ? 'height' : 'width';
    panel.style[property] = besidePanelRef.current ? `${next + WORK_STATUS_COLUMN_WIDTH}px` : `min(${next}px, 100%)`;
    card.style[property] = `calc(${next}px - ${geometry.gutterSize})`;
  }, [geometry.gutterSize, isVertical]);

  const applyResizeSize = React.useCallback(() => {
    resizeFrameRef.current = null;
    const next = resizingSizeRef.current;
    if (next !== null) writeDragSize(next);
  }, [writeDragSize]);

  React.useEffect(() => () => {
    if (resizeFrameRef.current !== null) {
      cancelAnimationFrame(resizeFrameRef.current);
    }
    releaseResizeHoldRef.current?.();
    releaseResizeHoldRef.current = null;
    dragShieldRef.current?.remove();
    dragShieldRef.current = null;
  }, []);

  const clampSizeForDrag = React.useCallback((nextSize: number) => {
    const available = resizeAvailableSizeRef.current;
    const clamped = isTreeOnly ? clampContextEditorTreeWidth(nextSize) : clampSize(nextSize, available);
    return available === null ? clamped : Math.min(clamped, Math.max(1, available));
  }, [clampSize, isTreeOnly]);

  const handleResizeStart = React.useCallback((event: React.PointerEvent) => {
    if (!isOpen || !directoryKey) {
      return;
    }

    activeResizePointerIDRef.current = event.pointerId;
    setIsResizing(true);
    startPointerRef.current = isVertical ? event.clientY : event.clientX;
    startSizeRef.current = size;
    resizingSizeRef.current = size;
    const available = isVertical
      ? panelRef.current?.parentElement?.clientHeight
      : (panelRef.current?.closest<HTMLElement>('[data-workspace-row]')?.clientWidth ?? 0) - otherSideRef.current
      - (cardBesidePanel ? WORK_STATUS_COLUMN_WIDTH : 0);
    resizeAvailableSizeRef.current = available && available > 0 ? available : null;
    dragShieldRef.current?.remove();
    const shield = document.createElement('div');
    shield.style.cssText = `position:fixed;inset:0;z-index:2147483647;cursor:${isVertical ? 'row-resize' : 'col-resize'}`;
    document.body.appendChild(shield);
    dragShieldRef.current = shield;
    releaseResizeHoldRef.current?.();
    releaseResizeHoldRef.current = holdLayoutAnimation(isVertical ? 'height' : 'width');
    event.preventDefault();
  }, [cardBesidePanel, directoryKey, isOpen, isVertical, size]);

  const finishResize = React.useCallback(() => {
    const finalSize = clampSizeForDrag(resizingSizeRef.current ?? size);
    const available = resizeAvailableSizeRef.current;
    if (resizeFrameRef.current !== null) {
      cancelAnimationFrame(resizeFrameRef.current);
      resizeFrameRef.current = null;
    }
    const panel = panelRef.current;
    const card = cardRef.current;
    if (isOpenRef.current) {
      writeDragSize(finalSize);
    } else if (panel && card) {
      const property = isVertical ? 'height' : 'width';
      panel.style[property] = slotSizeRef.current;
      card.style[property] = cardSizeRef.current;
    }
    resizingSizeRef.current = null;
    resizeAvailableSizeRef.current = null;
    sizeFromDragRef.current = true;
    dragShieldRef.current?.remove();
    dragShieldRef.current = null;
    if (isTreeOnly) {
      setContextEditorTreeWidth(finalSize);
    } else if (isExpanded) {
      if (available !== null) setContextZoneExpandedChatSize(zone, available - finalSize);
    } else {
      setContextZoneSize(zone, finalSize);
    }
    setIsResizing(false);
    activeResizePointerIDRef.current = null;
    releaseResizeHoldRef.current?.();
    releaseResizeHoldRef.current = null;
  }, [clampSizeForDrag, isExpanded, isTreeOnly, isVertical, setContextEditorTreeWidth, setContextZoneExpandedChatSize, setContextZoneSize, size, writeDragSize, zone]);

  React.useEffect(() => {
    if (!isResizing) {
      return;
    }

    const handleMove = (event: PointerEvent) => {
      if (activeResizePointerIDRef.current !== event.pointerId) {
        return;
      }
      const pointer = isVertical ? event.clientY : event.clientX;
      const towardChat = zone === 'left' ? pointer - startPointerRef.current : startPointerRef.current - pointer;
      const nextSize = clampSizeForDrag(startSizeRef.current + towardChat);
      if (resizingSizeRef.current === nextSize) {
        return;
      }
      resizingSizeRef.current = nextSize;
      if (resizeFrameRef.current === null) {
        resizeFrameRef.current = requestAnimationFrame(applyResizeSize);
      }
    };

    const handleUp = (event: PointerEvent) => {
      if (activeResizePointerIDRef.current !== event.pointerId) {
        return;
      }
      finishResize();
    };

    const handleWindowBlur = () => {
      finishResize();
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [applyResizeSize, clampSizeForDrag, finishResize, isResizing, isVertical, zone]);

  React.useEffect(() => {
    if (!isResizing) {
      resizingSizeRef.current = null;
      dragShieldRef.current?.remove();
      dragShieldRef.current = null;
    }
  }, [isResizing]);

  const slotSize = !isOpen
    ? (workStatusColumn ? `${WORK_STATUS_COLUMN_WIDTH}px` : '0px')
    : cardBesidePanel
      ? `${size + WORK_STATUS_COLUMN_WIDTH}px`
      : `min(${size}px, 100%)`;
  const panelOffset = cardBesidePanel ? `${WORK_STATUS_COLUMN_WIDTH}px` : '0px';
  besidePanelRef.current = cardBesidePanel;

  const animationKey = `${isOpen}|${isExpanded}|${workStatusColumn}|${isOpen && cardBesidePanel}|${isOpen ? desiredSize : ''}`;
  const animationKeyRef = React.useRef(animationKey);
  const coveredRef = React.useRef(chatCovered);
  const coverChanged = coveredRef.current !== chatCovered;
  React.useLayoutEffect(() => {
    coveredRef.current = chatCovered;
  }, [chatCovered]);
  React.useLayoutEffect(() => {
    if (animationKeyRef.current === animationKey) return;
    animationKeyRef.current = animationKey;
    const draggedSize = sizeFromDragRef.current;
    if (!coverChanged && !draggedSize) beginLayoutAnimation(layoutAnimationMs);
  }, [animationKey, coverChanged, layoutAnimationMs]);
  React.useLayoutEffect(() => {
    sizeFromDragRef.current = false;
  });

  const cardSize = `calc(${size}px - ${geometry.gutterSize})`;
  const slotSizeRef = React.useRef(slotSize);
  slotSizeRef.current = slotSize;
  const cardSizeRef = React.useRef(cardSize);
  cardSizeRef.current = cardSize;

  return {
    panelRef, cardRef, geometry, size, slotSize, cardSize, panelOffset, cardBesidePanel,
    handleResizeStart, isResizing, coverChanged, layoutAnimationMs,
  };
};
