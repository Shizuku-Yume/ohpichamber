import React from 'react';

import { getRowBottom } from '@/components/chat/lib/scroll/timelineScrollAnchoring';
import {
    recordPinnedScrollTop,
    releaseExternalScrollUp,
    scrollMovedUpFromPinnedEnd,
} from '@/components/chat/lib/scroll/externalScrollUp';
import {
    isFollowReleaseKey,
    isMiddleButtonPan,
    nestedScrollableConsumesWheelUp,
    onFrameScroll,
    onPageWaiting,
    onRowExpand,
    onTabStep,
} from '@/components/chat/lib/scroll/timelineScrollIntent';
import type { TimelineAnchors, TimelineListHandle } from './useChatTimelineScroll';

const LOAD_OLDER_REACH_VIEWPORTS = 2;

export function useTimelineIntentAnchor(
    timeline: TimelineAnchors,
    scrollNode: HTMLDivElement | null,
    revealWaitingPageRef: React.RefObject<() => void>,
) {
    const realContentOverflowsViewport = React.useCallback((list: TimelineListHandle): boolean => {
        const state = list.getState();
        if (state.data.length === 0) return false;

        const realContentBottom = getRowBottom(state, state.data.length - 1);
        if (realContentBottom === null) return false;
        const visibleScrollLength = Math.max(0, state.scrollLength - timeline.composerOverlayHeightRef.current);
        return realContentBottom > visibleScrollLength;
    }, [timeline]);

    React.useEffect(() => {
        if (!scrollNode) return;

        const { pageRevealRef } = timeline;
        const canScrollUp = () => {
            const list = timeline.listRef.current;
            if (!list) return false;
            if (list.getState().scroll > 1) return true;
            return realContentOverflowsViewport(list);
        };
        const gesture = () => {
            timeline.onManualNavigationRef.current();
        };
        const handleWheel = (event: WheelEvent) => {
            if (event.deltaY < 0 && !nestedScrollableConsumesWheelUp(scrollNode, event.target) && canScrollUp()) {
                gesture();
            }
        };
        let touchLastX: number | null = null;
        let touchLastY: number | null = null;
        const handleTouchStart = (event: TouchEvent) => {
            touchLastX = event.touches[0]?.clientX ?? null;
            touchLastY = event.touches[0]?.clientY ?? null;
        };
        const handleTouchMove = (event: TouchEvent) => {
            const x = event.touches[0]?.clientX ?? null;
            const y = event.touches[0]?.clientY ?? null;
            const lastX = touchLastX;
            const lastY = touchLastY;
            touchLastX = x;
            touchLastY = y;
            if (x === null || y === null || lastX === null || lastY === null) return;
            const dx = x - lastX;
            const dy = y - lastY;
            if (Math.abs(dy) <= Math.abs(dx)) return;
            const draggedUp = dy > 0;
            if ((draggedUp || !timeline.isAtEndRef.current) && canScrollUp()) gesture();
        };
        const handleTouchEnd = () => {
            touchLastX = null;
            touchLastY = null;
        };
        const handlePointerDown = (event: PointerEvent) => {
            if (isMiddleButtonPan(scrollNode, event)) {
                if (canScrollUp()) gesture();
                return;
            }
            if ((event.target === scrollNode || !timeline.isAtEndRef.current) && canScrollUp()) gesture();
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (isFollowReleaseKey(event) && canScrollUp()) gesture();
        };
        const stopFrameScroll = onFrameScroll(scrollNode, (direction) => {
            if ((direction === 'up' || !timeline.isAtEndRef.current) && canScrollUp()) gesture();
        });
        const stopRowExpand = onRowExpand(scrollNode, () => {
            if (timeline.modeRef.current !== 'following-end') return;
            gesture();
            timeline.rowExpandReleaseRef.current = { generation: timeline.userGenerationRef.current, grew: false };
            void timeline.listRef.current?.scrollToOffset({ offset: scrollNode.scrollTop, animated: false });
        });
        const stopPageWaiting = onPageWaiting(scrollNode, (block, pageId) => {
            const reveal = pageRevealRef.current;
            if (reveal?.pageId === pageId) {
                reveal.block = block;
            } else {
                if (timeline.revealedPagesRef.current.has(pageId)) return;
                timeline.revealedPagesRef.current.add(pageId);
                const following = timeline.modeRef.current === 'following-end' && timeline.isLiveFollowActive();
                const stopped = timeline.followStoppedAtGenerationRef.current === timeline.userGenerationRef.current;
                if (!timeline.streamingAutoFollowEnabledRef.current || (!following && !stopped)) return;
                timeline.setPageAnchor(pageId, block);
            }
            revealWaitingPageRef.current();
        });
        const stopTabStep = onTabStep(scrollNode, (block) => {
            void timeline.listRef.current?.scrollToOffset({ offset: scrollNode.scrollTop, animated: false });
            timeline.setPageAnchor(null, block);
            revealWaitingPageRef.current();
        });
        const handleScroll = () => {
            const scrollTop = scrollNode.scrollTop;
            const viewportLength = timeline.listRef.current?.getState().scrollLength ?? 0;
            timeline.setNearContentStart(scrollTop < viewportLength * LOAD_OLDER_REACH_VIEWPORTS);
            if (timeline.modeRef.current === 'following-end') {
                if (scrollMovedUpFromPinnedEnd(timeline.lastPinnedScrollTopRef, scrollNode, timeline.isLive)) {
                    releaseExternalScrollUp(scrollNode, timeline.listRef, timeline.onManualNavigationRef.current);
                } else {
                    recordPinnedScrollTop(timeline.lastPinnedScrollTopRef, scrollNode);
                }
            }
        };

        scrollNode.addEventListener('wheel', handleWheel, { passive: true });
        scrollNode.addEventListener('touchstart', handleTouchStart, { passive: true });
        scrollNode.addEventListener('touchmove', handleTouchMove, { passive: true });
        scrollNode.addEventListener('touchend', handleTouchEnd, { passive: true });
        scrollNode.addEventListener('touchcancel', handleTouchEnd, { passive: true });
        scrollNode.addEventListener('pointerdown', handlePointerDown, { passive: true });
        scrollNode.addEventListener('keydown', handleKeyDown);
        scrollNode.addEventListener('scroll', handleScroll, { passive: true });

        return () => {
            scrollNode.removeEventListener('wheel', handleWheel);
            scrollNode.removeEventListener('touchstart', handleTouchStart);
            scrollNode.removeEventListener('touchmove', handleTouchMove);
            scrollNode.removeEventListener('touchend', handleTouchEnd);
            scrollNode.removeEventListener('touchcancel', handleTouchEnd);
            scrollNode.removeEventListener('pointerdown', handlePointerDown);
            scrollNode.removeEventListener('keydown', handleKeyDown);
            scrollNode.removeEventListener('scroll', handleScroll);
            stopFrameScroll();
            stopRowExpand();
            stopPageWaiting();
            stopTabStep();
            pageRevealRef.current = null;
        };
    }, [timeline, realContentOverflowsViewport, scrollNode, revealWaitingPageRef]);
}
