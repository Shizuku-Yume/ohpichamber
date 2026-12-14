import type React from 'react';
import type { ImageModel, Model, Provider } from '@ohpichamber/agent-contract';
import { getModelDisplayName as displayName } from '@/lib/modelDisplay';

/**
 * Both catalogs carry a model identity. Only OMP chat models advertise effort levels.
 */
export type ModelPickerModel = Pick<Model | ImageModel, 'modelId' | 'name'> &
  Partial<Pick<Model, 'contextWindow' | 'maxOutputTokens' | 'enabled' | 'reasoningEffortSupported' | 'reasoningOptions'>>;

export type ModelPickerProvider<TModel extends ModelPickerModel = Model> =
  Pick<Provider, 'providerId'> & Partial<Omit<Provider, 'providerId'>> & { models?: TModel[] };

/** Native catalog identity used throughout the picker. */
export type ModelPickerEntry<TModel extends ModelPickerModel = Model> = {
  model: TModel;
  providerId: string;
  modelId: string;
};

/** Favorites/recents retain persisted legacy keys only at this boundary. */
type ModelPickerFavoriteEntry<TModel extends ModelPickerModel = Model> =
  Omit<ModelPickerEntry<TModel>, 'providerId' | 'modelId'> & {
    providerID: string;
    modelID: string;
  };

type HiddenModel = { providerID: string; modelID: string };

export const getModelDisplayName = (model: ModelPickerModel) => {
  return displayName({ id: model.modelId, name: model.name }, model.modelId, { maxLength: 40 });
};

export const LEADING_ACTION_SLOT = 'leading-action';
export type NavigationItem<TModel extends ModelPickerModel> = ModelPickerEntry<TModel> | typeof LEADING_ACTION_SLOT;

export const entryOf = <TModel extends ModelPickerModel>(item: NavigationItem<TModel> | undefined): ModelPickerEntry<TModel> | undefined => (
  item === LEADING_ACTION_SLOT ? undefined : item
);

export interface PickerSection<TModel extends ModelPickerModel> {
  sectionKey: string;
  label: string;
  providerId?: string;
  entries: ModelPickerEntry<TModel>[];
  base: number;
  collapsed: boolean;
}

export interface ModelPickerListProps<TModel extends ModelPickerModel = Model> {
  providers: ModelPickerProvider<TModel>[];
  favoriteModels: ModelPickerFavoriteEntry<TModel>[];
  recentModels: ModelPickerFavoriteEntry<TModel>[];
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSelect: (entry: ModelPickerEntry<TModel>) => void;
  labels: {
    searchPlaceholder: string;
    /** Screen reader name of the list of models. */
    list: string;
    noResults: string;
    favorites: string;
    recent: string;
    keyboardHint: string;
    notSelected?: string;
    favorite?: string;
    unfavorite?: string;
    provider?: string;
    capabilities?: string;
    capabilityToolCalling?: string;
    capabilityReasoning?: string;
    input?: string;
    output?: string;
    costPerMillion?: string;
  };
  selectedModel?: { providerID: string; modelID: string } | null;
  /**
   * A row pinned above favorites and providers: the Auto routing entry. It is
   * not one of `providers`, takes part in keyboard navigation like any row,
   * and is filtered by the search query on its display name.
   */
  leadingEntry?: ModelPickerEntry<TModel> | null;
  /**
   * An action pinned right after the leading entry (the composer's "Run on
   * several models"). It is not a model, but it looks and navigates like a
   * row: arrows and the pointer highlight it, Enter runs it. It hides while a
   * search query is typed.
   */
  leadingAction?: { label: string; icon: React.ReactNode; onSelect: () => void } | null;
  hiddenModels?: HiddenModel[];
  allowedProviderIds?: string[];
  /**
   * Per-model gate, for callers whose feature needs a capability rather than a
   * provider (e.g. structured output). Applied on top of `allowedProviderIds`.
   */
  isModelAllowed?: (providerId: string, modelId: string) => boolean;
  includeNotSelected?: boolean;
  onSelectNone?: () => void;
  selectionCount?: (entry: ModelPickerEntry<TModel>) => number;
  disabled?: boolean;
  maxHeightClassName?: string;
  maxHeightStyle?: React.CSSProperties;
  sectionHeaderClassName?: string;
  rowClassName?: string;
  stickyHeaders?: boolean;
  sectionRail?: boolean;
  providersStartCollapsed?: boolean;
  showKeyboardHints?: boolean;
  autoFocus?: boolean;
  onEscape?: () => void;
  isFavorite?: (entry: ModelPickerEntry<TModel>) => boolean;
  onToggleFavorite?: (entry: ModelPickerEntry<TModel>) => void;
  renderRowEnd?: (entry: ModelPickerEntry<TModel>, state: { isHighlighted: boolean; isSelected: boolean }) => React.ReactNode;
  onActiveKeyDown?: (event: React.KeyboardEvent, entry: ModelPickerEntry<TModel> | undefined) => void;
  onActiveEntryChange?: (entry: ModelPickerEntry<TModel> | undefined) => void;
  /** Keyboard and inline controls share the composer's live, session-aware effort action. */
  onVariantKey?(event: Pick<React.KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>, entry: ModelPickerEntry<TModel>): boolean;
  onReorderFavorite?: (active: ModelPickerEntry<TModel>, over: ModelPickerEntry<TModel>) => void;
  reorderFavoriteAriaLabel?: string;
  reorderFavoriteTitle?: string;
  providerOrder?: string[];
  onReorderProvider?: (orderedProviderIDs: string[]) => void;
  reorderProviderTitle?: string;
  footerContent?: React.ReactNode | ((activeEntry: ModelPickerEntry<TModel> | undefined) => React.ReactNode);
  renderVersion?: number;
  tooltipsEnabled?: boolean;
}
