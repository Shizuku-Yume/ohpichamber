import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { Session } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import * as runtime from '@/lib/runtime-switch';
import * as archives from '@/lib/worktrees/worktreeArchive';
import * as worktrees from '@/lib/worktrees/worktreeManager';
import * as git from '@/lib/gitApi';
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from '@/stores/globalSessions';
import { useProjectsStore } from '@/stores/useProjectsStore';
import * as sessionArchive from '@/sync/session-archive';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { withMultiRunMembership } from './identity';
import { keepRunMember } from './keep';
import { buildMultiRunIndex } from './runs';

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });
function sessionFixture(sessionId: string): Session {
  const session: Session = {
    sessionId, rootSessionId: sessionId, projectId: 'project', workspaceId: 'workspace', displayPath: '.',
    createdAt: 1, updatedAt: 1, epoch: 'epoch', headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' },
    metadata: {}, metadataRevision: '1', archiveRevision: '0'
  };
  session.metadata = withMultiRunMembership(session, { version: 1, sessionID: sessionId, group: { kind: 'id', id: '9f512893-6e63-4e49-a534-5de733ca103e' }, groupSlug: 'run', role: 'run', providerID: 'provider', modelID: 'model' });
  return session;
}
function fixture() {
  resetWorkspaceDirectories();
  registerWorkspaceDirectory('workspace', '/repo');
  useProjectsStore.setState({ projects: [{ id: 'project', path: '/repo' }] });
  const sessions = ['a', 'b', 'c'].map(sessionFixture);
  const run = [...buildMultiRunIndex(sessions, (session) => session.projectId).runs.values()][0];
  const archive = spyOn(sessionArchive, 'archiveSessions').mockImplementation(async (ids) => ({ archivedIds: ids, failedIds: [] }));
  const remove = spyOn(worktrees, 'removeProjectWorktree');
  spies.push(archive, remove);
  return { sessions, run, archive, remove, sessionById: new Map(sessions.map((session) => [session.sessionId, session])) };
}

describe('canonical keep member cleanup', () => {
  test('failed authoritative member read is isolated and project root is never removed', async () => {
    const api = fixture();
    spies.push(spyOn(canonicalClient, 'listSessions').mockResolvedValue({ items: api.sessions, errors: { b: 'read_failed' } }));
    expect(await keepRunMember(api.run, 'a', api.sessionById)).toEqual({ keptSessionId: 'a', archivedIds: ['c'], failures: [{ sessionId: 'b', reason: 'membership-changed' }] });
    expect(api.archive.mock.calls.map(([ids]) => ids)).toEqual([['c']]);
    expect(api.remove.mock.calls.length).toBe(0);
  });
  test('runtime switch after discovery prevents archive and removal', async () => {
    const api = fixture();
    let key = 'first';
    spies.push(spyOn(runtime, 'getRuntimeKey').mockImplementation(() => key));
    spies.push(spyOn(canonicalClient, 'listSessions').mockImplementation(async () => { key = 'next'; return { items: api.sessions, errors: {} }; }));
    await expect(keepRunMember(api.run, 'a', api.sessionById)).rejects.toThrow('Runtime changed');
    expect(api.archive.mock.calls.length).toBe(0);
    expect(api.remove.mock.calls.length).toBe(0);
  });
  test.each(['ok', 'failed', 'shared', 'changed'])('Host capture owns the losing checkout and never force-deletes it (%s)', async (outcome) => {
    const api = fixture();
    const member = api.sessions[1];
    member.workspaceId = 'worktree-workspace';
    registerWorkspaceDirectory(member.workspaceId, '/worktree');
    const worktree = { path: '/worktree', projectDirectory: '/repo', branch: 'lane', label: 'lane' };
    spies.push(spyOn(useSessionWorktreeStore.getState(), 'getWorktreeMetadata').mockImplementation((id) => id === 'b' ? worktree : undefined));
    const snapshot = spyOn(git, 'snapshotGitWorktree');
    const capture = spyOn(archives, 'archiveWorktreeWork').mockImplementation(async () => {
      if (outcome === 'failed') throw new Error('Host capture refused');
    });
    spies.push(snapshot, capture, spyOn(git, 'canArchiveWorktrees').mockReturnValue(true));
    spies.push(spyOn(canonicalClient, 'resolveWorkspace').mockResolvedValue({ projectId: 'project', workspaceId: member.workspaceId, name: 'lane' }));
    let reads = 0;
    spies.push(spyOn(canonicalClient, 'listSessions').mockImplementation(async (workspaceId) => {
      if (workspaceId !== member.workspaceId) return { items: api.sessions.filter((s) => s.workspaceId === workspaceId), errors: {} };
      const items = [++reads > 1 && outcome === 'changed' ? { ...member, metadata: null } : member];
      if (outcome === 'shared') items.push({ ...member, sessionId: 'another-chat' });
      return { items, errors: {} };
    }));
    const result = await keepRunMember(api.run, 'a', api.sessionById);
    expect(result.archivedIds).toEqual(['failed', 'changed'].includes(outcome) ? ['c'] : ['b', 'c']);
    expect(result.failures.map((failure) => failure.reason)).toEqual(
      outcome === 'ok' ? [] : [outcome === 'shared' ? 'worktree-in-use' : outcome === 'changed' ? 'membership-changed' : 'archive-failed'],
    );
    expect(api.archive.mock.calls.map(([ids]) => ids)).toEqual(outcome === 'shared' ? [['b'], ['c']] : [['c']]);
    expect(capture.mock.calls.map(([request]) => request.sessions)).toEqual(['shared', 'changed'].includes(outcome) ? [] : [[member]]);
    expect(snapshot.mock.calls).toHaveLength(0);
    expect(api.remove.mock.calls).toHaveLength(0);
  });

  test('changed archived membership retains its worktree and still cleans a sibling', async () => {
    const api = fixture();
    spies.push(spyOn(git, 'canArchiveWorktrees').mockReturnValue(false));
    const member = api.sessions[1];
    member.workspaceId = 'worktree-workspace';
    registerWorkspaceDirectory(member.workspaceId, '/worktree');
    spies.push(spyOn(useSessionWorktreeStore.getState(), 'getWorktreeMetadata').mockImplementation((sessionId) => sessionId === 'b'
      ? { path: '/worktree', projectDirectory: '/repo', branch: 'lane', label: 'lane' } : undefined));
    spies.push(spyOn(git, 'snapshotGitWorktree').mockResolvedValue({ head: 'head', commit: 'snapshot', ref: 'ref' }));
    spies.push(spyOn(canonicalClient, 'resolveWorkspace').mockResolvedValue({ projectId: 'project', workspaceId: member.workspaceId, name: 'lane' }));
    let worktreeReads = 0;
    spies.push(spyOn(canonicalClient, 'listSessions').mockImplementation(async (workspaceId) => ({
      items: workspaceId === member.workspaceId ? [++worktreeReads === 1 ? member : { ...member, archivedAt: 2, metadata: null }] : api.sessions.filter((session) => session.workspaceId === workspaceId), errors: {},
    })));
    expect(await keepRunMember(api.run, 'a', api.sessionById)).toEqual({ keptSessionId: 'a', archivedIds: ['b', 'c'], failures: [{ sessionId: 'b', reason: 'membership-changed' }] });
    expect(api.remove.mock.calls.length).toBe(0);
  });
});
