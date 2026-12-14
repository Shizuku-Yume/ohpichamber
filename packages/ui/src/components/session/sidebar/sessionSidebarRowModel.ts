import type { Session } from '@ohpichamber/agent-contract';
import type { SessionFolder, SessionFoldersMap } from '@/stores/useSessionFoldersStore';
import type { SessionGroup, SessionNode } from './types';
import type { ProjectSection } from './projects/sessionProjectRender';
import { buildGroupRenderDescriptors } from './projects/sessionProjectRender';
import type { BlockingBadgeSessionScope } from './sessions/sessionNodeItemUtils';
import { getSessionFolderScopes } from './sessions/sessionFolderIdentity';
import type { SessionRowOrderEntry, SessionRowOrderWork } from './sessions/sessionRowOrder';
import { computeSessionTreeGuides, type SessionTreeGuide } from './sessions/sessionTreeGeometry';
import type { MultiRunIndex, MultiRunSummary } from '@/lib/multirun/runs';
import { isGroupWork } from './works/sidebarWorks';
import type { SessionDraft } from '@/stores/useSessionDraftsStore';
import type { DirectoryOwner } from './sessions/sessionOwnership';
import type { ConversationResult } from '@/hooks/useConversationSearch';
import { conversationContextFromLocation, type ConversationResultContext, type ConversationResultProject } from '@/components/search/conversationResultContext';
import type { SidebarSessionLocation } from './recent/sessionLocation';
import { splitTimelineDays, type TimelineActivity, type TimelineDay } from './timelineDates';
import { gatherRunMembers } from './sessionSidebarZoneRuns';
import { createSessionTreeRows, SECTION_HEADER_ESTIMATE, SESSION_ESTIMATE, STATUS_ESTIMATE } from './sessionSidebarTreeRows';
import { createSessionGroupRows, EMPTY_FOLDERS, PROJECT_PLACEMENT, type WorktreeInFolder } from './sessionSidebarGroupRows';
import { createSessionActivityRows, sidebarSectionActivityKey } from './sessionSidebarActivityRows';

export { isMultiLineTimelineContext, runExpansionKey, sessionExpansionKey } from './sessionSidebarTreeRows';
export { isPinnedZoneRowKey, sidebarSectionActivityKey } from './sessionSidebarActivityRows';

export type SessionSidebarActivityItem = {
  node: SessionNode;
  blockingBadgeSessionScopes?: readonly BlockingBadgeSessionScope[];
  projectId: string | null;
  groupDirectory: string | null;
  secondaryMeta: { projectLabel?: string | null; branchLabel?: string | null } | null;
  getSecondaryMeta?: (sessionId: string) => SessionSidebarActivityItem['secondaryMeta'];
};

export type SessionSidebarWorkEntry =
  | { kind: 'session'; item: SessionSidebarActivityItem }
  | { kind: 'group'; groupKey: string; projectId: string; group: SessionGroup }
  | { kind: 'draft'; draft: SessionDraft; projectId: string };
export type SessionSidebarTimelineEntry = SessionSidebarWorkEntry & { activity: TimelineActivity };

export type SessionSidebarActivityKey = 'pages' | 'pinned' | 'work' | 'chats' | 'timeline' | `section:${string}`;

export type SessionSidebarBlock =
  | { kind: 'pages'; pages: readonly { id: string; open: boolean }[] }
  | { kind: 'chats' }
  | { kind: 'pinned' }
  | { kind: 'work' }
  | { kind: 'custom'; id: string; name: string; entries: readonly SessionSidebarWorkEntry[]; hideWhenEmpty: boolean; preview: boolean }
  | { kind: 'project-group'; id: string; name: string; projectIds: readonly string[]; hideWhenEmpty: boolean; preview: boolean }
  | { kind: 'projects'; excludedProjectIds?: ReadonlySet<string> };

const DEFAULT_BLOCKS: readonly SessionSidebarBlock[] = [{ kind: 'chats' }, { kind: 'pinned' }, { kind: 'work' }, { kind: 'projects' }];

export const SIDEBAR_ACTIVITY_KEYS: readonly SessionSidebarActivityKey[] = ['pages', 'chats', 'pinned', 'work', 'timeline'];
export const PROJECTS_CAPTION_COLLAPSE_KEY = 'projects';

export type SessionSidebarRenderContext = 'project' | 'timeline-mixed' | 'mixed-compact' | 'tree-chat';

