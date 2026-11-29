import { describe, expect, test } from 'bun:test';
import type { Session } from '@openchamber/agent-contract';
import type { SessionNode } from './types';
import { listedChildren } from './listedChildren';

// SAFETY: the filter reads only the identity, parent, and metadata of a session.
const session = (sessionId: string, fields: Partial<Session> = {}): Session => ({
  sessionId,
  projectId: 'project-a',
  workspaceId: 'workspace-a',
  displayPath: '/repo',
  rootSessionId: sessionId,
  createdAt: 1,
  updatedAt: 1,
  epoch: '1',
  headSequence: '0',
  runtimeStatus: 'idle',
  activeRunId: null,
  ...fields,
} as Session);

const node = (sessionId: string, children: SessionNode[] = []): SessionNode => ({ session: session(sessionId), children, worktree: null });
const child = (value: Session): SessionNode => ({ session: value, children: [], worktree: null });

describe('listedChildren', () => {
  test('lists the sessions an agent spawned while subagent sessions are shown', () => {
    const subagent = child(session('sub', { parentSessionId: 'parent' }));
    const parent = node('parent', [subagent]);

    expect(listedChildren(parent)).toEqual([subagent]);
    expect(listedChildren(parent, true)).toEqual([subagent]);
  });

  test('hides a spawned session when subagent sessions are hidden, keeping other children', () => {
    const subagent = child(session('sub', { parentSessionId: 'parent' }));
    const review = child(session('review', {
      parentSessionId: 'parent',
      // SAFETY: as above.
      metadata: { openchamber: { kind: 'review', originalSessionID: 'parent' } } as unknown as Session['metadata'],
    }));
    const parent = node('parent', [subagent, review]);

    expect(listedChildren(parent, false)).toEqual([review]);
  });

  test('keeps withholding a workflow agent session in both modes', () => {
    // SAFETY: the fixture stands in for a server record the sidebar's own parser reads.
    const workflowAgent = child(session('workflow', { metadata: { openchamber: { kind: 'workflow-agent' } } as unknown as Session['metadata'] }));
    const parent = node('parent', [workflowAgent]);

    expect(listedChildren(parent)).toEqual([]);
    expect(listedChildren(parent, false)).toEqual([]);
  });

  test('returns the children unchanged when nothing is withheld', () => {
    const parent = node('parent', [child(session('child'))]);

    expect(listedChildren(parent)).toBe(parent.children);
    expect(listedChildren(parent, false)).toBe(parent.children);
  });
});
