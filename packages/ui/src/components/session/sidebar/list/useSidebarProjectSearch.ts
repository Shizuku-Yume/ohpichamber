import type { ConversationResultProject } from '@/components/search/conversationResultContext';
import { resolveSidebarSearchScope, sidebarSearchMetadata } from '../sidebarConversationSearch';
import { searchScopeQuery } from '@/lib/search/omniQuery';
import { useSidebarConversationSearch } from '../useSidebarConversationSearch';
import { formatDirectoryName } from '@/lib/utils';
import React from 'react';
import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { createSessionOwnershipIndex } from '../sessions/sessionOwnership';
import { isChatDirectoryPath } from '@/lib/chatDirectories';
import { resolveSidebarSessionLocations, type SidebarSessionLocation } from '../recent/sessionLocation';
import { type SearchResultSection } from '../sessionSidebarRowModel';
import type { SessionProjectCollectionProps } from './sessionProjectCollectionProps';
import type { useSidebarProjectGroups } from './useSidebarProjectGroups';

const NO_REVEALED_SECTIONS: ReadonlySet<SearchResultSection> = new Set();
const EMPTY_SEARCH_LOCATIONS = new Map<string, SidebarSessionLocation>();
const EMPTY_SEARCH_PROJECTS = new Map<string, ConversationResultProject>();

export const useSidebarProjectSearch = (
  topology: SessionProjectCollectionProps['topology'],
  view: SessionProjectCollectionProps['view'],
  groups: ReturnType<typeof useSidebarProjectGroups>,
) => {
  const {
    collection, nestedSessionOwners, ownership, knownChatsRoot,
  } = groups;
  const allSearchSessions = React.useMemo(() => [...collection.sessions, ...collection.chatSessions, ...collection.archivedSessions], [collection.sessions, collection.chatSessions, collection.archivedSessions]);
  const searchActive = view.isVisible && view.hasSessionSearchQuery;
  const searchKnownDirectories = React.useMemo(() => {
    const directories = new Set(topology.knownDirectories);
    if (knownChatsRoot) for (const session of allSearchSessions) {
      const directory = resolveGlobalSessionDirectory(session);
      if (directory && isChatDirectoryPath(directory)) directories.add(directory);
    }
    return directories;
  }, [allSearchSessions, knownChatsRoot, topology.knownDirectories]);
  const searchScope = React.useMemo(() => resolveSidebarSearchScope({
    projects: topology.projects, worktrees: topology.availableWorktreesByProject, knownDirectories: searchKnownDirectories, nestedSessionOwners,
  }), [topology.projects, topology.availableWorktreesByProject, searchKnownDirectories, nestedSessionOwners]);
  const searchMetadata = React.useMemo(() => searchActive ? sidebarSearchMetadata({
    sessions: allSearchSessions,
    isAdmitted: searchScope.isSessionAdmitted, owners: ownership.bySessionId, projects: topology.projects, worktrees: topology.availableWorktreesByProject,
  }) : [], [searchActive, allSearchSessions, searchScope, ownership.bySessionId, topology.projects, topology.availableWorktreesByProject]);
  const searchQuery = React.useMemo(() => searchScopeQuery(view.searchScope), [view.searchScope]);
  const conversationSearch = useSidebarConversationSearch({
    enabled: searchActive && searchScope.available,
    text: view.searchText,
    searchIn: searchQuery.searchIn,
    author: searchQuery.author,
    metadataItems: searchMetadata,
    isAdmitted: searchScope.isSessionAdmitted,
    directories: searchScope.directories,
  });
  const conversationResults = React.useMemo(() => {
    const childIds = new Set(allSearchSessions.flatMap((session) => (session.parentSessionId ? [session.sessionId] : [])));
    return childIds.size === 0 ? conversationSearch.results : conversationSearch.results.filter((result) => !childIds.has(result.sessionId));
  }, [allSearchSessions, conversationSearch.results]);
  const searchTotalCount = conversationSearch.totalCount;
  const searchRevealKey = `${view.searchText}\0${view.searchScope}`;
  const [revealedSearchSections, setRevealedSearchSections] = React.useState<ReadonlySet<SearchResultSection>>(NO_REVEALED_SECTIONS);
  const showMoreSearchResults = React.useCallback((section: SearchResultSection) => setRevealedSearchSections((current) => new Set([...current, section])), []);
  React.useEffect(() => setRevealedSearchSections(NO_REVEALED_SECTIONS), [searchRevealKey]);
  const contentSearchStatus = conversationSearch.contentStatus;
  const onSearchStatusChange = view.onSearchStatusChange;
  React.useEffect(() => { onSearchStatusChange(contentSearchStatus); }, [contentSearchStatus, onSearchStatusChange]);
  const searchOwnership = React.useMemo(() => searchActive
    ? createSessionOwnershipIndex(allSearchSessions, topology.projects, topology.availableWorktreesByProject, [], nestedSessionOwners)
    : null, [allSearchSessions, nestedSessionOwners, searchActive, topology.availableWorktreesByProject, topology.projects]);
  const searchResultSessions = React.useMemo(() => {
    if (!searchActive) return [];
    const sessionsById = new Map(allSearchSessions.map((session) => [session.sessionId, session]));
    return conversationResults.flatMap((result) => sessionsById.get(result.sessionId) ?? []);
  }, [allSearchSessions, conversationResults, searchActive]);
  const searchLocationById = React.useMemo(() => searchOwnership
    ? resolveSidebarSessionLocations({
      sessions: searchResultSessions,
      projects: topology.projects,
      ownerBySessionId: searchOwnership.bySessionId,
      availableWorktreesByProject: topology.availableWorktreesByProject,
      gitBranches: topology.gitBranches,
      homeDirectory: view.homeDirectory,
      rootBranchByProjectId: topology.projectRootBranches,
      hideBranchMatchingProjectLabel: false,
    })
    : EMPTY_SEARCH_LOCATIONS, [searchOwnership, searchResultSessions, topology.availableWorktreesByProject, topology.gitBranches, topology.projectRootBranches, topology.projects, view.homeDirectory]);
  const searchProjectById = React.useMemo(() => searchActive
    ? new Map(topology.projects.map((project): [string, ConversationResultProject] => [project.id, {
      id: project.id,
      label: project.label?.trim() || formatDirectoryName(project.normalizedPath, view.homeDirectory) || project.normalizedPath,
      icon: project.icon,
      color: project.color,
      iconImage: project.iconImage,
      iconBackground: project.iconBackground,
    }]))
    : EMPTY_SEARCH_PROJECTS, [searchActive, topology.projects, view.homeDirectory]);
  const onSearchMatchCountChange = view.onSearchMatchCountChange;
  React.useEffect(() => () => onSearchMatchCountChange(0), [onSearchMatchCountChange]);
  const searchSectionsWithMore = conversationSearch.sectionsWithMore;
  const searchIncomplete = conversationSearch.contentStatus.kind === 'loading' || (conversationSearch.contentStatus.kind === 'ready'
    && (conversationSearch.contentStatus.indexing !== null || !conversationSearch.contentStatus.lifecycleComplete));
  React.useEffect(() => {
    onSearchMatchCountChange(searchTotalCount);
  }, [searchTotalCount, onSearchMatchCountChange]);

  return {
    searchQuery, conversationSearch, conversationResults, revealedSearchSections, showMoreSearchResults,
    searchLocationById, searchProjectById, searchSectionsWithMore, searchIncomplete,
  };
};