export type SessionSidebarGroupStatus = {
  state: 'ready' | 'loading' | 'load-failed' | 'initialization-failed' | 'permission-denied' | 'trust-paused';
  directory: string | null;
  canGrantAccess: boolean;
};

export type SessionSidebarOwnerAuthority = {
  scopeKeys: readonly string[];
  complete: boolean;
};

type RowBase = { key: string; estimateSize: number; treeGuides?: readonly SessionTreeGuide[] };

export type SessionSidebarRow =
  | (RowBase & { kind: 'activity-header'; activityKey: SessionSidebarActivityKey; collapsed: boolean; label?: string; preview?: boolean; loading?: boolean })
  | (RowBase & { kind: 'project-header'; section: ProjectSection; collapsed: boolean })
  | (RowBase & { kind: 'caption'; caption: 'projects' | `section:${string}`; collapsed: boolean; label?: string; preview?: boolean })
  | (RowBase & { kind: 'date-header'; day: TimelineDay | null; detailed: boolean })
  | (RowBase & { kind: 'group-header'; group: SessionGroup; groupKey: string; projectId: string | null; collapsed: boolean; empty: boolean; allSessions: readonly Session[]; depth: number; mixed: boolean; detailed: boolean })
  | (RowBase & { kind: 'folder-header'; depth: number; group: SessionGroup; folder: SessionFolder; displayName: string; scopeKey: string; scopeDirectory: string | null; ownerKey: string | null; nodes: readonly SessionNode[]; activityNodes: readonly SessionNode[]; projectId: string | null; archived: boolean; collapsed: boolean; empty: boolean; deleteSessions: readonly Session[]; subFolderCount: number; memberCount: number; dropEnabled: boolean; mixed: boolean })
  | (RowBase & { kind: 'session'; node: SessionNode; blockingBadgeSessionScopes?: readonly BlockingBadgeSessionScope[]; depth: number; ownsWork: boolean; projectId: string | null; ownerProjectId: string | null; groupDirectory: string | null; ownerKey: string | null; selectionScopeKey: string | null; archived: boolean; renderContext: SessionSidebarRenderContext; secondaryMeta: SessionSidebarActivityItem['secondaryMeta']; detailed?: boolean; expanded?: boolean; repeat?: boolean })
  | (RowBase & { kind: 'draft'; draft: SessionDraft; depth: number; projectId: string | null; mixed: boolean; detailed: boolean })
  | (RowBase & { kind: 'run'; run: MultiRunSummary; depth: number; laneNodes: readonly SessionNode[]; blockingSessionIds: readonly string[]; projectId: string | null; projectLabel: string | null; groupDirectory: string | null; renderContext: SessionSidebarRenderContext; expansionKey: string; expanded: boolean; detailed: boolean })
  | (RowBase & { kind: 'empty'; emptyKind: 'sidebar' | 'search' | 'archived' | 'section'; depth?: number })
  | (RowBase & { kind: 'status'; status: SessionSidebarGroupStatus; group: SessionGroup; groupKey: string; depth?: number; flat?: boolean; detailed?: boolean })
  | (RowBase & { kind: 'show-control'; more: boolean; fewer: boolean; hiddenNodes: SessionNode[]; containerKey: string; currentCount: number; requestedCount: number; increment: number; depth?: number; flat?: boolean; detailed?: boolean })
  | (RowBase & { kind: 'page'; pageId: string; open: boolean })
  | (RowBase & { kind: 'search-result'; result: ConversationResult; context: ConversationResultContext })
  | (RowBase & { kind: 'search-archived-caption' })
  | (RowBase & { kind: 'search-show-more'; section: SearchResultSection; hidden: number })
  | (RowBase & { kind: 'search-more'; section: SearchResultSection });

export type SessionSidebarStickyHeader = {
  rowIndex: number;
  kind: 'activity' | 'project' | 'search';
  id: string;
};

export type SessionSidebarFolderTarget = {
  rowKey: string;
  scopeKey: string;
  folderId: string;
  ownerKey: string;
  enabled: boolean;
};

