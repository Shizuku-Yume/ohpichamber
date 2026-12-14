import type { MultiRunSummary } from '@/lib/multirun/runs';
import { indexNodes } from './sessionNodeIndex';
import { gatherRunMembers } from './sessionSidebarZoneRuns';
import type {
  SessionSidebarActivityItem,
  SessionSidebarActivityKey,
  SessionSidebarBlock,
  SessionSidebarRenderContext,
  SessionSidebarStickyHeader,
  SessionSidebarWorkEntry,
} from './sessionSidebarRowModel';
import type { createSessionGroupRows } from './sessionSidebarGroupRows';
import {
  collapseRunEntries, isRunEntry, SECTION_HEADER_ESTIMATE, SESSION_ESTIMATE, STATUS_ESTIMATE, TIMELINE_SESSION_ESTIMATE,
  type SessionTreeRows,
} from './sessionSidebarTreeRows';

export const sidebarSectionActivityKey = (id: string): `section:${string}` => `section:${id}`;
const PINNED_ZONE_KEY = 'activity:pinned';
export const isPinnedZoneRowKey = (rowKey: string): boolean => rowKey.startsWith(`${PINNED_ZONE_KEY}:`);
const CHATS_INITIAL_LIMIT = 3;
const CHATS_INCREMENT = 7;
const EMPTY_WORK_ENTRIES: readonly SessionSidebarWorkEntry[] = Object.freeze([]);

