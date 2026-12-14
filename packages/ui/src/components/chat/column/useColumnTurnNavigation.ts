import React from 'react';
import { isInvisibleText } from '@/lib/invisibleText';
import { useUIStore } from '@/stores/useUIStore';
import { useChatTurnNavigation } from '../hooks/useChatTurnNavigation';
import type { useChatSurfaceMode } from '../useChatSurfaceMode';
import type { useChatTimelineController } from '../hooks/useChatTimelineController';
import { useChatKeyboardNavigation } from './chatKeyboardNavigation';

type ColumnTurnNavigation = {
    navigation: ReturnType<typeof useChatTurnNavigation>;
    promptTurnIds: string[];
    railActiveTurnId: string | null;
    handlePromptNavigatorSelect: (turnId: string) => void;
    canLoadEarlierPrompts: boolean;
    showPromptNavigator: boolean;
};

export const useColumnTurnNavigation = ({
    pinned,
    isMobile,
    chatSurfaceMode,
    isDesktopExpandedInput,
    currentSessionId,
    timelineController,
    scrollRef,
}: {
    pinned: boolean;
    isMobile: boolean;
    chatSurfaceMode: ReturnType<typeof useChatSurfaceMode>;
    isDesktopExpandedInput: boolean;
    currentSessionId: string | null;
    timelineController: ReturnType<typeof useChatTimelineController>;
    scrollRef: React.RefObject<HTMLDivElement | null>;
}): ColumnTurnNavigation => {
    const promptNavigatorEnabled = useUIStore((state) => state.promptNavigatorEnabled);
    const { renderedMessages, turnIds, activeTurnId, turnWindowModel } = timelineController;
    const promptTurnIds = React.useMemo(() => {
        const prompts = new Set<string>();
        for (const message of renderedMessages) {
            if (message.role === 'user' && message.parts.some((part) =>
                part.type === 'attachment' || (part.type === 'text' && !isInvisibleText(part.content)))) {
                prompts.add(message.turnId);
            }
        }
        return turnIds.filter((id) => prompts.has(id));
    }, [renderedMessages, turnIds]);

    const activeIndex = activeTurnId ? turnWindowModel.turnIndexById.get(activeTurnId) : undefined;
    let preceding = promptTurnIds.length - 1;
    while (activeIndex !== undefined && preceding >= 0
        && (turnWindowModel.turnIndexById.get(promptTurnIds[preceding]) ?? -1) > activeIndex) {
        preceding -= 1;
    }
    const railActiveTurnId = activeIndex === undefined ? null : promptTurnIds[preceding] ?? null;
    const betweenPrompts = activeIndex !== undefined && railActiveTurnId !== activeTurnId;
    const direct = useChatTurnNavigation({
        sessionId: currentSessionId,
        turnIds: timelineController.turnIds,
        activeTurnId: timelineController.activeTurnId,
        scrollToTurn: timelineController.scrollToTurn,
        scrollToMessage: timelineController.scrollToMessage,
        resumeToBottom: timelineController.resumeToBottomInstant,
    });
    const { scrollToTurnId, resumeToLatest } = direct;
    const scrollByTurnOffset = React.useCallback<ColumnTurnNavigation['navigation']['scrollByTurnOffset']>(async (offset, options) => {
        if (offset === 0 || promptTurnIds.length === 0) return offset === 0;
        const index = preceding + offset + (betweenPrompts && offset < 0 ? 1 : 0);
        if (index >= promptTurnIds.length) {
            if (options?.resumePastEnd !== false) {
                resumeToLatest();
                return true;
            }
            if (betweenPrompts && preceding === promptTurnIds.length - 1) return false;
        }
        const target = promptTurnIds[Math.max(0, Math.min(index, promptTurnIds.length - 1))];
        return scrollToTurnId(target, { behavior: 'auto' });
    }, [betweenPrompts, preceding, promptTurnIds, resumeToLatest, scrollToTurnId]);
    const navigation = { ...direct, scrollByTurnOffset };
    const handlePromptNavigatorSelect = React.useCallback((turnId: string) => {
        void scrollToTurnId(turnId, { behavior: 'auto' });
    }, [scrollToTurnId]);
    const canLoadEarlierPrompts = timelineController.historySignals.canLoadEarlier;
    const showPromptNavigator = !isMobile
        && chatSurfaceMode !== 'mini-chat'
        && !isDesktopExpandedInput
        && promptNavigatorEnabled
        && promptTurnIds.length >= 3;

    React.useEffect(() => {
        if (!showPromptNavigator && !pinned) {
            useUIStore.getState().setPromptNavigatorPanelOpen(false);
        }
    }, [pinned, showPromptNavigator]);

    useChatKeyboardNavigation({ currentSessionId, isDesktopExpandedInput, navigation, scrollRef });

    return { navigation, promptTurnIds, railActiveTurnId, handlePromptNavigatorSelect, canLoadEarlierPrompts, showPromptNavigator };
};
