import { isSubagentSession } from '@/lib/sessionWorkLineage';
import { isWorkflowAgentSession } from '@/lib/sessionWorkflowMetadata';
import type { SessionNode } from './types';

const shownAsChildRow = (child: SessionNode, showSubagentSessions: boolean): boolean => (
  !isWorkflowAgentSession(child.session)
  && (showSubagentSessions || !isSubagentSession(child.session))
);

export const listedChildren = (node: SessionNode, showSubagentSessions = true): readonly SessionNode[] => (
  node.children.some((child) => !shownAsChildRow(child, showSubagentSessions))
    ? node.children.filter((child) => shownAsChildRow(child, showSubagentSessions))
    : node.children
);

const containsSession = (root: SessionNode, id: string): boolean => {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) break;
    if (node.session.sessionId === id) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
};

export const pageChildList = (
  children: readonly SessionNode[],
  increment: number,
  limit: number | undefined,
  openSessionId?: string | null,
) => {
  if (children.length <= increment) return { shown: children, control: null };
  const requestedCount = Math.max(increment, limit ?? increment);
  const shown = children.slice(0, requestedCount);
  const currentCount = shown.length;
  const hiddenNodes = children.slice(currentCount);
  if (openSessionId) {
    const active = hiddenNodes.findIndex((node) => containsSession(node, openSessionId));
    if (active >= 0) shown.push(...hiddenNodes.splice(active, 1));
  }
  const more = hiddenNodes.length > 0;
  const fewer = requestedCount > increment;
  return {
    shown,
    control: more || fewer ? { more, fewer, hiddenNodes, currentCount, requestedCount, increment } : null,
  };
};
