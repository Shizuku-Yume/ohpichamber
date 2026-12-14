import { SidebarTerminalActivity } from './SidebarTerminalActivity';
import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { usePrefetchSessionMessages } from '@/sync/use-sync';
import { ProjectSessionSelectionEffect } from '../projects/useProjectSessionSelection';
import { SessionPrefetchProvider } from './useSessionPrefetch';
import { SessionProjectScroller } from '../projects/SessionProjectScroller';
import { SessionBulkActions } from '../folders/SessionBulkActions';
import { useSessionFoldersStore } from '@/stores/useSessionFoldersStore';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { useExpandedParents } from '../sessions/useExpandedParents';
import { buildSessionSidebarRowModel, PROJECTS_CAPTION_COLLAPSE_KEY, sidebarSectionActivityKey } from '../sessionSidebarRowModel';
import { useSidebarBlockDragStore } from './blockDrag';
import { SessionRowOrderProvider } from '../sessions/sessionRowOrder';
import type { SessionProjectCollectionProps } from './sessionProjectCollectionProps';
import { useSidebarProjectGroups } from './useSidebarProjectGroups';
import { useSidebarProjectSearch } from './useSidebarProjectSearch';
import { useSidebarWorkBlocks } from './useSidebarWorkBlocks';
import { useSidebarPullRequests } from './useSidebarPullRequests';

