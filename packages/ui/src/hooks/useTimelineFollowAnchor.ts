import React from 'react';

import { messageLinkOffsetTop } from '@/components/chat/lib/scroll/messageViewportAnchor';
import {
    getRowBottom,
    resolveRealContentEndOffset,
    resolveTimelineIsAtEnd,
    TIMELINE_FOLLOW_REARM_THRESHOLD_PX,
} from '@/components/chat/lib/scroll/timelineScrollAnchoring';
import {
    resolveFollowGlideTarget,
    resolveFollowStop,
    resolvePageRevealTarget,
} from '@/components/chat/lib/scroll/followScroll';
import { findFollowStops, findStreamingReply } from '@/components/chat/lib/scroll/followStops';
import {
    recordPinnedScrollTop,
    releaseExternalScrollUp,
    scrollMovedUpFromPinnedEnd,
} from '@/components/chat/lib/scroll/externalScrollUp';
import type { TimelineAnchors } from './useChatTimelineScroll';

let reducedMotionQuery: MediaQueryList | null | undefined;
const prefersReducedMotion = (): boolean => {
    if (reducedMotionQuery === undefined) {
        const browserWindow = globalThis.window;
        reducedMotionQuery = browserWindow?.matchMedia
            ? browserWindow.matchMedia('(prefers-reduced-motion: reduce)')
            : null;
    }
    return reducedMotionQuery?.matches === true;
};
const followScrollBehavior = (): ScrollBehavior => (prefersReducedMotion() ? 'auto' : 'smooth');

