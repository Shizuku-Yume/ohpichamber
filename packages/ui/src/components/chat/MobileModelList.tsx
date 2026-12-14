import React from 'react';
import type { Model } from '@ohpichamber/agent-contract';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { useModelLists } from '@/hooks/useModelLists';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { filterMobileModels } from './modelControlOptions';
import type { ModelControlsState } from './useModelControls';

const MAX_INLINE_MOBILE_VARIANT_OPTIONS = 6;

type MobileModelListProps = {
    controls: ModelControlsState;
    openVariantOverflow: (providerId: string, modelId: string) => void;
};

export const MobileModelList = ({ controls, openVariantOverflow }: MobileModelListProps) => {
    const { t } = useI18n();
    const { favoriteModelsList, recentModelsList } = useModelLists();
    const { currentProviderId, isFavoriteModel, toggleFavoriteModel } = controls;
    const { closeMobilePanel, visibleProviders, mobileRow } = controls.mobile;
    const [mobileModelQuery, setMobileModelQuery] = React.useState('');
    const [expandedMobileModelKey, setExpandedMobileModelKey] = React.useState<string | null>(null);
    const [expandedMobileProviders, setExpandedMobileProviders] = React.useState(
        () => new Set(currentProviderId ? [currentProviderId] : []),
    );
    React.useEffect(() => {
        setExpandedMobileProviders(new Set(currentProviderId ? [currentProviderId] : []));
    }, [currentProviderId]);

    const toggleMobileProviderExpansion = React.useCallback((providerId: string) => {
        setExpandedMobileProviders((prev) => {
            const next = new Set(prev);
            if (next.has(providerId)) {
                next.delete(providerId);
            } else {
                next.add(providerId);
            }
            return next;
        });
    }, []);

    const normalizedQuery = mobileModelQuery.trim();
    const { filteredFavorites, filteredRecents, filteredProviders } = filterMobileModels(
        visibleProviders, favoriteModelsList, recentModelsList, normalizedQuery,
    );
    const renderMobileModelRow = (model: Model, providerId: string, showProviderLogo: boolean) => {
        const { modelId } = model;
        const {
            rowKey, isSelected, name, indicatorIcons, contextText, variantOptions, resolvedVariant, variantLabel, pick,
        } = mobileRow(providerId, model);
        const hasVariants = variantOptions.length > 0;
        const isExpanded = expandedMobileModelKey === rowKey;
        const inlineVariantOptions = [undefined, ...variantOptions].slice(0, MAX_INLINE_MOBILE_VARIANT_OPTIONS);
        const hasVariantOverflow = inlineVariantOptions.length < variantOptions.length + 1;

        return (
            <div
                key={`mobile-model-${providerId}-${modelId}`}
                className={cn(
                    'border-b border-border/30 last:border-b-0',
                    isSelected && 'bg-interactive-selection/15 text-interactive-selection-foreground'
                )}
            >
                <div className="flex items-center gap-2 px-2 py-1.5">
                    <Button
                        type="button"
                        variant="ghost"
                        size="default"
                        onClick={() => pick(resolvedVariant)}
                        className={cn(
                            'h-auto min-w-0 flex-1 shrink items-start justify-start whitespace-normal px-0 text-start font-normal text-inherit hover:bg-transparent hover:text-inherit',
                            'focus:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-lg'
                        )}
                    >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <div className="flex min-w-0 items-center gap-1.5">
                                {showProviderLogo ? (
                                    <ProviderLogo providerId={providerId} className="size-3.5 flex-shrink-0" />
                                ) : null}
                                <span className="typography-meta font-medium text-foreground truncate">
                                    {name}
                                </span>
                                {isSelected ? <Icon name="check" className="size-4 flex-shrink-0 text-inherit" /> : null}
                            </div>
                            {contextText || indicatorIcons.length > 0 ? (
                                <div className="flex min-w-0 items-center gap-1.5 overflow-hidden typography-micro text-muted-foreground">
                                    {contextText ? (
                                        <span className="whitespace-nowrap flex-shrink-0">
                                            {contextText}
                                        </span>
                                    ) : null}
                                    {contextText && indicatorIcons.length > 0 ? (
                                        <span aria-hidden="true" className="h-3 w-px flex-shrink-0 bg-border/50" />
                                    ) : null}
                                    {indicatorIcons.length > 0 ? (
                                        <div className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap ps-0.5">
                                            {indicatorIcons.map(({ key, icon: iconName, label }) => (
                                                <span
                                                    key={`meta-${providerId}-${modelId}-${key}`}
                                                    className="flex size-4 flex-shrink-0 items-center justify-center text-muted-foreground"
                                                    title={label}
                                                    aria-label={label}
                                                >
                                                    <Icon name={iconName} className="size-3" />
                                                </span>
                                            ))}
                                        </div>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>
                    </Button>
                    {hasVariants ? (
                        <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => setExpandedMobileModelKey((prev) => prev === rowKey ? null : rowKey)}
                            className="h-auto gap-0.5 px-0 text-muted-foreground hover:bg-transparent has-[>svg]:px-0"
                            aria-expanded={isExpanded}
                            aria-label={t('chat.modelControls.routes')}
                        >
                            <span className="whitespace-nowrap">{t('chat.modelControls.routes')}: {variantLabel}</span>
                            {isExpanded ? <Icon name="arrow-down-s" className="size-3.5" /> : <Icon name="arrow-right-s" className="size-3.5" />}
                        </Button>
                    ) : null}
                    <div className="flex flex-shrink-0 items-center gap-1.5">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                toggleFavoriteModel(providerId, modelId);
                            }}
                            className={cn(
                                'model-favorite-button size-5 hover:bg-transparent hover:text-primary/80',
                                isFavoriteModel(providerId, modelId) ? 'text-primary' : 'text-muted-foreground'
                            )}
                            aria-label={isFavoriteModel(providerId, modelId)
                                ? t('chat.modelControls.unfavoriteAria')
                                : t('chat.modelControls.favoriteAria')}
                            title={isFavoriteModel(providerId, modelId)
                                ? t('chat.modelControls.removeFromFavorites')
                                : t('chat.modelControls.addToFavorites')}
                        >
                            {isFavoriteModel(providerId, modelId) ? (
                                <Icon name="star-fill" className="size-4" />
                            ) : (
                                <Icon name="star" className="size-4" />
                            )}
                        </Button>
                    </div>
                </div>
                {isExpanded && hasVariants ? (
                    <div className="border-t border-border/30 p-2">
                        <div className="flex flex-wrap gap-2">
                            {inlineVariantOptions.map((variantOption) => {
                                const isVariantSelected = variantOption === resolvedVariant || (!variantOption && !resolvedVariant);
                                return (
                                    <Button
                                        key={`${rowKey}-variant-${variantOption ?? 'default'}`}
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => pick(variantOption)}
                                        className={cn(
                                            'h-auto shrink whitespace-normal rounded-full border px-2.5 py-1 typography-meta',
                                            isVariantSelected
                                                ? 'border-border bg-interactive-selection text-interactive-selection-foreground hover:bg-interactive-selection hover:text-interactive-selection-foreground'
                                                : 'border-border/40 text-muted-foreground hover:bg-interactive-hover/50 hover:text-muted-foreground'
                                        )}
                                        aria-pressed={isVariantSelected}
                                    >
                                        {model.variants.find((route) => route.variant === variantOption)?.label ?? variantOption ?? t('chat.modelControls.default')}
                                    </Button>
                                );
                            })}
                            {hasVariantOverflow ? (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => openVariantOverflow(providerId, modelId)}
                                    className="h-auto shrink whitespace-normal rounded-full border border-border/40 px-2.5 py-1 typography-meta text-muted-foreground hover:bg-interactive-hover/50 hover:text-muted-foreground"
                                    aria-label={t('chat.modelControls.routes')}
                                >
                                    {t('inlineComment.actions.showMore')}
                                </Button>
                            ) : null}
                        </div>
                    </div>
                ) : null}
            </div>
        );
    };

    const hasResults = filteredFavorites.length > 0 || filteredRecents.length > 0 || filteredProviders.length > 0;

    return (
        <MobileOverlayPanel
            open
            onClose={closeMobilePanel}
            title={t('chat.modelControls.selectModel')}
        >
            <div className="flex flex-col gap-2">
                <div>
                    <div className="relative">
                        <Icon name="search" className="absolute start-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                        <Input
                            value={mobileModelQuery}
                            onChange={(event) => {
                                setMobileModelQuery(event.target.value);
                                setExpandedMobileModelKey(null);
                            }}
                            placeholder={t('chat.modelControls.searchProvidersOrModels')}
                            className="ps-7 h-9 rounded-xl border-border/40 bg-[var(--surface-elevated)] typography-meta"
                        />
                        {mobileModelQuery && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => {
                                    setMobileModelQuery('');
                                    setExpandedMobileModelKey(null);
                                }}
                                className="absolute end-2 top-1/2 size-4 -translate-y-1/2 justify-start text-muted-foreground hover:bg-transparent"
                                aria-label={t('chat.modelControls.clearSearch')}
                            >
                                <Icon name="close-circle" className="size-4" />
                            </Button>
                        )}
                    </div>
                </div>

                {!hasResults && (
                    <div className="px-3 py-8 text-center typography-meta text-muted-foreground">
                        {t('chat.modelControls.noProvidersOrModelsFound')}
                    </div>
                )}
                {filteredFavorites.length > 0 && (
                    <div className="rounded-xl border border-border/40 bg-[var(--surface-elevated)] overflow-hidden">
                        <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                            <Icon name="star-fill" className="size-3 inline-block me-1.5 text-primary" />
                            {t('chat.modelControls.favorites')}
                        </div>
                        <div className="flex flex-col border-t border-border/30">
                            {filteredFavorites.map(({ model, providerID }) => renderMobileModelRow(model, providerID, true))}
                        </div>
                    </div>
                )}
                {filteredRecents.length > 0 && (
                    <div className="rounded-xl border border-border/40 bg-[var(--surface-elevated)] overflow-hidden">
                        <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                            <Icon name="time" className="size-3 inline-block me-1.5" />
                            {t('chat.modelControls.recent')}
                        </div>
                        <div className="flex flex-col border-t border-border/30">
                            {filteredRecents.map(({ model, providerID }) => renderMobileModelRow(model, providerID, true))}
                        </div>
                    </div>
                )}

                {filteredProviders.map(({ provider, providerModels }) => {
                    const isActiveProvider = provider.providerId === currentProviderId;
                    const isExpanded = expandedMobileProviders.has(provider.providerId) || normalizedQuery.length > 0;

                    return (
                        <div key={provider.providerId} className="rounded-xl border border-border/40 bg-[var(--surface-elevated)] overflow-hidden">
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                    if (normalizedQuery.length > 0) {
                                        return;
                                    }
                                    toggleMobileProviderExpansion(provider.providerId);
                                }}
                                className="flex h-auto w-full justify-between whitespace-normal rounded-none px-2 py-1.5 text-start font-normal hover:bg-transparent"
                                aria-expanded={isExpanded}
                            >
                                <div className="flex items-center gap-2">
                                    <ProviderLogo
                                        providerId={provider.providerId}
                                        className="size-3.5"
                                    />
                                    <span className="typography-meta font-medium text-foreground">
                                        {provider.name}
                                    </span>
                                    {isActiveProvider && (
                                        <span className="typography-micro text-primary/80">{t('chat.modelControls.current')}</span>
                                    )}
                                </div>
                                {isExpanded ? (
                                    <Icon name="arrow-down-s" className="size-3 text-muted-foreground" />
                                ) : (
                                    <Icon name="arrow-right-s" className="size-3 text-muted-foreground" />
                                )}
                            </Button>

                            {isExpanded && (
                                <div className="flex flex-col border-t border-border/30">
                                    {providerModels.map((model) => renderMobileModelRow(model, provider.providerId, false))}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </MobileOverlayPanel>
    );
};
