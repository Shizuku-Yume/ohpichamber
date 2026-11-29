import { describe, expect, test } from 'bun:test';
import type { Session, SessionMetadata } from '@openchamber/agent-contract';
import type { SessionNode } from './types';
import { listedChildren } from './listedChildren';

const session = (sessionId: string, fields: Partial<Session> = {}): Session => {
  const metadata: SessionMetadata | null = fields.metadata === undefined ? null : fields.metadata;
  return {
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
    mode: { kind: 'main' },
    archiveRevision: '0',
    ...fields,
    sessionId,
    metadata,
    metadataRevision: metadata === null ? '0' : '1',
  };
};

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
      metadata: { openchamber: { kind: 'review', originalSessionID: 'parent' } },
    }));
    const parent = node('parent', [subagent, review]);

    expect(listedChildren(parent, false)).toEqual([review]);
  });

  test('keeps withholding a workflow agent session in both modes', () => {
    // Workflow-agent metadata predates the strict session schema, whose `kind` literal
    // admits only 'review'; the production parser reads it leniently. The fixture
    // round-trips the record through JSON the way the server's wire format delivers it.
    const workflowAgentMetadata: SessionMetadata = JSON.parse('{"openchamber":{"kind":"workflow-agent"}}');
    const workflowAgent = child(session('workflow', { metadata: workflowAgentMetadata }));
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
