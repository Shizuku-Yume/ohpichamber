import React from 'react';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { TooltipContent } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import type { ModelControlsState } from './useModelControls';

const IconBadge: React.FC<{ iconName: IconName; label: string }> = ({ iconName, label }) => (
    <span
        className="flex size-5 items-center justify-center rounded-xl bg-muted/60 text-muted-foreground"
        title={label}
        aria-label={label}
        role="img"
    >
        <Icon name={iconName} className="size-3.5" />
    </span>
);

export const MobileModelDetails = ({ controls, onClose }: { controls: ModelControlsState; onClose: () => void }) => {
    const { t } = useI18n();
    const { currentMetadata, currentModelDisplayName, providerDisplayName, details } = controls;
    const { capabilities: currentCapabilityIcons, inputs: inputModalityIcons, outputs: outputModalityIcons } = details;
    return (
        <MobileOverlayPanel
            open={true}
            onClose={onClose}
            title={currentMetadata?.name || currentModelDisplayName}
        >
            <div className="flex flex-col gap-1.5">
                <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                    <div className="typography-micro text-muted-foreground mb-0.5">{t('chat.modelControls.provider')}</div>
                    <div className="typography-meta text-foreground font-medium">{providerDisplayName}</div>
                </div>

                {currentCapabilityIcons.length > 0 && (
                    <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                        <div className="typography-micro text-muted-foreground mb-1">{t('chat.modelControls.capabilities')}</div>
                        <div className="flex flex-wrap gap-1.5">
                            {currentCapabilityIcons.map(({ key, icon, label }) => (
                                <div key={key} className="flex items-center gap-1.5">
                                    <IconBadge key={`cap-${key}`} iconName={icon} label={label} />
                                    <span className="typography-meta text-foreground">{label}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {(inputModalityIcons.length > 0 || outputModalityIcons.length > 0) && (
                    <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                        <div className="typography-micro text-muted-foreground mb-1">{t('chat.modelControls.modalities')}</div>
                        <div className="flex flex-col gap-1">
                            {inputModalityIcons.length > 0 && (
                                <div className="flex items-center gap-2">
                                    <span className="typography-meta text-muted-foreground/80 w-12">{t('chat.modelControls.input')}</span>
                                    <div className="flex gap-1">
                                        {inputModalityIcons.map(({ key, icon, label }) => <IconBadge key={`input-${key}`} iconName={icon} label={`${label} ${t('chat.modelControls.input').toLowerCase()}`} />)}
                                    </div>
                                </div>
                            )}
                            {outputModalityIcons.length > 0 && (
                                <div className="flex items-center gap-2">
                                    <span className="typography-meta text-muted-foreground/80 w-12">{t('chat.modelControls.output')}</span>
                                    <div className="flex gap-1">
                                        {outputModalityIcons.map(({ key, icon, label }) => <IconBadge key={`output-${key}`} iconName={icon} label={`${label} ${t('chat.modelControls.output').toLowerCase()}`} />)}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                    <div className="typography-micro text-muted-foreground mb-1">{t('chat.modelControls.limits')}</div>
                    <div className="flex flex-col gap-0.5">
                        {details.limitRows.map((row) => (
                            <div key={row.label} className="flex items-center justify-between">
                                <span className="typography-meta text-muted-foreground/80">{row.label}</span>
                                <span className="typography-meta font-medium text-foreground">{row.value}</span>
                            </div>
                        ))}
                    </div>
                </div>

                <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                    <div className="typography-micro text-muted-foreground mb-1">{t('chat.modelControls.metadata')}</div>
                    <div className="flex flex-col gap-0.5">
                        <div className="flex items-center justify-between">
                            <span className="typography-meta text-muted-foreground/80">{t('chat.modelControls.knowledge')}</span>
                            <span className="typography-meta font-medium text-foreground">{details.knowledge}</span>
                        </div>
                        <div className="flex items-center justify-between">
                            <span className="typography-meta text-muted-foreground/80">{t('chat.modelControls.release')}</span>
                            <span className="typography-meta font-medium text-foreground">{details.release}</span>
                        </div>
                    </div>
                </div>
            </div>
        </MobileOverlayPanel>
    );
};

export const ModelTooltip = ({ controls }: { controls: ModelControlsState }) => {
    const { t } = useI18n();
    const { currentMetadata, currentModelDisplayName, providerDisplayName, details } = controls;
    const { capabilities: currentCapabilityIcons, inputs: inputModalityIcons, outputs: outputModalityIcons, costRows, limitRows } = details;
    return (
        <TooltipContent align="start" sideOffset={8} className="max-w-[320px]">
            {currentMetadata ? (
                <div className="flex min-w-[240px] flex-col gap-3">
                    <div className="flex flex-col gap-0.5">
                        <span className="typography-micro font-semibold text-foreground">
                            {currentMetadata.name || currentModelDisplayName}
                        </span>
                        <span className="typography-meta text-muted-foreground">{providerDisplayName}</span>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground/90">{t('chat.modelControls.capabilities')}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                            {currentCapabilityIcons.length > 0 ? (
                                currentCapabilityIcons.map(({ key, icon, label }) =>
                                    <IconBadge key={`cap-${key}`} iconName={icon} label={label} />
                                )
                            ) : (
                                <span className="typography-meta text-muted-foreground">{t('chat.modelControls.modeValue.none')}</span>
                            )}
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground/90">{t('chat.modelControls.modalities')}</span>
                        <div className="flex flex-col gap-1">
                            <div className="flex items-center justify-between gap-3">
                                <span className="typography-meta font-medium text-muted-foreground/80">{t('chat.modelControls.input')}</span>
                                <div className="flex items-center gap-1.5">
                                    {inputModalityIcons.length > 0
                                        ? inputModalityIcons.map(({ key, icon, label }) =>
                                            <IconBadge key={`input-${key}`} iconName={icon} label={`${label} ${t('chat.modelControls.input').toLowerCase()}`} />
                                        )
                                        : <span className="typography-meta text-muted-foreground">-</span>}
                                </div>
                            </div>
                            <div className="flex items-center justify-between gap-3">
                                <span className="typography-meta font-medium text-muted-foreground/80">{t('chat.modelControls.output')}</span>
                                <div className="flex items-center gap-1.5">
                                    {outputModalityIcons.length > 0
                                        ? outputModalityIcons.map(({ key, icon, label }) =>
                                            <IconBadge key={`output-${key}`} iconName={icon} label={`${label} ${t('chat.modelControls.output').toLowerCase()}`} />
                                        )
                                        : <span className="typography-meta text-muted-foreground">-</span>}
                                </div>
                            </div>
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground/90">{t('chat.modelControls.costPerMillion')}</span>
                        {costRows.map((row) => (
                            <div key={row.label} className="flex items-center justify-between gap-3">
                                <span className="typography-meta font-medium text-muted-foreground/80">{row.label}</span>
                                <span className="typography-meta font-medium text-foreground">{row.value}</span>
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground/90">{t('chat.modelControls.limits')}</span>
                        {limitRows.map((row) => (
                            <div key={row.label} className="flex items-center justify-between gap-3">
                                <span className="typography-meta font-medium text-muted-foreground/80">{row.label}</span>
                                <span className="typography-meta font-medium text-foreground">{row.value}</span>
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground/90">{t('chat.modelControls.metadata')}</span>
                        <div className="flex items-center justify-between gap-3">
                            <span className="typography-meta font-medium text-muted-foreground/80">{t('chat.modelControls.knowledge')}</span>
                            <span className="typography-meta font-medium text-foreground">{details.knowledge}</span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <span className="typography-meta font-medium text-muted-foreground/80">{t('chat.modelControls.release')}</span>
                            <span className="typography-meta font-medium text-foreground">{details.release}</span>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="min-w-[200px] typography-meta text-muted-foreground">{t('chat.modelControls.metadataUnavailable')}</div>
            )}
        </TooltipContent>
    );
};
