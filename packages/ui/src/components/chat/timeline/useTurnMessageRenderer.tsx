import React from 'react';

import { earlierAssistantText } from '../lib/turns/earlierAssistantText';
import { assistantTextSegments } from '@/lib/messages/messageText';
import type { ChatMessageEntry, TurnRecord, TurnGroupingContext } from '../lib/turns/types';
import type { ReviewTransferDirection } from '@/lib/reviewFlow';
import type { StreamPhase } from '../message/types';
import { MessageRow } from './MessageRow';

export interface TurnRendererInput {
    turn: TurnRecord;
    isLastTurn: boolean;
    nextEntryFirstMessage?: ChatMessageEntry;
    sessionIsWorking: boolean;
    scrollToBottom?: () => void;
    shouldAnimateUserMessage: (message: ChatMessageEntry) => boolean;
    onUserAnimationConsumed: (messageId: string) => void;
    activeStreamingMessageId?: string | null;
    activeStreamingPhase?: StreamPhase | null;
    reviewTransferDirection?: ReviewTransferDirection | null;
    chatRenderMode?: 'live' | 'sorted';
    defaultActivityExpanded?: boolean;
    isGroupExpanded?: boolean;
    onToggleGroup?: () => void;
}

type TurnState = {
    assistantIndexById: Map<string, number>;
    earlierText: string[];
    firstTextIndex: number;
};
const states = new WeakMap<TurnRecord, TurnState>();

const turnState = (turn: TurnRecord): TurnState => {
    const cached = states.get(turn);
    if (cached) return cached;
    const assistantIndexById = new Map<string, number>();
    turn.assistantMessages.forEach((message, index) => assistantIndexById.set(message.messageId, index));
    const state = {
        assistantIndexById,
        earlierText: earlierAssistantText(turn.assistantMessages),
        firstTextIndex: turn.assistantMessages.findIndex((message) => assistantTextSegments(message.parts).length > 0),
    };
    states.set(turn, state);
    return state;
};

export const turnAssistant = (turn: TurnRecord, id: string) => {
    const index = turnState(turn).assistantIndexById.get(id);
    return index === undefined ? undefined : turn.assistantMessages[index];
};

type RowSettings = Pick<TurnRendererInput,
    'isLastTurn' | 'nextEntryFirstMessage' | 'sessionIsWorking' | 'activeStreamingMessageId'
    | 'activeStreamingPhase' | 'chatRenderMode' | 'isGroupExpanded' | 'onToggleGroup'
>;

const streamingId = (turn: TurnRecord, activeId?: string | null) =>
    activeId && turnState(turn).assistantIndexById.has(activeId) ? activeId : null;

export const messageRowInputs = (turn: TurnRecord, message: ChatMessageEntry, settings: RowSettings) => {
    const { assistantIndexById, earlierText, firstTextIndex } = turnState(turn);
    const streaming = streamingId(turn, settings.activeStreamingMessageId);
    const owner = streaming ?? turn.assistantMessages[0]?.messageId;
    const index = assistantIndexById.get(message.messageId) ?? -1;
    const first = index === 0;
    const last = index >= 0 && index === turn.assistantMessages.length - 1;
    const sorted = settings.chatRenderMode === 'sorted';
    const active = message.messageId === streaming;
    let turnGroupingContext: TurnGroupingContext | undefined;
    if (index >= 0) {
        turnGroupingContext = {
            turnId: turn.turnId,
            activityOwnerMessageId: owner,
            snapshotTurnId: turn.userMessage.role === 'user' ? turn.turnId : undefined,
            isFirstAssistantInTurn: first,
            isLastAssistantInTurn: last,
            hasEarlierAssistantText: !sorted && last && earlierText.length > 0,
            earlierAssistantText: last && earlierText.length > 0 ? earlierText : undefined,
            opensAnswerText: firstTextIndex < 0 ? first : index === firstTextIndex,
            isLatestTurn: settings.isLastTurn,
            isWorking: settings.isLastTurn && settings.sessionIsWorking && active,
            hasTools: turn.hasTools,
            hasReasoning: turn.hasReasoning,
        };
        if (sorted || first || last || message.messageId === owner) {
            turnGroupingContext.summaryBody = turn.summaryText;
            turnGroupingContext.activityParts = turn.activityParts;
            turnGroupingContext.activityGroupSegments = turn.activitySegments;
            turnGroupingContext.headerMessageId = turn.headerMessageId;
            turnGroupingContext.diffStats = turn.diffStats;
            turnGroupingContext.changedFiles = turn.changedFiles;
            turnGroupingContext.userMessageCreatedAt = turn.userMessage.createdAt;
            if (sorted) {
                turnGroupingContext.isGroupExpanded = settings.isGroupExpanded ?? false;
                turnGroupingContext.toggleGroup = settings.onToggleGroup;
            }
        }
    }
    return {
        previousMessage: first ? turn.userMessage : undefined,
        nextMessage: last ? settings.nextEntryFirstMessage : undefined,
        turnGroupingContext,
        assistantHeaderMessageId: turn.assistantMessages[0]?.messageId ?? turn.headerMessageId,
        isInActiveTurn: active,
        activeStreamingPhase: active ? settings.activeStreamingPhase : null,
    };
};

export const useTurnMessageRenderer = ({
    turn,
    isLastTurn,
    nextEntryFirstMessage,
    sessionIsWorking,
    scrollToBottom,
    shouldAnimateUserMessage,
    onUserAnimationConsumed,
    activeStreamingMessageId,
    activeStreamingPhase,
    reviewTransferDirection,
    chatRenderMode,
    isGroupExpanded,
    onToggleGroup,
}: TurnRendererInput) => {
    const streaming = streamingId(turn, activeStreamingMessageId);
    const streamPhaseOf = React.useCallback((messageId: string): StreamPhase => {
        return messageId === streaming ? (activeStreamingPhase ?? 'streaming') : 'completed';
    }, [activeStreamingPhase, streaming]);

    const renderMessage = React.useCallback(
        (message: ChatMessageEntry) => (
            <MessageRow
                key={message.messageId}
                message={message}
                {...messageRowInputs(turn, message, {
                    isLastTurn, nextEntryFirstMessage, sessionIsWorking, activeStreamingMessageId,
                    activeStreamingPhase, chatRenderMode, isGroupExpanded, onToggleGroup,
                })}
                reviewTransferDirection={reviewTransferDirection}
                animateUserOnMount={shouldAnimateUserMessage(message)}
                onUserAnimationConsumed={onUserAnimationConsumed}
                scrollToBottom={scrollToBottom}
            />
        ),
        [
            turn, isLastTurn, nextEntryFirstMessage, sessionIsWorking, activeStreamingMessageId,
            activeStreamingPhase, chatRenderMode, isGroupExpanded, onToggleGroup, reviewTransferDirection,
            shouldAnimateUserMessage, onUserAnimationConsumed, scrollToBottom,
        ],
    );

    return { renderMessage, streamPhaseOf };
};
