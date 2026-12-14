import React from 'react';
import { useSidebarRemovalPending, useSidebarSessions } from '../sessions/pendingSidebarEdits';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import type { Session } from '@ohpichamber/agent-contract';
import { useLiveSessionsExcluding } from '@/sync/sync-context';
import {
  compareSessionsByLifecycleOrder,
  EMPTY_SESSION_ORDER_RANKS,
  orderSessionsByLifecycleScopes,
  useSessionOrderingStore,
} from '@/sync/session-ordering';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { usePinnedSessionIds } from '@/stores/useSessionPinnedStore';

import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { normalizePath } from '../utils';
import { isChatDirectoryPath } from '@/lib/chatDirectories';
import { isSubagentSession, resolveSessionNestingParentId } from '@/lib/sessionWorkLineage';
import type { GlobalSessionStructure } from '@/stores/globalSessionStructure';
import { countSyncPerformance } from '@/sync/performance-diagnostics';
import type { ProjectSortOrder } from '@/stores/useSessionDisplayStore';
import { haveSameSidebarHierarchy, haveSameSidebarStructure } from './sidebarStructureKey';
import { useSidebarReadsActivityTime } from './useSidebarReadsActivityTime';
import type { SessionNode } from '../types';
import type { NestedSessionAssociation } from '@/lib/worktrees/nestedSessionAssociation';

type ProjectSidebarActiveSessionsArgs = {
  globalActiveSessions: Session[];
  liveSessions: Session[];
  knownDirectories: Set<string>;
  nestedSessionOwners?: ReadonlyMap<string, NestedSessionAssociation>;
};

type SidebarSessionPartitions = {
  projectSessions: Session[];
  chatSessions: Session[];
};

const nestingParentResolver = (sessionById: ReadonlyMap<string, Session>) => (
  (session: Session): string | null => resolveSessionNestingParentId(session, (id) => sessionById.get(id))
);

export const partitionSidebarSessions = (
  sessions: readonly Session[],
): SidebarSessionPartitions => {
  const projectSessions: Session[] = [];
  const chatSessions: Session[] = [];
  for (const session of sessions) {
    if (isChatDirectoryPath(resolveGlobalSessionDirectory(session))) {
      chatSessions.push(session);
      continue;
    }
    projectSessions.push(session);
  }
  return { projectSessions, chatSessions };
};


const isKnownActiveSessionDirectory = (
  session: Session,
  knownDirectories: Set<string>,
): boolean => {
  const directory = normalizePath(resolveGlobalSessionDirectory(session));
  if (!directory) return false;
  if (knownDirectories.size === 0) return false;
  return knownDirectories.has(directory) || [...knownDirectories].some((root) => directory.startsWith(root.endsWith('/') ? root : `${root}/`));
};

const hasExactActiveAssociation = (
  session: Session,
  nestedSessionOwners: ReadonlyMap<string, NestedSessionAssociation> | undefined,
): boolean => {
  if (session.archivedAt !== undefined || session.parentSessionId) return false;
  const association = nestedSessionOwners?.get(session.sessionId);
  return Boolean(association && normalizePath(resolveGlobalSessionDirectory(session)) === normalizePath(association.directory));
};

const keepKnownSessionsWithDescendants = (
  sessions: readonly Session[],
  isKnown: (session: Session) => boolean,
  anchors: readonly Session[],
): Session[] => {
  const sessionById = new Map([...anchors, ...sessions].map((session) => [session.sessionId, session]));
  const nestingParentOf = nestingParentResolver(sessionById);
  const kept = new Map<string, boolean>(anchors.map((anchor) => [anchor.sessionId, true]));
  const keeps = (session: Session): boolean => {
    const cached = kept.get(session.sessionId);
    if (cached !== undefined) return cached;
    kept.set(session.sessionId, false);
    const parent = isKnown(session) ? null : sessionById.get(nestingParentOf(session) ?? '');
    const result = parent === null || Boolean(parent && keeps(parent));
    kept.set(session.sessionId, result);
    return result;
  };
  return sessions.filter(keeps);
};

export const projectSidebarActiveSessions = ({
  globalActiveSessions,
  liveSessions,
  knownDirectories,
  nestedSessionOwners,
}: ProjectSidebarActiveSessionsArgs): Session[] => {
  const sessions = [...globalActiveSessions];
  const knownIds = new Set(globalActiveSessions.map((session) => session.sessionId));
  const knownDirectoryKeys = new Set(knownDirectories);

  for (const session of liveSessions) {
    if (knownIds.has(session.sessionId)) continue;
    sessions.push(session);
  }

  const partition = partitionSidebarSessions(sessions);
  return keepKnownSessionsWithDescendants(
    partition.projectSessions,
    (session) => isKnownActiveSessionDirectory(session, knownDirectoryKeys)
      || hasExactActiveAssociation(session, nestedSessionOwners),
    partition.chatSessions,
  );
};

