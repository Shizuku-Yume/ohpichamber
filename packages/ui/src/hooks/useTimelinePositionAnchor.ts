import React from 'react';

import { MessageFreshnessDetector } from '@/lib/messageFreshness';
import { retireScrollContent } from '@/components/chat/lib/scroll/retireScrollContent';
import {
    ANCHOR_HOLD_MAX_FRAMES,
    ANCHOR_HOLD_STABLE_FRAMES,
    captureMessageViewportAnchor,
    messageLinkOffsetTop,
    type MessageViewportAnchor,
} from '@/components/chat/lib/scroll/messageViewportAnchor';
import {
    readSessionScrollPosition,
    rememberOutgoingSessionScrollPosition,
} from '@/components/chat/lib/scroll/sessionScrollMemory';
import {
    isWaitingPageRevealPending,
    pendingWaitingPageID,
    releaseWaitingPageRevealOutside,
    subscribeRequestReveal,
    takeWaitingPageReveal,
} from '@/sync/request-reveal';
import {
    peekMessageFocus,
    releaseMessageFocusOutside,
    settleMessageFocus,
    subscribeMessageFocus,
    markMessageFocusShown,
    type MessageFocusRequest,
} from '@/lib/router/messageFocus';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { resolveTimelineIsAtEnd } from '@/components/chat/lib/scroll/timelineScrollAnchoring';
import { dispatchPageWaiting, findWaitingPage } from '@/components/chat/lib/scroll/timelineScrollIntent';
import type { TimelineRevealGate } from '@/components/chat/timelineRevealGate';
import type { TimelineAnchors, TimelineListHandle, UseChatTimelineScrollOptions, LinkedMessageState } from './useChatTimelineScroll';

const REMEMBERED_POSITION_REVEAL_WAIT_MS = 800;
const REMEMBERED_POSITION_HISTORY_BATCHES = 3;
const MESSAGE_LINK_HIGHLIGHT_MS = 1200;

type PositionTarget =
    | { readonly kind: 'remembered'; readonly anchor: MessageViewportAnchor }
    | { readonly kind: 'link'; readonly anchor: MessageViewportAnchor; readonly request: MessageFocusRequest };

const linkTarget = (request: MessageFocusRequest, node: HTMLElement): PositionTarget => ({
    kind: 'link',
    request,
    anchor: { messageId: request.messageId, offsetTop: messageLinkOffsetTop(node) },
});

const highlightLinkedMessage = (node: HTMLElement, messageId: string): void => {
    const element = node.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
    if (!element) return;
    element.setAttribute('data-message-link-target', '');
    window.setTimeout(() => element.removeAttribute('data-message-link-target'), MESSAGE_LINK_HIGHLIGHT_MS);
};