export function useTimelineFollowAnchor(
    timeline: TimelineAnchors,
    scrollNode: HTMLDivElement | null,
    sessionIsWorking: boolean,
) {
    const applyIsAtEnd = React.useCallback((isAtEnd: boolean) => {
        if (!isAtEnd && timeline.isLiveFollowActive()) {
            if (scrollMovedUpFromPinnedEnd(timeline.lastPinnedScrollTopRef, timeline.scrollRef.current, timeline.isLive)) {
                releaseExternalScrollUp(timeline.scrollRef.current, timeline.listRef, timeline.onManualNavigationRef.current);
                return;
            }
            timeline.hideScrollButton();
            return;
        }
        if (!isAtEnd && timeline.followGlideHeld()) return;
        if (!isAtEnd && timeline.pinnedThroughAnimationRef.current) return;
        if (timeline.isAtEndRef.current === isAtEnd) return;
        if (isAtEnd && timeline.isTurnRunning() && timeline.followStoppedAtGenerationRef.current === timeline.userGenerationRef.current) return;
        timeline.isAtEndRef.current = isAtEnd;
        timeline.setIsPinned(isAtEnd);
        if (isAtEnd) {
            timeline.modeRef.current = 'following-end';
            timeline.liveFollowGenerationRef.current = timeline.userGenerationRef.current;
            timeline.retireFollowStops();
            timeline.setUserOwnsScroll(false);
            timeline.hideScrollButton();
            recordPinnedScrollTop(timeline.lastPinnedScrollTopRef, timeline.scrollRef.current);
        } else {
            timeline.modeRef.current = 'free-scrolling';
            timeline.liveFollowGenerationRef.current = null;
            timeline.scheduleShowScrollButton();
        }
    }, [timeline]);

    const endArrivalPendingRef = React.useRef(false);
    const endArrivalFrameRef = React.useRef<number | null>(null);
    const endArrivalBandRef = React.useRef(0);
    const confirmEndArrived = React.useCallback((band: number) => {
        endArrivalBandRef.current = endArrivalPendingRef.current ? Math.max(endArrivalBandRef.current, band) : band;
        if (endArrivalPendingRef.current) return;
        endArrivalPendingRef.current = true;
        queueMicrotask(() => {
            if (!endArrivalPendingRef.current) return;
            endArrivalFrameRef.current = window.requestAnimationFrame(() => {
                endArrivalFrameRef.current = null;
                endArrivalPendingRef.current = false;
                if (timeline.isAtEndRef.current) return;
                const state = timeline.listRef.current?.getState();
                if (!state || state.contentLength === undefined) return;
                if (state.contentLength - state.scroll - state.scrollLength <= endArrivalBandRef.current) applyIsAtEnd(true);
            });
        });
    }, [timeline, applyIsAtEnd]);
    const onIsAtEndChange = React.useCallback((isAtEnd: boolean) => {
        if (isAtEnd && timeline.userOwnsScrollRef.current && !timeline.isAtEndRef.current && !timeline.isTurnRunning()) {
            confirmEndArrived(TIMELINE_FOLLOW_REARM_THRESHOLD_PX);
            return;
        }
        applyIsAtEnd(isAtEnd);
    }, [timeline, applyIsAtEnd, confirmEndArrived]);

    React.useEffect(() => {
        if (sessionIsWorking) return;
        if (timeline.isAtEndRef.current || timeline.followStoppedAtGenerationRef.current !== timeline.userGenerationRef.current) return;
        const state = timeline.listRef.current?.getState();
        if (state && resolveTimelineIsAtEnd(state) === true) onIsAtEndChange(true);
    }, [timeline, onIsAtEndChange, sessionIsWorking]);

    const pinEndAtRest = React.useCallback((node: HTMLElement) => {
        const end = node.scrollHeight - node.clientHeight;
        if (end - node.scrollTop <= 1) {
            timeline.lastPinnedScrollTopRef.current = node.scrollTop;
            return;
        }
        node.scrollTop = end;
        timeline.lastPinnedScrollTopRef.current = node.scrollTop;
    }, [timeline]);

    const followFrameRef = React.useRef<number | null>(null);
    const releaseFollowAtStop = React.useCallback(() => {
        timeline.followStoppedAtGenerationRef.current = timeline.userGenerationRef.current;
        timeline.modeRef.current = 'free-scrolling';
        timeline.liveFollowGenerationRef.current = null;
        timeline.isAtEndRef.current = false;
        timeline.userOwnsScrollRef.current = true;
        timeline.setIsPinned(false);
        timeline.setUserOwnsScroll(true);
        timeline.scheduleShowScrollButton();
    }, [timeline]);
    const followEnd = React.useCallback(() => {
        const node = timeline.scrollRef.current;
        if (!node) return;
        if (timeline.followGlideHeld()) return;
        if (!timeline.isLive()) {
            timeline.liveGlideRef.current?.stop();
            pinEndAtRest(node);
            return;
        }
        if (followFrameRef.current !== null) return;
        const frame = window.requestAnimationFrame(() => {
            if (followFrameRef.current !== frame) return;
            followFrameRef.current = null;
            if (timeline.scrollRef.current !== node || timeline.followGlideHeld()) return;
            if (!timeline.isLiveFollowActive() || timeline.modeRef.current !== 'following-end') return;
            const list = timeline.listRef.current;
            const glide = timeline.liveGlideRef.current;
            if (!glide) return;
            const state = list?.getState();
            const stateEnd = state ? Math.max(0, (state.contentLength ?? 0) - state.scrollLength) : null;
            if (state && stateEnd !== null && glide.isHeadingTo(stateEnd, state.scroll)) return;
            const viewportLength = node.clientHeight;
            const end = Math.max(0, node.scrollHeight - viewportLength);
            const scroll = node.scrollTop;
            const glideTarget = resolveFollowGlideTarget(end, scroll);
            if (glideTarget === null) {
                glide.stop();
                return;
            }
            let target = glideTarget;
            const eligibility = timeline.followStopEligibilityRef.current;
            let stopped = false;
            const streamingReply = findStreamingReply(node);
            const endedReply = timeline.lastStreamingReplyRef.current;
            timeline.lastStreamingReplyRef.current = streamingReply;
            const reply = streamingReply ?? (endedReply?.isConnected ? endedReply : null);
            const visibleLength = viewportLength - timeline.listFooterSizeRef.current;
            for (const stop of findFollowStops(node, timeline.stopAfterUserMessageRef.current, reply)) {
                if (!eligibility.has(stop.element)) eligibility.set(stop.element, scroll <= stop.limit + 1);
                if (stopped || eligibility.get(stop.element) !== true) continue;
                const held = resolveFollowStop(glideTarget, stop, visibleLength);
                if (!held.hold) continue;
                target = held.target;
                stopped = true;
                eligibility.set(stop.element, false);
                releaseFollowAtStop();
            }
            if (Math.abs(target - scroll) <= 1) {
                glide.stop();
                return;
            }
            if (target - scroll > viewportLength) node.scrollTop = target - viewportLength;
            glide.aim(target, stateEnd ?? end, prefersReducedMotion());
        });
        followFrameRef.current = frame;
    }, [timeline, pinEndAtRest, releaseFollowAtStop]);
    timeline.followEndRef.current = followEnd;

    const pageRevealFrameRef = React.useRef<number | null>(null);
    const revealWaitingPage = React.useCallback(() => {
        if (timeline.pageRevealRef.current === null || pageRevealFrameRef.current !== null) return;
        pageRevealFrameRef.current = window.requestAnimationFrame(() => {
            pageRevealFrameRef.current = null;
            const node = timeline.scrollRef.current;
            const reveal = timeline.pageRevealRef.current;
            if (!node || !reveal) return;
            if (reveal.generation !== timeline.userGenerationRef.current || performance.now() > reveal.until || !reveal.block.isConnected) {
                timeline.pageRevealRef.current = null;
                return;
            }
            const offset = node.scrollTop - node.getBoundingClientRect().top;
            const rect = reveal.block.getBoundingClientRect();
            const viewportLength = node.clientHeight;
            const scroll = node.scrollTop;
            const page = { top: rect.top + offset, bottom: rect.bottom + offset };
            const topGap = messageLinkOffsetTop(node);
            let target = resolvePageRevealTarget(page, scroll, viewportLength - timeline.listFooterSizeRef.current, topGap);
            if (target === null) return;
            const end = node.scrollHeight - viewportLength;
            if (end - target <= TIMELINE_FOLLOW_REARM_THRESHOLD_PX && page.top - topGap >= end) {
                target = end;
                timeline.resumeFollow(true);
            } else if (timeline.modeRef.current === 'following-end') {
                releaseFollowAtStop();
            }
            timeline.liveGlideRef.current?.stop();
            if (Math.abs(target - scroll) > viewportLength) {
                node.scrollTop = target + (target > scroll ? -viewportLength : viewportLength);
            }
            node.scrollTo({ top: target, behavior: followScrollBehavior() });
        });
    }, [timeline, releaseFollowAtStop]);
    const revealWaitingPageRef = React.useRef(revealWaitingPage);
    revealWaitingPageRef.current = revealWaitingPage;
    React.useEffect(() => () => {
        if (followFrameRef.current !== null) window.cancelAnimationFrame(followFrameRef.current);
        followFrameRef.current = null;
        if (pageRevealFrameRef.current !== null) window.cancelAnimationFrame(pageRevealFrameRef.current);
        pageRevealFrameRef.current = null;
        if (endArrivalFrameRef.current !== null) window.cancelAnimationFrame(endArrivalFrameRef.current);
        endArrivalFrameRef.current = null;
        endArrivalPendingRef.current = false;
    }, []);

    const onTimelineDataChange = React.useCallback(() => {
        if (timeline.widthResizingRef.current) return;
        revealWaitingPage();

        if (!timeline.userOwnsScrollRef.current) {
            const list = timeline.listRef.current;
            if (list) {
                const state = list.getState();
                const lastIndex = state.data.length - 1;
                const lastBottom = lastIndex >= 0 ? getRowBottom(state, lastIndex) : null;
                if (lastBottom !== null && state.scroll > lastBottom) {
                    const offset = resolveRealContentEndOffset({
                        state,
                        headerSize: timeline.listHeaderSizeRef.current,
                        footerSize: timeline.listFooterSizeRef.current,
                    });
                    if (offset !== null) {
                        void list.scrollToOffset({ offset, animated: false });
                        return;
                    }
                }
            }
        }

        const offerEndIfLeftBehind = () => {
            const list = timeline.listRef.current;
            if (!list) return;
            const state = list.getState();
            const below = state.contentLength === undefined ? null : state.contentLength - state.scroll - state.scrollLength;
            if (!timeline.isAtEndRef.current) {
                if (below !== null && below <= 1) confirmEndArrived(1);
                return;
            }
            const opened = timeline.rowExpandReleaseRef.current;
            if (opened && opened.generation === timeline.userGenerationRef.current && below !== null) {
                if (below > 1) {
                    opened.grew = true;
                } else if (opened.grew) {
                    timeline.rowExpandReleaseRef.current = null;
                    timeline.isAtEndRef.current = false;
                    applyIsAtEnd(true);
                    return;
                }
            }
            const lastIndex = state.data.length - 1;
            const lastBottom = lastIndex >= 0 ? getRowBottom(state, lastIndex) : null;
            if (lastBottom === null) return;
            const visibleBottom = state.scroll + state.scrollLength - timeline.composerOverlayHeightRef.current;
            if (lastBottom - visibleBottom > TIMELINE_FOLLOW_REARM_THRESHOLD_PX) {
                timeline.isAtEndRef.current = false;
                timeline.setIsPinned(false);
                timeline.scheduleShowScrollButton();
            }
        };

        if (!timeline.streamingAutoFollowEnabledRef.current) {
            offerEndIfLeftBehind();
            return;
        }
        if (!timeline.isLiveFollowActive()) {
            offerEndIfLeftBehind();
            return;
        }

        if (timeline.modeRef.current === 'following-end' && scrollMovedUpFromPinnedEnd(timeline.lastPinnedScrollTopRef, timeline.scrollRef.current, timeline.isLive)) {
            releaseExternalScrollUp(timeline.scrollRef.current, timeline.listRef, timeline.onManualNavigationRef.current);
            return;
        }
        if (timeline.modeRef.current !== 'following-end') return;
        followEnd();
    }, [timeline, applyIsAtEnd, confirmEndArrived, followEnd, revealWaitingPage]);

    const onTimelineDataChangeRef = React.useRef(onTimelineDataChange);
    onTimelineDataChangeRef.current = onTimelineDataChange;
    React.useLayoutEffect(() => {
        if (!scrollNode || timeline.scrollRef.current !== scrollNode) return;
        const listen = timeline.listRef.current?.getState().listen;
        if (!listen) return;
        const unsubscribe = listen('totalSize', () => {
            onTimelineDataChangeRef.current();
        });
        return unsubscribe;
    }, [timeline, scrollNode]);

    return { onIsAtEndChange, onTimelineDataChange, followEnd, pinEndAtRest, revealWaitingPageRef };
}
