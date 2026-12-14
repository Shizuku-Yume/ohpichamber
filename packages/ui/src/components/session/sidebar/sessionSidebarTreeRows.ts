import { resolveGlobalSessionDirectory } from '@/stores/globalSessionStructure';
import type { Session } from '@ohpichamber/agent-contract';
import { listedChildren, pageChildList } from './listedChildren';
import type { IndexedSessionNodes } from './sessionNodeIndex';
import type { SessionNode } from './types';
import type { BlockingBadgeSessionScope } from './sessions/sessionNodeItemUtils';
import { getAuthoritativeSessionFolderOwnerKey, resolveSessionFolderOwnerKey } from './sessions/sessionFolderIdentity';
import type { SessionRowOrderEntry } from './sessions/sessionRowOrder';
import { EMPTY_MULTI_RUN_INDEX, type MultiRunIndex, type MultiRunSummary } from '@/lib/multirun/runs';
import { SIDEBAR_SESSION_BATCH_DEFAULT } from '@/lib/sidebarSections';
import type {
  SessionSidebarActivityItem,
  SessionSidebarRenderContext,
  SessionSidebarRow,
  SessionSidebarRowModelArgs,
} from './sessionSidebarRowModel';

export const isMultiLineTimelineContext = (context: SessionSidebarRenderContext): boolean => context === 'timeline-mixed';

type RunEntry = { run: MultiRunSummary; lanes: SessionNode[] };
export type SidebarEntry = SessionNode | RunEntry;

export const isRunEntry = (entry: SidebarEntry): entry is RunEntry => 'run' in entry;

export const sessionExpansionKey = (renderContext: SessionSidebarRenderContext, archived: boolean, sessionId: string): string => (
  `${renderContext}:${archived ? 'archived' : 'active'}:${sessionId}`
);

export const runExpansionKey = (renderContext: SessionSidebarRenderContext, runKey: string): string => (
  `${renderContext}:active:run:${runKey}`
);

export const collapseRunEntries = (nodes: readonly SessionNode[], runIndex: MultiRunIndex, archived: boolean): SidebarEntry[] => {
  if (archived || runIndex.runKeyBySessionId.size === 0) return [...nodes];
  const entries: SidebarEntry[] = [];
  const byRun = new Map<string, RunEntry>();
  for (const node of nodes) {
    const runKey = runIndex.runKeyBySessionId.get(node.session.sessionId);
    const run = runKey ? runIndex.runs.get(runKey) : undefined;
    if (!run) {
      entries.push(node);
      continue;
    }
    const existing = byRun.get(run.key);
    if (existing) {
      existing.lanes.push(node);
      continue;
    }
    const entry: RunEntry = { run, lanes: [node] };
    byRun.set(run.key, entry);
    entries.push(entry);
  }
  for (const entry of byRun.values()) {
    const order = new Map(entry.run.memberIds.map((id, index) => [id, index]));
    entry.lanes.sort((left, right) => (order.get(left.session.sessionId) ?? 0) - (order.get(right.session.sessionId) ?? 0));
  }
  return entries;
};

const EMPTY_ZONE_SESSION_IDS: ReadonlySet<string> = new Set();
export const SESSION_ESTIMATE = 32;
export const TIMELINE_SESSION_ESTIMATE = 52;
const estimateSessionRow = (context: SessionSidebarRenderContext): number => (
  isMultiLineTimelineContext(context) ? TIMELINE_SESSION_ESTIMATE : SESSION_ESTIMATE
);
export const HEADER_ESTIMATE = 32;
export const SECTION_HEADER_ESTIMATE = 34;
export const STATUS_ESTIMATE = 28;

