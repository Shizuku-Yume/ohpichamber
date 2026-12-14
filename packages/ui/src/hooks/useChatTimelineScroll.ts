import React from 'react';

import { type KeyboardFollowGlide } from '@/components/chat/lib/scroll/keyboardFollowGlide';
import { type FollowGlide } from '@/components/chat/lib/scroll/followGlide';
import {
    type MessageViewportAnchor,
    type ViewportAnchorAlignment,
} from '@/components/chat/lib/scroll/messageViewportAnchor';
import { peekMessageFocus, settleMessageFocus } from '@/lib/router/messageFocus';
import { useUIStore } from '@/stores/useUIStore';
import {
    resolveRealContentEndOffset,
    resolveTimelineIsAtEnd,
    type TimelineListMeasurementState,
    type TimelineScrollMode,
} from '@/components/chat/lib/scroll/timelineScrollAnchoring';
import { findFollowStops, findStreamingReply } from '@/components/chat/lib/scroll/followStops';
import { recordPinnedScrollTop } from '@/components/chat/lib/scroll/externalScrollUp';
import type { TimelineRevealGate } from '@/components/chat/timelineRevealGate';
import { useTimelineFollowAnchor } from './useTimelineFollowAnchor';
import { useTimelineIntentAnchor } from './useTimelineIntentAnchor';
import { useActiveTurnAnchor, useTimelineLayoutAnchor, useTimelineWidthAnchor } from './useTimelineLayoutAnchor';
import { useTimelinePositionAnchor } from './useTimelinePositionAnchor';

export interface TimelineListHandle {
    getState: () => TimelineListMeasurementState & {
        readonly scroll: number;
        readonly contentLength?: number;
        readonly listen?: (
            listenerType: 'totalSize',
            callback: (value: number) => void,
        ) => () => void;
    };
    getScrollableNode: () => HTMLElement | null;
    scrollToEnd: (options?: { animated?: boolean }) => unknown;
    scrollToOffset: (params: { offset: number; animated?: boolean }) => unknown;
    scrollToIndex: (params: {
        index: number;
        animated?: boolean;
        viewPosition?: number;
        viewOffset?: number;
    }) => unknown;
}

export type LinkedMessageState = 'exists' | 'missing' | 'unknown';

interface TimelineAnchorHandle {
    alignViewportAnchor: (anchor: MessageViewportAnchor) => ViewportAnchorAlignment;
}

export interface UseChatTimelineScrollOptions {
    currentSessionId: string | null;
    currentSessionKey: string | null;
    composerOverlayHeight: number;
    messageListRef: React.RefObject<TimelineAnchorHandle | null>;
    loadHistoryUntilMessage?: (messageId: string, maxBatches: number) => Promise<boolean>;
    checkLinkedMessage?: (messageId: string) => Promise<LinkedMessageState>;
    onLinkedMessageMissing?: () => void;
    sessionIsWorking: boolean;
    pinned?: boolean;
    revealGate?: TimelineRevealGate | null;
    onActiveTurnChange?: (turnId: string | null) => void;
}

interface UseChatTimelineScrollResult {
    scrollRef: React.RefObject<HTMLDivElement | null>;
    scrollNode: HTMLDivElement | null;
    isPinned: boolean;
    registerList: (list: TimelineListHandle | null, sessionKey?: string) => void;
    captureOutgoingPosition: () => void;
    onIsAtEndChange: (isAtEnd: boolean) => void;
    onListMetricsChange: (metrics: { readonly headerSize: number; readonly footerSize: number }) => void;
    onManualNavigation: () => void;
    takeViewport: () => void;
    onTimelineDataChange: () => void;
    showScrollButton: boolean;
    userOwnsScroll: boolean;
    nearContentStart: boolean;
    isFollowingProgrammatically: boolean;
    goToBottom: (mode?: 'instant' | 'smooth') => void;
    scrollToBottomOnSend: () => void;
    restoreSnapshot: () => Promise<boolean>;
}

const SHOW_SCROLL_BUTTON_DELAY_MS = 150;
const SEND_GLIDE_WINDOW_MS = 2000;
const TURN_END_GLIDE_WINDOW_MS = 1000;
const PAGE_REVEAL_SETTLE_MS = 1500;

