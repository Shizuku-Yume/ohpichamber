import { describe, expect, test } from 'bun:test';
import type { Message, Session, Subagent } from '@ohpichamber/agent-contract';
import { buildChildrenIndex, computeSubtreeCost, formatCost, sumMessagesCost, type SessionCostTree } from './subagentCost';

function makeSession(sessionId: string, parentSessionId?: string): Session {
  const session: Session = {
    sessionId,
    projectId: 'project',
    workspaceId: 'workspace',
    displayPath: sessionId,
    rootSessionId: parentSessionId ?? sessionId,
    createdAt: 0,
    updatedAt: 0,
    epoch: '0',
    headSequence: '0',
    runtimeStatus: 'idle',
    activeRunId: null,
    mode: { kind: 'main' },
    archivedAt: undefined,
    metadata: null,
    metadataRevision: '0',
    archiveRevision: '0',
  };
  if (parentSessionId) session.parentSessionId = parentSessionId;
  return session;
}

function makeMessage(sessionId: string, costTotal?: number): Message {
  const message: Message = {
    messageId: `${sessionId}-m`,
    sessionId,
    turnId: 'turn-1',
    role: 'assistant',
    createdAt: 1,
    parts: [],
  };
  if (costTotal !== undefined) {
    message.usage = {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: costTotal, cacheRead: 0, cacheWrite: 0, total: costTotal },
    };
  }
  return message;
}

function treeOf(
  sessions: Session[],
  costs: Record<string, number> = {},
  subagents: Record<string, Subagent[]> = {},
): SessionCostTree {
  const childIds = new Map<string, string[]>();
  for (const session of sessions) {
    if (session.parentSessionId) {
      childIds.set(session.parentSessionId, [...(childIds.get(session.parentSessionId) ?? []), session.sessionId]);
    }
  }
  return {
    readSessionCost: (id) => costs[id],
    childIdsOf: (id) => childIds.get(id),
    subagentsOf: (id) => subagents[id],
  };
}

describe('buildChildrenIndex', () => {
  test('groups sessions by parentSessionId', () => {
    const root = makeSession('root');
    const childA = makeSession('a', 'root');
    const childB = makeSession('b', 'root');
    const index = buildChildrenIndex([root, childA, childB]);
    expect(index.get('root')).toEqual([childA, childB]);
  });
});

describe('formatCost', () => {
  test('prefixes with $ and trims trailing zeros', () => {
    expect(formatCost(1.5)).toBe('$1.5');
    expect(formatCost(0.0001)).toBe('$0.0001');
    expect(formatCost(2)).toBe('$2');
  });
});

describe('sumMessagesCost', () => {
  test('sums assistant message usage cost and returns undefined when absent', () => {
    expect(sumMessagesCost([])).toBeUndefined();
    expect(sumMessagesCost([makeMessage('s1')])).toBeUndefined();
    expect(sumMessagesCost([makeMessage('s1', 0)])).toBe(0);
    expect(sumMessagesCost([makeMessage('s1', 0.5), makeMessage('s1')])).toBeUndefined();
    expect(sumMessagesCost([{ ...makeMessage('s1'), role: 'user' }, makeMessage('s1', 0.5)])).toBe(0.5);
    expect(sumMessagesCost([makeMessage('s1', 1.25), makeMessage('s1', 0.75)])).toBe(2);
  });
});

describe('computeSubtreeCost', () => {
  test('sums own message cost and child sessions', () => {
    const root = makeSession('root');
    const childA = makeSession('a', 'root');
    const childB = makeSession('b', 'root');
    const tree = treeOf([root, childA, childB], { root: 1, a: 2, b: 3 });
    expect(computeSubtreeCost('root', tree)).toBe(6);
  });

  test('rolls up cost through subagent records without double-counting overlapping child sessions', () => {
    const root = makeSession('root');
    const child = makeSession('child-session', 'root');
    const tree = treeOf(
      [root, child],
      { root: 1, 'child-session': 2 },
      {
        root: [{
          subagentId: 'sub-1',
          parentSessionId: 'root',
          childSessionId: 'child-session',
          role: 'task',
          status: 'completed',
          cost: 2,
        }],
      },
    );
    expect(computeSubtreeCost('root', tree)).toBe(3);
  });

  test('rolls up nested descendants and guards against parent cycles', () => {
    const a = makeSession('a', 'b');
    const b = makeSession('b', 'a');
    expect(computeSubtreeCost('a', treeOf([a, b], { a: 1, b: 2 }))).toBe(3);

    const root = makeSession('root');
    const child = makeSession('child', 'root');
    const grandchild = makeSession('grandchild', 'child');
    const tree = treeOf([root, child, grandchild], { root: 1, child: 2, grandchild: 4 });
    expect(computeSubtreeCost('root', tree)).toBe(7);
    expect(computeSubtreeCost('child', tree)).toBe(6);
  });

  test('returns null when neither messages nor subagents carry spend', () => {
    const root = makeSession('root');
    expect(computeSubtreeCost('root', treeOf([root]))).toBeNull();
    expect(computeSubtreeCost('missing', treeOf([]))).toBeNull();
  });

  test('treats explicit zero cost as 0, not null', () => {
    const root = makeSession('root');
    const child = makeSession('child', 'root');
    expect(computeSubtreeCost('root', treeOf([root, child], { root: 0, child: 0 }))).toBe(0);
  });
});
