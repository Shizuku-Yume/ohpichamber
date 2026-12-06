
import * as React from 'react';

import { handleDropdownNavigationKey } from '@/components/ui/dropdown-navigation';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useMinuteTickerNow } from '@/hooks/useDurationTicker';
import type { ChangeRequestListStatus, Label, RepositoryReference, RepositoryReferenceKind, RepositoryReferenceFilter } from '@/lib/api/types';
import { isIMECompositionEvent } from '@/lib/ime';
import { useSourceControlProvider, useSourceControlProviderRegistry } from '@/lib/source-control/providers/registry';
import { useTrackedItems } from '@/lib/trackedItems/interest';
import type { TrackedItem } from '@/lib/trackedItems/model';

import { itemDirectory, leftOutFolders, type AcrossReference } from './acrossRepositories';
import { recordLabelWrite } from './labelWrites';
import type { CachedValue } from './referenceCache';
import {
    referencePickerItemKey,
    DEFAULT_REPOSITORY_FILTER,
    REPOSITORY_PEOPLE,
    REPOSITORY_STATES,
    type ReferencePickerItem,
    type ReferencePickerSource,
} from './referencePickerItems';
import {
    useRepositoryAcrossProvider,
    useRepositoryAcrossReferenceList,
    useRepositoryPullStatuses,
    useRepositoryPullStatusesAcross,
    useRepositoryReferenceDetail,
    useRepositoryReferenceList,
    useRepositoryReferenceProvider,
    useRepositorySourceStatus,
} from './referenceSources';
import { useRepositoryFilterMemory } from './useRepositoryFilterMemory';

let lastRepositoryKind: RepositoryReferenceKind = 'issue';
const lastRepositoryFilter = new Map<RepositoryReferenceKind, RepositoryReferenceFilter>();

const NO_REFERENCES: RepositoryReference[] = [];
const NO_DIRECTORIES: readonly string[] = [];
const NO_ACROSS_ITEMS: AcrossReference[] = [];
const NO_ITEMS: ReadonlyMap<string, ReferencePickerItem> = new Map();
const NO_FOLLOWED: TrackedItem[] = [];
const SEARCH_DEBOUNCE_MS = 300;
const DETAIL_DEBOUNCE_MS = 250;

const normalizedRepositoryFilter = (filter: RepositoryReferenceFilter, kind: RepositoryReferenceKind): RepositoryReferenceFilter => ({
    state: REPOSITORY_STATES[kind].some((state) => state === filter.state) ? filter.state : DEFAULT_REPOSITORY_FILTER.state,
    people: REPOSITORY_PEOPLE[kind].some((people) => people === filter.people) ? filter.people : DEFAULT_REPOSITORY_FILTER.people,
    labels: filter.labels,
});

export const IDLE_PULL_STATUS: CachedValue<ChangeRequestListStatus | null> = { status: 'idle' };
export const readyValue = <T,>(state: CachedValue<T | null>): T | null => (state.status === 'ready' ? state.value : null);

export type ReferenceBrowserOptions = {
    source: ReferencePickerSource;
    directory: string | null;
    directories?: readonly string[] | null;
    isMobile: boolean;
    initialGitHubKind?: RepositoryReferenceKind;
    retainedItems?: ReadonlyMap<string, ReferencePickerItem>;
    pinnedItem?: ReferencePickerItem | null;
    onScreen?: boolean;
    crossReferences?: boolean;
};

