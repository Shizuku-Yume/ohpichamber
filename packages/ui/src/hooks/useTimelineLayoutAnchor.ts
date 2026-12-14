import React from 'react';

import { createScrollSpy } from '@/components/chat/lib/scroll/scrollSpy';
import {
    cancelWhenLayoutSettled,
    isLayoutAnimating,
    onLayoutAnimationStart,
    onWidthDragStart,
    runWhenLayoutSettled,
} from '@/lib/layoutAnimation';
import { createKeyboardFollowGlide } from '@/components/chat/lib/scroll/keyboardFollowGlide';
import { createFollowGlide } from '@/components/chat/lib/scroll/followGlide';
import { releaseExternalScrollUp, scrollMovedUpFromPinnedEnd } from '@/components/chat/lib/scroll/externalScrollUp';
import type { TimelineAnchors, UseChatTimelineScrollOptions } from './useChatTimelineScroll';

const ANIMATION_END_CORRECTION_MAX_PX = 64;
const FOLLOW_LANDING_SNAP_MAX_PX = 4;
const drawsScrollInWholePixels = (): boolean => (
    globalThis.CSS?.supports?.('-webkit-touch-callout', 'none') === true
);

export function useTimelineWidthAnchor(timeline: TimelineAnchors, scrollNode: HTMLDivElement | null) {
    React.useEffect(() => {
        if (!scrollNode || !globalThis.ResizeObserver) return;
        const { widthResizingRef } = timeline;
        let lastWidth: number | null = null;
        let quietTimer: ReturnType<typeof setTimeout> | null = null;
        const observer = new ResizeObserver((observerEntries) => {
            const width = observerEntries[observerEntries.length - 1]?.contentRect.width;
            if (width === undefined) return;
            if (lastWidth === null) {
                lastWidth = width;
                return;
            }
            if (Math.abs(width - lastWidth) < 1) return;
            lastWidth = width;
            widthResizingRef.current = true;
            if (quietTimer !== null) clearTimeout(quietTimer);
            quietTimer = setTimeout(() => {
                quietTimer = null;
                widthResizingRef.current = false;
                if (!timeline.isAtEndRef.current) return;
                if (timeline.userOwnsScrollRef.current || timeline.modeRef.current !== 'following-end') return;
                const list = timeline.listRef.current;
                const offset = timeline.measuredEnd();
                if (list && offset !== null) {
                    void list.scrollToOffset({ offset, animated: false });
                } else {
                    void list?.scrollToEnd({ animated: false });
                }
            }, 350);
        });
        observer.observe(scrollNode);
        return () => {
            observer.disconnect();
            if (quietTimer !== null) clearTimeout(quietTimer);
            widthResizingRef.current = false;
        };
    }, [timeline, scrollNode]);
}

