import type { SessionGroupSectionProps } from './SessionGroupSection';
import type { SessionGroup, SessionNode } from '../types';
import { normalizePath } from '../utils';
import {
  nodeContainsSessionId,
  nodeHasPinnedMembershipChange,
  resolveMenuOpenSessionId,
} from '../sessions/sessionNodeItemUtils';

const groupContainsSessionId = (group: SessionGroup, sessionId: string | null): boolean => {
  if (!sessionId) return false;
  return group.sessions.some((node) => nodeContainsSessionId(node, sessionId));
};

const groupHasPinnedMembershipChange = (
  group: SessionGroup,
  prevPinnedSessionIds: Set<string>,
  nextPinnedSessionIds: Set<string>,
): boolean => {
  return group.sessions.some((node) => nodeHasPinnedMembershipChange(
    node,
    node,
    prevPinnedSessionIds,
    nextPinnedSessionIds,
    group.directory,
    group.directory,
  ));
};

const groupHasSessionOrderChange = (
  group: SessionGroup,
  prevSessionOrderIndex: Map<string, number>,
  nextSessionOrderIndex: Map<string, number>,
): boolean => {
  const visit = (node: SessionNode): boolean => {
    const sessionId = node.session.sessionId;
    if (prevSessionOrderIndex.get(sessionId) !== nextSessionOrderIndex.get(sessionId)) return true;
    return node.children.some(visit);
  };
  return group.sessions.some(visit);
};

const groupHasExpansionMembershipChange = (
  group: SessionGroup,
  prevExpandedParents: Set<string>,
  nextExpandedParents: Set<string>,
): boolean => {
  const bucketTag = group.isArchivedBucket ? 'archived' : 'active';
  const visit = (node: SessionNode): boolean => {
    const key = `project:${bucketTag}:${node.session.sessionId}`;
    if (prevExpandedParents.has(key) !== nextExpandedParents.has(key)) return true;
    return node.children.some(visit);
  };
  return group.sessions.some(visit);
};

export const areGroupPropsEqual = (prev: SessionGroupSectionProps, next: SessionGroupSectionProps): boolean => {
  if (prev.group !== next.group) return false;
  if (prev.groupKey !== next.groupKey) return false;
  if (prev.projectId !== next.projectId) return false;
  if (prev.hideGroupLabel !== next.hideGroupLabel) return false;
  if (prev.compactBodyPadding !== next.compactBodyPadding) return false;
  if (prev.visibleSessionCount !== next.visibleSessionCount) return false;
  if (prev.sessionBatchSize !== next.sessionBatchSize) return false;

  if (prev.collapsedGroups !== next.collapsedGroups
    && prev.collapsedGroups.has(prev.groupKey) !== next.collapsedGroups.has(next.groupKey)) {
    return false;
  }

  if (prev.pinnedSessionIds !== next.pinnedSessionIds
    && groupHasPinnedMembershipChange(next.group, prev.pinnedSessionIds, next.pinnedSessionIds)) {
    return false;
  }

  if (prev.sessionOrderIndex !== next.sessionOrderIndex
    && groupHasSessionOrderChange(next.group, prev.sessionOrderIndex, next.sessionOrderIndex)) {
    return false;
  }

  if (prev.expandedParents !== next.expandedParents
    && groupHasExpansionMembershipChange(next.group, prev.expandedParents, next.expandedParents)) {
    return false;
  }
  if (prev.editingId !== next.editingId
    && (groupContainsSessionId(next.group, prev.editingId) || groupContainsSessionId(next.group, next.editingId))) {
    return false;
  }
  if (prev.editingRowKey !== next.editingRowKey) return false;
  if (prev.editTitle !== next.editTitle && groupContainsSessionId(next.group, next.editingId)) return false;
  if (prev.openSidebarMenuKey !== next.openSidebarMenuKey) {
    const archived = next.group.isArchivedBucket === true;
    const previousMenuSessionId = resolveMenuOpenSessionId(next.group.sessions, prev.openSidebarMenuKey, 'project', archived);
    const nextMenuSessionId = resolveMenuOpenSessionId(next.group.sessions, next.openSidebarMenuKey, 'project', archived);
    if (previousMenuSessionId || nextMenuSessionId) return false;
  }
  if (prev.folderRename !== next.folderRename) {
    const scopes = next.group.folderScopes?.map((scope) => scope.scopeKey)
      ?? [next.group.folderScopeKey ?? normalizePath(next.group.directory ?? null)];
    if (scopes.includes(prev.folderRename?.scopeKey ?? null) || scopes.includes(next.folderRename?.scopeKey ?? null)) {
      return false;
    }
  }

  return (
    prev.hideDirectoryControls === next.hideDirectoryControls
    && prev.showMoreGroupSessions === next.showMoreGroupSessions
    && prev.resetGroupSessionLimit === next.resetGroupSessionLimit
    && prev.mobileVariant === next.mobileVariant
    && prev.alwaysShowActions === next.alwaysShowActions
    && prev.setActiveProjectIdOnly === next.setActiveProjectIdOnly
    && prev.setSessionSwitcherOpen === next.setSessionSwitcherOpen
    && prev.openNewSessionDraft === next.openNewSessionDraft
    && prev.onToggleCollapsedGroup === next.onToggleCollapsedGroup
    && prev.renderBody === next.renderBody
    && prev.setEditingId === next.setEditingId
    && prev.setEditingRowKey === next.setEditingRowKey
    && prev.setEditTitle === next.setEditTitle
    && prev.toggleParent === next.toggleParent
    && prev.setOpenSidebarMenuKey === next.setOpenSidebarMenuKey
    && prev.allowReselect === next.allowReselect
    && prev.onSessionSelected === next.onSessionSelected
    && prev.startFolderRename === next.startFolderRename
    && prev.startSessionWorktreeMenuLoad === next.startSessionWorktreeMenuLoad
    && prev.setFolderRenameDraft === next.setFolderRenameDraft
    && prev.clearFolderRename === next.clearFolderRename
  );
};