export function useTimelinePositionAnchor(
    timeline: TimelineAnchors,
    scrollNode: HTMLDivElement | null,
    revealWaitingPageRef: React.RefObject<() => void>,
    {
        currentSessionId, currentSessionKey, messageListRef, loadHistoryUntilMessage,
        checkLinkedMessage, onLinkedMessageMissing, pinned = false, revealGate = null,
    }: UseChatTimelineScrollOptions,
) {
    const currentSessionKeyRef = React.useRef(currentSessionKey);
    currentSessionKeyRef.current = currentSessionKey;
    const loadHistoryUntilMessageRef = React.useRef(loadHistoryUntilMessage);
    loadHistoryUntilMessageRef.current = loadHistoryUntilMessage;
    const onLinkedMessageMissingRef = React.useRef(onLinkedMessageMissing);
    onLinkedMessageMissingRef.current = onLinkedMessageMissing;
    const checkLinkedMessageRef = React.useRef(checkLinkedMessage);
    checkLinkedMessageRef.current = checkLinkedMessage;
    const listSessionKeyRef = React.useRef<string | null>(null);
    const restoredEntryKeyRef = React.useRef<string | null>(null);
    const handledEntryKeyRef = React.useRef<string | null>(null);
    const linkServedRef = React.useRef<{ key: string; serial: number } | null>(null);

    const rememberOutgoingPosition = React.useCallback((node: HTMLElement, list: TimelineListHandle | null) => {
        const sessionKey = listSessionKeyRef.current;
        if (!sessionKey || handledEntryKeyRef.current !== sessionKey || timeline.restoreRef.current) return;
        const state = list?.getState();
        if (!state || state.scrollLength <= 0) return;
        // external: #6045 an unknown at-end answer must not clear the saved reading position.
        const atEnd = (timeline.modeRef.current === 'following-end' && timeline.isAtEndRef.current)
            || resolveTimelineIsAtEnd(state) === true;
        rememberOutgoingSessionScrollPosition(
            sessionKey,
            atEnd,
            atEnd ? null : captureMessageViewportAnchor(node),
        );
    }, [timeline]);

    const captureOutgoingPosition = React.useCallback(() => {
        if (timeline.scrollRef.current) rememberOutgoingPosition(timeline.scrollRef.current, timeline.listRef.current);
    }, [timeline, rememberOutgoingPosition]);

    const holdRememberedPosition = React.useCallback(() => {
        timeline.clearGoToBottomReasserts();
        timeline.modeRef.current = 'free-scrolling';
        timeline.liveFollowGenerationRef.current = null;
        timeline.liveGlideRef.current?.stop();
        timeline.isAtEndRef.current = false;
        timeline.userOwnsScrollRef.current = true;
        timeline.setIsPinned(false);
        timeline.setUserOwnsScroll(true);
        timeline.cancelShowButtonTimer();
        timeline.setShowScrollButton(true);
    }, [timeline]);

    const settleLinkTarget = React.useCallback((target: PositionTarget) => {
        if (target.kind !== 'link') return;
        settleMessageFocus(target.request);
        linkServedRef.current = null;
    }, []);

    const startPositionRestore = React.useCallback((
        target: PositionTarget,
        node: HTMLElement,
        releaseReveal: (() => void) | null,
    ): boolean => {
        const { anchor } = target;
        const first = messageListRef.current?.alignViewportAnchor(anchor) ?? 'missing';
        if (first === 'missing') return false;
        holdRememberedPosition();

        let frame: number | null = null;
        let frames = 0;
        let stable = first === 'aligned' ? 1 : 0;
        let readyStable = 0;
        let settled = false;
        let finished = false;
        const settle = () => {
            if (settled) return;
            settled = true;
            releaseReveal?.();
            if (target.kind === 'link') {
                highlightLinkedMessage(node, anchor.messageId);
                markMessageFocusShown(target.request);
            }
        };
        if (first === 'aligned') settle();
        const finish = () => {
            if (finished) return;
            finished = true;
            if (frame !== null) window.cancelAnimationFrame(frame);
            node.removeEventListener('wheel', onInput);
            node.removeEventListener('touchstart', onInput);
            node.removeEventListener('pointerdown', onInput);
            node.removeEventListener('keydown', onInput);
            if (timeline.restoreRef.current === restore) timeline.restoreRef.current = null;
            releaseReveal?.();
        };
        const onInput = () => {
            settleLinkTarget(target);
            finish();
        };
        const restore = { cancel: finish };
        timeline.restoreRef.current?.cancel();
        timeline.restoreRef.current = restore;
        node.addEventListener('wheel', onInput, { passive: true });
        node.addEventListener('touchstart', onInput, { passive: true });
        node.addEventListener('pointerdown', onInput, { passive: true });
        node.addEventListener('keydown', onInput);

        const step = () => {
            frame = null;
            if (finished || timeline.scrollRef.current !== node) {
                finish();
                return;
            }
            const result = messageListRef.current?.alignViewportAnchor(anchor) ?? 'missing';
            frames += 1;
            stable = result === 'aligned' ? stable + 1 : 0;
            if (stable >= 2) settle();
            const loading = node.querySelector(`[data-message-id="${CSS.escape(anchor.messageId)}"] [data-chat-quote-pending]`) !== null;
            readyStable = result === 'aligned' && !loading ? readyStable + 1 : 0;
            if (result === 'missing' || readyStable >= ANCHOR_HOLD_STABLE_FRAMES || frames >= ANCHOR_HOLD_MAX_FRAMES) {
                finish();
                return;
            }
            frame = window.requestAnimationFrame(step);
        };
        frame = window.requestAnimationFrame(step);
        return true;
    }, [timeline, holdRememberedPosition, messageListRef, settleLinkTarget]);

    const showTargetFromOlderHistory = React.useCallback((
        target: PositionTarget,
        sessionKey: string,
        gate: TimelineRevealGate | null,
    ) => {
        const isLink = target.kind === 'link';
        const reportMissing = () => {
            settleLinkTarget(target);
            onLinkedMessageMissingRef.current?.();
        };
        const loadHistoryUntil = loadHistoryUntilMessageRef.current;
        if (!loadHistoryUntil) {
            if (isLink) reportMissing();
            return;
        }
        if (!isLink && isMobileSurfaceRuntime()) return;
        const releaseReveal = gate?.hold() ?? null;
        gate?.extendCap(REMEMBERED_POSITION_REVEAL_WAIT_MS);
        const generation = timeline.userGenerationRef.current;
        let cancelled = false;
        const search = {
            cancel: () => {
                cancelled = true;
                releaseReveal?.();
            },
        };
        timeline.restoreRef.current?.cancel();
        timeline.restoreRef.current = search;
        const maxBatches = isLink ? Number.POSITIVE_INFINITY : REMEMBERED_POSITION_HISTORY_BATCHES;
        const checkLinked = isLink ? checkLinkedMessageRef.current : undefined;
        const unknown: LinkedMessageState = 'unknown';
        const existence: Promise<LinkedMessageState> = checkLinked
            ? checkLinked(target.anchor.messageId).catch(() => unknown)
            : Promise.resolve(unknown);
        void existence
            .then((state) => (cancelled || state === 'missing' ? false : loadHistoryUntil(target.anchor.messageId, maxBatches)))
            .catch(() => false)
            .then((found) => {
                if (timeline.restoreRef.current === search) timeline.restoreRef.current = null;
                const node = timeline.scrollRef.current;
                const sameSession = !cancelled
                    && currentSessionKeyRef.current === sessionKey
                    && listSessionKeyRef.current === sessionKey;
                if (!sameSession) {
                    releaseReveal?.();
                    return;
                }
                if (!found) {
                    if (isLink) reportMissing();
                    releaseReveal?.();
                    return;
                }
                if (timeline.userGenerationRef.current !== generation) {
                    settleLinkTarget(target);
                    releaseReveal?.();
                    return;
                }
                if (!node || !startPositionRestore(target, node, releaseReveal)) {
                    releaseReveal?.();
                }
            });
    }, [timeline, settleLinkTarget, startPositionRestore]);

    const showPositionTarget = React.useCallback((
        target: PositionTarget,
        node: HTMLElement,
        sessionKey: string,
        gate: TimelineRevealGate | null,
        releaseReveal: (() => void) | null,
    ): boolean => {
        if (target.kind === 'link') {
            linkServedRef.current = { key: sessionKey, serial: target.request.serial };
        }
        if (startPositionRestore(target, node, releaseReveal)) return true;
        showTargetFromOlderHistory(target, sessionKey, gate);
        return false;
    }, [showTargetFromOlderHistory, startPositionRestore]);

    const restoreSnapshot = React.useCallback(async (): Promise<boolean> => {
        const sessionKey = currentSessionKeyRef.current;
        if (!sessionKey) return false;
        if (restoredEntryKeyRef.current === sessionKey) return true;

        timeline.isAtEndRef.current = true;
        timeline.setUserOwnsScroll(false);
        timeline.modeRef.current = 'following-end';
        timeline.liveFollowGenerationRef.current = timeline.userGenerationRef.current;
        timeline.hideScrollButton();
        void timeline.listRef.current?.scrollToEnd({ animated: false });
        return false;
    }, [timeline]);

    const registerList = React.useCallback((list: TimelineListHandle | null, sessionKey?: string) => {
        if (sessionKey !== undefined) {
            if (list && sessionKey !== currentSessionKeyRef.current) return;
            if (!list && sessionKey !== listSessionKeyRef.current) return;
        }
        const previousNode = timeline.scrollRef.current;
        // SAFETY: LegendList's web renderer mounts its scroll container as a div.
        const node = (list?.getScrollableNode() as HTMLDivElement | null) ?? null;
        if (previousNode && previousNode !== node) {
            rememberOutgoingPosition(previousNode, timeline.listRef.current);
        }
        timeline.listRef.current = list;
        timeline.scrollRef.current = node;
        timeline.setScrollNode(node);
        listSessionKeyRef.current = node ? sessionKey ?? currentSessionKeyRef.current : null;
        if (previousNode && previousNode !== node) {
            retireScrollContent(previousNode, () => timeline.scrollRef.current === previousNode);
        }
    }, [timeline, rememberOutgoingPosition]);

    const lastSessionKeyRef = React.useRef<string | null>(null);
    React.useLayoutEffect(() => {
        if (!currentSessionId || !currentSessionKey || currentSessionKey === lastSessionKeyRef.current) {
            return;
        }
        lastSessionKeyRef.current = currentSessionKey;
        MessageFreshnessDetector.getInstance().recordSessionStart(currentSessionId);
        timeline.restoreRef.current?.cancel();
        restoredEntryKeyRef.current = null;
        releaseMessageFocusOutside(currentSessionId);
        if (!pinned) releaseWaitingPageRevealOutside(currentSessionId);
        linkServedRef.current = null;
        timeline.isAtEndRef.current = true;
        timeline.setUserOwnsScroll(false);
        timeline.setNearContentStart(true);
        timeline.liveGlideRef.current?.stop();
        timeline.modeRef.current = 'following-end';
        timeline.liveFollowGenerationRef.current = timeline.userGenerationRef.current;
        timeline.followStoppedAtGenerationRef.current = null;
        timeline.lastPinnedScrollTopRef.current = null;
        timeline.hideScrollButton();
    }, [timeline, currentSessionId, currentSessionKey, pinned]);

    React.useLayoutEffect(() => {
        if (!currentSessionKey || !scrollNode || timeline.scrollRef.current !== scrollNode) return;
        const releaseReveal = revealGate?.hold() ?? null;
        if (handledEntryKeyRef.current !== currentSessionKey) {
            handledEntryKeyRef.current = currentSessionKey;
            const linkRequest = peekMessageFocus(timeline.currentSessionIdRef.current);
            const remembered = !pinned && isWaitingPageRevealPending(timeline.currentSessionIdRef.current)
                ? null
                : readSessionScrollPosition(currentSessionKey);
            const target: PositionTarget | null = linkRequest
                ? linkTarget(linkRequest, scrollNode)
                : remembered ? { kind: 'remembered', anchor: remembered } : null;
            if (target && showPositionTarget(target, scrollNode, currentSessionKey, revealGate, releaseReveal)) {
                restoredEntryKeyRef.current = currentSessionKey;
                return () => releaseReveal?.();
            }
        }
        if (scrollNode.scrollHeight > 0 && !timeline.userOwnsScrollRef.current && timeline.modeRef.current === 'following-end') {
            releaseReveal?.();
        }
        let frame: number | null = null;
        const settle = () => {
            frame = null;
            if (timeline.scrollRef.current !== scrollNode) {
                releaseReveal?.();
                return;
            }
            if (!timeline.userOwnsScrollRef.current && timeline.modeRef.current === 'following-end') {
                const end = scrollNode.scrollHeight - scrollNode.clientHeight;
                if (end - scrollNode.scrollTop > 1) scrollNode.scrollTop = end;
                timeline.lastPinnedScrollTopRef.current = scrollNode.scrollTop;
            }
            releaseReveal?.();
        };
        frame = requestAnimationFrame(settle);
        return () => {
            if (frame !== null) cancelAnimationFrame(frame);
            releaseReveal?.();
        };
    }, [timeline, currentSessionKey, pinned, revealGate, scrollNode, showPositionTarget]);

    React.useEffect(() => {
        if (!scrollNode || !currentSessionKey) return;
        const showRequested = () => {
            if (timeline.scrollRef.current !== scrollNode || handledEntryKeyRef.current !== currentSessionKey) return;
            const request = peekMessageFocus(timeline.currentSessionIdRef.current);
            if (!request) return;
            const served = linkServedRef.current;
            if (served?.key === currentSessionKey && served.serial === request.serial) return;
            showPositionTarget(linkTarget(request, scrollNode), scrollNode, currentSessionKey, null, null);
        };
        showRequested();
        return subscribeMessageFocus(showRequested);
    }, [timeline, currentSessionKey, scrollNode, showPositionTarget]);

    React.useEffect(() => {
        if (pinned || !scrollNode || !currentSessionKey) return;
        const showRequested = () => {
            if (timeline.scrollRef.current !== scrollNode || handledEntryKeyRef.current !== currentSessionKey) return;
            const pageId = pendingWaitingPageID();
            if (!takeWaitingPageReveal(timeline.currentSessionIdRef.current)) return;
            timeline.restoreRef.current?.cancel();
            timeline.jumpToEnd('instant', true);
            timeline.revealedPagesRef.current.clear();
            const block = findWaitingPage(scrollNode, pageId);
            if (pageId === null || !block) {
                dispatchPageWaiting(block);
                return;
            }
            timeline.revealedPagesRef.current.add(pageId);
            timeline.setPageAnchor(pageId, block);
            revealWaitingPageRef.current();
        };
        showRequested();
        return subscribeRequestReveal(showRequested);
    }, [timeline, currentSessionKey, pinned, scrollNode, revealWaitingPageRef]);

    return { registerList, captureOutgoingPosition, restoreSnapshot };
}
