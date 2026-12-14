import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Tooltip } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import type { ModelPair } from '@/lib/messages/userModelChoice';
import { afterDelay } from '@/lib/timing/afterDelay';
import { cn } from '@/lib/utils';
import { MobileModelButton } from './MobileModelButton';
import { formatEffortLabel, persistentEffortCopy } from './mobileControlsUtils';
import { MobileModelDetails, ModelTooltip } from './ModelControlDetails';
import { MobileModelList } from './MobileModelList';
import type { ModelControlsState } from './useModelControls';

export const MobileModelPicker = ({ controls }: { controls: ModelControlsState }) => {
    const {
        selection, currentProviderId, currentModelDisplayName, isReady, modelSelectionReady,
        readinessLabel, modelLabelRef, isModelLabelTruncated,
    } = controls;
    const { setActiveMobilePanel } = controls.mobile;
    const [detailsOpen, setDetailsOpen] = React.useState(false);
    const cancelPress = React.useRef<(() => void) | null>(null);
    const handleLongPressEnd = React.useCallback(() => {
        cancelPress.current?.();
        cancelPress.current = null;
    }, []);
    React.useEffect(() => handleLongPressEnd, [handleLongPressEnd]);
    const handleLongPressStart = () => {
        handleLongPressEnd();
        cancelPress.current = afterDelay(500, () => setDetailsOpen(true));
    };
    const closeDetails = React.useCallback(() => setDetailsOpen(false), []);

    if (selection) {
        return <MobileModelButton
            model={selection.model}
            onOpenModel={() => setActiveMobilePanel('model')}
            className="model-controls__model-trigger flex-shrink-0"
        />;
    }
    return (
        <>
            <Tooltip delayDuration={600}>
                <button
                    type="button"
                    onClick={isReady ? () => setActiveMobilePanel('model') : undefined}
                    onTouchStart={isReady ? handleLongPressStart : undefined}
                    onTouchEnd={isReady ? handleLongPressEnd : undefined}
                    onTouchCancel={isReady ? handleLongPressEnd : undefined}
                    disabled={!isReady}
                    className={cn(
                        'model-controls__model-trigger flex items-center gap-1.5 min-w-0 focus:outline-none',
                        isReady ? 'cursor-pointer hover:bg-transparent hover:opacity-70' : 'opacity-60 cursor-not-allowed',
                        'h-9'
                    )}
                >
                    {!modelSelectionReady ? (
                        <>
                            <Icon name="loader-4" className="size-5 animate-spin text-muted-foreground flex-shrink-0" />
                            <span className="typography-micro font-medium text-muted-foreground min-w-0">
                                {readinessLabel}
                            </span>
                        </>
                    ) : (
                        <>
                            {currentProviderId ? (
                                <ProviderLogo
                                    providerId={currentProviderId}
                                    className="size-5 flex-shrink-0"
                                />
                            ) : (
                                <Icon name="pencil-ai" className="size-5 text-muted-foreground" />
                            )}
                            <span
                                ref={modelLabelRef}
                                className="model-controls__model-label typography-micro font-medium overflow-hidden min-w-0 max-w-[120px]"
                            >
                                <span className={cn('marquee-text', isModelLabelTruncated && 'marquee-text--active')}>
                                    {currentModelDisplayName}
                                </span>
                            </span>
                        </>
                    )}
                </button>
                <ModelTooltip controls={controls} />
            </Tooltip>
            {detailsOpen && <MobileModelDetails controls={controls} onClose={closeDetails} />}
        </>
    );
};

type PanelProps = {
    mobile: ModelControlsState['mobile'];
};