export const projectSidebarCollection = (args: ProjectSidebarActiveSessionsArgs): Session[] => {
  return projectSidebarActiveSessions(args);
};

const mergeSidebarSessionSources = (
  globalActiveSessions: readonly Session[],
  liveSessions: readonly Session[],
): Session[] => {
  const sessions = [...globalActiveSessions];
  const knownIds = new Set(globalActiveSessions.map((session) => session.sessionId));
  for (const session of liveSessions) {
    if (knownIds.has(session.sessionId)) continue;
    knownIds.add(session.sessionId);
    sessions.push(session);
  }
  return sessions;
};

export const getDescendantIds = (
  childrenMap: ReadonlyMap<string, readonly Session[]>,
  sessionId: string,
): string[] => {
  const descendants: string[] = [];
  const visited = new Set<string>([sessionId]);
  const visit = (parentId: string): void => {
    for (const child of childrenMap.get(parentId) ?? []) {
      if (visited.has(child.sessionId)) continue;
      visited.add(child.sessionId);
      descendants.push(child.sessionId);
      visit(child.sessionId);
    }
  };
  visit(sessionId);
  return descendants;
};

export const listedAsRoot = (
  session: Session,
  nestedSessionIds: ReadonlySet<string>,
  showSubagentSessions: boolean,
): boolean => !nestedSessionIds.has(session.sessionId) && (showSubagentSessions || !isSubagentSession(session));

export const buildActiveSessionNode = (
  childrenMap: ReadonlyMap<string, readonly Session[]>,
  session: Session,
): SessionNode => {
  const visited = new Set<string>([session.sessionId]);
  const build = (current: Session): SessionNode => ({
    session: current,
    children: (childrenMap.get(current.sessionId) ?? []).flatMap((child) => {
      if (child.archivedAt !== undefined || visited.has(child.sessionId)) return [];
      visited.add(child.sessionId);
      return [build(child)];
    }),
    worktree: null,
  });
  return build(session);
};

type SidebarSessionProjectionArgs = ProjectSidebarActiveSessionsArgs & {
  pinnedSessionIds: Set<string>;
  sessionOrderRanks: ReadonlyMap<string, number>;
};

type SidebarSessionStructureArgs = Omit<ProjectSidebarActiveSessionsArgs, 'globalActiveSessions'> & {
  globalActiveSessions?: readonly Session[];
  globalStructure?: GlobalSessionStructure;
};

const buildSidebarSessionStructure = ({
  globalActiveSessions,
  liveSessions,
  knownDirectories,
  nestedSessionOwners,
  globalStructure,
}: SidebarSessionStructureArgs) => {
  countSyncPerformance('sidebarStructureBuilds');
  const indexedGlobalSessions = globalActiveSessions ?? [];
  const visibleSessions = mergeSidebarSessionSources(indexedGlobalSessions, liveSessions);
  const partition = partitionSidebarSessions(visibleSessions);
  const knownDirectoryKeys = new Set(knownDirectories);
  const projectSessions = keepKnownSessionsWithDescendants(
    partition.projectSessions,
    (session) => isKnownActiveSessionDirectory(session, knownDirectoryKeys)
      || hasExactActiveAssociation(session, nestedSessionOwners),
    partition.chatSessions,
  );
  const sessions = [...projectSessions, ...partition.chatSessions];
  const sessionById = new Map(sessions.map((session) => [session.sessionId, session]));
  return {
    chatSessionIds: new Set(partition.chatSessions.map((session) => session.sessionId)),
    projectSessions,
    sessionById,
    sessions,
    hierarchy: globalStructure ? {
      rootIds: globalStructure.activeRootIds,
      childrenByParentId: globalStructure.activeChildrenByParentId,
    } : undefined,
  };
};

const EMPTY_PINNED_SESSION_IDS = new Set<string>();

