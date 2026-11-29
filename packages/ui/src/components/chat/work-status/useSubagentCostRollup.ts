import React from 'react';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSubagentsStore } from '@/stores/useSubagentsStore';
import { readSessionCostTree, type MessageSliceEntry, type SessionSliceEntry } from '@/sync/session-cost-tree';
import { useSyncRuntime } from '@/sync/sync-context';
import { computeSubtreeCost, readSubagentOwnCost, type SessionCostTree } from './subagentCost';
import { useSubagentCostHydration } from '@/hooks/useSubagentCostHydration';

export type SubagentCostRollup = {
  totalCost: number | null;
  ownCost: number;
  subagentCost: number;
  subagentCount: number;
  perChildCost: Map<string, number>;
};

const EMPTY_ROLLUP: SubagentCostRollup = {
  totalCost: null,
  ownCost: 0,
  subagentCost: 0,
  subagentCount: 0,
  perChildCost: new Map(),
};


function countDescendants(id: string, tree: SessionCostTree, visited: Set<string>): number {
  if (visited.has(id)) return 0;
  visited.add(id);

  const subagents = tree.subagentsOf?.(id) ?? [];
  const childSessionIds = new Set<string>(tree.childIdsOf(id) ?? []);
  let count = 0;

  for (const sub of subagents) {
    if (sub.childSessionId) {
      if (!visited.has(sub.childSessionId)) {
        childSessionIds.add(sub.childSessionId);
      }
    } else {
      count += 1;
    }
  }

  for (const childId of childSessionIds) {
    if (visited.has(childId)) continue;
    count += 1 + countDescendants(childId, tree, visited);
  }
  return count;
}

export function computeRollup(tree: SessionCostTree, sessionId: string | null): SubagentCostRollup {
  if (!sessionId) return EMPTY_ROLLUP;

  const subagentCount = countDescendants(sessionId, tree, new Set());
  const totalCost = computeSubtreeCost(sessionId, tree);
  if (totalCost === null) return { ...EMPTY_ROLLUP, subagentCount };

  const perChildCost = new Map<string, number>();
  const subagents = tree.subagentsOf?.(sessionId) ?? [];
  const parentSubagentIds = new Set<string>();
  const coveredChildIds = new Set<string>();
  for (const sub of subagents) {
    if (sub.parentSubagentId) parentSubagentIds.add(sub.parentSubagentId);
    if (sub.childSessionId) coveredChildIds.add(sub.childSessionId);
  }

  for (const sub of subagents) {
    if (!sub.childSessionId) continue;
    const subCost = readSubagentOwnCost(sub, parentSubagentIds.has(sub.subagentId));
    if (subCost !== undefined) {
      perChildCost.set(sub.childSessionId, subCost);
    } else {
      const childSubtree = computeSubtreeCost(sub.childSessionId, tree);
      if (childSubtree !== null) perChildCost.set(sub.childSessionId, childSubtree);
    }
  }

  for (const childId of tree.childIdsOf(sessionId) ?? []) {
    if (coveredChildIds.has(childId)) continue;
    const childSubtree = computeSubtreeCost(childId, tree);
    if (childSubtree !== null) perChildCost.set(childId, childSubtree);
  }

  const ownCost = Math.max(0, tree.readSessionCost(sessionId) ?? 0);
  const subagentCost = Math.max(0, totalCost - ownCost);

  return { totalCost, ownCost, subagentCost, subagentCount, perChildCost };
}

type DirectorySlices = {
  sessions: readonly SessionSliceEntry[];
  messages: readonly MessageSliceEntry[];
};

const sameSessionSlices = (left: readonly SessionSliceEntry[], right: readonly SessionSliceEntry[]): boolean => (
  left.length === right.length
  && left.every(([directory, sessions], index) => right[index][0] === directory && right[index][1] === sessions)
);

const sameMessageSlices = (left: readonly MessageSliceEntry[], right: readonly MessageSliceEntry[]): boolean => (
  left.length === right.length
  && left.every(([directory, messages], index) => right[index][0] === directory && right[index][1] === messages)
);

function useDirectoryCostSlices(): DirectorySlices {
  const { childStores } = useSyncRuntime();
  const cacheRef = React.useRef<DirectorySlices | null>(null);
  const getSnapshot = React.useCallback((): DirectorySlices => {
    const sessions: SessionSliceEntry[] = [];
    const messages: MessageSliceEntry[] = [];
    for (const [directory, store] of childStores.children) {
      const state = store.getState();
      sessions.push([directory, state.session]);
      messages.push([directory, state.message]);
    }
    const cached = cacheRef.current;
    if (cached && sameSessionSlices(cached.sessions, sessions) && sameMessageSlices(cached.messages, messages)) {
      return cached;
    }
    const next: DirectorySlices = { sessions, messages };
    cacheRef.current = next;
    return next;
  }, [childStores]);
  const subscribe = React.useCallback(
    (notify: () => void) => {
      const unsubSessions = childStores.subscribeAllSelected((state) => state.session, notify);
      const unsubMessages = childStores.subscribeAllSelected((state) => state.message, notify);
      return () => {
        unsubSessions();
        unsubMessages();
      };
    },
    [childStores],
  );
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useSubagentCostRollup(sessionId: string | null): SubagentCostRollup {
  const activeChildrenByParentId = useGlobalSessionsStore((state) => state.structure.activeChildrenByParentId);
  const entityById = useGlobalSessionsStore((state) => state.entityById);
  const byParent = useSubagentsStore((state) => state.byParent);
  const { sessions, messages } = useDirectoryCostSlices();
  useSubagentCostHydration(sessionId);


  const tree = React.useMemo(
    () => readSessionCostTree({
      activeChildrenByParentId,
      isListed: (id) => entityById.has(id),
      sessionSlices: sessions,
      messageSlices: messages,
      byParent,
    }),
    [activeChildrenByParentId, byParent, entityById, messages, sessions],
  );

  return React.useMemo(() => computeRollup(tree, sessionId), [tree, sessionId]);
}

