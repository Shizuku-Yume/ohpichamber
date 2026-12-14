import React from 'react';
import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useArchivedAutoFolders } from '../folders/useArchivedAutoFolders';
import { buildActiveSessionNode, listedAsRoot, useSessionProjectCollection } from './sessionCollection';
import { useChildStoreManager } from '@/sync/sync-context';
import { createSessionOwnershipIndex } from '../sessions/sessionOwnership';
import { useProjectSessionLists } from '../projects/useProjectSessionLists';
import { useSessionSidebarSections } from '../projects/useSessionSidebarSections';
import { normalizePath } from '../utils';
import type { SessionGroup } from '../types';
import { useSessionGrouping } from '../projects/useSessionGrouping';
import { useSessionFoldersStore } from '@/stores/useSessionFoldersStore';
import { resolveSidebarGrouping, useSessionDisplayStore, useSidebarRowDisplay } from '@/stores/useSessionDisplayStore';
import { holdOrder, rankByLatestActivity } from './projectSort';
import { getChatsRootFromDirectory } from '@/lib/chatDirectories';
import { useChatsRoot } from '@/hooks/useChatsRoot';
import { isCapacitorApp } from '@/lib/platform';
import { useSidebarGroupStatus } from './useSidebarGroupStatus';
import { getGroupFolderOwnerKey, getSessionFolderOwnerKey, getSessionFolderScopes } from '../sessions/sessionFolderIdentity';
import { canRequestNativeDirectoryAccess } from '@/lib/desktop';
import { buildMultiRunIndex } from '@/lib/multirun/runs';
import type { SessionProjectCollectionProps } from './sessionProjectCollectionProps';

