import React from 'react';
import { arrayMove } from '@dnd-kit/sortable';
import { matchesRankQuery } from '@/lib/search/fuzzySearch';
import { useModelPickerSectionsStore } from '@/stores/useModelPickerSectionsStore';
import {
  getModelDisplayName, LEADING_ACTION_SLOT,
  type ModelPickerEntry, type ModelPickerListProps, type ModelPickerModel,
  type NavigationItem, type PickerSection,
} from './modelPicker';

export function useModelPickerSections<T extends ModelPickerModel>({
  providers, favoriteModels, recentModels, hiddenModels, providerOrder, allowedProviderIds, isModelAllowed,
  searchQuery, leadingEntry, leadingAction, labels, selectedModel, providersStartCollapsed,
  disabled, onReorderFavorite, onReorderProvider,
}: ModelPickerListProps<T>) {
  const collapsed = useModelPickerSectionsStore((state) => state.collapsedSections);
  const setCollapsed = useModelPickerSectionsStore((state) => state.setSectionCollapsed);
  const searching = Boolean(searchQuery.trim());
  const providerById = React.useMemo(() => new Map(providers.map((p) => [p.providerId, p])), [providers]);
  const orderedProviders = React.useMemo(() => {
    if (!providerOrder?.length) return providers;
    const rank = new Map(providerOrder.map((id, index) => [id, index]));
    const order = (id: string) => rank.get(id) ?? rank.size;
    return [...providers].sort((a, b) => order(a.providerId) - order(b.providerId));
  }, [providerOrder, providers]);

  const filtered = React.useMemo(() => {
    const allowed = allowedProviderIds && new Set(allowedProviderIds);
    const matches = ({ model, modelId, providerId }: ModelPickerEntry<T>) =>
      matchesRankQuery([getModelDisplayName(model), modelId, providerById.get(providerId)?.name || providerId], searchQuery);
    const visible = (entry: ModelPickerEntry<T>) => {
      const { model, providerId, modelId } = entry;
      if (model.enabled === false || (allowed && !allowed.has(providerId))) return false;
      if (isModelAllowed && !isModelAllowed(providerId, modelId)) return false;
      if (hiddenModels?.some((hidden) => hidden.providerID === providerId && hidden.modelID === modelId)) return false;
      return matches(entry);
    };
    const saved = (items: typeof favoriteModels) => items.map(({ model, modelID, providerID }) => ({
      model, modelId: modelID, providerId: providerID,
    })).filter(visible);
    const groups = orderedProviders.flatMap(({ providerId, name, models }) => {
      if (allowed && !allowed.has(providerId)) return [];
      const entries = (models ?? []).map((model) => ({ model, providerId, modelId: model.modelId })).filter(visible);
      return entries.length ? [{ providerId, label: name || providerId, sectionKey: `provider:${providerId}`, entries }] : [];
    });
    return {
      leading: leadingEntry && matches(leadingEntry) ? leadingEntry : null,
      favorites: saved(favoriteModels),
      recent: saved(recentModels),
      groups,
    };
  }, [allowedProviderIds, favoriteModels, hiddenModels, isModelAllowed, leadingEntry, orderedProviders, providerById, recentModels, searchQuery]);

  const showAction = Boolean(leadingAction) && !searching;
  const selectedProvider = selectedModel?.providerID;
  // Use the same offsets for rendering, keyboard navigation and rail jumps.
  // A collapsed group has a caption but contributes no selectable entries.
  const { sections, navigation } = React.useMemo(() => {
    const navigation: NavigationItem<T>[] = [];
    if (filtered.leading) navigation.push(filtered.leading);
    if (showAction) navigation.push(LEADING_ACTION_SLOT);
    const sections: PickerSection<T>[] = [];
    const append = (group: Omit<PickerSection<T>, 'base' | 'collapsed'>) => {
      const { sectionKey, providerId, entries } = group;
      if (!entries.length) return;
      const closedByDefault = providersStartCollapsed && providerId && providerId !== selectedProvider && !collapsed[`open:${sectionKey}`];
      const closed = !searching && Boolean(collapsed[sectionKey] || closedByDefault);
      sections.push({ ...group, base: navigation.length, collapsed: closed });
      if (!closed) for (const entry of entries) navigation.push(entry);
    };
    append({ sectionKey: 'favorites', label: labels.favorites, entries: filtered.favorites });
    append({ sectionKey: 'recent', label: labels.recent, entries: filtered.recent });
    filtered.groups.forEach(append);
    return { sections, navigation };
  }, [collapsed, filtered, labels.favorites, labels.recent, providersStartCollapsed, searching, selectedProvider, showAction]);

  const reorderProvider = (fromId: string, toId: string) => {
    // Keep providers that have no visible rows in the persisted order.
    const ids = orderedProviders.map((p) => p.providerId);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from !== -1 && to !== -1 && from !== to) onReorderProvider?.(arrayMove(ids, from, to));
  };
  const canSort = !disabled && !searching;
  return {
    providerById, sections, navigation, leading: filtered.leading, showAction,
    toggleSection: searching ? undefined : (group: PickerSection<T>) => setCollapsed(group.sectionKey, !group.collapsed),
    reorderFavorite: canSort && filtered.favorites.length > 1 ? onReorderFavorite : undefined,
    reorderProvider: canSort && !allowedProviderIds && !isModelAllowed && onReorderProvider && filtered.groups.length > 1
      ? reorderProvider : undefined,
  };
}