const VisibleSessionProjects: React.FC<SessionProjectCollectionProps> = ({ topology, view, actions }) => {
  const { alwaysShowActions, projectViewActions, rowActions, ...scrollerActions } = actions;
  const { toggleGroup, toggleProject, setCollapsedActivities } = projectViewActions;
  const groups = useSidebarProjectGroups(topology, view);
  const {
    foldersMap, collapsedFolderIds, projectView, collection, ownership,
    showChatsSection, showSubagentSessions, setSingleProjectId, singleProjectMode,
    runIndex, chatGroup, projectSections, getFolderScopesForProject, sessionOrderIndex,
    setHeldProjectOrder, shownProjectOrderRef, holdsProjectOrder, orderedSectionsForRender,
    groupStatusByKey, selectedSingleProjectId, folderAuthorityByOwner,
  } = groups;
  const {
    searchQuery, conversationSearch, conversationResults, revealedSearchSections, showMoreSearchResults,
    searchLocationById, searchProjectById, searchSectionsWithMore, searchIncomplete,
  } = useSidebarProjectSearch(topology, view, groups);
  const work = useSidebarWorkBlocks(topology, view, groups, projectViewActions);
  const {
    detailedZoneRows, visibleSections, timelineTodayStart, worktreeArchive, draftPlacement,
    collapsedGroups, toggleGroupOrWork, workSessions, pinnedItems, pinnedWorktreeEntries,
    workEntries, timeEntries, movedSessionIds, movedGroupKeys, sidebarBlocks,
  } = work;
  useSidebarPullRequests(topology, groups, work);

  const [visibleSessionCountByGroup, setVisibleSessionCountByGroup] = React.useState<Map<string, number>>(new Map());
  const [visibleActivityCountByKey, setVisibleActivityCountByKey] = React.useState<Map<string, number>>(new Map());
  const showMoreGroupSessions = React.useCallback((groupId: string, currentVisibleCount: number, increment = 7) => {
    setVisibleSessionCountByGroup((current) => new Map(current).set(groupId, currentVisibleCount + increment));
  }, []);
  const resetGroupSessionLimit = React.useCallback((groupId: string) => {
    setVisibleSessionCountByGroup((current) => {
      if (!current.has(groupId)) return current;
      const next = new Map(current);
      next.delete(groupId);
      return next;
    });
  }, []);
  React.useEffect(() => {
    setVisibleSessionCountByGroup((current) => {
      if (current.size === 0) return current;
      const isCollapsedKey = (key: string): boolean => (
        projectView.collapsedGroups.has(key)
        || [...projectView.collapsedProjects].some((projectId) => key.startsWith(`${projectId}:`))
      );
      const stale = [...current.keys()].filter(isCollapsedKey);
      if (stale.length === 0) return current;
      const next = new Map(current);
      for (const key of stale) next.delete(key);
      return next;
    });
  }, [projectView.collapsedGroups, projectView.collapsedProjects]);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editingRowKey, setEditingRowKey] = React.useState<string | null>(null);
  const [editTitle, setEditTitle] = React.useState('');
  const [openSidebarMenuKey, setOpenSidebarMenuKey] = React.useState<string | null>(null);
  const [folderRename, setFolderRename] = React.useState<{ scopeKey: string; folderId: string; draft: string } | null>(null);
  const startFolderRename = React.useCallback((scopeKey: string, folder: { id: string; name: string }) => {
    setFolderRename({ scopeKey, folderId: folder.id, draft: folder.name });
  }, []);
  const setFolderRenameDraft = React.useCallback((draft: string) => {
    setFolderRename((current) => current ? { ...current, draft } : null);
  }, []);
  const clearFolderRename = React.useCallback(() => setFolderRename(null), []);
  const { expandedParents, toggleParent } = useExpandedParents();
  const setCurrentSession = useSessionUIStore((state) => state.setCurrentSession);
  const selectSessionForProject = React.useCallback((sessionId: string, sessionDirectory: string | null) => {
    if (sessionId === useSessionUIStore.getState().currentSessionId) return;
    setCurrentSession(sessionId, sessionDirectory);
  }, [setCurrentSession]);
  const prefetchSession = usePrefetchSessionMessages();

  const userSessionBatchSize = useSessionDisplayStore((state) => state.sessionBatchSize);
  const sessionBatchSize = userSessionBatchSize ?? (singleProjectMode && !view.useGroupedSections ? 20 : undefined);
  const groupProps = React.useMemo(() => ({
    collapsedGroups: projectView.collapsedGroups,
    hideDirectoryControls: view.hideDirectoryControls,
    mobileVariant: view.mobileVariant,
    alwaysShowActions,
    activeProjectId: view.activeProjectId,
    pinnedSessionIds: collection.pinnedSessionIds,
    sessionOrderIndex,
    expandedParents,
    editingId,
    editingRowKey,
    editTitle,
    sessionBatchSize,
    setEditingId,
    setEditingRowKey,
    setEditTitle,
    toggleParent,
    allowReselect: rowActions.allowReselect,
    onSessionSelected: rowActions.onSessionSelected,
    startFolderRename,
    startSessionWorktreeMenuLoad: actions.startSessionWorktreeMenuLoad,
    folderRename,
    setFolderRenameDraft,
    clearFolderRename,
  }), [
    collection.pinnedSessionIds,
    alwaysShowActions,
    projectView.collapsedGroups,
    sessionOrderIndex,
    editTitle,
    editingId,
    editingRowKey,
    expandedParents,
    folderRename,
    setFolderRenameDraft,
    clearFolderRename,
    startFolderRename,
    actions.startSessionWorktreeMenuLoad,
    rowActions,
    toggleParent,
    view.hideDirectoryControls,
    view.activeProjectId,
    view.mobileVariant,
    sessionBatchSize,
  ]);
  const groupActions = React.useMemo(() => ({
    showMoreGroupSessions,
    resetGroupSessionLimit,
    setActiveProjectIdOnly: scrollerActions.setActiveProjectIdOnly,
    setSessionSwitcherOpen: scrollerActions.setSessionSwitcherOpen,
    openNewSessionDraft: scrollerActions.openNewSessionDraft,
    onToggleCollapsedGroup: toggleGroupOrWork,
  }), [
    resetGroupSessionLimit,
    showMoreGroupSessions,
    toggleGroupOrWork,
    scrollerActions.openNewSessionDraft,
    scrollerActions.setActiveProjectIdOnly,
    scrollerActions.setSessionSwitcherOpen,
  ]);
  const visibleCountByContainer = React.useMemo(() => new Map([
    ...visibleSessionCountByGroup,
    ...visibleActivityCountByKey,
  ]), [visibleActivityCountByKey, visibleSessionCountByGroup]);
  const blockDrag = useSidebarBlockDragStore((state) => state.kind);
  const rowCollapsedProjects = React.useMemo(() => (blockDrag
    ? new Set(orderedSectionsForRender.map((section) => section.project.id))
    : projectView.collapsedProjects), [blockDrag, orderedSectionsForRender, projectView.collapsedProjects]);
  const rowCollapsedActivities = React.useMemo(() => (blockDrag === 'section'
    ? new Set<string>(['chats', 'pinned', 'work', 'timeline', PROJECTS_CAPTION_COLLAPSE_KEY, ...visibleSections.flatMap((section) => (
      section.kind === 'custom' ? [sidebarSectionActivityKey(section.section.id)] : []))])
    : projectView.collapsedActivities), [blockDrag, projectView.collapsedActivities, visibleSections]);
  const openNestedSessionId = useSessionUIStore((state) => (
    state.currentSessionId && collection.nestedSessionIds.has(state.currentSessionId) ? state.currentSessionId : null
  ));
  const sidebarRowModel = React.useMemo(() => buildSessionSidebarRowModel({
    mode: view.hasSessionSearchQuery ? 'search' : 'normal',
    sections: orderedSectionsForRender,
    authoritativeSections: projectSections,
    chatGroup: showChatsSection ? chatGroup : null,
    archivedChatGroup: null,
    pinnedItems,
    pinnedWorktrees: pinnedWorktreeEntries,
    workEntries,
    timeEntries,
    timelineTodayStart,
    draftsByGroupKey: draftPlacement.byGroupKey,
    movedSessionIds,
    movedGroupKeys,
    detailedZoneRows,
    showSubagentSessions,
    foldersMap,
    contentSearchResults: conversationResults,
    revealedSearchSections,
    searchSectionsWithMore,
    searchIncomplete,
    searchLocationById,
    searchProjectById,
    homeDirectory: view.homeDirectory,
    collapsedProjects: rowCollapsedProjects,
    collapsedGroups,
    collapsedFolders: collapsedFolderIds,
    collapsedActivities: rowCollapsedActivities,
    expandedParents,
    openNestedSessionId,
    visibleCountByContainer,
    pinnedSessionIds: collection.pinnedSessionIds,
    sessionOrderIndex,
    worktreeArchiveAnchors: worktreeArchive.anchors,
    groupStatusByKey,
    folderAuthorityByOwner,
    sessionOwnerById: ownership.bySessionId,
    activeProjectId: view.activeProjectId,
    singleProjectMode,
    singleProjectId: selectedSingleProjectId,
    showOnlyMainWorkspace: view.showOnlyMainWorkspace,
    hideDirectoryControls: view.hideDirectoryControls,
    projectsCaption: !view.hideDirectoryControls,
    projectsCaptionAtTop: blockDrag === 'section',
    sessionBatchSize,
    runIndex,
    blocks: sidebarBlocks,
  }), [openNestedSessionId, blockDrag, sidebarBlocks, runIndex, chatGroup, showChatsSection, rowCollapsedActivities, pinnedItems, pinnedWorktreeEntries, workEntries, timeEntries, timelineTodayStart, draftPlacement, movedSessionIds, movedGroupKeys, detailedZoneRows, showSubagentSessions, collapsedFolderIds, collection.pinnedSessionIds, expandedParents, folderAuthorityByOwner, foldersMap, groupStatusByKey, orderedSectionsForRender, ownership.bySessionId, projectSections, collapsedGroups, rowCollapsedProjects, selectedSingleProjectId, sessionOrderIndex, singleProjectMode, view.activeProjectId, view.hasSessionSearchQuery, view.hideDirectoryControls, view.showOnlyMainWorkspace, visibleCountByContainer, worktreeArchive, conversationResults, revealedSearchSections, searchSectionsWithMore, searchIncomplete, searchLocationById, searchProjectById, view.homeDirectory, sessionBatchSize]);
  React.useEffect(() => {
    const toggleFolderCollapse = useSessionFoldersStore.getState().toggleFolderCollapse;
    for (const row of sidebarRowModel.rows) {
      if (row.kind === 'group-header' && row.empty && projectView.collapsedGroups.has(row.groupKey)) {
        toggleGroup(row.groupKey);
      } else if (row.kind === 'folder-header' && row.memberCount === 0 && row.empty && collapsedFolderIds.has(row.folder.id)) {
        toggleFolderCollapse(row.folder.id);
      }
    }
  }, [collapsedFolderIds, projectView.collapsedGroups, sidebarRowModel.rows, toggleGroup]);
  const scrollerModel = React.useMemo(() => ({
    rowModel: sidebarRowModel,
    search: { query: view.searchText, author: searchQuery.author, searchIn: searchQuery.searchIn, loadMore: conversationSearch.loadMore, showMore: showMoreSearchResults },
    sectionsForRender: orderedSectionsForRender,
    projectSections,
    singleProjectMode,
    emptyState: view.emptyState,
    searchEmptyState: view.searchEmptyState,
    projectRepoStatus: topology.projectRepoStatus,
    state: {
      editingId,
      openSidebarMenuKey,
      setOpenSidebarMenuKey,
      visibleSessionCountByGroup,
      collapsedActivityKeys: projectView.collapsedActivities,
      setCollapsedActivityKeys: setCollapsedActivities,
      visibleActivityCountByKey,
      setVisibleActivityCountByKey,
    },
    groupProps,
  }), [
    view.searchText, searchQuery, conversationSearch.loadMore, showMoreSearchResults,
    groupProps,
    editingId,
    openSidebarMenuKey,
    projectSections,
    orderedSectionsForRender,
    sidebarRowModel,
    topology.projectRepoStatus,
    view.emptyState,
    view.searchEmptyState,
    visibleSessionCountByGroup,
    visibleActivityCountByKey,
    projectView.collapsedActivities,
    setCollapsedActivities,
    singleProjectMode,
  ]);
  const scrollerView = React.useMemo(() => ({
    homeDirectory: view.homeDirectory,
    hasSessionSearchQuery: view.hasSessionSearchQuery,
    hideDirectoryControls: view.hideDirectoryControls,
    mobileVariant: view.mobileVariant,
    alwaysShowActions,
    projectSortOrder: view.projectSortOrder,
  }), [
    view.homeDirectory,
    view.hasSessionSearchQuery,
    view.hideDirectoryControls,
    view.mobileVariant,
    alwaysShowActions,
    view.projectSortOrder,
  ]);
  const scrollerActionSet = React.useMemo(() => ({
    group: groupActions,
    toggleProject,
    setActiveProjectIdOnly: scrollerActions.setActiveProjectIdOnly,
    setSessionSwitcherOpen: scrollerActions.setSessionSwitcherOpen,
    openNewSessionDraft: scrollerActions.openNewSessionDraft,
    openNewWorktreeDialog: scrollerActions.openNewWorktreeDialog,
    openWorktreesPage: scrollerActions.openWorktreesPage,
    openProjectEditDialog: scrollerActions.openProjectEditDialog,
    removeProject: scrollerActions.removeProject,
    reorderProjects: scrollerActions.reorderProjects,
    renderProjectStatusIndicator: scrollerActions.renderProjectStatusIndicator,
    setSingleProjectId,
  }), [
    groupActions,
    scrollerActions.openNewSessionDraft,
    scrollerActions.openNewWorktreeDialog,
    scrollerActions.openProjectEditDialog,
    scrollerActions.openWorktreesPage,
    scrollerActions.removeProject,
    scrollerActions.reorderProjects,
    scrollerActions.setActiveProjectIdOnly,
    scrollerActions.setSessionSwitcherOpen,
    toggleProject,
    scrollerActions.renderProjectStatusIndicator,
    setSingleProjectId,
  ]);
  return <>
    <SidebarTerminalActivity />
    <ProjectSessionSelectionEffect
      projectSections={projectSections}
      activeProjectId={view.activeProjectId}
      initialActiveSessionByProject={actions.initialActiveSessionByProject}
      persistActiveSessionByProject={actions.persistActiveSessionByProject}
      mobileVariant={view.mobileVariant}
      openNewSessionDraft={actions.openNewSessionDraft}
      setSessionSwitcherOpen={actions.setSessionSwitcherOpen}
      sessionOwnerBySessionId={ownership.bySessionId}
      handleSessionSelect={selectSessionForProject}
    />
    <SessionPrefetchProvider
      sortedSessions={collection.orderedSessions}
      workSessions={workSessions}
      prefetchSession={prefetchSession}
    >
      <SessionRowOrderProvider
        entries={sidebarRowModel.selectionEntries}
        descendantIds={sidebarRowModel.selectionDescendantIds}
        sessionsById={sidebarRowModel.sessionById}
        works={sidebarRowModel.selectionWorks}
      >
        <SessionBulkActions
          getFolderScopesForProject={getFolderScopesForProject}
          folderOwnerKeyBySessionId={sidebarRowModel.folderOwnerKeyBySessionId}
          isInlineEditing={editingId !== null}
          startFolderRename={startFolderRename}
        />
        <div
          className="contents"
          onPointerEnter={(event) => {
            if (holdsProjectOrder && event.pointerType === 'mouse') setHeldProjectOrder(shownProjectOrderRef.current);
          }}
          onPointerLeave={() => setHeldProjectOrder(null)}
        >
          {view.renderList
            ? view.renderList({ model: scrollerModel, view: scrollerView, actions: scrollerActionSet })
            : <SessionProjectScroller model={scrollerModel} view={scrollerView} actions={scrollerActionSet} />}
        </div>
      </SessionRowOrderProvider>
    </SessionPrefetchProvider>
  </>;
};

export const SessionProjectCollection: React.FC<SessionProjectCollectionProps> = (props) => {
  const [shown, setShown] = React.useState(props.view.isVisible);
  if (props.view.isVisible && !shown) setShown(true);
  return shown ? <VisibleSessionProjects {...props} /> : null;
};
