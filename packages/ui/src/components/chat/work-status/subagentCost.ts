import type { Message, Session, Subagent } from '@openchamber/agent-contract';

const trimZeros = (value: string): string =>
(value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value);

export const formatCost = (cost: number): string => `$${trimZeros(cost.toFixed(4))}`;

const messageCostCache = new WeakMap<readonly Message[], number | undefined>();

export function sumMessagesCost(messages: readonly Message[] | undefined): number | undefined {
  if (!messages || messages.length === 0) return undefined;
  if (messageCostCache.has(messages)) return messageCostCache.get(messages);
  let total = 0;
  let hasCost = false;
  for (const message of messages) {
    const amount = message.usage?.cost?.total;
    if (amount !== undefined) {
      hasCost = true;
      total += amount;
    }
  }
  const result = hasCost ? total : undefined;
  messageCostCache.set(messages, result);
  return result;
}

/**
 * Groups a flat live-session list by parentSessionId. One pass, O(n). Sessions
 * without a parentSessionId (roots) are simply absent as keys — callers look up
 * a specific id's children via `.get(id) ?? []`.
 */
export function buildChildrenIndex(sessions: readonly Session[]): Map<string, Session[]> {
  const index = new Map<string, Session[]>();
  for (const session of sessions) {
    const parentSessionId = session.parentSessionId;
    if (!parentSessionId) continue;
    const existing = index.get(parentSessionId);
    if (existing) {
      existing.push(session);
    } else {
      index.set(parentSessionId, [session]);
    }
  }
  return index;
}

export function readSubagentOwnCost(subagent: Subagent, hasNestedSubagents = false): number | undefined {
  if (subagent.cost !== undefined) return subagent.cost;
  if (subagent.directCost !== undefined) return subagent.directCost;
  if (!hasNestedSubagents && subagent.treeCost !== undefined) return subagent.treeCost;
  return undefined;
}

export type SessionCostTree = {
  readSessionCost: (sessionId: string) => number | undefined;
  childIdsOf: (sessionId: string) => readonly string[] | undefined;
  subagentsOf?: (sessionId: string) => readonly Subagent[] | undefined;
};

export function computeSubtreeCost(
  id: string,
  tree: SessionCostTree,
  visited: Set<string> = new Set(),
): number | null {
  if (visited.has(id)) return null;
  visited.add(id);

  const own = tree.readSessionCost(id);
  let hasCost = own !== undefined;
  let total = own ?? 0;

  const subagents = tree.subagentsOf?.(id) ?? [];
  const parentSubagentIds = new Set<string>();
  const allSubagentChildIds = new Set<string>();
  for (const sub of subagents) {
    if (sub.parentSubagentId) parentSubagentIds.add(sub.parentSubagentId);
    if (sub.childSessionId) allSubagentChildIds.add(sub.childSessionId);
  }

  for (const sub of subagents) {
    const subCost = readSubagentOwnCost(sub, parentSubagentIds.has(sub.subagentId));
    const childId = sub.childSessionId;
    if (childId) {
      if (subCost !== undefined) {
        hasCost = true;
        total += subCost;
        if (!visited.has(childId)) {
          visited.add(childId);
          for (const grandchildId of tree.childIdsOf(childId) ?? []) {
            if (allSubagentChildIds.has(grandchildId)) continue;
            const grandCost = computeSubtreeCost(grandchildId, tree, visited);
            if (grandCost !== null) {
              hasCost = true;
              total += grandCost;
            }
          }
          for (const nestedSub of tree.subagentsOf?.(childId) ?? []) {
            if (nestedSub.childSessionId && allSubagentChildIds.has(nestedSub.childSessionId)) continue;
            const nestedCost = readSubagentOwnCost(nestedSub);
            if (nestedCost !== undefined) {
              hasCost = true;
              total += nestedCost;
            }
          }
        }
      } else {
        const childCost = computeSubtreeCost(childId, tree, visited);
        if (childCost !== null) {
          hasCost = true;
          total += childCost;
        }
      }
    } else if (subCost !== undefined) {
      hasCost = true;
      total += subCost;
    }
  }

  for (const childId of tree.childIdsOf(id) ?? []) {
    if (allSubagentChildIds.has(childId)) continue;
    const childCost = computeSubtreeCost(childId, tree, visited);
    if (childCost !== null) {
      hasCost = true;
      total += childCost;
    }
  }

  return hasCost ? total : null;
}
