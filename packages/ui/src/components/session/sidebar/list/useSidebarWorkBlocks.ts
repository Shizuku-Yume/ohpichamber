import { useClosePinnedWork } from '../works/useClosePinnedWork';
import React from 'react';
import type { Session } from '@ohpichamber/agent-contract';
import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { buildActiveSessionNode, listedAsRoot } from './sessionCollection';
import { isPathWithinProject, normalizePath } from '../utils';
import { isWorkExpanded } from '../projects/useSessionProjectViewState';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { isChatDirectoryPath } from '@/lib/chatDirectories';
import { deriveTimelineActivityItems, matchZoneSessionsForSidebarQuery, pruneSessionTreeForSidebarQuery } from '../recent/activitySections';
import { resolveSidebarSessionLocations } from '../recent/sessionLocation';
import { type SessionSidebarBlock, type SessionSidebarTimelineEntry, type SessionSidebarWorkEntry } from '../sessionSidebarRowModel';
import { resolveSidebarSectionMembership, resolveVisibleSidebarSections } from '../sections/sectionMembership';
import { useSidebarPages } from '../pages/useSidebarPages';
import { buildSidebarWorkFacts } from '../sections/workFacts';
import { useSidebarClocks, useSidebarLiveFacts, useSidebarPlanSessions } from '../sections/useSidebarLiveFacts';
import { useSidebarSectionsUiStore } from '../sections/sectionActions';
import { DEFAULT_PIN_LIST, sidebarSectionReadsLiveState, sidebarSectionReadsPlans, type SidebarWorkFacts } from '@/lib/sidebarSections';
import { useRemovingWorktreePaths } from '@/lib/worktrees/worktreeRemovalState';
import { buildSessionRootIndex, buildSidebarWorkIndex, selectInWorkSessions, buildWorktreeArchiveAnchors, isFiledInFolder, isGroupWork, orderInWorkWorks, orderSidebarWorks, type SidebarFolderMembership, type SidebarWorkRef } from '../works/sidebarWorks';
import { buildTimelineEntries } from './timelineEntries';
import { getSessionLifecycleOrderValue } from '@/sync/session-ordering';
import { useSessionDraftsStore, type SessionDraft } from '@/stores/useSessionDraftsStore';
import { useUIStore } from '@/stores/useUIStore';
import { getSessionPinList, isSessionPinned } from '@/lib/sessionPins';
import type { SessionProjectCollectionProps } from './sessionProjectCollectionProps';
import type { useSidebarProjectGroups } from './useSidebarProjectGroups';

const EMPTY_ZONE_ITEMS: ReturnType<typeof deriveTimelineActivityItems> = [];
const EMPTY_WORK_ENTRIES: readonly SessionSidebarWorkEntry[] = [];
const EMPTY_IDS: ReadonlySet<string> = new Set();
const NO_DRAFTS: readonly SessionDraft[] = [];
const NO_PLAN_PROJECTS: readonly { id: string; path: string }[] = [];
type ZoneWorks = { pinned: readonly Session[]; pinnedWorktrees: readonly SidebarWorkRef[]; work: readonly SidebarWorkRef[] };
const EMPTY_ZONE_WORKS: ZoneWorks = { pinned: [], pinnedWorktrees: [], work: [] };