function useTimelineAnchors({
    currentSessionId, currentSessionKey, composerOverlayHeight, sessionIsWorking,
}: UseChatTimelineScrollOptions) {
    const sessionIsWorkingRef = React.useRef(sessionIsWorking);
    sessionIsWorkingRef.current = sessionIsWorking;
    const sendGlideUntilRef = React.useRef(0);
    const turnEndGlideUntilRef = React.useRef(0);
    const workingSessionRef = React.useRef({ key: currentSessionKey, working: sessionIsWorking });
    React.useLayoutEffect(() => {
        const previous = workingSessionRef.current;
        workingSessionRef.current = { key: currentSessionKey, working: sessionIsWorking };
        if (previous.key !== currentSessionKey) {
            lastStreamingReplyRef.current = null;
            sendGlideUntilRef.current = 0;
            turnEndGlideUntilRef.current = 0;
        } else if (previous.working && !sessionIsWorking) {
            turnEndGlideUntilRef.current = performance.now() + TURN_END_GLIDE_WINDOW_MS;
        }
    }, [currentSessionKey, sessionIsWorking]);
    const isTurnRunning = React.useCallback(() => (
        sessionIsWorkingRef.current || performance.now() < sendGlideUntilRef.current
    ), []);
    const isLive = React.useCallback(() => (
        isTurnRunning() || performance.now() < turnEndGlideUntilRef.current
    ), [isTurnRunning]);
    const scrollRef = React.useRef<HTMLDivElement | null>(null);
    const listRef = React.useRef<TimelineListHandle | null>(null);

    const [scrollNode, setScrollNode] = React.useState<HTMLDivElement | null>(null);
    const [showScrollButton, setShowScrollButton] = React.useState(false);
    const [isPinned, setIsPinned] = React.useState(true);
    const [isFollowingProgrammatically, setIsFollowingProgrammatically] = React.useState(false);
    const [userOwnsScroll, setUserOwnsScroll] = React.useState(false);
    const [nearContentStart, setNearContentStart] = React.useState(true);
    const userOwnsScrollRef = React.useRef(userOwnsScroll);
    userOwnsScrollRef.current = userOwnsScroll;

    const modeRef = React.useRef<TimelineScrollMode>('following-end');
    const isAtEndRef = React.useRef(true);
    const pinnedThroughAnimationRef = React.useRef(false);
    const userGenerationRef = React.useRef(0);
    const liveFollowGenerationRef = React.useRef<number | null>(0);
    const showButtonTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastPinnedScrollTopRef = React.useRef<number | null>(null);

    const composerOverlayHeightRef = React.useRef(composerOverlayHeight);
    composerOverlayHeightRef.current = composerOverlayHeight;
    const followGlideRef = React.useRef<KeyboardFollowGlide | null>(null);
    const followGlideHeld = React.useCallback(() => followGlideRef.current?.isHeld() === true, []);
    const liveGlideRef = React.useRef<FollowGlide | null>(null);
    const activityRenderMode = useUIStore((state) => state.activityRenderMode);
    const stopAfterUserMessageRef = React.useRef(activityRenderMode === 'collapsed');
    stopAfterUserMessageRef.current = activityRenderMode === 'collapsed';
    const followStopEligibilityRef = React.useRef(new WeakMap<HTMLElement, boolean>());
    const followStoppedAtGenerationRef = React.useRef<number | null>(null);
    const rowExpandReleaseRef = React.useRef<{ generation: number; grew: boolean } | null>(null);
    const revealedPagesRef = React.useRef(new Set<string>());
    const pageRevealRef = React.useRef<{ pageId: string | null; block: HTMLElement; generation: number; until: number } | null>(null);
    const setPageAnchor = React.useCallback((pageId: string | null, block: HTMLElement) => {
        pageRevealRef.current = {
            pageId, block, generation: userGenerationRef.current, until: performance.now() + PAGE_REVEAL_SETTLE_MS,
        };
    }, []);
    const lastStreamingReplyRef = React.useRef<HTMLElement | null>(null);
    const retireFollowStops = React.useCallback(() => {
        const node = scrollRef.current;
        if (!node) return;
        const reply = findStreamingReply(node);
        const ended = lastStreamingReplyRef.current;
        const stopReply = reply ?? (ended?.isConnected ? ended : null);
        for (const stop of findFollowStops(node, stopAfterUserMessageRef.current, stopReply)) {
            followStopEligibilityRef.current.set(stop.element, false);
        }
    }, []);
    const listHeaderSizeRef = React.useRef(0);
    const listFooterSizeRef = React.useRef(0);
    const onListMetricsChange = React.useCallback((metrics: { readonly headerSize: number; readonly footerSize: number }) => {
        listHeaderSizeRef.current = Number.isFinite(metrics.headerSize) ? metrics.headerSize : 0;
        listFooterSizeRef.current = Number.isFinite(metrics.footerSize) ? metrics.footerSize : 0;
    }, []);
    const currentSessionIdRef = React.useRef(currentSessionId);
    currentSessionIdRef.current = currentSessionId;

    const cancelShowButtonTimer = React.useCallback(() => {
        if (showButtonTimerRef.current !== null) {
            clearTimeout(showButtonTimerRef.current);
            showButtonTimerRef.current = null;
        }
    }, []);

    const hideScrollButton = React.useCallback(() => {
        cancelShowButtonTimer();
        setShowScrollButton(false);
    }, [cancelShowButtonTimer]);

    const scheduleShowScrollButton = React.useCallback(() => {
        if (showButtonTimerRef.current !== null) return;
        showButtonTimerRef.current = setTimeout(() => {
            showButtonTimerRef.current = null;
            setShowScrollButton(true);
        }, SHOW_SCROLL_BUTTON_DELAY_MS);
    }, []);

    const onManualNavigation = React.useCallback(() => {
        userGenerationRef.current += 1;
        modeRef.current = 'free-scrolling';
        liveFollowGenerationRef.current = null;
        liveGlideRef.current?.stop();
        lastPinnedScrollTopRef.current = null;
        setUserOwnsScroll(true);
        const linkRequest = peekMessageFocus(currentSessionIdRef.current);
        if (linkRequest) settleMessageFocus(linkRequest);
        const listState = listRef.current?.getState();
        const atEndNow = (listState ? resolveTimelineIsAtEnd(listState) : undefined) ?? isAtEndRef.current;
        isAtEndRef.current = atEndNow;
        if (!atEndNow) {
            cancelShowButtonTimer();
            setShowScrollButton(true);
        }
    }, [cancelShowButtonTimer]);
    const onManualNavigationRef = React.useRef(onManualNavigation);
    onManualNavigationRef.current = onManualNavigation;

    const isLiveFollowActive = React.useCallback(() => (
        liveFollowGenerationRef.current === userGenerationRef.current
    ), []);

    const restoreRef = React.useRef<{ cancel: () => void } | null>(null);
    const goToBottomReassertTimersRef = React.useRef<Array<ReturnType<typeof setTimeout>>>([]);
    const clearGoToBottomReasserts = React.useCallback(() => {
        for (const timer of goToBottomReassertTimersRef.current) clearTimeout(timer);
        goToBottomReassertTimersRef.current = [];
    }, []);
    React.useLayoutEffect(() => clearGoToBottomReasserts, [clearGoToBottomReasserts, currentSessionKey]);

    const resumeFollow = React.useCallback((passStops: boolean) => {
        isAtEndRef.current = true;
        setIsPinned(true);
        setUserOwnsScroll(false);
        modeRef.current = 'following-end';
        liveFollowGenerationRef.current = userGenerationRef.current;
        if (passStops) retireFollowStops();
        followStoppedAtGenerationRef.current = null;
        hideScrollButton();
        recordPinnedScrollTop(lastPinnedScrollTopRef, scrollRef.current);
    }, [hideScrollButton, retireFollowStops]);
    const jumpToEnd = React.useCallback((mode: 'instant' | 'smooth', passStops: boolean) => {
        resumeFollow(passStops);
        pageRevealRef.current = null;
        liveGlideRef.current?.stop();
        void listRef.current?.scrollToEnd({ animated: mode === 'smooth' });
        clearGoToBottomReasserts();
        const generation = userGenerationRef.current;
        for (const delay of [150, 400, 800]) {
            goToBottomReassertTimersRef.current.push(setTimeout(() => {
                if (userGenerationRef.current !== generation) return;
                if (modeRef.current !== 'following-end') return;
                const state = listRef.current?.getState();
                if (state && resolveTimelineIsAtEnd(state) === true) return;
                void listRef.current?.scrollToEnd({ animated: false });
            }, delay));
        }
    }, [clearGoToBottomReasserts, resumeFollow]);

    const takeViewport = React.useCallback(() => { restoreRef.current?.cancel(); onManualNavigation(); }, [onManualNavigation]);

    const goToBottom = React.useCallback((mode: 'instant' | 'smooth' = 'instant') => jumpToEnd(mode, !isLiveFollowActive()), [isLiveFollowActive, jumpToEnd]);

    const streamingAutoFollowEnabled = useUIStore((state) => state.streamingAutoFollowEnabled);
    const streamingAutoFollowEnabledRef = React.useRef(streamingAutoFollowEnabled);
    streamingAutoFollowEnabledRef.current = streamingAutoFollowEnabled;

    const followEndRef = React.useRef<() => void>(() => { });

    const scrollToBottomOnSend = React.useCallback(() => {
        if (!streamingAutoFollowEnabledRef.current && !isAtEndRef.current) return;
        restoreRef.current?.cancel();
        retireFollowStops();
        lastStreamingReplyRef.current = null;
        if (streamingAutoFollowEnabledRef.current) {
            sendGlideUntilRef.current = performance.now() + SEND_GLIDE_WINDOW_MS;
            if (modeRef.current === 'following-end' && isAtEndRef.current && isLiveFollowActive()) {
                followEndRef.current();
                return;
            }
        }
        jumpToEnd('instant', false);
    }, [isLiveFollowActive, jumpToEnd, retireFollowStops]);

    const widthResizingRef = React.useRef(false);

    const measuredEnd = React.useCallback(() => {
        const state = listRef.current?.getState();
        return state ? resolveRealContentEndOffset({
            state,
            headerSize: listHeaderSizeRef.current,
            footerSize: listFooterSizeRef.current,
        }) : null;
    }, []);

    const timeline = React.useMemo(() => ({
        isTurnRunning, isLive, scrollRef, listRef, setScrollNode, setShowScrollButton, setIsPinned,
        setUserOwnsScroll, setNearContentStart, userOwnsScrollRef, modeRef, isAtEndRef,
        pinnedThroughAnimationRef, userGenerationRef, liveFollowGenerationRef, lastPinnedScrollTopRef,
        composerOverlayHeightRef, followGlideRef, followGlideHeld, liveGlideRef, stopAfterUserMessageRef,
        followStopEligibilityRef, followStoppedAtGenerationRef, rowExpandReleaseRef, revealedPagesRef,
        pageRevealRef, setPageAnchor, lastStreamingReplyRef, retireFollowStops, listHeaderSizeRef,
        listFooterSizeRef, currentSessionIdRef, cancelShowButtonTimer, hideScrollButton,
        scheduleShowScrollButton, onManualNavigationRef, isLiveFollowActive, restoreRef,
        clearGoToBottomReasserts, resumeFollow, jumpToEnd, streamingAutoFollowEnabledRef, followEndRef,
        widthResizingRef, measuredEnd,
    }), [
        isTurnRunning, isLive, followGlideHeld, setPageAnchor, retireFollowStops, cancelShowButtonTimer,
        hideScrollButton, scheduleShowScrollButton, isLiveFollowActive, clearGoToBottomReasserts, resumeFollow,
        jumpToEnd, measuredEnd,
    ]);

    return {
        timeline, scrollNode, showScrollButton, isPinned, isFollowingProgrammatically,
        setIsFollowingProgrammatically, userOwnsScroll, nearContentStart, onListMetricsChange,
        onManualNavigation, takeViewport, goToBottom, scrollToBottomOnSend,
    };
}