const orderSidebarSessionStructure = (
  structure: ReturnType<typeof buildSidebarSessionStructure>,
  pinnedSessionIds: Set<string>,
  sessionOrderRanks: ReadonlyMap<string, number>,
) => {
  const orderedSessions = orderSessionsByLifecycleScopes(
    structure.sessions,
    pinnedSessionIds,
    sessionOrderRanks,
    structure.hierarchy,
  );
  const childrenMap = new Map<string, Session[]>();
  const nestingParentOf = nestingParentResolver(structure.sessionById);
  for (const session of orderedSessions) {
    const parentID = nestingParentOf(session);
    if (!parentID) continue;
    const siblings = childrenMap.get(parentID) ?? [];
    siblings.push(session);
    childrenMap.set(parentID, siblings);
  }
  for (const [parentSessionId, siblings] of childrenMap) {
    if (siblings.every((entry) => entry.parentSessionId === siblings[0]?.parentSessionId)) continue;
    const ranked = siblings.map((session) => ({
      session,
      sibling: session.parentSessionId === parentSessionId ? session : { ...session, parentSessionId },
    }));
    ranked.sort((a, b) => compareSessionsByLifecycleOrder(a.sibling, b.sibling, pinnedSessionIds, sessionOrderRanks));
    childrenMap.set(parentSessionId, ranked.map(({ session }) => session));
  }
  return {
    chatSessions: orderedSessions.filter((session) => structure.chatSessionIds.has(session.sessionId)),
    childrenMap,
    orderedSessions,
  };
};

type SidebarSessionProjection = {
  chatSessions: Session[];
  childrenMap: Map<string, Session[]>;
  orderedSessions: Session[];
  projectSessions: Session[];
  sessionById: Map<string, Session>;
};

export const buildSidebarSessionProjection = ({
  globalActiveSessions,
  liveSessions,
  knownDirectories,
  pinnedSessionIds,
  sessionOrderRanks,
  nestedSessionOwners,
}: SidebarSessionProjectionArgs): SidebarSessionProjection => {
  const structure = buildSidebarSessionStructure({
    globalActiveSessions,
    liveSessions,
    knownDirectories,
    nestedSessionOwners,
  });
  const ordering = orderSidebarSessionStructure(structure, pinnedSessionIds, sessionOrderRanks);
  const projectSessionIds = new Set(structure.projectSessions.map((session) => session.sessionId));
  return {
    ...ordering,
    projectSessions: ordering.orderedSessions.filter((session) => projectSessionIds.has(session.sessionId)),
    sessionById: structure.sessionById,
  };
};

type UseSessionProjectCollectionArgs = {
  knownDirectories: Set<string>;
  isVisible: boolean;
  searchActive: boolean;
  projectSortOrder: ProjectSortOrder;
};

const useStructurallyStableSessions = (sessions: Session[], readsActivityTime: boolean): Session[] => {
  const previousRef = React.useRef<{ sessions: Session[]; readsActivityTime: boolean } | null>(null);
  return React.useMemo(() => {
    const previous = previousRef.current;
    if (previous && previous.readsActivityTime === readsActivityTime && haveSameSidebarStructure(previous.sessions, sessions, readsActivityTime)) {
      countSyncPerformance('sidebarStructureReuses');
      return previous.sessions;
    }
    previousRef.current = { sessions, readsActivityTime };
    return sessions;
  }, [readsActivityTime, sessions]);
};

const useStableHierarchy = (structure: GlobalSessionStructure): GlobalSessionStructure => {
  const previousRef = React.useRef<GlobalSessionStructure | null>(null);
  return React.useMemo(() => {
    const previous = previousRef.current;
    if (previous && haveSameSidebarHierarchy(previous, structure)) return previous;
    previousRef.current = structure;
    return structure;
  }, [structure]);
};

// The collection owns the global-first/live-gap merge and lifecycle ordering.
// Selection state intentionally never enters this boundary: rows subscribe to
// active state themselves, leaving this projection referentially stable.
type UseSessionProjectCollectionResult = {
  archivedSessions: readonly Session[];
  childrenMap: Map<string, Session[]>;
  chatSessions: Session[];
  getDescendantIds: (sessionId: string, options: { includeArchived: boolean }) => string[];
  getTimeOrderedSessions: () => readonly Session[];
  hasAuthoritativeGlobalSessions: boolean;
  nestedSessionIds: Set<string>;
  orderedSessions: Session[];
  pinnedSessionIds: Set<string>;
  sessionOrderRanks: ReadonlyMap<string, number>;
  sessions: Session[];
  rootSessions: Session[];
  sessionById: Map<string, Session>;
};