export type SessionSidebarRowModel = {
  rows: readonly SessionSidebarRow[];
  selectionEntries: readonly SessionRowOrderEntry[];
  selectionDescendantIds: readonly string[];
  rowIndexByKey: ReadonlyMap<string, number>;
  stickyHeaders: readonly SessionSidebarStickyHeader[];
  folderDropTargets: readonly SessionSidebarFolderTarget[];
  folderAuthorityByOwner: ReadonlyMap<string, SessionSidebarOwnerAuthority>;
  sessionById: ReadonlyMap<string, Session>;
  folderOwnerKeyBySessionId: ReadonlyMap<string, string>;
  selectionWorks: readonly SessionRowOrderWork[];
  search: boolean;
  searchMatchCount: number;
};

export type SessionSidebarRowModelArgs = {
  mode: 'normal' | 'search';
  sections: readonly ProjectSection[];
  authoritativeSections: readonly ProjectSection[];
  chatGroup: SessionGroup | null;
  archivedChatGroup?: SessionGroup | null;
  pinnedItems?: readonly SessionSidebarActivityItem[];
  pinnedWorktrees?: readonly SessionSidebarWorkEntry[];
  workEntries?: readonly SessionSidebarWorkEntry[];
  timeEntries?: readonly SessionSidebarTimelineEntry[] | null;
  timelineTodayStart?: number;
  draftsByGroupKey?: ReadonlyMap<string, readonly SessionDraft[]>;
  movedSessionIds?: ReadonlySet<string>;
  movedGroupKeys?: ReadonlySet<string>;
  detailedZoneRows?: boolean;
  showSubagentSessions?: boolean;
  foldersMap: SessionFoldersMap;
  contentSearchResults?: readonly ConversationResult[];
  revealedSearchSections?: ReadonlySet<SearchResultSection>;
  searchSectionsWithMore?: ReadonlySet<SearchResultSection>;
  searchIncomplete?: boolean;
  collapsedProjects: ReadonlySet<string>;
  collapsedGroups: ReadonlySet<string>;
  collapsedFolders: ReadonlySet<string>;
  collapsedActivities: ReadonlySet<string>;
  expandedParents: ReadonlySet<string>;
  visibleCountByContainer: ReadonlyMap<string, number>;
  pinnedSessionIds: ReadonlySet<string>;
  sessionOrderIndex: ReadonlyMap<string, number>;
  worktreeArchiveAnchors?: ReadonlyMap<string, number>;
  groupStatusByKey: ReadonlyMap<string, SessionSidebarGroupStatus>;
  folderAuthorityByOwner: ReadonlyMap<string, SessionSidebarOwnerAuthority>;
  sessionOwnerById: ReadonlyMap<string, DirectoryOwner>;
  searchLocationById?: ReadonlyMap<string, SidebarSessionLocation>;
  searchProjectById?: ReadonlyMap<string, ConversationResultProject>;
  homeDirectory?: string | null;
  activeProjectId: string | null;
  singleProjectMode: boolean;
  singleProjectId: string | null;
  showOnlyMainWorkspace: boolean;
  hideDirectoryControls: boolean;
  projectsCaption?: boolean;
  projectsCaptionAtTop?: boolean;
  sessionBatchSize?: number;
  openNestedSessionId?: string | null;
  runIndex?: MultiRunIndex;
  blocks?: readonly SessionSidebarBlock[];
};

const SEARCH_ROW_ESTIMATE = 32;
const SEARCH_EXCERPT_ESTIMATE = 20;
const searchRowEstimate = (hasExcerpt: boolean): number => SEARCH_ROW_ESTIMATE + (hasExcerpt ? SEARCH_EXCERPT_ESTIMATE : 0);
export const ACTIVE_SEARCH_INITIAL = 50;
export type SearchResultSection = 'active' | 'archived';

const DATE_HEADER_ESTIMATE = 24;

const treeLevelOf = (row: SessionSidebarRow): number | null => {
  switch (row.kind) {
    case 'group-header': return row.depth;
    case 'folder-header': return row.depth;
    case 'draft': return row.depth;
    case 'session':
    case 'run': return row.depth;
    default: return null;
  }
};

export const resolveSessionSidebarStickyHeader = (
  stickyHeaders: readonly SessionSidebarStickyHeader[],
  firstVisibleIndex: number,
): SessionSidebarStickyHeader | null => {
  let result: SessionSidebarStickyHeader | null = null;
  for (const descriptor of stickyHeaders) {
    if (descriptor.rowIndex > firstVisibleIndex) break;
    result = descriptor;
  }
  return result;
};