export type TimelineAnchors = ReturnType<typeof useTimelineAnchors>['timeline'];

export const useChatTimelineScroll = (options: UseChatTimelineScrollOptions): UseChatTimelineScrollResult => {
    const { timeline, setIsFollowingProgrammatically, ...view } = useTimelineAnchors(options);
    const { scrollNode, showScrollButton, userOwnsScroll } = view;

    useTimelineWidthAnchor(timeline, scrollNode);
    const { onIsAtEndChange, onTimelineDataChange, followEnd, pinEndAtRest, revealWaitingPageRef } =
        useTimelineFollowAnchor(timeline, scrollNode, options.sessionIsWorking);
    useTimelineIntentAnchor(timeline, scrollNode, revealWaitingPageRef);
    const { registerList, captureOutgoingPosition, restoreSnapshot } =
        useTimelinePositionAnchor(timeline, scrollNode, revealWaitingPageRef, options);
    useTimelineLayoutAnchor(timeline, scrollNode, followEnd, pinEndAtRest);

    React.useEffect(() => {
        setIsFollowingProgrammatically(!showScrollButton && !userOwnsScroll);
    }, [setIsFollowingProgrammatically, showScrollButton, userOwnsScroll]);

    React.useEffect(() => {
        const { cancelShowButtonTimer, restoreRef } = timeline;
        return () => {
            cancelShowButtonTimer();
            restoreRef.current?.cancel();
        };
    }, [timeline]);

    useActiveTurnAnchor(scrollNode, options.onActiveTurnChange);

    return {
        ...view,
        scrollRef: timeline.scrollRef,
        registerList,
        captureOutgoingPosition,
        onIsAtEndChange,
        onTimelineDataChange,
        restoreSnapshot,
    };
};
