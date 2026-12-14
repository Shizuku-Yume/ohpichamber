import React from 'react';

import { ActivityGroupLine } from '../components/ActivityGroupLine';
import { NestedRow } from '../components/NestedRow';
import TurnItem from '../components/TurnItem';
import { TurnFold, TurnPagesRow } from '../components/LiveTurnActivity';
import { useTurnFoldContexts } from '../components/useTurnFold';
import { LiveFinalActivityContext, LiveTurnHoistedPagesContext, ShownPartStreamPhaseContext } from '../components/liveActivityContext';
import { MessageSliceContext } from '../message/messageSliceContext';
import { cn } from '@/lib/utils';
import type { RenderRow, ToggleTurnActivity, TurnEntry } from './types';
import { areOptionalRenderRelevantMessagesEqual, areRelevantTurnGroupingContextsEqual, areRenderRelevantMessagesEqual } from '../message/renderCompare';
import type { ChatMessageEntry } from '../lib/turns/types';
import { messageRowInputs, turnAssistant, useTurnMessageRenderer, type TurnRendererInput } from './useTurnMessageRenderer';

type TurnRowProps = Omit<TurnRendererInput, 'turn' | 'isLastTurn' | 'nextEntryFirstMessage' | 'isGroupExpanded' | 'onToggleGroup'> & {
    row: Exclude<RenderRow, { kind: 'ungrouped' }>;
    entry: TurnEntry;
    turnExpansion: Map<string, boolean>;
    onToggleTurnActivity: ToggleTurnActivity;
};

const comparable = (message?: ChatMessageEntry) => message ? { info: message, parts: message.parts } : undefined;

const stepInputs = (props: TurnRowProps, message: ChatMessageEntry) => messageRowInputs(props.entry.turn, message, {
    isLastTurn: props.entry.isLastTurn,
    nextEntryFirstMessage: props.entry.nextEntryFirstMessage,
    sessionIsWorking: props.sessionIsWorking,
    activeStreamingMessageId: props.activeStreamingMessageId,
    activeStreamingPhase: props.activeStreamingPhase,
    chatRenderMode: props.chatRenderMode,
});

const sameTurnRow = (prev: TurnRowProps, next: TurnRowProps): boolean => {
    if (prev.row !== next.row
        || prev.turnExpansion !== next.turnExpansion
        || prev.onToggleTurnActivity !== next.onToggleTurnActivity
        || prev.scrollToBottom !== next.scrollToBottom
        || prev.sessionIsWorking !== next.sessionIsWorking
        || prev.shouldAnimateUserMessage !== next.shouldAnimateUserMessage
        || prev.onUserAnimationConsumed !== next.onUserAnimationConsumed
        || prev.activeStreamingMessageId !== next.activeStreamingMessageId
        || prev.activeStreamingPhase !== next.activeStreamingPhase
        || prev.reviewTransferDirection !== next.reviewTransferDirection
        || prev.chatRenderMode !== next.chatRenderMode
        || prev.defaultActivityExpanded !== next.defaultActivityExpanded) return false;
    if (prev.entry === next.entry) return true;

    const { row } = next;
    if (row.kind !== 'turn-message' || row.final || row.underFold) return false;
    const before = prev.entry.turn;
    const after = next.entry.turn;
    if (before.turnId !== after.turnId || before.userMessage.sessionId !== after.userMessage.sessionId) return false;
    const active = next.activeStreamingMessageId;
    if (active && Boolean(turnAssistant(before, active)) !== Boolean(turnAssistant(after, active))) return false;

    const left = turnAssistant(before, row.messageId);
    const right = turnAssistant(after, row.messageId);
    if (left?.role !== 'assistant' || right?.role !== 'assistant') return false;
    if (!areRenderRelevantMessagesEqual({ info: left, parts: left.parts }, { info: right, parts: right.parts })) return false;
    const a = stepInputs(prev, left);
    const b = stepInputs(next, right);
    return areOptionalRenderRelevantMessagesEqual(comparable(a.previousMessage), comparable(b.previousMessage))
        && areOptionalRenderRelevantMessagesEqual(comparable(a.nextMessage), comparable(b.nextMessage))
        && areRelevantTurnGroupingContextsEqual(a.turnGroupingContext, b.turnGroupingContext, row.messageId, false)
        && a.assistantHeaderMessageId === b.assistantHeaderMessageId
        && a.isInActiveTurn === b.isInActiveTurn
        && a.activeStreamingPhase === b.activeStreamingPhase;
};

export const TurnRow = React.memo(({
    row,
    entry,
    turnExpansion,
    onToggleTurnActivity,
    ...rendererInput
}: TurnRowProps) => {
    const { turn } = entry;
    const isActivityExpanded = turnExpansion.get(turn.turnId) === true;
    const sortedGroupExpanded = turnExpansion.get(turn.turnId) ?? rendererInput.defaultActivityExpanded ?? false;
    const handleToggleActivity = React.useCallback(() => {
        onToggleTurnActivity(turn.turnId);
    }, [onToggleTurnActivity, turn.turnId]);
    const { renderMessage, streamPhaseOf } = useTurnMessageRenderer({
        ...rendererInput,
        turn,
        isLastTurn: entry.isLastTurn,
        nextEntryFirstMessage: entry.nextEntryFirstMessage,
        isGroupExpanded: sortedGroupExpanded,
        onToggleGroup: handleToggleActivity,
    });
    const hasLaterAssistant = entry.hasLaterAssistant === true;
    const foldContexts = useTurnFoldContexts(turn, hasLaterAssistant, isActivityExpanded, row.finalMessageId);
    const handleToggleRow = React.useCallback(() => {
        onToggleTurnActivity(row.key);
    }, [onToggleTurnActivity, row.key]);
    if (row.kind === 'turn-head') {
        return <TurnItem turn={turn} gapBelow={row.gapBelow} renderMessage={renderMessage} />;
    }

    let content: React.ReactNode = null;
    if (row.kind === 'turn-group') {
        content = <ActivityGroupLine turn={turn} parts={row.parts} open={row.open} onToggle={handleToggleRow} />;
    } else if (row.kind === 'turn-fold') {
        content = (
            <TurnFold
                turn={turn}
                hasLaterAssistant={hasLaterAssistant}
                expanded={isActivityExpanded}
                finalMessageId={row.finalMessageId}
                onToggle={handleToggleActivity}
                renderMessage={renderMessage}
            />
        );
    } else if (row.kind === 'turn-pages') {
        content = <TurnPagesRow turn={turn} />;
    } else {
        const message = turnAssistant(turn, row.messageId);
        if (message) {
            content = (
                <MessageSliceContext.Provider value={row.slice}>
                    {row.final ? (
                        <LiveFinalActivityContext.Provider value={foldContexts.finalContext}>
                            {renderMessage(message)}
                        </LiveFinalActivityContext.Provider>
                    ) : renderMessage(message)}
                </MessageSliceContext.Provider>
            );
        }
    }

    const underFold = row.underFold;
    return (
        <NestedRow depth={row.depth}>
            <div className={cn('relative w-full', row.gapBelow && 'pb-2')} data-turn-row={turn.turnId} data-row-key={row.key}>
                <ShownPartStreamPhaseContext.Provider value={streamPhaseOf}>
                    {underFold ? (
                        <LiveTurnHoistedPagesContext.Provider value={foldContexts.hoistedPages}>{content}</LiveTurnHoistedPagesContext.Provider>
                    ) : content}
                </ShownPartStreamPhaseContext.Provider>
            </div>
        </NestedRow>
    );
}, sameTurnRow);

TurnRow.displayName = 'TurnRow';
