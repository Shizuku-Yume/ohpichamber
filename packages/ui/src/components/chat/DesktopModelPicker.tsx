import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { ArrowsMerge } from '@/components/icons/ArrowsMerge';
import { ModelPickerList } from '@/components/model-picker/ModelPickerList';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Tooltip, TooltipTrigger } from '@/components/ui/tooltip';
import { useModelLists } from '@/hooks/useModelLists';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { persistentEffortCopy } from './mobileControlsUtils';
import { ModelTooltip } from './ModelControlDetails';
import type { ModelControlsState } from './useModelControls';

export const DesktopModelPicker = ({ controls, onRunInParallel }: { controls: ModelControlsState; onRunInParallel?: () => void }) => {
    const { t, locale } = useI18n();
    const persistent = persistentEffortCopy(locale);
    const { favoriteModelsList, recentModelsList } = useModelLists();
    const {
        currentProviderId, currentModelId, isReady, readinessLabel, modelSelectionReady, selection,
        modelLabelRef, isModelLabelTruncated, currentModelDisplayName,
        isFavoriteModel, toggleFavoriteModel,
    } = controls;
    const {
        providers, hiddenModels, providerOrder, setProviderOrder, reorderFavoriteModel, isModelSelectorOpen,
        setModelMenuOpen, setModelSelectorOpen, handleModelMenuOpenChange, openAddProviderSettings, desktopModelQuery,
        setDesktopModelQuery, handleEffortKey, getModelReasoningOptions, pick,
    } = controls.desktop;
    const modelPickerLabels = {
        searchPlaceholder: t('chat.modelControls.searchModels'),
        list: t('chat.modelControls.modelListAria'),
        noResults: t('chat.modelControls.noModelsFound'),
        favorites: t('chat.modelControls.favorites'),
        recent: t('chat.modelControls.recent'),
        keyboardHint: t('chat.modelControls.keyboardHintNavigate'),
        favorite: t('chat.modelControls.favoriteAria'),
        unfavorite: t('chat.modelControls.unfavoriteAria'),
        capabilities: t('chat.modelControls.capabilities'),
        capabilityToolCalling: t('chat.modelControls.capability.toolCalling'),
        capabilityReasoning: t('chat.modelControls.capability.reasoning'),
        input: t('chat.modelControls.input'),
        output: t('chat.modelControls.output'),
        costPerMillion: t('chat.modelControls.costPerMillion'),
    };

    return (
        <Tooltip delayDuration={600}>
            <DropdownMenu open={isReady && isModelSelectorOpen} onOpenChange={handleModelMenuOpenChange}>
                <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild nativeButton>
                        <button
                            type="button"
                            className="model-controls__model-trigger flex items-center gap-1.5 cursor-pointer select-none hover:bg-transparent hover:opacity-70 min-w-0 h-8"
                        >
                            {!modelSelectionReady ? (
                                <>
                                    <Icon name="loader-4" className="size-4 animate-spin text-muted-foreground flex-shrink-0" />
                                    <span className="model-controls__model-label typography-meta font-medium whitespace-nowrap text-muted-foreground min-w-0">
                                        {readinessLabel}
                                    </span>
                                </>
                            ) : currentProviderId ? (
                                <>
                                    <ProviderLogo
                                        providerId={currentProviderId}
                                        className="size-[17px] flex-shrink-0"
                                    />
                                    <Icon name="pencil-ai" className="size-4 text-primary/60 hidden" />
                                </>
                            ) : (
                                <Icon name="pencil-ai" className="size-4 text-muted-foreground" />
                            )}
                            {modelSelectionReady && (
                                <span
                                    ref={modelLabelRef}
                                    key={`${currentProviderId}-${currentModelId}`}
                                    className="model-controls__model-label overflow-hidden typography-meta font-medium whitespace-nowrap text-foreground min-w-0 max-w-[260px]"
                                >
                                    <span className={cn('marquee-text', isModelLabelTruncated && 'marquee-text--active')}>
                                        {currentModelDisplayName}
                                    </span>
                                </span>
                            )}
                        </button>
                    </DropdownMenuTrigger>
                </TooltipTrigger>
                <DropdownMenuContent
                    side="top"
                    className="w-[min(380px,calc(100vw-2rem))] p-0 flex flex-col overflow-hidden"
                    align="end"
                    alignOffset={-40}
                    constrainToMain
                    collisionAvoidance={{ side: 'none', align: 'shift' }}
                >
                    {!selection && <div className="p-1 border-b border-border/40">
                        <button
                            type="button"
                            onClick={openAddProviderSettings}
                            className="typography-meta group flex w-full items-center gap-1 rounded-md px-2 py-1.5 cursor-pointer hover:bg-interactive-hover/50"
                        >
                            <span className="flex size-4 items-center justify-center text-muted-foreground">
                                <Icon name="add" className="size-4 -me-0.5" />
                            </span>
                            <span className="font-medium text-foreground">{t('chat.modelControls.addNewProvider')}</span>
                        </button>
                    </div>}
                    <ModelPickerList
                        providers={providers}
                        favoriteModels={favoriteModelsList}
                        recentModels={recentModelsList}
                        searchQuery={desktopModelQuery}
                        onSearchQueryChange={setDesktopModelQuery}
                        onSelect={pick}
                        labels={modelPickerLabels}
                        selectedModel={currentProviderId && currentModelId ? { providerID: currentProviderId, modelID: currentModelId } : null}
                        leadingAction={onRunInParallel ? {
                            label: t('chat.modelControls.runInParallel'),
                            icon: <ArrowsMerge className="h-3.5 w-3.5 flex-shrink-0" />,
                            onSelect: () => {
                                setModelSelectorOpen(false);
                                onRunInParallel();
                            },
                        } : null}
                        hiddenModels={hiddenModels}
                        onVariantKey={handleEffortKey}
                        isFavorite={(entry) => isFavoriteModel(entry.providerId, entry.modelId)}
                        onToggleFavorite={(entry) => toggleFavoriteModel(entry.providerId, entry.modelId)}
                        onReorderFavorite={(active, over) => reorderFavoriteModel(
                            active.providerId,
                            active.modelId,
                            over.providerId,
                            over.modelId,
                        )}
                        reorderFavoriteAriaLabel={t('chat.modelControls.reorderFavoriteAria')}
                        reorderFavoriteTitle={t('chat.modelControls.reorderFavoriteTitle')}
                        providerOrder={providerOrder}
                        onReorderProvider={setProviderOrder}
                        reorderProviderTitle={t('chat.modelControls.reorderProviderTitle')}
                        footerContent={(activeEntry) => {
                            const levels = activeEntry ? getModelReasoningOptions(activeEntry.providerId, activeEntry.modelId) : [];

                            return (
                                <div className="flex flex-wrap items-center gap-x-2">
                                    <span>{t('chat.modelControls.keyboardHintNavigate')}</span>
                                    {levels.length > 1 && <span>{t('chat.modelControls.keyboardHintThinking')}</span>}
                                    {levels.includes('persistent') && <span>{persistent.label}: {persistent.description}</span>}
                                </div>
                            );
                        }}
                        maxHeightClassName="max-h-[min(400px,calc(var(--available-height)-4rem))] flex-1"
                        tooltipsEnabled={isModelSelectorOpen}
                        onEscape={() => setModelMenuOpen(false)}
                    />
                </DropdownMenuContent>
            </DropdownMenu>
            <ModelTooltip controls={controls} />
        </Tooltip>
    );
};