const MobileVariantPanel = ({ mobile, target }: PanelProps & { target: ModelPair | null }) => {
    const { t } = useI18n();
    const { setActiveMobilePanel, closeMobilePanel } = mobile;
    const choices = mobile.mobileVariantChoices(target);
    if (!choices) return null;
    const { routes, selectedVariant, pick: handleSelect } = choices;
    const isDefault = !selectedVariant;
    const handleBack = () => {
        setActiveMobilePanel('model');
    };

    return (
        <MobileOverlayPanel
            open
            onClose={closeMobilePanel}
            title={t('chat.modelControls.routes')}
            renderHeader={target ? ((closeButton) => (
                <div className="flex items-center justify-between px-3 py-2 border-b border-border/40">
                    <button
                        type="button"
                        onClick={handleBack}
                        className="flex items-center gap-1 rounded-lg px-1.5 py-1 typography-meta text-muted-foreground hover:bg-interactive-hover"
                    >
                        <Icon name="arrow-go-back" className="size-4" />
                        <span>{t('onboarding.common.actions.back')}</span>
                    </button>
                    <h2 className="typography-ui-label font-semibold text-foreground">{t('chat.modelControls.routes')}</h2>
                    {closeButton}
                </div>
            )) : undefined}
        >
            <div className="flex flex-col gap-1.5">
                <button
                    type="button"
                    className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-xl border px-2 py-1.5 text-start',
                        'focus:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                        isDefault ? 'border-border bg-interactive-selection text-interactive-selection-foreground' : 'border-border/40'
                    )}
                    onClick={() => handleSelect(undefined)}
                >
                    <span className="typography-meta font-medium text-foreground">{t('chat.modelControls.default')}</span>
                    {isDefault && <Icon name="check" className="size-4 text-inherit flex-shrink-0" />}
                </button>

                {routes.map(({ variant, label }) => {
                    const selected = selectedVariant === variant;

                    return (
                        <button
                            key={variant}
                            type="button"
                            className={cn(
                                'flex w-full items-center justify-between gap-2 rounded-xl border px-2 py-1.5 text-start',
                                'focus:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                                selected ? 'border-border bg-interactive-selection text-interactive-selection-foreground' : 'border-border/40'
                            )}
                            onClick={() => handleSelect(variant)}
                        >
                            <span className="typography-meta font-medium text-inherit">{label ?? variant}</span>
                            {selected && <Icon name="check" className="size-4 text-inherit flex-shrink-0" />}
                        </button>
                    );
                })}
            </div>
        </MobileOverlayPanel>
    );
};

const MobileEffortPanel = ({ mobile }: PanelProps) => {
    const { t, locale } = useI18n();
    const persistent = persistentEffortCopy(locale);
    const { closeMobilePanel } = mobile;
    const choices = mobile.mobileEffortChoices();
    if (!choices) return null;
    const { levels, selected, pick: handleSelect } = choices;
    return (
        <MobileOverlayPanel
            open
            onClose={closeMobilePanel}
            title={t('chat.modelControls.effort')}
        >
            <div className="flex flex-col gap-1.5">
                {choices.persistentUnavailable && <p role="status" className="typography-meta text-muted-foreground">{persistent.label} · {t('common.unavailable')}</p>}
                {levels.map((effort) => {
                    const isSelected = selected === effort;
                    return (
                        <button
                            key={effort}
                            type="button"
                            className={cn(
                                'flex w-full items-center justify-between gap-2 rounded-xl border px-2 py-1.5 text-start',
                                'focus:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                                isSelected ? 'border-border bg-interactive-selection text-interactive-selection-foreground' : 'border-border/40'
                            )}
                            onClick={() => handleSelect(effort)}
                        >
                            <span className="typography-meta font-medium text-inherit">
                                {effort === 'off' ? t('chat.modelControls.off') : formatEffortLabel(effort, t, locale)}
                                {effort === 'persistent' && <span className="block typography-meta text-muted-foreground">{persistent.description}</span>}
                            </span>
                            {isSelected && <Icon name="check" className="size-4 text-inherit flex-shrink-0" />}
                        </button>
                    );
                })}
            </div>
        </MobileOverlayPanel>
    );
};

export const MobileModelPanels = ({ controls }: { controls: ModelControlsState }) => {
    const { mobile } = controls;
    const { activeMobilePanel, setActiveMobilePanel } = mobile;
    const [variantTarget, setVariantTarget] = React.useState<ModelPair | null>(null);
    React.useEffect(() => {
        if (activeMobilePanel !== 'variant') setVariantTarget(null);
    }, [activeMobilePanel]);

    const openVariantOverflow = (providerId: string, modelId: string) => {
        setVariantTarget({ providerId, modelId });
        setActiveMobilePanel('variant');
    };

    if (activeMobilePanel === 'model') {
        return <MobileModelList controls={controls} openVariantOverflow={openVariantOverflow} />;
    }
    if (activeMobilePanel === 'variant') return <MobileVariantPanel mobile={mobile} target={variantTarget} />;
    if (activeMobilePanel === 'effort') return <MobileEffortPanel mobile={mobile} />;
    return null;
};