export const createSessionTreeRows = (args: SessionSidebarRowModelArgs) => {
  const rows: SessionSidebarRow[] = [];
  const listBatchSize = args.sessionBatchSize ?? (args.hideDirectoryControls ? 10 : SIDEBAR_SESSION_BATCH_DEFAULT);
  const shownSessionIds = new Set<string>();
  const selectionEntries: SessionRowOrderEntry[] = [];
  const selectionDescendantIds: string[] = [];
  const sessionById = new Map<string, Session>();
  const folderOwnerKeyBySessionId = new Map<string, string>();
  const keyOccurrences = new Map<string, number>();
  const movedSessionIds = args.movedSessionIds ?? EMPTY_ZONE_SESSION_IDS;
  const isMovedToZone = (sessionId: string): boolean => movedSessionIds.has(sessionId);
  const runIndex = args.runIndex ?? EMPTY_MULTI_RUN_INDEX;
  const folderOwnerKeyOf = (session: Session): string | null => resolveSessionFolderOwnerKey(
    session,
    args.sessionOwnerById.get(session.sessionId),
    runIndex.runKeyBySessionId.has(session.sessionId),
  );

  const authoritativeRoots = [
    ...args.authoritativeSections.flatMap((section) => section.groups.flatMap((group) => group.sessions)),
    ...(args.chatGroup?.sessions ?? []),
    ...(args.archivedChatGroup?.sessions ?? []),
  ];
  const authorityStack = [...authoritativeRoots];
  while (authorityStack.length > 0) {
    const node = authorityStack.pop();
    if (!node) continue;
    sessionById.set(node.session.sessionId, node.session);
    const folderOwnerKey = folderOwnerKeyOf(node.session);
    if (folderOwnerKey) folderOwnerKeyBySessionId.set(node.session.sessionId, folderOwnerKey);
    authorityStack.push(...node.children);
  }

  const keyFor = (base: string): string => {
    const occurrence = keyOccurrences.get(base) ?? 0;
    keyOccurrences.set(base, occurrence + 1);
    return occurrence === 0 ? base : `${base}:${occurrence}`;
  };
  const push = (row: SessionSidebarRow): void => {
    if (row.kind === 'session') {
      const repeat = shownSessionIds.has(row.node.session.sessionId);
      shownSessionIds.add(row.node.session.sessionId);
      if (repeat) {
        rows.push(Object.freeze({ ...row, repeat: true }));
        return;
      }
    }
    rows.push(Object.freeze(row));
  };
  const appendFoldedSelection = (
    nodes: readonly SessionNode[],
    indexed: IndexedSessionNodes,
    selectionPoolOffset: number,
    scopeKey: string,
    archived: boolean,
  ): void => {
    for (const node of nodes) {
      const range = indexed.subtreeRangeByNode.get(node);
      selectionEntries.push(Object.freeze({
        id: node.session.sessionId,
        rowKey: null,
        scopeKey,
        archived,
        descendantRange: range && range[1] > range[0] + 1
          ? Object.freeze([selectionPoolOffset + range[0] + 1, selectionPoolOffset + range[1]] as const)
          : undefined,
      }));
    }
  };

  type AppendOptions = {
    nodes: readonly SessionNode[];
    blockingBadgeSessionScopes?: readonly BlockingBadgeSessionScope[];
    containerKey: string;
    projectId: string | null;
    groupDirectory: string | null;
    selectionScopeKey: string | null;
    zoneScopeKey?: string;
    archived: boolean;
    renderContext: SessionSidebarRenderContext;
    secondaryMeta?: SessionSidebarActivityItem['secondaryMeta'];
    getSecondaryMeta?: SessionSidebarActivityItem['getSecondaryMeta'];
    getBlockingBadgeSessionScopes?: (sessionId: string) => readonly BlockingBadgeSessionScope[] | undefined;
    indexedNodes?: IndexedSessionNodes;
    selectionPoolOffset?: number;
    detailedRoots?: boolean;
    baseDepth?: number;
    insideWork?: boolean;
  };
  const appendRun = (entry: RunEntry, options: AppendOptions): void => {
    const expansionKey = runExpansionKey(options.renderContext, entry.run.key);
    const expanded = args.expandedParents.has(expansionKey);
    const detailed = options.renderContext === 'timeline-mixed' || options.detailedRoots === true;
    const firstLaneId = entry.lanes[0]?.session.sessionId;
    const meta = firstLaneId && options.getSecondaryMeta ? options.getSecondaryMeta(firstLaneId) : options.secondaryMeta;
    const blockingSessionIds = Object.freeze([...new Set(entry.lanes.flatMap((lane) => (
      options.getBlockingBadgeSessionScopes?.(lane.session.sessionId) ?? []
    ).flatMap((scope) => scope.sessionIDs)))]);
    push({
      kind: 'run',
      key: keyFor(`${options.containerKey}:run:${entry.run.key}`),
      estimateSize: detailed ? TIMELINE_SESSION_ESTIMATE : estimateSessionRow(options.renderContext),
      detailed,
      run: entry.run,
      depth: options.baseDepth ?? 0,
      laneNodes: Object.freeze([...entry.lanes]),
      blockingSessionIds,
      projectId: options.projectId,
      projectLabel: meta?.projectLabel ?? null,
      groupDirectory: options.groupDirectory,
      renderContext: options.renderContext,
      expansionKey,
      expanded,
    });
    if (!expanded) {
      if (options.zoneScopeKey && options.indexedNodes) {
        appendFoldedSelection(entry.lanes, options.indexedNodes, options.selectionPoolOffset ?? 0, options.zoneScopeKey, options.archived);
      }
      return;
    }
    appendTrees(entry.lanes, (options.baseDepth ?? 0) + 1, {
      ...options,
      detailedRoots: false,
      insideWork: true,
      renderContext: options.renderContext === 'timeline-mixed' ? 'mixed-compact' : options.renderContext,
    });
  };
  const appendSessions = (options: AppendOptions): void => {
    for (const entry of collapseRunEntries(options.nodes, runIndex, options.archived)) {
      if (isRunEntry(entry)) appendRun(entry, options);
      else appendTrees([entry], options.baseDepth ?? 0, options);
    }
  };
  const appendTrees = (nodes: readonly SessionNode[], baseDepth: number, options: AppendOptions): void => {
    type TreeItem =
      | { node: SessionNode; depth: number; directory: string | null }
      | { control: Extract<SessionSidebarRow, { kind: 'show-control' }> };
    const stack: TreeItem[] = [...nodes].reverse().map((node) => ({ node, depth: baseDepth, directory: options.groupDirectory }));
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      if ('control' in current) {
        push(current.control);
        continue;
      }
      const rowKey = keyFor(`${options.containerKey}:session:${current.node.session.sessionId}`);
      const directory = resolveGlobalSessionDirectory(current.node.session) ?? current.directory;
      sessionById.set(current.node.session.sessionId, current.node.session);
      const detailed = options.detailedRoots === true && current.depth === baseDepth;
      const rowContext: SessionSidebarRenderContext = current.depth > baseDepth && options.renderContext === 'timeline-mixed'
        ? 'mixed-compact'
        : options.renderContext;
      const sessionOwner = args.sessionOwnerById.get(current.node.session.sessionId);
      const ownerKey = folderOwnerKeyOf(current.node.session)
        ?? folderOwnerKeyBySessionId.get(current.node.session.sessionId)
        ?? null;
      const selectionScopeKey = options.zoneScopeKey ?? (options.selectionScopeKey === null
        ? null
        : getAuthoritativeSessionFolderOwnerKey(current.node.session, sessionOwner) ?? ownerKey);
      const parentKey = sessionExpansionKey(rowContext, options.archived, current.node.session.sessionId);
      const expanded = args.expandedParents.has(parentKey);
      const children = listedChildren(current.node, args.showSubagentSessions ?? true);
      push({
        kind: 'session',
        key: rowKey,
        estimateSize: detailed ? TIMELINE_SESSION_ESTIMATE : estimateSessionRow(rowContext),
        expanded: children.length > 0 ? expanded : undefined,
        detailed,
        node: current.node,
        blockingBadgeSessionScopes: current.depth === baseDepth
          ? options.getBlockingBadgeSessionScopes?.(current.node.session.sessionId) ?? options.blockingBadgeSessionScopes
          : undefined,
        depth: current.depth,
        ownsWork: options.insideWork !== true && current.depth === baseDepth,
        projectId: options.projectId,
        ownerProjectId: sessionOwner?.projectId ?? null,
        groupDirectory: current.directory,
        ownerKey,
        selectionScopeKey,
        archived: options.archived,
        renderContext: rowContext,
        secondaryMeta: options.getSecondaryMeta
          ? options.getSecondaryMeta(current.node.session.sessionId)
          : options.secondaryMeta ?? null,
      });
      const subtreeRange = options.indexedNodes?.subtreeRangeByNode.get(current.node);
      const descendantRange = subtreeRange && subtreeRange[1] > subtreeRange[0] + 1
        ? Object.freeze([
          (options.selectionPoolOffset ?? 0) + subtreeRange[0] + 1,
          (options.selectionPoolOffset ?? 0) + subtreeRange[1],
        ] as const)
        : undefined;
      selectionEntries.push(Object.freeze({
        id: current.node.session.sessionId,
        rowKey,
        scopeKey: selectionScopeKey,
        archived: options.archived,
        descendantRange,
      }));
      if (!expanded || !children.length) continue;
      const containerKey = `children:${parentKey}`;
      const page = pageChildList(children, listBatchSize, args.visibleCountByContainer.get(containerKey), args.openNestedSessionId);
      if (page.control) {
        stack.push({ control: {
          kind: 'show-control', key: `${rowKey}:children:show`, estimateSize: STATUS_ESTIMATE,
          containerKey, depth: current.depth + 1, ...page.control,
        } });
      }
      for (let index = page.shown.length - 1; index >= 0; index -= 1) {
        const child = page.shown[index];
        if (child) stack.push({ node: child, depth: current.depth + 1, directory });
      }
    }
  };

  return {
    args, rows, push, keyFor, listBatchSize, runIndex, isMovedToZone,
    selectionEntries, selectionDescendantIds, sessionById, folderOwnerKeyBySessionId,
    appendSessions, appendRun, appendFoldedSelection,
  };
};

export type SessionTreeRows = ReturnType<typeof createSessionTreeRows>;