export const useSessionProjectCollection = ({
  knownDirectories,
  isVisible,
  searchActive,
  projectSortOrder,
}: UseSessionProjectCollectionArgs): UseSessionProjectCollectionResult => {
  const readsActivityTime = useSidebarReadsActivityTime(searchActive, projectSortOrder);
  const nestedSessionOwners = useSessionWorktreeStore((state) => state.nestedSessionOwners);
  const storedActiveSessions = useStructurallyStableSessions(useGlobalSessionsStore((state) => state.activeSessions), readsActivityTime);
  const globalStructure = useStableHierarchy(useGlobalSessionsStore((state) => state.structure));
  const storedArchivedSessions = useGlobalSessionsStore((state) => state.archivedSessions);
  const globalActiveSessions = useSidebarSessions(storedActiveSessions);
  const rawArchivedSessions = useSidebarSessions(storedArchivedSessions);
  const removalPending = useSidebarRemovalPending();
  const archivedSessions = React.useMemo(() => {
    const known = new Set(knownDirectories);
    return rawArchivedSessions.filter((session) => (
      isChatDirectoryPath(resolveGlobalSessionDirectory(session)) || isKnownActiveSessionDirectory(session, known)
    ));
  }, [knownDirectories, rawArchivedSessions]);
  const hasAuthoritativeGlobalSessions = useGlobalSessionsStore((state) => state.status === 'ready') && !removalPending;
  const pinnedSessionIds = usePinnedSessionIds();
  const sessionOrderRanks = useSessionOrderingStore(React.useCallback(
    (state) => isVisible ? state.rankById : EMPTY_SESSION_ORDER_RANKS,
    [isVisible],
  ));
  const globalSessionIds = React.useMemo(
    () => new Set([...storedActiveSessions, ...storedArchivedSessions].map((session) => session.sessionId)),
    [storedActiveSessions, storedArchivedSessions],
  );
  const storedLiveGapSessions = useStructurallyStableSessions(useLiveSessionsExcluding(globalSessionIds), readsActivityTime);
  const liveGapSessions = useSidebarSessions(storedLiveGapSessions);
  const structure = React.useMemo(() => buildSidebarSessionStructure({
    globalActiveSessions,
    globalStructure,
    liveSessions: liveGapSessions,
    knownDirectories,
    nestedSessionOwners,
  }), [globalActiveSessions, globalStructure, knownDirectories, liveGapSessions, nestedSessionOwners]);
  const ordering = React.useMemo(
    () => orderSidebarSessionStructure(structure, pinnedSessionIds, sessionOrderRanks),
    [pinnedSessionIds, sessionOrderRanks, structure],
  );
  const { chatSessions, orderedSessions } = ordering;
  const getTimeOrderedSessions = React.useMemo(() => {
    let cached: Session[] | null = null;
    return (): readonly Session[] => {
      if (pinnedSessionIds.size === 0) return orderedSessions;
      cached ??= orderSidebarSessionStructure(structure, EMPTY_PINNED_SESSION_IDS, sessionOrderRanks).orderedSessions;
      return cached;
    };
  }, [orderedSessions, pinnedSessionIds, sessionOrderRanks, structure]);
  const sessionById = React.useMemo(() => new Map(
    [...structure.sessions, ...archivedSessions].map((session) => [session.sessionId, session]),
  ), [archivedSessions, structure.sessions]);
  const childrenMap = React.useMemo(() => {
    const children = new Map(ordering.childrenMap);
    for (const session of archivedSessions) {
      const parentID = session.parentSessionId;
      if (!parentID) continue;
      const siblings = children.get(parentID) ?? [];
      siblings.push(session);
      children.set(parentID, siblings);
    }
    return children;
  }, [archivedSessions, ordering.childrenMap]);
  const nestedSessionIds = React.useMemo(() => {
    const nested = new Set<string>();
    for (const [parentId, children] of childrenMap) {
      if (!sessionById.has(parentId)) continue;
      for (const child of children) nested.add(child.sessionId);
    }
    return nested;
  }, [childrenMap, sessionById]);
  const projectSessionIds = React.useMemo(
    () => new Set(structure.projectSessions.map((session) => session.sessionId)),
    [structure.projectSessions],
  );
  const sessions = React.useMemo(
    () => orderedSessions.filter((session) => projectSessionIds.has(session.sessionId)),
    [orderedSessions, projectSessionIds],
  );
  const rootSessions = React.useMemo(
    () => sessions.filter((session) => !nestedSessionIds.has(session.sessionId)),
    [nestedSessionIds, sessions],
  );
  const getDescendantIdsForAction = React.useCallback(
    (sessionId: string, options: { includeArchived: boolean }) => getDescendantIds(childrenMap, sessionId)
      .filter((id) => options.includeArchived || sessionById.get(id)?.archivedAt === undefined),
    [childrenMap, sessionById],
  );

  return {
    archivedSessions,
    childrenMap,
    chatSessions,
    getDescendantIds: getDescendantIdsForAction,
    hasAuthoritativeGlobalSessions,
    nestedSessionIds,
    orderedSessions,
    getTimeOrderedSessions,
    pinnedSessionIds,
    sessionOrderRanks,
    sessions,
    rootSessions,
    sessionById,
  };
};