export const useSidebarProjectGroups = (
  topology: SessionProjectCollectionProps['topology'],
  view: SessionProjectCollectionProps['view'],
) => {
  const foldersMap = useSessionFoldersStore((state) => state.foldersMap);
  const collapsedFolderIds = useSessionFoldersStore((state) => state.collapsedFolderIds);
  const createFolder = useSessionFoldersStore((state) => state.createFolder);
  const addSessionToFolder = useSessionFoldersStore((state) => state.addSessionToFolder);
  const projectView = view.projectView;
  const collection = useSessionProjectCollection({ knownDirectories: topology.knownDirectories, isVisible: true, searchActive: view.isVisible && view.hasSessionSearchQuery, projectSortOrder: view.projectSortOrder });
  const nestedSessionOwners = useSessionWorktreeStore((state) => state.nestedSessionOwners);
  const ownership = React.useMemo(
    () => createSessionOwnershipIndex(collection.sessions, topology.projects, topology.availableWorktreesByProject, collection.archivedSessions, nestedSessionOwners),
    [collection.archivedSessions, collection.sessions, nestedSessionOwners, topology.availableWorktreesByProject, topology.projects],
  );
  const knownChatsRoot = useChatsRoot();
  const { showChatsSection, showSubagentSessions } = useSidebarRowDisplay();
  const projectDisplayMode = useSessionDisplayStore((state) => state.projectDisplayMode);
  const singleProjectId = useSessionDisplayStore((state) => state.singleProjectId);
  const setSingleProjectId = useSessionDisplayStore((state) => state.setSingleProjectId);
  const sidebarGrouping = useSessionDisplayStore(resolveSidebarGrouping);
  const keepWorkInPlace = useSessionDisplayStore((state) => state.keepWorkInPlace);
  const timeGrouping = sidebarGrouping === 'time';
  // The list by time is every project's works, so it overrides one-project
  // display; the choice comes back with grouping by project.
  const supportsSingleProjectMode = !isCapacitorApp();
  const singleProjectMode = supportsSingleProjectMode && projectDisplayMode === 'single' && !timeGrouping;
  const runIndex = React.useMemo(() => buildMultiRunIndex(
    collection.rootSessions,
    (session) => normalizePath(topology.worktreeMetadata.get(session.sessionId)?.projectDirectory ?? resolveGlobalSessionDirectory(session) ?? null),
  ), [collection.rootSessions, topology.worktreeMetadata]);
  const runMembershipRef = React.useRef<{ signature: string; map: ReadonlyMap<string, string> } | null>(null);
  const runKeyBySessionId = React.useMemo(() => {
    const signature = Array.from(runIndex.runKeyBySessionId, ([id, key]) => `${id}\u0000${key}`).sort().join('\u0001');
    if (runMembershipRef.current?.signature !== signature) {
      runMembershipRef.current = { signature, map: runIndex.runKeyBySessionId };
    }
    return runMembershipRef.current.map;
  }, [runIndex]);
  const { buildGroupedSessions, getGroupingSessions } = useSessionGrouping({
    homeDirectory: view.homeDirectory,
    worktreeMetadata: topology.worktreeMetadata,
    pinnedSessionIds: collection.pinnedSessionIds,
    sessionOrderRanks: collection.sessionOrderRanks,
    gitBranches: topology.gitBranches,
    sessionById: collection.sessionById,
    childrenMap: collection.childrenMap,
    nestedSessionIds: collection.nestedSessionIds,
    showSubagentSessions,
    sessionOwners: ownership.bySessionId,
    runKeyBySessionId,
  });
  const { getSessionsForProject, getArchivedSessionsForProject } = useProjectSessionLists({ ownership });
  const chatGroup = React.useMemo<SessionGroup | null>(() => {
    const chatsRoot = knownChatsRoot
      ?? collection.chatSessions.map((session) => getChatsRootFromDirectory(resolveGlobalSessionDirectory(session))).find(Boolean)
      ?? null;
    if (!chatsRoot) return null;
    const folderScopes = Array.from(new Set([
      chatsRoot,
      ...collection.chatSessions.map((session) => normalizePath(resolveGlobalSessionDirectory(session) ?? null)).filter(Boolean),
    ])).filter((directory): directory is string => Boolean(directory))
      .map((directory) => ({ scopeKey: directory, directory }));
    return {
      id: 'managed-chats',
      label: '',
      branch: null,
      description: null,
      isMain: true,
      worktree: null,
      directory: chatsRoot,
      folderScopeKey: chatsRoot,
      folderScopes,
      draftTarget: 'chat',
      sessions: collection.chatSessions
        .filter((session) => session.archivedAt === undefined && listedAsRoot(session, collection.nestedSessionIds, showSubagentSessions))
        .map((session) => buildActiveSessionNode(collection.childrenMap, session)),
    };
  }, [collection.chatSessions, collection.childrenMap, collection.nestedSessionIds, knownChatsRoot, showSubagentSessions]);
  const { projectSections, flatSectionsForRender } = useSessionSidebarSections({
    normalizedProjects: topology.projects,
    getSessionsForProject,
    getArchivedSessionsForProject,
    availableWorktreesByProject: topology.availableWorktreesByProject,
    projectRepoStatus: topology.projectRepoStatus,
    projectRootBranches: topology.projectRootBranches,
    gitBranches: topology.gitBranches,
    sessionOrderRanks: collection.sessionOrderRanks,
    lastRepoStatus: topology.lastRepoStatus,
    buildGroupedSessions,
    getGroupingSessions,
  });

  const childStores = useChildStoreManager();
  const source = view.useGroupedSections ? projectSections : flatSectionsForRender;
  const sectionsForSidebarRender = React.useMemo(() => view.showInlineArchived ? source : source.map((section) => (
    section.groups.some((group) => group.isArchivedBucket)
      ? { ...section, groups: section.groups.filter((group) => !group.isArchivedBucket) }
      : section
  )), [source, view.showInlineArchived]);
  const getFolderScopesForProject = React.useCallback((projectId: string) => {
    const section = flatSectionsForRender.find((entry) => entry.project.id === projectId);
    return section?.groups.find((group) => !group.isArchivedBucket)?.folderScopes ?? [];
  }, [flatSectionsForRender]);
  useArchivedAutoFolders({
    enabled: true,
    normalizedProjects: topology.projects,
    ownership,
    isSessionsLoading: view.isSessionsLoading,
    hasAuthoritativeGlobalSessions: collection.hasAuthoritativeGlobalSessions,
    isWorktreeTopologyLoading: view.isWorktreeTopologyLoading,
    unresolvedWorktreeProjectPaths: view.unresolvedWorktreeProjectPaths,
    foldersMap,
    createFolder,
    addSessionToFolder,
  });
  const sessionOrderIndex = React.useMemo(
    () => new Map(collection.orderedSessions.map((session, index) => [session.sessionId, index])),
    [collection.orderedSessions],
  );
  const [heldProjectOrder, setHeldProjectOrder] = React.useState<readonly string[] | null>(null);
  const shownProjectOrderRef = React.useRef<readonly string[]>([]);
  const holdsProjectOrder = view.projectSortOrder === 'recent';
  React.useEffect(() => {
    if (!holdsProjectOrder) setHeldProjectOrder(null);
  }, [holdsProjectOrder]);
  const orderedSectionsForRender = React.useMemo(() => {
    const ranked = rankByLatestActivity(sectionsForSidebarRender, view.projectSortOrder, (section) => section.project.id, ownership.sessionsByProject);
    return [...(heldProjectOrder && holdsProjectOrder ? holdOrder(ranked, heldProjectOrder, (section) => section.project.id) : ranked)];
  }, [heldProjectOrder, holdsProjectOrder, ownership.sessionsByProject, sectionsForSidebarRender, view.projectSortOrder]);
  React.useEffect(() => {
    shownProjectOrderRef.current = orderedSectionsForRender.map((section) => section.project.id);
  }, [orderedSectionsForRender]);
  const { groupStatusByKey, bootstrapSnapshot } = useSidebarGroupStatus({
    childStores,
    sections: orderedSectionsForRender,
    chatGroup,
    canGrantAccess: canRequestNativeDirectoryAccess(),
  });
  let selectedSingleProjectId: string | null = null;
  if (singleProjectMode) {
    if (projectSections.some((section) => section.project.id === singleProjectId)) {
      selectedSingleProjectId = singleProjectId;
    } else if (projectSections.some((section) => section.project.id === view.activeProjectId)) {
      selectedSingleProjectId = view.activeProjectId;
    } else {
      selectedSingleProjectId = projectSections[0]?.project.id ?? null;
    }
  }
  const folderAuthorityByOwner = React.useMemo(() => {
    void bootstrapSnapshot;
    const nextFolderAuthorityByOwner = new Map<string, { scopeKeys: readonly string[]; complete: boolean }>();
    for (const section of orderedSectionsForRender) {
      for (const group of section.groups) {
        const ownerKey = getGroupFolderOwnerKey(section.project.id, group);
        if (!ownerKey) continue;
        const scopes = getSessionFolderScopes(group);
        const current = nextFolderAuthorityByOwner.get(ownerKey);
        const scopeKeys = [...new Set([...(current?.scopeKeys ?? []), ...scopes.map((scope) => scope.scopeKey)])];
        const complete = collection.hasAuthoritativeGlobalSessions && scopes.every((scope) => {
          const directory = normalizePath(scope.directory);
          return !directory || childStores.getBootstrapState(directory) === 'complete';
        });
        nextFolderAuthorityByOwner.set(ownerKey, { scopeKeys, complete: (current?.complete ?? true) && complete });
      }
    }
    if (chatGroup) {
      const ownerKey = getSessionFolderOwnerKey(null, chatGroup.directory);
      if (ownerKey) nextFolderAuthorityByOwner.set(ownerKey, { scopeKeys: getSessionFolderScopes(chatGroup).map((scope) => scope.scopeKey), complete: collection.hasAuthoritativeGlobalSessions });
    }
    return nextFolderAuthorityByOwner;
  }, [bootstrapSnapshot, chatGroup, childStores, collection.hasAuthoritativeGlobalSessions, orderedSectionsForRender]);

  return {
    foldersMap, collapsedFolderIds, projectView, collection, ownership,
    showChatsSection, showSubagentSessions, setSingleProjectId, singleProjectMode,
    runIndex, chatGroup, projectSections, getFolderScopesForProject, sessionOrderIndex,
    setHeldProjectOrder, shownProjectOrderRef, holdsProjectOrder, orderedSectionsForRender,
    groupStatusByKey, selectedSingleProjectId, folderAuthorityByOwner,
    nestedSessionOwners, knownChatsRoot, keepWorkInPlace, timeGrouping, runKeyBySessionId,
  };
};