export const createSessionActivityRows = (
  tree: SessionTreeRows,
  appendGroup: ReturnType<typeof createSessionGroupRows>['appendGroup'],
  stickyHeaders: SessionSidebarStickyHeader[],
) => {
  const {
    args, rows, push, keyFor, listBatchSize, runIndex, isMovedToZone,
    selectionDescendantIds, appendRun, appendSessions, appendFoldedSelection,
  } = tree;

  const appendActivityHeader = (activityKey: SessionSidebarActivityKey, named?: { label: string; preview: boolean }, loading?: boolean): boolean => {
    const collapsed = args.collapsedActivities.has(activityKey);
    const rowIndex = rows.length;
    push({ kind: 'activity-header', key: `activity:${activityKey}:header`, estimateSize: SECTION_HEADER_ESTIMATE, activityKey, collapsed, loading, ...named });
    stickyHeaders.push(Object.freeze({ rowIndex, kind: 'activity', id: activityKey }));
    return collapsed;
  };

  type ActivityRunEntry = { run: MultiRunSummary; items: SessionSidebarActivityItem[] };
  type ActivityEntry = SessionSidebarActivityItem | ActivityRunEntry;
  const isActivityRunEntry = (entry: ActivityEntry): entry is ActivityRunEntry => 'run' in entry;
  const collapseActivityItems = (items: readonly SessionSidebarActivityItem[]): ActivityEntry[] => {
    const entries = collapseRunEntries(items.map((item) => item.node), runIndex, false);
    const itemByNode = new Map(items.map((item) => [item.node, item]));
    return entries.flatMap((entry): ActivityEntry[] => {
      if (!isRunEntry(entry)) {
        const item = itemByNode.get(entry);
        return item ? [item] : [];
      }
      return [{ run: entry.run, items: entry.lanes.flatMap((lane) => itemByNode.get(lane) ?? []) }];
    });
  };
  const appendActivityRun = (
    entry: ActivityRunEntry,
    containerKey: string,
    renderContext: SessionSidebarRenderContext,
    zoneScopeKey: string | undefined,
  ): void => {
    const first = entry.items[0];
    if (!first) return;
    const lanes = entry.items.map((item) => item.node);
    const indexed = indexNodes(lanes);
    const selectionPoolOffset = selectionDescendantIds.length;
    selectionDescendantIds.push(...indexed.preorderIds);
    const metaById = new Map(entry.items.map((item) => [
      item.node.session.sessionId,
      item.getSecondaryMeta ? item.getSecondaryMeta(item.node.session.sessionId) : item.secondaryMeta,
    ]));
    const badgeScopesById = new Map(entry.items.map((item) => [item.node.session.sessionId, item.blockingBadgeSessionScopes]));
    appendRun({ run: entry.run, lanes }, {
      nodes: lanes, containerKey, projectId: first.projectId, groupDirectory: first.groupDirectory,
      selectionScopeKey: null, zoneScopeKey, archived: false, renderContext,
      getSecondaryMeta: (sessionId) => metaById.get(sessionId) ?? null,
      getBlockingBadgeSessionScopes: (sessionId) => badgeScopesById.get(sessionId),
      indexedNodes: indexed, selectionPoolOffset,
    });
  };

  const appendActivityItems = (
    items: readonly SessionSidebarActivityItem[],
    containerKey: string,
    renderContext: SessionSidebarRenderContext,
    zoneScopeKey: string | undefined,
  ): void => {
    for (const entry of collapseActivityItems(items)) {
      if (isActivityRunEntry(entry)) {
        appendActivityRun(entry, containerKey, renderContext, zoneScopeKey);
        continue;
      }
      const item = entry;
      const indexed = indexNodes([item.node]);
      const selectionPoolOffset = selectionDescendantIds.length;
      selectionDescendantIds.push(...indexed.preorderIds);
      appendSessions({
        nodes: [item.node], containerKey, projectId: item.projectId, groupDirectory: item.groupDirectory,
        selectionScopeKey: null, zoneScopeKey, archived: false, renderContext,
        blockingBadgeSessionScopes: item.blockingBadgeSessionScopes,
        secondaryMeta: item.secondaryMeta, getSecondaryMeta: item.getSecondaryMeta, indexedNodes: indexed, selectionPoolOffset,
      });
    }
  };

  const appendChats = (): void => {
    if (!args.chatGroup) return;
    const chatsLoading = args.chatGroup.sessions.length === 0 && args.groupStatusByKey.get('activity:chats')?.state === 'loading';
    const collapsed = appendActivityHeader('chats', undefined, chatsLoading);
    if (collapsed) return;
    appendGroup(args.chatGroup, 'activity:chats', null, true, {
      initial: CHATS_INITIAL_LIMIT, increment: CHATS_INCREMENT, pinnedAlwaysVisible: true,
      renderContext: 'tree-chat', loadingInHeader: true,
    });
    if (args.archivedChatGroup) {
      appendGroup(args.archivedChatGroup, 'activity:chats:archived', null, false, { renderContext: 'tree-chat' });
    }
  };

  const zoneRenderContext: SessionSidebarRenderContext = args.detailedZoneRows ? 'timeline-mixed' : 'mixed-compact';

  const runKeyOfEntry = (entry: SessionSidebarWorkEntry): string | undefined => (
    entry.kind === 'session' ? runIndex.runKeyBySessionId.get(entry.item.node.session.sessionId) : undefined
  );

  const limitZoneEntries = (entries: readonly SessionSidebarWorkEntry[], containerKey: string) => {
    const requested = Math.max(listBatchSize, args.visibleCountByContainer.get(containerKey) ?? listBatchSize);
    let slots = 0;
    let lastRunKey: string | undefined;
    let cut = entries.length;
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const runKey = runKeyOfEntry(entry);
      if (runKey !== undefined && runKey === lastRunKey) continue;
      lastRunKey = runKey;
      if (slots === requested) {
        cut = index;
        break;
      }
      slots += 1;
    }
    return { shown: entries.slice(0, cut), hidden: entries.slice(cut), requested, shownCount: slots };
  };

  const appendWorkEntries = (allEntries: readonly SessionSidebarWorkEntry[], containerKey: string, zoneScopeKey: string | undefined, limited = false, preGathered = false): void => {
    const gathered = preGathered ? allEntries : gatherRunMembers(allEntries, runKeyOfEntry);
    const { shown: entries, hidden, requested, shownCount } = limited && args.mode !== 'search'
      ? limitZoneEntries(gathered, containerKey)
      : { shown: gathered, hidden: EMPTY_WORK_ENTRIES, requested: 0, shownCount: 0 };
    let pending: SessionSidebarActivityItem[] = [];
    const flush = (): void => {
      if (pending.length === 0) return;
      appendActivityItems(pending, containerKey, zoneRenderContext, zoneScopeKey);
      pending = [];
    };
    for (const entry of entries) {
      if (entry.kind === 'session') {
        pending.push(entry.item);
        continue;
      }
      flush();
      if (entry.kind === 'draft') {
        const detailed = args.detailedZoneRows === true;
        push({ kind: 'draft', key: keyFor(`${containerKey}:draft:${entry.draft.id}`), estimateSize: detailed ? TIMELINE_SESSION_ESTIMATE : SESSION_ESTIMATE, draft: entry.draft, depth: 0, projectId: entry.projectId, mixed: true, detailed });
        continue;
      }
      appendGroup(entry.group, entry.groupKey, entry.projectId, false, undefined, {
        keyPrefix: `${containerKey}:`, depth: 0, mixed: true, zoneScopeKey,
      });
    }
    flush();
    if (!limited || args.mode === 'search') return;
    const more = hidden.length > 0;
    const fewer = requested > listBatchSize && shownCount > listBatchSize;
    if (!more && !fewer) return;
    const hiddenNodes = hidden.flatMap((entry) => (
      entry.kind === 'session' ? [entry.item.node]
        : entry.kind === 'group' ? entry.group.sessions.filter((node) => !isMovedToZone(node.session.sessionId))
          : []
    ));
    if (zoneScopeKey && hiddenNodes.length > 0) {
      const indexed = indexNodes(hiddenNodes);
      const selectionPoolOffset = selectionDescendantIds.length;
      selectionDescendantIds.push(...indexed.preorderIds);
      appendFoldedSelection(hiddenNodes, indexed, selectionPoolOffset, zoneScopeKey, false);
    }
    push({ kind: 'show-control', key: `${containerKey}:show`, estimateSize: STATUS_ESTIMATE, more, fewer, hiddenNodes, containerKey, currentCount: shownCount, requestedCount: requested, increment: listBatchSize, depth: 0, flat: false, detailed: args.detailedZoneRows === true });
  };

  const appendPinned = (): void => {
    const pinnedItems = args.pinnedItems ?? [];
    const pinnedWorktrees = args.pinnedWorktrees ?? [];
    if (pinnedItems.length === 0 && pinnedWorktrees.length === 0) return;
    const collapsed = appendActivityHeader('pinned');
    if (collapsed) return;
    const entries: readonly SessionSidebarWorkEntry[] = [...pinnedItems.map((item) => ({ kind: 'session' as const, item })), ...pinnedWorktrees];
    appendWorkEntries(entries, PINNED_ZONE_KEY, PINNED_ZONE_KEY, true);
  };
  const appendWork = (): void => {
    const workEntries = args.workEntries ?? [];
    if (workEntries.length === 0) return;
    const collapsed = appendActivityHeader('work');
    if (!collapsed) appendWorkEntries(workEntries, 'activity:work', 'activity:work');
  };
  const appendCustom = (block: Extract<SessionSidebarBlock, { kind: 'custom' }>): void => {
    const entries = block.entries;
    if (entries.length === 0 && block.hideWhenEmpty && !block.preview) return;
    const activityKey = sidebarSectionActivityKey(block.id);
    const collapsed = appendActivityHeader(activityKey, { label: block.name, preview: block.preview });
    if (collapsed) return;
    if (entries.length === 0) {
      push({ kind: 'empty', key: `activity:${activityKey}:empty`, estimateSize: STATUS_ESTIMATE, emptyKind: 'section' });
      return;
    }
    appendWorkEntries(entries, `activity:${activityKey}`, `activity:${activityKey}`, true);
  };

  return { appendActivityHeader, appendChats, appendPinned, appendWork, appendCustom, appendWorkEntries, runKeyOfEntry };
};