export const buildSessionSidebarRowModel = (args: SessionSidebarRowModelArgs): SessionSidebarRowModel => {
  const tree = createSessionTreeRows(args);
  const {
    rows, push, keyFor, selectionEntries, selectionDescendantIds, folderOwnerKeyBySessionId, sessionById,
  } = tree;
  const { appendGroup, collectFiledWorktrees, movedGroupKeys, selectionWorks, folderDropTargets } = createSessionGroupRows(tree);
  const stickyHeaders: SessionSidebarStickyHeader[] = [];
  const {
    appendActivityHeader, appendChats, appendPinned, appendWork, appendCustom, appendWorkEntries, runKeyOfEntry,
  } = createSessionActivityRows(tree, appendGroup, stickyHeaders);
  const search = args.mode === 'search';

  let pageRowCount = 0;
  const appendPages = (block: Extract<SessionSidebarBlock, { kind: 'pages' }>): void => {
    if (block.pages.length === 0) return;
    const start = rows.length;
    const collapsed = appendActivityHeader('pages');
    if (!collapsed) {
      for (const page of block.pages) {
        push({ kind: 'page', key: `page:${page.id}`, estimateSize: SESSION_ESTIMATE, pageId: page.id, open: page.open });
      }
    }
    pageRowCount += rows.length - start;
  };

  const selectedSection = args.singleProjectMode
    ? args.sections.find((section) => section.project.id === args.singleProjectId)
    ?? args.authoritativeSections.find((section) => section.project.id === args.singleProjectId)
    : undefined;
  const sections = args.singleProjectMode ? selectedSection ? [selectedSection] : [] : args.sections;

  const appendProjectSections = (
    projectSections: readonly ProjectSection[],
    caption: { key: 'projects' | `section:${string}`; label?: string; preview?: boolean; always: boolean },
  ): void => {
    let captioned = !caption.always && (!args.projectsCaption || args.singleProjectMode || args.showOnlyMainWorkspace || (rows.length === 0 && !args.projectsCaptionAtTop));
    if (caption.always && projectSections.length === 0) {
      push({ kind: 'caption', key: `caption:${caption.key}`, estimateSize: SECTION_HEADER_ESTIMATE, caption: caption.key, collapsed: false, label: caption.label, preview: caption.preview });
      push({ kind: 'empty', key: `caption:${caption.key}:empty`, estimateSize: STATUS_ESTIMATE, emptyKind: 'section' });
      return;
    }
    for (const section of projectSections) {
      const descriptors = buildGroupRenderDescriptors(section, { mainWorkspaceOnly: args.showOnlyMainWorkspace });
      const projectCollapsed = !args.singleProjectMode && !args.showOnlyMainWorkspace && args.collapsedProjects.has(section.project.id);
      if (!captioned) {
        captioned = true;
        const collapseKey = caption.key === 'projects' ? PROJECTS_CAPTION_COLLAPSE_KEY : caption.key;
        const captionCollapsed = args.collapsedActivities.has(collapseKey);
        push({ kind: 'caption', key: `caption:${caption.key}`, estimateSize: SECTION_HEADER_ESTIMATE, caption: caption.key, collapsed: captionCollapsed, label: caption.label, preview: caption.preview });
        if (captionCollapsed) break;
      }
      if (!args.showOnlyMainWorkspace) {
        const rowIndex = rows.length;
        push({ kind: 'project-header', key: `project:${section.project.id}:header`, estimateSize: SECTION_HEADER_ESTIMATE, section, collapsed: projectCollapsed });
        stickyHeaders.push(Object.freeze({ rowIndex, kind: 'project', id: section.project.id }));
      }
      if (projectCollapsed) continue;
      const worktreesByMemberId = collectFiledWorktrees(descriptors);
      const filedGroupKeys = new Set([...worktreesByMemberId.values()].map((entry) => entry.groupKey));
      const hasRootGroup = descriptors.some((descriptor) => descriptor.group.isMain);
      const listedWorktrees = hasRootGroup ? descriptors
        .filter((descriptor) => isGroupWork(descriptor.group)
          && !movedGroupKeys.has(descriptor.groupKey) && !filedGroupKeys.has(descriptor.groupKey))
        .map((descriptor): WorktreeInFolder => ({ group: descriptor.group, groupKey: descriptor.groupKey })) : [];
      const listedGroupKeys = new Set(listedWorktrees.map((entry) => entry.groupKey));
      for (const descriptor of descriptors) {
        if (movedGroupKeys.has(descriptor.groupKey) || filedGroupKeys.has(descriptor.groupKey) || listedGroupKeys.has(descriptor.groupKey)) continue;
        appendGroup(descriptor.group, descriptor.groupKey, descriptor.projectId, descriptor.hideGroupLabel, undefined, PROJECT_PLACEMENT,
          descriptor.group.isMain ? worktreesByMemberId : undefined, descriptor.group.isMain ? listedWorktrees : undefined);
      }
    }
  };

  const appendProjectGroup = (block: Extract<SessionSidebarBlock, { kind: 'project-group' }>): void => {
    if (args.singleProjectMode || args.showOnlyMainWorkspace) return;
    const byId = new Map(args.sections.map((section) => [section.project.id, section]));
    const projectSections = block.projectIds.flatMap((id) => byId.get(id) ?? []);
    if (projectSections.length === 0 && block.hideWhenEmpty && !block.preview) return;
    appendProjectSections(projectSections, { key: sidebarSectionActivityKey(block.id), label: block.name, preview: block.preview, always: true });
  };

  const appendProjects = (block: Extract<SessionSidebarBlock, { kind: 'projects' }>): void => {
    const excluded = block.excludedProjectIds;
    const timeEntries = args.singleProjectMode ? null : args.timeEntries ?? null;
    if (timeEntries) {
      const entries = timeEntries;
      const foldered = args.sections.flatMap((section) => {
        const rootGroup = section.groups.find((group) => group.isMain);
        const hasFolders = rootGroup && !excluded?.has(section.project.id)
          && getSessionFolderScopes(rootGroup).some(({ scopeKey }) => (args.foldersMap[scopeKey] ?? EMPTY_FOLDERS).length > 0);
        return hasFolders ? [{ section, rootGroup }] : [];
      });
      if (entries.length > 0 || foldered.length > 0) {
        const collapsed = appendActivityHeader('timeline');
        if (!collapsed) {
          for (const { section, rootGroup } of foldered) {
            const filedWorktrees = collectFiledWorktrees(buildGroupRenderDescriptors(section, { mainWorkspaceOnly: false }));
            appendGroup(rootGroup, `${section.project.id}:${rootGroup.id}`, section.project.id, true, undefined, {
              keyPrefix: 'activity:timeline:', depth: 0, mixed: args.sections.length > 1, foldersOnly: true,
            }, filedWorktrees);
          }
          for (const section of splitTimelineDays(gatherRunMembers(entries, runKeyOfEntry), args.timelineTodayStart ?? 0, runKeyOfEntry)) {
            if (section.headed) push({ kind: 'date-header', key: keyFor(`activity:timeline:date:${section.day?.dayKey ?? 'none'}`), estimateSize: DATE_HEADER_ESTIMATE, day: section.day, detailed: args.detailedZoneRows === true });
            appendWorkEntries(section.entries, 'activity:timeline', 'activity:timeline', false, true);
          }
        }
      }
      if (!((entries.length > 0 || foldered.length > 0) && args.collapsedActivities.has('timeline'))) {
        const listedProjects = new Set(timeEntries.map((entry) => entry.kind === 'session' ? entry.item.projectId : entry.projectId));
        const shown = new Set<string>();
        for (const section of args.sections) {
          if (listedProjects.has(section.project.id) || excluded?.has(section.project.id)) continue;
          const mainGroup = section.groups.find((group) => group.isMain);
          if (!mainGroup) continue;
          const groupKey = `${section.project.id}:${mainGroup.id}`;
          const status = args.groupStatusByKey.get(groupKey);
          if (!status || status.state === 'ready') continue;
          const identity = status.state === 'loading' ? 'loading' : `${status.state}:${status.directory ?? ''}`;
          if (shown.has(identity)) continue;
          shown.add(identity);
          push({ kind: 'status', key: `activity:timeline:status:${groupKey}`, estimateSize: STATUS_ESTIMATE, status, group: mainGroup, groupKey, flat: true });
        }
      }
      return;
    }
    let projectSections = excluded && excluded.size > 0 && !args.singleProjectMode
      ? sections.filter((section) => !excluded.has(section.project.id))
      : [...sections];
    if (args.showOnlyMainWorkspace) {
      const active = projectSections.find((section) => section.project.id === args.activeProjectId) ?? projectSections[0];
      projectSections = active ? [active] : [];
    }
    appendProjectSections(projectSections, { key: 'projects', always: false });
  };

  const appendFlatSearch = (): void => {
    const projectRootById = new Map(args.authoritativeSections.map((section) => [section.project.id, section.project.normalizedPath]));
    const searchContext = (result: ConversationResult): ConversationResultContext => {
      const location = args.searchLocationById?.get(result.sessionId);
      const projectId = location?.projectId ?? null;
      return conversationContextFromLocation({
        location,
        directory: result.directory,
        project: projectId ? args.searchProjectById?.get(projectId) ?? null : null,
        projectRoot: projectId ? projectRootById.get(projectId) ?? null : null,
        homeDirectory: args.homeDirectory ?? null,
      });
    };
    const results = args.contentSearchResults ?? [];
    const appendResult = (result: ConversationResult): void => {
      const key = `search-result:${result.sessionId}`;
      const scopeKey = args.searchLocationById?.get(result.sessionId)?.projectId ?? null;
      selectionEntries.push({ id: result.sessionId, rowKey: key, scopeKey, archived: result.archived });
      push({ kind: 'search-result', key, estimateSize: searchRowEstimate(Boolean(result.excerpt)), result, context: searchContext(result) });
    };
    const appendSection = (section: SearchResultSection, sectionResults: readonly ConversationResult[], initial: number): void => {
      const shown = args.revealedSearchSections?.has(section) ? sectionResults.length : Math.min(sectionResults.length, initial);
      for (let index = 0; index < shown; index += 1) appendResult(sectionResults[index]);
      if (shown < sectionResults.length) push({ kind: 'search-show-more', key: `search:${section}:more`, estimateSize: STATUS_ESTIMATE, section, hidden: sectionResults.length - shown });
      else if (args.searchSectionsWithMore?.has(section)) push({ kind: 'search-more', key: `search:${section}:page`, estimateSize: 36, section });
    };
    appendSection('active', results.filter((result) => !result.archived), ACTIVE_SEARCH_INITIAL);
    const archived = results.filter((result) => result.archived);
    if (archived.length === 0 && !args.searchSectionsWithMore?.has('archived')) return;
    stickyHeaders.push(Object.freeze({ rowIndex: rows.length, kind: 'search', id: 'archived' }));
    push({ kind: 'search-archived-caption', key: 'search:archived', estimateSize: SECTION_HEADER_ESTIMATE });
    appendSection('archived', archived, archived.length);
  };

  if (search) appendFlatSearch();
  else for (const block of args.blocks ?? DEFAULT_BLOCKS) {
    switch (block.kind) {
      case 'pages': appendPages(block); break;
      case 'chats': appendChats(); break;
      case 'pinned': appendPinned(); break;
      case 'work': appendWork(); break;
      case 'custom': appendCustom(block); break;
      case 'project-group': appendProjectGroup(block); break;
      case 'projects': appendProjects(block); break;
    }
  }

  if ((!search || !args.searchIncomplete) && rows.length === pageRowCount) {
    push({ kind: 'empty', key: search ? 'sidebar:search-empty' : 'sidebar:empty', estimateSize: 72, emptyKind: search ? 'search' : 'sidebar' });
  }
  const guides = computeSessionTreeGuides(rows.map(treeLevelOf));
  guides.forEach((treeGuides, index) => {
    const row = rows[index];
    if (treeGuides && row) rows[index] = Object.freeze({ ...row, treeGuides });
  });
  const rowIndexByKey = new Map<string, number>();
  rows.forEach((row, index) => rowIndexByKey.set(row.key, index));
  return Object.freeze({
    rows: Object.freeze(rows),
    selectionEntries: Object.freeze(selectionEntries),
    selectionDescendantIds: Object.freeze(selectionDescendantIds),
    rowIndexByKey,
    stickyHeaders: Object.freeze(stickyHeaders),
    folderDropTargets: Object.freeze(folderDropTargets),
    folderAuthorityByOwner: args.folderAuthorityByOwner,
    folderOwnerKeyBySessionId,
    sessionById,
    selectionWorks: Object.freeze([...selectionWorks.values()]),
    search,
    searchMatchCount: search ? args.contentSearchResults?.length ?? 0 : 0,
  });
};