export function useTimelineLayoutAnchor(
    timeline: TimelineAnchors,
    scrollNode: HTMLDivElement | null,
    followEnd: () => void,
    pinEndAtRest: (node: HTMLElement) => void,
) {
    const animationEndCorrectionRef = React.useRef(0);
    React.useEffect(() => {
        if (!scrollNode) return;
        const { followGlideRef } = timeline;
        const glide = createKeyboardFollowGlide({
            scrollNode,
            canFollow: () => !timeline.userOwnsScrollRef.current && timeline.isAtEndRef.current && timeline.modeRef.current === 'following-end',
        });
        followGlideRef.current = glide;
        return () => {
            glide.dispose();
            if (followGlideRef.current === glide) followGlideRef.current = null;
        };
    }, [timeline, scrollNode]);

    const followLandedRef = React.useRef<() => void>(() => { });
    const followYieldsRef = React.useRef(0);
    React.useEffect(() => {
        if (!scrollNode) return;
        const { liveGlideRef } = timeline;
        const glide = createFollowGlide({
            node: scrollNode,
            native: drawsScrollInWholePixels(),
            shouldContinue: () => timeline.scrollRef.current === scrollNode && !timeline.followGlideHeld(),
            onSettle: () => followLandedRef.current(),
            onYield: () => {
                if (followYieldsRef.current >= 2) return;
                followYieldsRef.current += 1;
                followLandedRef.current();
            },
        });
        liveGlideRef.current = glide;
        return () => {
            glide.dispose();
            if (liveGlideRef.current === glide) liveGlideRef.current = null;
        };
    }, [timeline, scrollNode]);

    React.useEffect(() => {
        if (!scrollNode || !globalThis.MutationObserver) return;
        const content = scrollNode.firstElementChild;
        if (!content) return;
        const pin = () => {
            if (timeline.userOwnsScrollRef.current || !timeline.isAtEndRef.current || timeline.modeRef.current !== 'following-end') return;
            if (scrollMovedUpFromPinnedEnd(timeline.lastPinnedScrollTopRef, scrollNode, timeline.isLive)) {
                releaseExternalScrollUp(scrollNode, timeline.listRef, timeline.onManualNavigationRef.current);
                return;
            }
            if (timeline.followGlideHeld()) return;
            if (timeline.widthResizingRef.current || isLayoutAnimating()) {
                const measured = timeline.measuredEnd();
                const offset = measured === null ? null : measured + (timeline.pinnedThroughAnimationRef.current ? animationEndCorrectionRef.current : 0);
                if (offset !== null && Math.abs(offset - scrollNode.scrollTop) > 1) {
                    scrollNode.scrollTop = offset;
                }
                return;
            }
            if (timeline.isLive()) {
                if (timeline.streamingAutoFollowEnabledRef.current) followEnd();
                return;
            }
            pinEndAtRest(scrollNode);
        };
        const grew = () => {
            followYieldsRef.current = 0;
            pin();
        };
        const mutations = new MutationObserver(grew);
        mutations.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
        const resizes = globalThis.ResizeObserver ? new ResizeObserver(grew) : null;
        resizes?.observe(content);
        resizes?.observe(scrollNode);
        followLandedRef.current = () => {
            if (timeline.userOwnsScrollRef.current || !timeline.isAtEndRef.current || timeline.modeRef.current !== 'following-end') return;
            const remaining = scrollNode.scrollHeight - scrollNode.clientHeight - scrollNode.scrollTop;
            if (remaining <= 1) return;
            if (remaining <= FOLLOW_LANDING_SNAP_MAX_PX) {
                scrollNode.scrollTop += remaining;
                return;
            }
            pin();
        };
        return () => {
            mutations.disconnect();
            resizes?.disconnect();
            followLandedRef.current = () => { };
        };
    }, [timeline, followEnd, pinEndAtRest, scrollNode]);

    React.useEffect(() => {
        if (!scrollNode) return;
        const { pinnedThroughAnimationRef } = timeline;
        let startGeneration = 0;
        const settle = () => {
            if (!pinnedThroughAnimationRef.current) return;
            pinnedThroughAnimationRef.current = false;
            if (timeline.userGenerationRef.current !== startGeneration || timeline.userOwnsScrollRef.current) return;
            timeline.isAtEndRef.current = true;
            timeline.modeRef.current = 'following-end';
            const offset = timeline.measuredEnd();
            const end = offset === null ? scrollNode.scrollHeight - scrollNode.clientHeight : offset + animationEndCorrectionRef.current;
            if (Math.abs(end - scrollNode.scrollTop) > 1) scrollNode.scrollTop = end;
        };
        const release = onLayoutAnimationStart(() => {
            if (timeline.userOwnsScrollRef.current || !timeline.isAtEndRef.current || timeline.modeRef.current !== 'following-end') return;
            const measured = timeline.measuredEnd();
            const correction = measured === null ? 0 : scrollNode.scrollTop - measured;
            animationEndCorrectionRef.current = Math.abs(correction) <= ANIMATION_END_CORRECTION_MAX_PX ? correction : 0;
            pinnedThroughAnimationRef.current = true;
            startGeneration = timeline.userGenerationRef.current;
            runWhenLayoutSettled(settle);
        });
        return () => {
            release();
            cancelWhenLayoutSettled(settle);
            pinnedThroughAnimationRef.current = false;
        };
    }, [timeline, scrollNode]);

    React.useEffect(() => {
        if (!scrollNode) return;
        const settle = () => scrollNode.removeAttribute('data-columns-moving');
        const release = onWidthDragStart(() => {
            scrollNode.setAttribute('data-columns-moving', '');
            runWhenLayoutSettled(settle);
        });
        return () => {
            release();
            cancelWhenLayoutSettled(settle);
            settle();
        };
    }, [scrollNode]);

}

export function useActiveTurnAnchor(
    scrollNode: HTMLDivElement | null,
    onActiveTurnChange: UseChatTimelineScrollOptions['onActiveTurnChange'],
) {
    React.useEffect(() => {
        if (!onActiveTurnChange) return;
        const container = scrollNode;
        if (!container) return;

        let lastActiveTurnId: string | null = null;
        const spy = createScrollSpy({
            onActive: (turnId) => {
                if (turnId === lastActiveTurnId) return;
                lastActiveTurnId = turnId;
                onActiveTurnChange(turnId);
            },
        });
        spy.setContainer(container);

        const TURN_ROW_SELECTOR = '[data-turn-id], [data-turn-row]';
        const turnIdOfRow = (node: HTMLElement) => node.dataset.turnId ?? node.dataset.turnRow;
        const registerTurnNode = (node: HTMLElement) => {
            const turnId = turnIdOfRow(node);
            if (!turnId) return false;
            spy.register(node, turnId);
            return true;
        };
        const unregisterTurnNode = (node: HTMLElement) => {
            spy.unregister(node);
            return true;
        };
        const collectTurnNodes = (node: Node): HTMLElement[] => {
            if (!(node instanceof HTMLElement)) return [];
            const collected: HTMLElement[] = [];
            if (node.matches(TURN_ROW_SELECTOR)) collected.push(node);
            node.querySelectorAll<HTMLElement>(TURN_ROW_SELECTOR).forEach((el) => collected.push(el));
            return collected;
        };

        container.querySelectorAll<HTMLElement>(TURN_ROW_SELECTOR).forEach(registerTurnNode);
        spy.markDirty();

        const mutationObserver = new MutationObserver((records) => {
            let changed = false;
            records.forEach((record) => {
                record.removedNodes.forEach((node) => {
                    collectTurnNodes(node).forEach((turnNode) => {
                        if (unregisterTurnNode(turnNode)) changed = true;
                    });
                });
                record.addedNodes.forEach((node) => {
                    collectTurnNodes(node).forEach((turnNode) => {
                        if (registerTurnNode(turnNode)) changed = true;
                    });
                });
            });
            if (changed) spy.markDirty();
        });
        mutationObserver.observe(container, { subtree: true, childList: true });

        const onScroll = () => spy.onScroll();
        container.addEventListener('scroll', onScroll, { passive: true });

        return () => {
            container.removeEventListener('scroll', onScroll);
            mutationObserver.disconnect();
            spy.destroy();
        };
    }, [onActiveTurnChange, scrollNode]);
}
