import React from 'react';
import { cn } from '@/lib/utils';
import { useConfigStore } from '@/stores/useConfigStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { ROOT_SELECTION_AGENT, useSelectionStore } from '@/sync/selection-store';
import { useI18n } from '@/lib/i18n';
import { swallowGestureClick } from '@/lib/swallowGestureClick';
import { formatEffortLabel, getEffortToneClass, persistentEffortCopy } from './mobileControlsUtils';
import { getModelThinkingLevels, getReasoningEffortLevels, resolveThinkingLevel } from '@/lib/modelThinkingLevels';

interface MobileEffortButtonProps {
    onCycleThinking: () => void;
    onOpenThinking: () => void;
    className?: string;
}

const LONG_PRESS_MS = 500;

export const MobileEffortButton: React.FC<MobileEffortButtonProps> = ({ onCycleThinking, onOpenThinking, className }) => {
    const { t, locale } = useI18n();
    // The catalog is the level source for both the desktop panel and this
    // button; the selector holds the level set so it stays reference-equal.
    const currentModel = useConfigStore((state) => state.providersLoaded ? state.getCurrentModel() : undefined);
    const sessionId = useSessionUIStore((state) => state.currentSessionId);
    const agent = useConfigStore((state) => state.currentAgentName);
    const savedEffort = useSelectionStore((state) => sessionId && currentModel
        ? state.getAgentModelReasoningEffortForSession(sessionId, state.getSessionAgentSelection(sessionId) ?? agent ?? ROOT_SELECTION_AGENT,
            currentModel.provider, currentModel.modelId)
        : undefined);
    const levels = React.useMemo(() => getModelThinkingLevels(currentModel), [currentModel]);
    const usesEfforts = React.useMemo(() => getReasoningEffortLevels(currentModel).length > 0, [currentModel]);
    const configuredReasoningEffort = useConfigStore((state) => state.currentReasoningEffort);
    const settingsDefault = useConfigStore((state) => state.settingsDefaultReasoningEffort);
    const effectiveVariant = useConfigStore((state) => state.currentVariant);
    const variantSelection = useConfigStore((state) => state.currentVariantSelection);
    const longPressTimerRef = React.useRef<number | undefined>(undefined);
    const longPressedRef = React.useRef(false);
    const clearLongPress = () => {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = undefined;
    };
    React.useEffect(() => clearLongPress, []);

    const unavailable = currentModel && savedEffort === 'persistent' && !levels.includes('persistent');
    const persistent = persistentEffortCopy(locale);
    const unavailableLabel = `${persistent.label} · ${t('common.unavailable')}`;
    if (levels.length === 0) {
        return unavailable ? <span role="status" className="typography-micro text-muted-foreground">{unavailableLabel}</span> : null;
    }

    // The selected level, the same cascade the desktop picker resolves: the
    // configured effort (or the model's own default) for real levels, and the
    // route selection for a legacy catalog.
    const effort = usesEfforts
        ? resolveThinkingLevel(levels, [savedEffort ?? configuredReasoningEffort, currentModel?.defaultReasoningEffort, settingsDefault])
        : undefined;
    const variant = variantSelection.override === null ? undefined : variantSelection.override ?? effectiveVariant;
    const label = unavailable ? unavailableLabel : usesEfforts
        ? (effort === 'off' ? t('chat.modelControls.off') : formatEffortLabel(effort, t, locale))
        : (variant ? formatEffortLabel(variant, t) : t('chat.modelControls.default'));
    const tone = unavailable ? undefined : usesEfforts ? (effort === 'off' ? undefined : effort) : variant;

    return (
        <button
            type="button"
            onPointerDown={(event) => {
                if (event.pointerType === 'touch') event.preventDefault();
                longPressedRef.current = false;
                clearLongPress();
                longPressTimerRef.current = window.setTimeout(() => {
                    longPressedRef.current = true;
                    swallowGestureClick();
                    onOpenThinking();
                }, LONG_PRESS_MS);
            }}
            onPointerUp={() => {
                const pressing = longPressTimerRef.current !== undefined;
                clearLongPress();
                if (pressing && !longPressedRef.current) onCycleThinking();
            }}
            onPointerLeave={clearLongPress}
            onPointerCancel={clearLongPress}
            onContextMenu={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            aria-label={`${t('chat.modelControls.thinking')}: ${label}`}
            aria-description={effort === 'persistent' ? persistent.description : undefined}
            className={cn(
                '-my-[5px] inline-flex h-9 min-w-0 flex-shrink-0 items-center gap-1 rounded-lg px-1.5',
                'typography-micro font-medium lowercase text-muted-foreground',
                'select-none touch-none focus:outline-none hover:bg-[var(--interactive-hover)]',
                className,
            )}
        >
            <span aria-hidden="true" className="opacity-60">/</span>
            <span className={cn('whitespace-nowrap', getEffortToneClass(tone))}>{label}</span>
        </button>
    );
};