export function useReferenceBrowser({
    source,
    directory,
    directories = null,
    isMobile,
    initialGitHubKind,
    retainedItems = NO_ITEMS,
    pinnedItem = null,
    onScreen = true,
    crossReferences = false,
}: ReferenceBrowserOptions) {
    const [chosenRepositoryKind, setRepositoryKind] = React.useState<RepositoryReferenceKind>(initialGitHubKind ?? lastRepositoryKind);
    const [chosenRepositoryFilter, setRepositoryFilter] = React.useState<RepositoryReferenceFilter>(lastRepositoryFilter.get(initialGitHubKind ?? lastRepositoryKind) ?? DEFAULT_REPOSITORY_FILTER);
    const [query, setQueryState] = React.useState('');
    const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);
    const [highlightedKey, setHighlightedKey] = React.useState<string | null>(null);
    const [mobilePreviewKey, setMobilePreviewKey] = React.useState<string | null>(null);
    const now = useMinuteTickerNow(true);
    const searchRef = React.useRef<HTMLInputElement>(null);

    const across = directories !== null;
    const projectProvider = useRepositoryReferenceProvider(across ? null : directory);
    const acrossProvider = useRepositoryAcrossProvider(across ? directories : null);
    const descriptor = useSourceControlProvider(across ? acrossProvider : projectProvider);
    const term = descriptor.terminology.changeRequest;
    const providersHeld = useSourceControlProviderRegistry((state) => state.holdsList);
    const hostKnown = providersHeld && (across ? acrossProvider : projectProvider) !== null;
    const awaitingHost = chosenRepositoryKind === 'discussion' && !hostKnown;
    const repositoryKind: RepositoryReferenceKind = chosenRepositoryKind === 'discussion' && hostKnown && !descriptor.features.discussions ? 'issue' : chosenRepositoryKind;
    const effectiveRepositoryFilter = repositoryKind === chosenRepositoryKind
        ? chosenRepositoryFilter
        : lastRepositoryFilter.get(repositoryKind) ?? DEFAULT_REPOSITORY_FILTER;
    const repositoryFilter = React.useMemo(
        () => normalizedRepositoryFilter(effectiveRepositoryFilter, repositoryKind),
        [effectiveRepositoryFilter, repositoryKind],
    );
    const filterMemory = useRepositoryFilterMemory(
        source === 'repository' && !across && directory !== null,
        directory,
        repositoryKind,
    );
    const changedRepositoryFilters = React.useRef(new Map<string, RepositoryReferenceFilter>());
    const filterChangedBeforeKey = React.useRef<{ kind: RepositoryReferenceKind; filter: RepositoryReferenceFilter } | null>(null);
    const [alignedFilterKey, setAlignedFilterKey] = React.useState<string | null>(null);
    React.useEffect(() => {
        const key = filterMemory.key;
        if (!key) return;
        const pending = filterChangedBeforeKey.current;
        if (pending && pending.kind === repositoryKind) {
            changedRepositoryFilters.current.set(key, pending.filter);
            filterChangedBeforeKey.current = null;
        }
        const filter = normalizedRepositoryFilter(
            changedRepositoryFilters.current.get(key) ?? filterMemory.saved ?? DEFAULT_REPOSITORY_FILTER,
            repositoryKind,
        );
        lastRepositoryFilter.set(repositoryKind, filter);
        setRepositoryFilter(filter);
        setAlignedFilterKey(key);
    }, [filterMemory.key, filterMemory.saved, repositoryKind]);
    const filterPending = filterMemory.key !== null && alignedFilterKey !== filterMemory.key;

    const sourceStatus = useRepositorySourceStatus(across ? null : directory);

    const repositoryList = useRepositoryReferenceList({
        enabled: source === 'repository' && sourceStatus === 'ready' && !across && !awaitingHost && !filterPending,
        directory,
        kind: repositoryKind,
        filter: repositoryFilter,
        query: debouncedQuery,
    });
    const acrossList = useRepositoryAcrossReferenceList({
        enabled: source === 'repository' && sourceStatus === 'ready' && across && !awaitingHost,
        directories: directories ?? NO_DIRECTORIES,
        kind: repositoryKind,
        filter: repositoryFilter,
        query: debouncedQuery,
    });
    const otherRepositoryKind: RepositoryReferenceKind = repositoryKind === 'issue' ? 'pull' : 'issue';
    useRepositoryReferenceList({
        enabled: source === 'repository' && sourceStatus === 'ready' && !across,
        directory,
        kind: otherRepositoryKind,
        filter: lastRepositoryFilter.get(otherRepositoryKind) ?? DEFAULT_REPOSITORY_FILTER,
        query: '',
    });
    useRepositoryAcrossReferenceList({
        enabled: source === 'repository' && sourceStatus === 'ready' && across,
        directories: directories ?? NO_DIRECTORIES,
        kind: otherRepositoryKind,
        filter: lastRepositoryFilter.get(otherRepositoryKind) ?? DEFAULT_REPOSITORY_FILTER,
        query: '',
    });
    const list = across ? acrossList : repositoryList;
    useTrackedItems(onScreen ? list.followed : NO_FOLLOWED);
    const singlePullStatusOf = useRepositoryPullStatuses(across ? null : directory, source === 'repository' && !across ? repositoryList.items : NO_REFERENCES);
    const acrossPullStatusOf = useRepositoryPullStatusesAcross(acrossList.contexts, source === 'repository' && across ? acrossList.items : NO_ACROSS_ITEMS);
    const pullStatusOf = (reference: RepositoryReference, itemFolder?: string): CachedValue<ChangeRequestListStatus | null> => (
        across ? acrossPullStatusOf(reference, itemFolder ?? null) : singlePullStatusOf(reference)
    );
    const leftOut = React.useMemo(
        () => (across && source === 'repository' ? leftOutFolders(acrossList.contexts, acrossList.skipped) : []),
        [across, acrossList.contexts, acrossList.skipped, source],
    );

    const items = React.useMemo<ReferencePickerItem[]>(() => {
        if (across) return acrossList.items.map((reference) => ({ source: 'repository', reference, directory: reference.directory }));
        return repositoryList.items.map((reference) => ({ source: 'repository', reference }));
    }, [across, acrossList.items, repositoryList.items]);

    const pinnedKey = pinnedItem ? referencePickerItemKey(pinnedItem) : null;
    const effectiveHighlightKey = highlightedKey && (highlightedKey === pinnedKey || items.some((item) => referencePickerItemKey(item) === highlightedKey))
        ? highlightedKey
        : (items[0] ? referencePickerItemKey(items[0]) : null);
    const findItem = (key: string | null) => (key
        ? items.find((item) => referencePickerItemKey(item) === key)
        ?? retainedItems.get(key)
        ?? (key === pinnedKey ? pinnedItem : null)
        : null);
    const highlightedItem = findItem(effectiveHighlightKey);
    const previewKey = isMobile ? mobilePreviewKey : effectiveHighlightKey;
    const previewItem = findItem(previewKey);

    const settledPreviewItem = useDebouncedValue(previewItem, DETAIL_DEBOUNCE_MS);
    const previewSettled = Boolean(settledPreviewItem && previewItem
        && referencePickerItemKey(settledPreviewItem) === referencePickerItemKey(previewItem));
    const [revisionChoice, setRevisionChoice] = React.useState<{ key: string; sha: string } | null>(null);
    const previewRevision = revisionChoice && previewKey !== null && revisionChoice.key === previewKey ? revisionChoice.sha : null;
    const selectPreviewRevision = React.useCallback((sha: string | null) => {
        setRevisionChoice(sha && previewKey !== null ? { key: previewKey, sha } : null);
    }, [previewKey]);
    const { detail: repositoryDetail, latest: repositoryLatestDetail, refresh: refreshRepositoryDetail } = useRepositoryReferenceDetail(
        itemDirectory(previewItem, directory),
        previewItem?.reference ?? null,
        previewSettled,
        previewRevision,
        crossReferences,
    );

    const selectRepositoryKind = (kind: RepositoryReferenceKind) => {
        lastRepositoryKind = kind;
        setRepositoryKind(kind);
        setRepositoryFilter(lastRepositoryFilter.get(kind) ?? DEFAULT_REPOSITORY_FILTER);
        setHighlightedKey(null);
    };
    const selectRepositoryFilter = (patch: Partial<RepositoryReferenceFilter>) => {
        const filter = normalizedRepositoryFilter({ ...repositoryFilter, ...patch }, repositoryKind);
        lastRepositoryFilter.set(repositoryKind, filter);
        const key = filterMemory.key;
        if (key) {
            changedRepositoryFilters.current.set(key, filter);
            filterMemory.remember(filter);
        } else {
            filterChangedBeforeKey.current = { kind: repositoryKind, filter };
        }
        setRepositoryFilter(filter);
        setHighlightedKey(null);
    };
    const setQuery = React.useCallback((value: string) => {
        setQueryState(value);
        setHighlightedKey(null);
    }, []);

    const moveHighlight = React.useCallback((direction: 1 | -1) => {
        if (items.length === 0) return;
        const index = items.findIndex((item) => referencePickerItemKey(item) === effectiveHighlightKey);
        const next = items[Math.min(items.length - 1, Math.max(0, index + direction))];
        if (next) setHighlightedKey(referencePickerItemKey(next));
        if (direction === 1 && index >= items.length - 3) list.loadMore();
    }, [effectiveHighlightKey, items, list]);

    const handleNavigationKey = (event: React.KeyboardEvent<HTMLInputElement>): boolean => {
        if (isIMECompositionEvent(event)) return false;
        if (handleDropdownNavigationKey(event, (key) => moveHighlight(key === 'ArrowDown' ? 1 : -1))) return true;
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false;
        event.preventDefault();
        moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
        return true;
    };

    const showItem = (key: string) => {
        if (isMobile) {
            setMobilePreviewKey(key);
            return;
        }
        setHighlightedKey(key);
        searchRef.current?.focus();
    };

    const labelsWritten = (reference: RepositoryReference, labels: Label[]) => {
        const index = repositoryList.items.findIndex((item) => item.kind === reference.kind && item.url === reference.url);
        const listing = !across && repositoryList.key && index >= 0 ? { listKey: repositoryList.key, index } : null;
        recordLabelWrite(reference, labels, listing);
    };

    return {
        source,
        directory,
        across,
        acrossProvider: across ? acrossList.contexts.provider : null,
        discussions: descriptor.features.discussions,
        leftOut,
        isMobile,
        descriptor,
        term,
        sourceStatus,
        repositoryKind,
        repositoryFilter,
        query,
        debouncedQuery,
        setQuery,
        selectRepositoryKind,
        selectRepositoryFilter,
        list,
        items,
        pullStatusOf,
        effectiveHighlightKey,
        highlightedItem,
        previewKey,
        previewItem,
        mobilePreviewKey,
        closeMobilePreview: () => setMobilePreviewKey(null),
        repositoryDetail,
        repositoryLatestDetail,
        refreshRepositoryDetail,
        previewRevision,
        selectPreviewRevision,
        now,
        searchRef,
        handleNavigationKey,
        showItem,
        labelsWritten,
    };
}

export type ReferenceBrowser = ReturnType<typeof useReferenceBrowser>;

