import type { Model } from '@ohpichamber/agent-contract';
import type { ProviderWithModelList } from '@/stores/config/types';
import { getModelDisplayName } from '@/lib/modelDisplay';
import { matchesRankQuery } from '@/lib/search/fuzzySearch';
import type { ComposerModelSelection } from './pinnedComposerSelection';

export const findCatalogModel = (providers: ProviderWithModelList[], providerId: string, modelId: string) =>
    providers.find((provider) => provider.providerId === providerId)?.models.find((model) => model.modelId === modelId);

export const resolveComposerEffort = ({
    levels, selection, sessionId, saved, persisted, configured, modelDefault, settingsDefault,
}: {
    levels: readonly string[];
    selection?: ComposerModelSelection;
    sessionId: string | null;
    saved?: string;
    persisted?: string | null;
    configured?: string;
    modelDefault?: string;
    settingsDefault?: string;
}) => {
    const available = (value?: string | null) => value && (value === 'auto' || levels.includes(value)) ? value : undefined;
    const choice = selection ? selection.reasoningEffort : sessionId ? saved ?? persisted : configured;
    if (choice === 'persistent' && !levels.includes(choice)) return null;
    const standardDefault = (value?: string) => value === 'persistent' ? undefined : available(value);
    return available(choice) ?? standardDefault(modelDefault) ?? standardDefault(settingsDefault) ?? 'off';
};

export const resolveModelRoute = (
    options: readonly string[],
    saved: string | undefined | null,
    current: string | undefined,
) => {
    if (options.length === 0) return undefined;
    if (saved === null) return null;
    if (saved && options.includes(saved)) return saved;
    return current && options.includes(current) ? current : undefined;
};

export const stepEffort = (levels: readonly string[], current: string, key: string) => {
    if (levels.length <= 1 || (key !== 'ArrowLeft' && key !== 'ArrowRight')) return undefined;
    const index = Math.max(0, levels.indexOf(current));
    const direction = key === 'ArrowRight' ? 1 : -1;
    return levels[(index + direction + levels.length) % levels.length];
};

export const modelLabel = (model: Model | undefined, fallbackModelId?: string) =>
    getModelDisplayName(model, fallbackModelId, { maxLength: 40 });

export const filterMobileModels = <T extends { model: Model; provider: ProviderWithModelList; providerID: string }>(
    providers: ProviderWithModelList[], favorites: T[], recents: T[], query: string,
) => {
    const matches = (value: string) => matchesRankQuery([value], query);
    const matchesEntry = ({ model, provider, providerID }: T) => !query || matches(modelLabel(model)) || matches(provider.name || providerID);
    const filteredProviders = providers.flatMap((provider) => {
        const providerMatches = !query || matches(provider.name) || matches(provider.providerId);
        const providerModels = providerMatches
            ? provider.models
            : provider.models.filter((model) => matches(modelLabel(model)) || matches(model.modelId));
        return providerModels.length > 0 ? [{ provider, providerModels }] : [];
    });
    return {
        filteredFavorites: favorites.filter(matchesEntry),
        filteredRecents: recents.filter(matchesEntry),
        filteredProviders,
    };
};
