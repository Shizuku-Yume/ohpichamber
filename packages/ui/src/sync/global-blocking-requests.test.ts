import { beforeEach, describe, expect, test } from 'bun:test';
import type { ApprovalRequest, CanonicalEvent, QuestionRequest, Session } from '@ohpichamber/agent-contract';
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from '@/stores/globalSessions';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { applyGlobalBlockingRequestEvents, applyGlobalPendingPages, applyWaitingPageEvent, captureGlobalPendingPagesRevisions, replaceGlobalBlockingRequestSnapshot, resetGlobalBlockingRequests, seedGlobalBlockingRequests, settleSeededBlockingRequestsForSettledSessions, useGlobalBlockingRequestsStore } from './global-blocking-requests';
const approval = (approvalId: string, sessionId: string): ApprovalRequest => ({ version: '1', epoch: 'epoch_1', workerGeneration: 'worker_1', approvalId, sessionId, turnId: 'turn_1', toolCallId: `tool_${approvalId}`, toolName: 'bash', actionType: 'bash_command', commandSummary: 'ls', details: {}, status: 'pending', requestedAt: 1 });
const question = (questionId: string, sessionId: string): QuestionRequest => ({ version: '1', epoch: 'epoch_1', workerGeneration: 'worker_1', questionId, sessionId, turnId: 'turn_1', prompt: 'Continue?', status: 'pending', requestedAt: 1 });
const event = (type: CanonicalEvent['type'], fields: Record<string, unknown>): CanonicalEvent => ({ sessionId: String(fields.sessionId ?? 'session_1'), epoch: 'epoch_1', sequence: '1', timestamp: 1, type, ...fields } as CanonicalEvent);
const session = (sessionId: string): Session => ({ sessionId, projectId: 'project_1', workspaceId: 'workspace_1', displayPath: '.', rootSessionId: sessionId, createdAt: 1, updatedAt: 1, epoch: 'epoch_1', headSequence: '0', runtimeStatus: 'running', activeRunId: 'run_1', mode: { kind: 'main' }, metadata: null, metadataRevision: '0', archiveRevision: '0' });
const bySession = () => useGlobalBlockingRequestsStore.getState().bySession;
beforeEach(() => {
  resetGlobalBlockingRequests();
  resetWorkspaceDirectories();
  registerWorkspaceDirectory('workspace_1', '/repo');
  useGlobalSessionsStore.getState().applySnapshot([session('session_1')], [], 'ready');
});
describe('global native blocking requests', () => {
  test('tracks approval and question requests and settles by native IDs', () => {
    applyGlobalBlockingRequestEvents('/repo', [event('approval.requested', { sessionId: 'session_1', approval: approval('approval_1', 'session_1') }), event('question.requested', { sessionId: 'session_1', question: question('question_1', 'session_1') })]);
    expect(bySession().get('session_1')?.permissions[0].approvalId).toBe('approval_1');
    expect(bySession().get('session_1')?.forms[0].questionId).toBe('question_1');
    const resolvedApproval = { ...approval('approval_1', 'session_1'), version: '2' as const, status: 'approved' as const, resolvedAt: 2, resolution: { decision: 'approve' as const } };
    const resolvedQuestion = { ...question('question_1', 'session_1'), version: '2' as const, status: 'cancelled' as const, resolvedAt: 2 };
    applyGlobalBlockingRequestEvents('/repo', [event('approval.resolved', { sessionId: 'session_1', approval: resolvedApproval }), event('question.resolved', { sessionId: 'session_1', question: resolvedQuestion })]);
    expect(bySession().has('session_1')).toBe(false);
  });
  test('deletion clears a session without affecting siblings', () => {
    applyGlobalBlockingRequestEvents('/repo', [event('approval.requested', { sessionId: 'session_1', approval: approval('approval_1', 'session_1') }), event('approval.requested', { sessionId: 'session_2', approval: approval('approval_2', 'session_2') })]);
    applyGlobalBlockingRequestEvents('/repo', [event('session.deleted', { sessionId: 'session_1', deletedSessionIds: ['session_1'] })]);
    expect(bySession().has('session_1')).toBe(false); expect(bySession().has('session_2')).toBe(true);
  });
  test('seeding is additive and does not override live entries', () => {
    const first = approval('approval_1', 'session_1'); const second = approval('approval_2', 'session_2');
    seedGlobalBlockingRequests([{ sessionId: 'session_1', directory: '/repo', permissions: [first], forms: [] }]);
    seedGlobalBlockingRequests([{ sessionId: 'session_1', directory: '/other', permissions: [second], forms: [] }, { sessionId: 'session_2', directory: '/other', permissions: [second], forms: [] }]);
    expect(bySession().get('session_1')?.permissions[0].approvalId).toBe('approval_1'); expect(bySession().has('session_2')).toBe(true);
  });
  test('authoritative snapshot replaces pending scope and ignores prior epoch events', () => {
    const current = approval('approval_1', 'session_1');
    replaceGlobalBlockingRequestSnapshot('/repo', {
      session: { sessionId: 'session_1', projectId: 'project_1', workspaceId: 'workspace_1', displayPath: '.', rootSessionId: 'session_1', createdAt: 1, updatedAt: 1, epoch: 'epoch_1', headSequence: '4', runtimeStatus: 'awaiting_approval', activeRunId: 'run_1', mode: { kind: 'main' } },
      cursor: 'epoch_1:4', activeRun: null, branch: { branchId: 'branch_1', branchVersion: '0', leafMessageId: null },
      window: { firstTurnId: null, lastTurnId: null, firstMessageId: null, lastMessageId: null, hasEarlier: false }, turns: [], messages: [], approvals: [current], questions: [], requestRecovery: { pendingSet: 'replace', priorEpochs: 'expired' },
    });
    expect(bySession().get('session_1')?.permissions[0]?.approvalId).toBe('approval_1');
    const old = { ...current, epoch: 'epoch_0', version: '2' as const };
    applyGlobalBlockingRequestEvents('/repo', [event('approval.resolved', { sessionId: 'session_1', epoch: 'epoch_0', approval: old })]);
    expect(bySession().get('session_1')?.permissions[0]?.approvalId).toBe('approval_1');
    replaceGlobalBlockingRequestSnapshot('/repo', {
      session: { sessionId: 'session_1', projectId: 'project_1', workspaceId: 'workspace_1', displayPath: '.', rootSessionId: 'session_1', createdAt: 1, updatedAt: 2, epoch: 'epoch_1', headSequence: '5', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' } },
      cursor: 'epoch_1:5', activeRun: null, branch: { branchId: 'branch_1', branchVersion: '0', leafMessageId: null },
      window: { firstTurnId: null, lastTurnId: null, firstMessageId: null, lastMessageId: null, hasEarlier: false }, turns: [], messages: [], approvals: [], questions: [], requestRecovery: { pendingSet: 'replace', priorEpochs: 'expired' },
    });
    expect(bySession().has('session_1')).toBe(false);
  });
  test('host-announced page waits block and settle by exact page id', () => {
    applyWaitingPageEvent({ type: 'waiting', sessionId: 'session_1', pageId: 'call_1', title: 'Pick a layout' });
    applyWaitingPageEvent({ type: 'waiting', sessionId: 'session_1', pageId: 'call_2', title: 'Enter the API token' });
    expect(bySession().get('session_1')?.pages).toEqual([
      { id: 'call_1', sessionId: 'session_1', title: 'Pick a layout' },
      { id: 'call_2', sessionId: 'session_1', title: 'Enter the API token' },
    ]);
    // Duplicate announcements of the same waiting page do not duplicate it.
    applyWaitingPageEvent({ type: 'waiting', sessionId: 'session_1', pageId: 'call_1', title: 'Pick a layout' });
    expect(bySession().get('session_1')?.pages).toHaveLength(2);
    applyWaitingPageEvent({ type: 'settled', sessionId: 'session_1', pageId: 'call_1' });
    expect(bySession().get('session_1')?.pages).toEqual([{ id: 'call_2', sessionId: 'session_1', title: 'Enter the API token' }]);
    // Settling an unknown page or session is a no-op, never an empty marker.
    applyWaitingPageEvent({ type: 'settled', sessionId: 'session_1', pageId: 'unknown' });
    applyWaitingPageEvent({ type: 'settled', sessionId: 'other', pageId: 'call_2' });
    expect(bySession().get('session_1')?.pages).toHaveLength(1);
    applyWaitingPageEvent({ type: 'settled', sessionId: 'session_1', pageId: 'call_2' });
    expect(bySession().has('session_1')).toBe(false);
  });
  test('a canonical snapshot replaces approvals and questions but never clears host-side pages', () => {
    applyWaitingPageEvent({ type: 'waiting', sessionId: 'session_1', pageId: 'call_1', title: 'Pick' });
    replaceGlobalBlockingRequestSnapshot('/repo', {
      session: { sessionId: 'session_1', projectId: 'project_1', workspaceId: 'workspace_1', displayPath: '.', rootSessionId: 'session_1', createdAt: 1, updatedAt: 1, epoch: 'epoch_1', headSequence: '4', runtimeStatus: 'awaiting_input', activeRunId: 'run_1', mode: { kind: 'main' } },
      cursor: 'epoch_1:4', activeRun: null, branch: { branchId: 'branch_1', branchVersion: '0', leafMessageId: null },
      window: { firstTurnId: null, lastTurnId: null, firstMessageId: null, lastMessageId: null, hasEarlier: false }, turns: [], messages: [], approvals: [], questions: [question('question_1', 'session_1')], requestRecovery: { pendingSet: 'replace', priorEpochs: 'expired' },
    });
    expect(bySession().get('session_1')?.forms).toHaveLength(1);
    expect(bySession().get('session_1')?.pages).toEqual([{ id: 'call_1', sessionId: 'session_1', title: 'Pick' }]);
    // A waiting page announced without a known directory is dropped rather than misfiled.
    applyWaitingPageEvent({ type: 'waiting', sessionId: 'session_unknown', pageId: 'call_9', title: 'Lost' });
    expect(bySession().has('session_unknown')).toBe(false);
  });
  test('session deletion clears pages with the rest of its blocking state', () => {
    applyWaitingPageEvent({ type: 'waiting', sessionId: 'session_1', pageId: 'call_1', title: 'Pick' });
    applyGlobalBlockingRequestEvents('/repo', [event('session.deleted', { sessionId: 'session_1', deletedSessionIds: ['session_1'] })]);
    expect(bySession().has('session_1')).toBe(false);
  });
  test('a cold-seeded session settles when the authoritative list no longer waits on the user', () => {
    seedGlobalBlockingRequests([{ sessionId: 'session_1', directory: '/repo', permissions: [approval('approval_1', 'session_1')], forms: [question('question_1', 'session_1')] }]);
    expect(bySession().has('session_1')).toBe(true);
    // The approval was answered from another client while the session's stream
    // was down: no resolve event arrives. The list re-read settles the seed.
    settleSeededBlockingRequestsForSettledSessions('/repo', ['session_1']);
    expect(bySession().has('session_1')).toBe(false);
    // A fresh request for the session streams in cleanly afterwards.
    applyGlobalBlockingRequestEvents('/repo', [event('approval.requested', { sessionId: 'session_1', approval: approval('approval_2', 'session_1') })]);
    expect(bySession().get('session_1')?.permissions[0]?.approvalId).toBe('approval_2');
  });
  test('a live resolve event settles a cold seed without the list', () => {
    seedGlobalBlockingRequests([{ sessionId: 'session_1', directory: '/repo', permissions: [approval('approval_1', 'session_1')], forms: [] }]);
    const resolvedApproval = { ...approval('approval_1', 'session_1'), version: '2' as const, status: 'approved' as const, resolvedAt: 2, resolution: { decision: 'approve' as const } };
    applyGlobalBlockingRequestEvents('/repo', [event('approval.resolved', { sessionId: 'session_1', approval: resolvedApproval })]);
    expect(bySession().has('session_1')).toBe(false);
  });
  test('the list settle leaves live, foreign-directory and snapshot-owned entries alone', () => {
    seedGlobalBlockingRequests([{ sessionId: 'session_1', directory: '/repo', permissions: [approval('approval_1', 'session_1')], forms: [] }]);
    seedGlobalBlockingRequests([{ sessionId: 'session_2', directory: '/other', permissions: [approval('approval_2', 'session_2')], forms: [] }]);
    // Stream-owned entries (no seed guard gap) are not the list's business.
    applyGlobalBlockingRequestEvents('/repo', [event('approval.requested', { sessionId: 'session_3', approval: approval('approval_3', 'session_3') })]);
    settleSeededBlockingRequestsForSettledSessions('/repo', ['session_1', 'session_2', 'session_3']);
    expect(bySession().has('session_1')).toBe(false);
    expect(bySession().has('session_2')).toBe(true);
    expect(bySession().get('session_3')?.permissions[0]?.approvalId).toBe('approval_3');
    // A session the snapshot authority already owns never settles here either.
    replaceGlobalBlockingRequestSnapshot('/repo', {
      session: { sessionId: 'session_4', projectId: 'project_1', workspaceId: 'workspace_1', displayPath: '.', rootSessionId: 'session_4', createdAt: 1, updatedAt: 1, epoch: 'epoch_1', headSequence: '4', runtimeStatus: 'awaiting_approval', activeRunId: 'run_1', mode: { kind: 'main' } },
      cursor: 'epoch_1:4', activeRun: null, branch: { branchId: 'branch_1', branchVersion: '0', leafMessageId: null },
      window: { firstTurnId: null, lastTurnId: null, firstMessageId: null, lastMessageId: null, hasEarlier: false }, turns: [], messages: [], approvals: [approval('approval_4', 'session_4')], questions: [], requestRecovery: { pendingSet: 'replace', priorEpochs: 'expired' },
    });
    settleSeededBlockingRequestsForSettledSessions('/repo', ['session_4']);
    expect(bySession().get('session_4')?.permissions[0]?.approvalId).toBe('approval_4');
  });
});

describe('authoritative host pending pages', () => {
  test('a host pending snapshot seeds pages for a session the stream never announced', () => {
    applyGlobalPendingPages(new Map([['session_1', [{ id: 'call_1', sessionId: 'session_1', title: 'Pick a layout' }]]]), captureGlobalPendingPagesRevisions());
    expect(bySession().get('session_1')?.pages).toEqual([{ id: 'call_1', sessionId: 'session_1', title: 'Pick a layout' }]);
    expect(bySession().get('session_1')?.directory).toBe('/repo');
  });
  test('a host snapshot that lacks the session clears its stale pages but keeps approvals and forms', () => {
    applyGlobalBlockingRequestEvents('/repo', [event('approval.requested', { sessionId: 'session_1', approval: approval('approval_1', 'session_1') })]);
    applyWaitingPageEvent({ type: 'waiting', sessionId: 'session_1', pageId: 'call_1', title: 'Pick' });
    expect(bySession().get('session_1')?.pages).toHaveLength(1);
    const captured = captureGlobalPendingPagesRevisions();
    applyGlobalPendingPages(new Map(), captured);
    expect(bySession().get('session_1')?.pages).toEqual([]);
    expect(bySession().get('session_1')?.permissions).toHaveLength(1);
  });
  test('a later host snapshot replaces the page set of a session it carries', () => {
    applyGlobalPendingPages(new Map([['session_1', [{ id: 'call_1', sessionId: 'session_1', title: 'Pick' }]]]), captureGlobalPendingPagesRevisions());
    applyGlobalPendingPages(new Map([['session_1', [{ id: 'call_2', sessionId: 'session_1', title: 'Next' }]]]), captureGlobalPendingPagesRevisions());
    expect(bySession().get('session_1')?.pages).toEqual([{ id: 'call_2', sessionId: 'session_1', title: 'Next' }]);
  });
  test('a live page event newer than the snapshot capture survives the older snapshot application', () => {
    const captured = captureGlobalPendingPagesRevisions();
    applyWaitingPageEvent({ type: 'waiting', sessionId: 'session_1', pageId: 'call_live', title: 'Live' });
    applyGlobalPendingPages(new Map(), captured);
    expect(bySession().get('session_1')?.pages).toEqual([{ id: 'call_live', sessionId: 'session_1', title: 'Live' }]);
    const capturedSettle = captureGlobalPendingPagesRevisions();
    applyWaitingPageEvent({ type: 'settled', sessionId: 'session_1', pageId: 'call_live' });
    applyGlobalPendingPages(new Map([['session_1', [{ id: 'call_live', sessionId: 'session_1', title: 'Live' }]]]), capturedSettle);
    expect(bySession().has('session_1')).toBe(false);
  });
  test('pages for an unknown session without a resolvable directory are dropped, never misfiled', () => {
    applyGlobalPendingPages(new Map([['session_unknown', [{ id: 'call_1', sessionId: 'session_unknown', title: 'Lost' }]]]), captureGlobalPendingPagesRevisions());
    expect(bySession().has('session_unknown')).toBe(false);
  });
});