export const useSidebarWorkBlocks = (
  topology: SessionProjectCollectionProps['topology'],
  view: SessionProjectCollectionProps['view'],
  groups: ReturnType<typeof useSidebarProjectGroups>,
  { toggleGroup, toggleWork }: SessionProjectCollectionProps['actions']['projectViewActions'],
) => {
  const {
    foldersMap, projectView, collection, ownership, showChatsSection,
    showSubagentSessions, keepWorkInPlace, timeGrouping, runKeyBySessionId, projectSections,
  } = groups;
  const sessionWorkEnabled = useUIStore((state) => state.sessionWorkEnabled);
  const showWorkSection = useSessionDisplayStore((state) => state.showWorkSection);
  const showPinnedSection = useSessionDisplayStore((state) => state.showPinnedSection);
  const keepPinnedInPlace = useSessionDisplayStore((state) => state.keepPinnedInPlace);
  const pinnedInWork = useSessionDisplayStore((state) => state.pinnedInWork);
  const detailedZoneRows = useSessionDisplayStore((state) => state.detailedZoneRows);
  const savedSections = useSessionDisplayStore((state) => state.sections);
  const hiddenSections = useSessionDisplayStore((state) => state.hiddenSections);
  const sectionDraft = useSidebarSectionsUiStore((state) => state.draft);
  const sectionDraftIsNew = useSidebarSectionsUiStore((state) => state.draftIsNew);
  const listsPages = !view.mobileVariant;
  const sidebarPages = useSidebarPages(listsPages);
  const visibleSections = React.useMemo(() => resolveVisibleSidebarSections({
    sections: savedSections,
    hiddenSections,
    draft: sectionDraft,
    draftIsNew: sectionDraftIsNew,
    show: { chats: showChatsSection, pinned: showPinnedSection, work: sessionWorkEnabled && showWorkSection },
    keepWorkInPlace,
    keepPinnedInPlace,
    pages: listsPages,
    customSections: true,
  }), [hiddenSections, keepWorkInPlace, keepPinnedInPlace, listsPages, savedSections, sectionDraft, sectionDraftIsNew, sessionWorkEnabled, showChatsSection, showPinnedSection, showWorkSection]);
  const showPinned = visibleSections.some((section) => section.kind === 'pinned');
  const showWork = visibleSections.some((section) => section.kind === 'work');
  const customTimeSections = visibleSections.some((section) => section.kind === 'custom' && section.section.grouping === 'time');
  const customPinSections = visibleSections.some((section) => section.kind === 'custom' && section.section.grouping === 'time' && section.section.filter.pins.length > 0);
  const liveFacts = useSidebarLiveFacts(view.isVisible && visibleSections.some((section) => (
    section.kind === 'custom' && section.section.grouping === 'time' && sidebarSectionReadsLiveState(section.section.filter)
  )));
  const planProjectIds = React.useMemo(() => {
    if (!view.isVisible) return null;
    const ids = new Set<string>();
    for (const section of visibleSections) {
      if (section.kind !== 'custom' || section.section.grouping !== 'time' || !sidebarSectionReadsPlans(section.section.filter)) continue;
      const named = section.section.filter.projectIds;
      if (named.length === 0) return 'all';
      named.forEach((id) => ids.add(id));
    }
    return ids.size > 0 ? ids : null;
  }, [view.isVisible, visibleSections]);
  const planProjects = React.useMemo(() => {
    if (!planProjectIds) return NO_PLAN_PROJECTS;
    return topology.projects.filter((project) => planProjectIds === 'all' || planProjectIds.has(project.id));
  }, [planProjectIds, topology.projects]);
  const planSessionIds = useSidebarPlanSessions(planProjects);
  const { activityFilterNow, timelineTodayStart } = useSidebarClocks(view.isVisible, timeGrouping, visibleSections.some((section) => (
    section.kind === 'custom' && section.section.grouping === 'time' && section.section.filter.activity !== 'any'
  )));
  const workIndex = React.useMemo(() => buildSidebarWorkIndex(projectSections), [projectSections]);
  const worktreeArchive = React.useMemo(() => buildWorktreeArchiveAnchors({
    groupWorks: workIndex.groupWorks,
    archivedSessions: collection.archivedSessions,
    orderedSessions: collection.orderedSessions,
    orderValueOf: (session) => getSessionLifecycleOrderValue(session, collection.sessionOrderRanks),
    isPinned: (session) => isSessionPinned(collection.pinnedSessionIds, resolveGlobalSessionDirectory(session), session.sessionId),
    isTopLevel: (session) => !collection.nestedSessionIds.has(session.sessionId),
  }), [collection.archivedSessions, collection.nestedSessionIds, collection.orderedSessions, collection.pinnedSessionIds, collection.sessionOrderRanks, workIndex]);
  const sessionRootIndex = React.useMemo(
    () => buildSessionRootIndex(collection.rootSessions, collection.childrenMap),
    [collection.childrenMap, collection.rootSessions],
  );
  const storedDrafts = useSessionDraftsStore((state) => (state.runtimeKey === getRuntimeKey() ? state.drafts : NO_DRAFTS));
  const openDraftDirectory = useSessionUIStore((state) => (
    !state.currentSessionId && state.newSessionDraft.open && state.newSessionDraft.target === 'project'
      ? normalizePath(state.newSessionDraft.directoryOverride ?? null)
      : null
  ));
  const draftPlacement = React.useMemo(() => {
    const byGroupKey = new Map<string, SessionDraft[]>();
    const rootDrafts: Array<{ draft: SessionDraft; projectId: string }> = [];
    const drafts = [...storedDrafts].sort((left, right) => right.updatedAt - left.updatedAt);
    for (const draft of drafts) {
      const directory = normalizePath(draft.directory);
      if (!directory) continue;
      const section = projectSections.find((entry) => entry.project.id === draft.projectId)
        ?? projectSections
          .filter((entry) => isPathWithinProject(directory, entry.project.normalizedPath))
          .sort((left, right) => right.project.normalizedPath.length - left.project.normalizedPath.length)[0];
      if (!section) continue;
      const worktreeGroup = section.groups.find((group) => isGroupWork(group) && isPathWithinProject(directory, group.directory));
      const group = worktreeGroup ?? section.groups.find((entry) => entry.isMain);
      if (!group) continue;
      const groupKey = `${section.project.id}:${group.id}`;
      byGroupKey.set(groupKey, [...(byGroupKey.get(groupKey) ?? []), draft]);
      if (!worktreeGroup) rootDrafts.push({ draft, projectId: section.project.id });
    }
    return { byGroupKey, rootDrafts };
  }, [projectSections, storedDrafts]);
  const removingWorktreePaths = useRemovingWorktreePaths();
  const lastWorkKeysRef = React.useRef<readonly string[]>([]);
  const isPinnedWork = React.useCallback((ref: SidebarWorkRef): boolean => {
    if (ref.kind === 'group') return ref.group.worktree?.pinnedAt !== undefined;
    const root = collection.sessionById.get(ref.rootSessionId);
    return Boolean(root && isSessionPinned(collection.pinnedSessionIds, resolveGlobalSessionDirectory(root), root.sessionId));
  }, [collection.pinnedSessionIds, collection.sessionById]);
  useClosePinnedWork({ orderedSessions: collection.orderedSessions, pinnedSessionIds: collection.pinnedSessionIds, sessionRootIndex, workIndex, isPinnedWork });
  const sectionCandidates = React.useMemo(() => {
    const sessionRef = (session: Session): SidebarWorkRef => {
      const chat = isChatDirectoryPath(resolveGlobalSessionDirectory(session));
      const ref = chat ? undefined : workIndex.bySessionId.get(session.sessionId);
      return ref?.kind === 'session' && ref.rootSessionId === session.sessionId
        ? ref
        : { kind: 'session', key: `session:${session.sessionId}`, projectId: chat ? null : ownership.bySessionId.get(session.sessionId)?.projectId ?? null, rootSessionId: session.sessionId, chat };
    };
    const isPinnedRoot = (session: Session): boolean => (
      session.archivedAt === undefined
      && listedAsRoot(session, collection.nestedSessionIds, showSubagentSessions)
      && isSessionPinned(collection.pinnedSessionIds, resolveGlobalSessionDirectory(session), session.sessionId)
    );
    const pinnedSessions = showPinned
      ? collection.orderedSessions.filter((session) => {
        if (!isPinnedRoot(session)) return false;
        const pinList = getSessionPinList(session);
        return pinList === DEFAULT_PIN_LIST || (pinList === null && !isChatDirectoryPath(resolveGlobalSessionDirectory(session)));
      })
      : [];
    const pinnedWorktrees = showPinned
      ? workIndex.groupWorks
        .filter((ref) => ref.group.worktree?.pinnedAt !== undefined && (ref.group.worktree.pinList ?? DEFAULT_PIN_LIST) === DEFAULT_PIN_LIST)
        .sort((left, right) => (right.group.worktree?.pinnedAt ?? 0) - (left.group.worktree?.pinnedAt ?? 0))
      : [];
    const work = showWork
      ? orderInWorkWorks(collection.orderedSessions, workIndex, sessionRootIndex, isChatDirectoryPath).filter((ref) => pinnedInWork || !isPinnedWork(ref))
      : [];
    const begun = showWork
      ? workIndex.groupWorks.filter((ref) => ref.group.sessions.length === 0 && (pinnedInWork || !isPinnedWork(ref)) && !work.some((entry) => entry.key === ref.key) && (
        draftPlacement.byGroupKey.has(ref.key)
        || Boolean(openDraftDirectory && isPathWithinProject(openDraftDirectory, normalizePath(ref.group.directory ?? null)))
      ))
      : [];
    const listed = [...begun, ...work];
    if (showWork && removingWorktreePaths.size > 0) {
      const listedKeys = new Set(listed.map((ref) => ref.key));
      lastWorkKeysRef.current.forEach((key, index) => {
        if (listedKeys.has(key)) return;
        const ref = workIndex.groupWorks.find((entry) => entry.key === key);
        const path = normalizePath(ref?.group.directory ?? null);
        if (ref && path && removingWorktreePaths.has(path)) listed.splice(Math.min(index, listed.length), 0, ref);
      });
    }
    let all: SidebarWorkRef[] = [];
    if (customTimeSections) {
      all = orderSidebarWorks(collection.orderedSessions, workIndex, (session) => (
        session.archivedAt === undefined && (!isChatDirectoryPath(resolveGlobalSessionDirectory(session)) || (customPinSections && isPinnedRoot(session)))
      ), worktreeArchive.anchors, (session) => isChatDirectoryPath(resolveGlobalSessionDirectory(session)) ? sessionRef(session) : undefined);
      const seen = new Set(all.map((ref) => ref.key));
      const unstarted = workIndex.groupWorks.filter((ref) => !seen.has(ref.key));
      all = [...unstarted, ...all];
    }
    return { pinned: [...pinnedSessions.map(sessionRef), ...pinnedWorktrees], work: listed, all };
  }, [collection.orderedSessions, collection.pinnedSessionIds, customPinSections, customTimeSections, draftPlacement, isPinnedWork, openDraftDirectory, ownership.bySessionId, collection.nestedSessionIds, pinnedInWork, removingWorktreePaths, sessionRootIndex, showPinned, showSubagentSessions, showWork, workIndex, worktreeArchive]);
  const projectIds = React.useMemo(() => new Set(projectSections.map((section) => section.project.id)), [projectSections]);
  const folderByMember = React.useMemo(() => {
    const byMember = new Map<string, SidebarFolderMembership>();
    for (const project of topology.projects) {
      for (const folder of foldersMap[project.normalizedPath] ?? []) {
        for (const memberId of folder.sessionIds) byMember.set(memberId, { folderId: folder.id, projectId: project.id });
      }
    }
    return byMember;
  }, [foldersMap, topology.projects]);
  const membership = React.useMemo(() => {
    const context = { sessionById: collection.sessionById, childrenMap: collection.childrenMap, runKeyBySessionId, live: liveFacts, planSessionIds, folderByMember };
    const factsByKey = new Map<string, SidebarWorkFacts>();
    return resolveSidebarSectionMembership({
      sections: visibleSections,
      pinned: sectionCandidates.pinned,
      work: sectionCandidates.work,
      isPinned: isPinnedWork,
      all: sectionCandidates.all,
      projectIds,
      factsOf: (ref) => {
        const cached = factsByKey.get(ref.key);
        if (cached) return cached;
        const facts = buildSidebarWorkFacts(ref, context);
        factsByKey.set(ref.key, facts);
        return facts;
      },
      now: Math.max(activityFilterNow, Date.now()),
    });
  }, [activityFilterNow, collection.childrenMap, collection.sessionById, folderByMember, isPinnedWork, liveFacts, planSessionIds, projectIds, runKeyBySessionId, sectionCandidates, visibleSections]);
  React.useEffect(() => {
    if (!sectionDraft) return;
    const count = sectionDraft.grouping === 'project'
      ? membership.projectGroups.get(sectionDraft.id)?.length ?? 0
      : membership.custom.get(sectionDraft.id)?.length ?? 0;
    if (useSidebarSectionsUiStore.getState().draftMatchCount !== count) useSidebarSectionsUiStore.setState({ draftMatchCount: count });
  }, [membership, sectionDraft]);
  const zoneWorks = React.useMemo((): ZoneWorks => {
    const pinned = membership.pinned.flatMap((ref) => {
      if (ref.kind !== 'session') return [];
      const session = collection.sessionById.get(ref.rootSessionId);
      return session ? [session] : [];
    });
    const pinnedWorktrees = membership.pinned.filter((ref) => ref.kind === 'group');
    if (pinned.length === 0 && pinnedWorktrees.length === 0 && membership.work.length === 0) return EMPTY_ZONE_WORKS;
    return { pinned, pinnedWorktrees, work: membership.work };
  }, [collection.sessionById, membership]);
  React.useEffect(() => {
    lastWorkKeysRef.current = sectionCandidates.work.map((ref) => ref.key);
  }, [sectionCandidates]);
  const worktreeWorkKeys = React.useMemo(() => new Set(workIndex.groupWorks.map((ref) => ref.key)), [workIndex]);
  const collapsedGroups = React.useMemo(() => {
    if (worktreeWorkKeys.size === 0) return projectView.collapsedGroups;
    const next = new Set(projectView.collapsedGroups);
    for (const key of worktreeWorkKeys) {
      if (isWorkExpanded(projectView.workExpansion, key)) next.delete(key);
      else next.add(key);
    }
    return next;
  }, [projectView.collapsedGroups, projectView.workExpansion, worktreeWorkKeys]);
  const toggleGroupOrWork = React.useCallback((key: string) => {
    if (worktreeWorkKeys.has(key)) toggleWork(key);
    else toggleGroup(key);
  }, [toggleGroup, toggleWork, worktreeWorkKeys]);
  const workSessions = React.useMemo(
    () => selectInWorkSessions(zoneWorks.work, collection.orderedSessions, workIndex, sessionRootIndex, isChatDirectoryPath),
    [collection.orderedSessions, sessionRootIndex, workIndex, zoneWorks.work],
  );
  const zoneSearchQuery = view.hasSessionSearchQuery ? view.searchText.trim().toLowerCase() : '';
  const buildZoneItems = React.useCallback((zone: readonly Session[]) => {
    if (zone.length === 0) return EMPTY_ZONE_ITEMS;
    const locations = resolveSidebarSessionLocations({
      sessions: zone.filter((session) => !isChatDirectoryPath(resolveGlobalSessionDirectory(session))),
      projects: topology.projects,
      ownerBySessionId: ownership.bySessionId,
      availableWorktreesByProject: topology.availableWorktreesByProject,
      gitBranches: topology.gitBranches,
      homeDirectory: view.homeDirectory,
      rootBranchByProjectId: topology.projectRootBranches,
      hideBranchMatchingProjectLabel: false,
    });
    const query = zoneSearchQuery;
    const trees = new Map(zone.map((session) => [session.sessionId, buildActiveSessionNode(collection.childrenMap, session)]));
    const nodes = new Map(zone.map((session) => {
      const tree = trees.get(session.sessionId) ?? buildActiveSessionNode(collection.childrenMap, session);
      const worktree = locations.get(session.sessionId)?.worktree ?? null;
      // Zone rows open to what is nested under them, like the project tree,
      // and a search shows the branches that lead to a match.
      const shown = query ? pruneSessionTreeForSidebarQuery(tree, query) ?? tree : tree;
      return [session.sessionId, { ...shown, worktree }];
    }));
    const matched = matchZoneSessionsForSidebarQuery(
      zone,
      (session) => trees.get(session.sessionId) ?? buildActiveSessionNode(collection.childrenMap, session),
      query,
      'tree',
    );
    const items = deriveTimelineActivityItems({
      sessions: matched.sessions,
      getSessionLocation: (sessionId) => locations.get(sessionId) ?? null,
      getSessionNode: (session) => nodes.get(session.sessionId) ?? buildActiveSessionNode(collection.childrenMap, session),
      query: '',
    });
    // The search count comes from the match: the project subtracts every
    // match in a tree that moved here. A row works its badges out from its
    // own expansion.
    return items.map((item) => ({
      ...item,
      searchMatchCount: matched.matchCountById.get(item.node.session.sessionId),
    }));
  }, [collection.childrenMap, ownership.bySessionId, topology.availableWorktreesByProject, topology.gitBranches, topology.projectRootBranches, topology.projects, view.homeDirectory, zoneSearchQuery]);
  // Works as the row model lists them: a session work's row from the zone
  // items (search may have left it out), a worktree work as its group.
  const toWorkEntries = React.useCallback((refs: readonly SidebarWorkRef[]): readonly SessionSidebarWorkEntry[] => {
    if (refs.length === 0) return EMPTY_WORK_ENTRIES;
    const roots = refs.flatMap((ref) => {
      if (ref.kind !== 'session') return [];
      const session = collection.sessionById.get(ref.rootSessionId);
      return session ? [session] : [];
    });
    const itemById = new Map(buildZoneItems(roots).map((item) => [item.node.session.sessionId, item]));
    return refs.flatMap((ref): SessionSidebarWorkEntry[] => {
      if (ref.kind === 'group') return [{ kind: 'group', groupKey: ref.key, projectId: ref.projectId, group: ref.group }];
      const item = itemById.get(ref.rootSessionId);
      return item ? [{ kind: 'session', item }] : [];
    });
  }, [buildZoneItems, collection.sessionById]);
  const pinnedItems = React.useMemo(() => buildZoneItems(zoneWorks.pinned), [buildZoneItems, zoneWorks.pinned]);
  const pinnedWorktreeEntries = React.useMemo(() => toWorkEntries(zoneWorks.pinnedWorktrees), [toWorkEntries, zoneWorks.pinnedWorktrees]);
  const workEntries = React.useMemo(() => toWorkEntries(zoneWorks.work), [toWorkEntries, zoneWorks.work]);
  const customEntries = React.useMemo(() => new Map(
    [...membership.custom].map(([id, refs]) => [id, toWorkEntries(refs)] as const),
  ), [membership.custom, toWorkEntries]);
  const timeEntries = React.useMemo((): readonly SessionSidebarTimelineEntry[] | null => {
    if (!timeGrouping) return null;
    const listedKeys = new Set([...zoneWorks.work.filter((ref) => !isPinnedWork(ref)), ...zoneWorks.pinnedWorktrees].map((ref) => ref.key));
    for (const session of zoneWorks.pinned) listedKeys.add(`session:${session.sessionId}`);
    for (const key of membership.claimedKeys) listedKeys.add(key);
    // A search lists each match once, in the first section that shows it.
    if (view.hasSessionSearchQuery) for (const refs of membership.custom.values()) for (const ref of refs) listedKeys.add(ref.key);
    const inClaimedProject = (projectId: string | null): boolean => projectId !== null && membership.claimedProjectIds.has(projectId);
    return buildTimelineEntries({
      orderedSessions: collection.orderedSessions,
      workIndex,
      archive: worktreeArchive,
      include: (session) => session.archivedAt === undefined && !isChatDirectoryPath(resolveGlobalSessionDirectory(session)),
      isExcluded: (ref) => listedKeys.has(ref.key) || inClaimedProject(ref.projectId) || isFiledInFolder(ref, folderByMember),
      orderValueOf: (session) => getSessionLifecycleOrderValue(session, collection.sessionOrderRanks),
      isPinned: (session) => isSessionPinned(collection.pinnedSessionIds, resolveGlobalSessionDirectory(session), session.sessionId),
      rootDrafts: draftPlacement.rootDrafts.filter(({ projectId }) => !inClaimedProject(projectId)),
      toWorkEntries,
    });
  }, [collection.orderedSessions, collection.pinnedSessionIds, collection.sessionOrderRanks, draftPlacement, folderByMember, isPinnedWork, membership.claimedKeys, membership.claimedProjectIds, membership.custom, timeGrouping, toWorkEntries, view.hasSessionSearchQuery, workIndex, worktreeArchive, zoneWorks]);
  const { movedSessionIds, movedGroupKeys } = React.useMemo(() => {
    const sessionIds: string[] = [];
    const groupKeys: string[] = [];
    const refs = [...sectionCandidates.pinned, ...sectionCandidates.work, ...sectionCandidates.all];
    const seen = new Set<string>();
    for (const ref of refs) {
      if (seen.has(ref.key) || !membership.claimedKeys.has(ref.key)) continue;
      seen.add(ref.key);
      if (ref.kind === 'session') sessionIds.push(ref.rootSessionId);
      else groupKeys.push(ref.key);
    }
    return {
      movedSessionIds: sessionIds.length > 0 ? new Set(sessionIds) : EMPTY_IDS,
      movedGroupKeys: groupKeys.length > 0 ? new Set(groupKeys) : EMPTY_IDS,
    };
  }, [membership.claimedKeys, sectionCandidates]);
  const pageStates = React.useMemo(() => sidebarPages.map((page) => ({ id: page.id, open: page.open })), [sidebarPages]);
  const sidebarBlocks = React.useMemo((): readonly SessionSidebarBlock[] => visibleSections.map((section): SessionSidebarBlock => {
    switch (section.kind) {
      case 'pages':
        return { kind: 'pages', pages: pageStates };
      case 'chats':
      case 'pinned':
        return { kind: section.kind };
      case 'work':
        return { kind: 'work' };
      case 'projects':
        return { kind: 'projects', excludedProjectIds: membership.claimedProjectIds };
      case 'custom': {
        const { section: definition, preview } = section;
        return definition.grouping === 'project'
          ? { kind: 'project-group', id: definition.id, name: definition.name, projectIds: membership.projectGroups.get(definition.id) ?? [], hideWhenEmpty: definition.hideWhenEmpty, preview }
          : { kind: 'custom', id: definition.id, name: definition.name, entries: customEntries.get(definition.id) ?? EMPTY_WORK_ENTRIES, hideWhenEmpty: definition.hideWhenEmpty, preview };
      }
    }
  }), [customEntries, membership.claimedProjectIds, membership.projectGroups, pageStates, visibleSections]);

  return {
    detailedZoneRows, visibleSections, timelineTodayStart, worktreeArchive, draftPlacement,
    collapsedGroups, toggleGroupOrWork, workSessions, pinnedItems, pinnedWorktreeEntries,
    workEntries, timeEntries, movedSessionIds, movedGroupKeys, sidebarBlocks,
    workIndex, folderByMember, customEntries,
  };
};
