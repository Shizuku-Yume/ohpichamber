import { describe, expect, test } from 'bun:test';
import type { Session, Subagent } from '@ohpichamber/agent-contract';
import type { SessionCostTree } from './subagentCost';
import { computeRollup } from './useSubagentCostRollup';

function makeSession(sessionId: string, parentSessionId?: string): Session {
  const session: Session = {
    sessionId,
    projectId: 'project',
    workspaceId: 'workspace',
    displayPath: sessionId,
    rootSessionId: parentSessionId ? 'root' : sessionId,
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

function treeOf(
  list: Session[],
  costs: Record<string, number> = {},
  subagents: Record<string, Subagent[]> = {},
): SessionCostTree {
  const childIds = new Map<string, string[]>();
  for (const session of list) {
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

const sessions: Session[] = [
  makeSession('root'),
  makeSession('a', 'root'),
  makeSession('b', 'root'),
  makeSession('a1', 'a'),
];

describe('computeRollup', () => {
  test('sums own cost plus every descendant', () => {
    const result = computeRollup(treeOf(sessions, { root: 1, a: 2, b: 3, a1: 5 }), 'root');
    expect(result.totalCost).toBe(11);
    expect(result.ownCost).toBe(1);
    expect(result.subagentCost).toBe(10);
    expect(result.subagentCount).toBe(3);
    expect(result.perChildCost.get('a')).toBe(7);
    expect(result.perChildCost.get('b')).toBe(3);
  });

  test('preserves descendant count while cost is unavailable', () => {
    const result = computeRollup(treeOf(sessions), 'root');
    expect(result.totalCost).toBeNull();
    expect(result.subagentCount).toBe(3);
    expect(result.ownCost).toBe(0);
    expect(result.subagentCost).toBe(0);
    expect(result.perChildCost.size).toBe(0);
  });

  test('returns no descendants or cost for a session with no children', () => {
    const result = computeRollup(treeOf(sessions), 'a1');
    expect(result.totalCost).toBeNull();
    expect(result.subagentCount).toBe(0);
  });

  test('returns null total for a null sessionId', () => {
    const result = computeRollup(treeOf(sessions), null);
    expect(result.totalCost).toBeNull();
    expect(result.subagentCount).toBe(0);
  });

  test('returns null total for an unknown sessionId', () => {
    const result = computeRollup(treeOf(sessions), 'missing');
    expect(result.totalCost).toBeNull();
    expect(result.subagentCount).toBe(0);
  });
});

test('unknown parent, child or grandchild suppresses the total, not a known sibling or a genuine zero', () => {
  const amounts = { root: 1, a: 2, b: 0, a1: 3 };
  for (const missing of ['root', 'a', 'a1'] as const) {
    const { [missing]: _unknown, ...costs } = amounts;
    const result = computeRollup(treeOf(sessions, costs), 'root');
    expect(result.totalCost).toBeNull();
    expect(result.subagentCount).toBe(3);
    expect(result.perChildCost.get('b')).toBe(0);
  }
  expect(computeRollup(treeOf(sessions, { root: 0, a: 0, b: 0, a1: 0 }), 'root').totalCost).toBe(0);
});

test('flat OMP rows and nested sessions count once and a missing direct amount is not a free subagent', () => {
  const row: Subagent = { parentSessionId: 'root', subagentId: 'task', childSessionId: 'a', role: 'task', status: 'completed' };
  const nested: Subagent = { ...row, parentSubagentId: 'task', subagentId: 'nested', childSessionId: 'a1' };
  const rollup = (...rows: Subagent[]) => computeRollup(treeOf(sessions, { root: 1, b: 2 }, { root: rows }), 'root');
  expect(rollup({ ...row, directCost: 2 }, nested).totalCost).toBeNull();
  expect(rollup({ ...row, treeCost: 3 }, { ...nested, cost: 1 }).totalCost).toBeNull();
  expect(rollup({ ...row, directCost: 2 }, { ...nested, cost: 1 }).totalCost).toBe(6);
  const anonymous = { ...row, subagentId: 'anonymous', childSessionId: undefined };
  expect(rollup({ ...row, cost: 0 }, { ...nested, treeCost: 0 }, anonymous).totalCost).toBeNull();
  expect(rollup({ ...row, cost: 0 }, { ...nested, treeCost: 0 }, { ...anonymous, directCost: 0 }).totalCost).toBe(3);
});
