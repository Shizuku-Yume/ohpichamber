import type { Message, Session, Subagent } from '@ohpichamber/agent-contract';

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
    if (message.role === 'assistant' && amount === undefined) {
      messageCostCache.set(messages, undefined);
      return undefined;
    }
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
  subagentReadFailed?: (sessionId: string) => boolean;
};

export function computeSubtreeCost(
  id: string,
  tree: SessionCostTree,
  visited: Set<string> = new Set(),
): number | null {
  const direct = new Map<string, number>();
  const walk = (sessionId: string): number | null => {
    if (visited.has(sessionId)) return 0;
    if (tree.subagentReadFailed?.(sessionId)) return null;
    visited.add(sessionId);
    const own = direct.get(sessionId) ?? tree.readSessionCost(sessionId);
    if (own === undefined || !Number.isFinite(own) || own < 0) return null;
    let total = own;

    const children = new Set(tree.childIdsOf(sessionId));
    const rows = tree.subagentsOf?.(sessionId) ?? [];
    const parents = new Set(rows.map((row) => row.parentSubagentId));
    for (const row of rows) {
      const child = row.childSessionId;
      const nested = parents.has(row.subagentId) || Boolean(child &&
        (tree.childIdsOf(child)?.length || tree.subagentsOf?.(child)?.length));
      const amount = readSubagentOwnCost(row, nested);
      if (child) {
        children.add(child);
        if (amount !== undefined) direct.set(child, amount);
      } else {
        if (amount === undefined || !Number.isFinite(amount) || amount < 0) return null;
        total += amount;
      }
    }
    for (const child of children) {
      const cost = walk(child);
      if (cost === null) return null;
      total += cost;
    }
    return Number.isFinite(total) ? total : null;
  };
  return walk(id);
}
