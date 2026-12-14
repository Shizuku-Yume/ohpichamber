import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { isDesktopShell } from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { isIMECompositionEvent } from '@/lib/ime';
import { cn } from '@/lib/utils';
import { DesktopModelPicker } from './DesktopModelPicker';
import { formatEffortLabel, persistentEffortCopy } from './mobileControlsUtils';
import { MobileModelPicker, MobileModelPanels } from './MobileModelControls';
import { useModelControls, type ModelControlsProps, type ModelControlsState } from './useModelControls';

const EffortSelector = ({ controls }: { controls: ModelControlsState }) => {
    const { t, locale } = useI18n();
    const { isMobile, isReady, effortOptions, selectedReasoningEffort: selected, persistentUnavailable, handleEffortSelect } = controls;
    const persistent = persistentEffortCopy(locale);
    const unavailable = persistentUnavailable ? `${persistent.label} · ${t('common.unavailable')}` : null;
    if (!isReady || !effortOptions.length) {
        return unavailable ? <span role="status" className="typography-meta text-muted-foreground">{unavailable}</span> : null;
    }
    const buttonHeight = isMobile ? 'h-9' : 'h-8';
    const controlIconSize = isMobile ? 'size-5' : 'size-4';
    const controlTextSize = isMobile ? 'typography-micro' : 'typography-meta';
    const label = unavailable ?? (selected === 'off' ? t('chat.modelControls.off') : formatEffortLabel(selected ?? undefined, t, locale));
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild nativeButton>
                <button type="button" aria-label={`${t('chat.modelControls.effort')}: ${label}`} className={cn('model-controls__effort-trigger flex items-center gap-1.5 min-w-0 hover:opacity-70', buttonHeight)}>
                    <Icon name="brain-ai-3" className={cn(controlIconSize, 'flex-shrink-0')} />
                    <span className={cn('model-controls__effort-label', controlTextSize, 'font-medium truncate')}>{label}</span>
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="w-[min(180px,calc(100vw-2rem))]">
                <DropdownMenuLabel>{t('chat.modelControls.effort')}</DropdownMenuLabel>
                {unavailable && <DropdownMenuLabel>{unavailable}</DropdownMenuLabel>}
                {effortOptions.map((effort) => (
                    <DropdownMenuItem key={effort} onSelect={() => handleEffortSelect(effort)}>
                        <span>
                            {effort === 'off' ? t('chat.modelControls.off') : formatEffortLabel(effort, t, locale)}
                            {effort === 'persistent' && <span className="block typography-meta text-muted-foreground whitespace-normal">{persistent.description}</span>}
                        </span>
                        {selected === effort && <Icon name="check" className="ms-auto size-4" />}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
};

const VariantSelector = ({ controls }: { controls: ModelControlsState }) => {
    const { t } = useI18n();
    const { isMobile, isReady, routeOptions, currentVariant, displayVariant, handleVariantSelect, mobile } = controls;
    const { setActiveMobilePanel } = mobile;
    const isDesktop = React.useMemo(() => isDesktopShell(), []);
    if (!isReady || !routeOptions.length) return null;
    const buttonHeight = isMobile ? 'h-9' : 'h-8';
    const controlIconSize = isMobile ? 'size-5' : 'size-4';
    const controlTextSize = isMobile ? 'typography-micro' : 'typography-meta';
    const isDefault = !currentVariant;
    const colorClass = isDefault ? 'text-muted-foreground' : 'text-[color:var(--status-info)]';

    if (isMobile) {
        return (
            <button
                type="button"
                aria-label={t('chat.modelControls.routes')}
                onClick={() => setActiveMobilePanel('variant')}
                onMouseDown={(event) => event.preventDefault()}
                onPointerDownCapture={(event) => {
                    if (event.pointerType === 'touch') event.preventDefault();
                }}
                className={cn(
                    'model-controls__variant-trigger flex items-center gap-1.5 transition-opacity min-w-0 focus:outline-none',
                    buttonHeight,
                    'cursor-pointer hover:bg-transparent hover:opacity-70',
                )}
            >
                <Icon name="brain-ai-3" className={cn(controlIconSize, 'flex-shrink-0', colorClass)} />
                <span className={cn(
                    'model-controls__variant-label',
                    controlTextSize,
                    'font-medium truncate min-w-0',
                    'max-w-[60px]',
                    colorClass
                )}>
                    {displayVariant}
                </span>
            </button>
        );
    }

    return (
        <Tooltip delayDuration={600}>
            <DropdownMenu>
                <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild nativeButton>
                        <button
                            type="button"
                            aria-label={t('chat.modelControls.routes')}
                            className={cn(
                                'model-controls__variant-trigger flex items-center gap-1.5 transition-colors cursor-pointer select-none hover:bg-transparent hover:opacity-70 min-w-0',
                                buttonHeight,
                            )}
                        >
                            <Icon name="brain-ai-3" className={cn(controlIconSize, 'flex-shrink-0', colorClass)} />
                            <span
                                className={cn(
                                    'model-controls__variant-label',
                                    controlTextSize,
                                    'font-medium min-w-0 truncate',
                                    isDesktop ? 'max-w-[180px]' : undefined,
                                    colorClass,
                                )}
                            >
                                {displayVariant}
                            </span>
                        </button>
                    </DropdownMenuTrigger>
                </TooltipTrigger>
                <DropdownMenuContent side="top" align="end" alignOffset={-40} className="w-[min(180px,calc(100vw-2rem))]">
                    <DropdownMenuLabel className="typography-ui-header font-semibold text-foreground">{t('chat.modelControls.routes')}</DropdownMenuLabel>
                    <DropdownMenuItem className="typography-meta" onSelect={() => handleVariantSelect(undefined)}>
                        <div className="flex items-center justify-between gap-2 w-full min-w-0">
                            <span className="typography-meta font-medium text-foreground truncate min-w-0">{t('chat.modelControls.default')}</span>
                            {isDefault && <Icon name="check" className="size-4 text-primary flex-shrink-0" />}
                        </div>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {routeOptions.map((route) => {
                        const selected = currentVariant === route.variant;
                        return (
                            <DropdownMenuItem key={route.variant} className="typography-meta" onSelect={() => handleVariantSelect(route.variant)}>
                                <div className="flex items-center justify-between gap-2 w-full min-w-0">
                                    <span className="typography-meta font-medium text-foreground truncate min-w-0">{route.label || route.variant}</span>
                                    {selected && <Icon name="check" className="size-4 text-inherit flex-shrink-0" />}
                                </div>
                            </DropdownMenuItem>
                        );
                    })}
                </DropdownMenuContent>
            </DropdownMenu>
            <TooltipContent side="top">
                <p className="typography-meta">{t('chat.modelControls.routes')}: {displayVariant}</p>
            </TooltipContent>
        </Tooltip>
    );
};

export const ModelControls: React.FC<ModelControlsProps> = (props) => {
    const controls = useModelControls(props);
    const { isMobile, selection } = controls;
    const { className, onRunInParallel } = props;
    const inlineMobileSelection = isMobile && Boolean(selection);
    const effort = <EffortSelector controls={controls} />;
    const variant = <VariantSelector controls={controls} />;
    const model = isMobile
        ? <MobileModelPicker controls={controls} />
        : <DesktopModelPicker controls={controls} onRunInParallel={onRunInParallel} />;

    return (
        <>
            <div
                className={cn('@container/model-controls flex items-center min-w-0', isMobile && 'w-full', className)}
                onKeyDownCapture={(event) => {
                    if (isIMECompositionEvent(event)) event.stopPropagation();
                }}
            >
                <div className={cn(
                    'flex items-center min-w-0 flex-1',
                    inlineMobileSelection ? 'justify-start' : 'justify-end',
                    isMobile ? 'gap-x-1 overflow-hidden' : 'gap-x-3',
                )}>
                    {inlineMobileSelection ? <>{model}{effort}{variant}</> : <>{effort}{variant}{model}</>}
                </div>
            </div>
            {isMobile && <MobileModelPanels controls={controls} />}
        </>
    );
};
