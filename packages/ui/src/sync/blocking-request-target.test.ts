import { beforeEach, describe, expect, test } from 'bun:test';
import type { ApprovalRequest, CanonicalEvent, QuestionRequest } from '@ohpichamber/agent-contract';
import { ChildStoreManager } from './child-store';
import { applyGlobalBlockingRequestEvents, resetGlobalBlockingRequests } from './global-blocking-requests';
import { findBlockingRequestTarget, openBlockingRequestTarget } from './blocking-request-target';
import { subscribeRequestReveal } from './request-reveal';
import { createSyncActionDeps, installSyncActionDepsForTests } from './sync-runtime-registry';
import { getRuntimeKey } from '@/lib/runtime-switch';

let releaseSyncDeps: (() => void) | null = null;
const installRefs = (childStores: ChildStoreManager, directory: string): void => {
  releaseSyncDeps?.();
  const deps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores, messageLoader: null, getDirectory: () => directory });
  deps.defaultDirectory = directory;
  releaseSyncDeps = installSyncActionDepsForTests(deps);
};

const approval = (approvalId: string, sessionId: string): ApprovalRequest => ({ version: '1', epoch: 'epoch_1', workerGeneration: 'worker_1', approvalId, sessionId, turnId: 'turn_1', toolCallId: `tool_${approvalId}`, toolName: 'bash', actionType: 'bash_command', commandSummary: 'ls', details: {}, status: 'pending', requestedAt: 1 });
const question = (questionId: string, sessionId: string): QuestionRequest => ({ version: '1', epoch: 'epoch_1', workerGeneration: 'worker_1', questionId, sessionId, turnId: 'turn_1', prompt: 'Continue?', status: 'pending', requestedAt: 1 });
const approvalRequested = (sessionId: string, approval: ApprovalRequest): Extract<CanonicalEvent, { type: 'approval.requested' }> => ({
  sessionId, epoch: 'epoch_1', sequence: '1', timestamp: 1, type: 'approval.requested', approval,
});
const questionRequested = (sessionId: string, question: QuestionRequest): Extract<CanonicalEvent, { type: 'question.requested' }> => ({
  sessionId, epoch: 'epoch_1', sequence: '1', timestamp: 1, type: 'question.requested', question,
});

const askPermission = (directory: string, sessionId: string): void => applyGlobalBlockingRequestEvents(directory, [
  approvalRequested(sessionId, approval(`approval_${sessionId}`, sessionId)),
]);
const askQuestion = (directory: string, sessionId: string): void => applyGlobalBlockingRequestEvents(directory, [
  questionRequested(sessionId, question(`question_${sessionId}`, sessionId)),
]);

// A parent in the repo with two subagents and a worker in another worktree,
// in the tree order the badge walk produces.
const family = (): { sessionID: string; directory: string }[] => [
  { sessionID: 'parent', directory: '/repo' },
  { sessionID: 'sub-a', directory: '/repo' },
  { sessionID: 'sub-a-1', directory: '/repo' },
  { sessionID: 'worker', directory: '/worktrees/feature' },
  { sessionID: 'sub-b', directory: '/repo' },
];

beforeEach(() => {
  resetGlobalBlockingRequests();
  installRefs(new ChildStoreManager(), '');
});

describe('the session a row badge opens', () => {
  test('is the row itself when its own session asks, even while a hidden subagent asks too', () => {
    askPermission('/worktrees/feature', 'worker');
    askPermission('/repo', 'parent');
    expect(findBlockingRequestTarget(family(), 'permission')).toEqual({ sessionID: 'parent', directory: '/repo', reveal: { kind: 'request', requestID: 'approval_parent' } });
  });

  test('is the first waiting subagent in tree order, a grandchild before a later sibling', () => {
    askPermission('/repo', 'sub-b');
    askPermission('/repo', 'sub-a-1');
    expect(findBlockingRequestTarget(family(), 'permission')?.sessionID).toBe('sub-a-1');
  });

  test('is a worker in another worktree, opened in its own directory', () => {
    askPermission('/repo', 'sub-b');
    askPermission('/worktrees/feature', 'worker');
    expect(findBlockingRequestTarget(family(), 'permission')).toEqual({
      sessionID: 'worker',
      directory: '/worktrees/feature',
      reveal: { kind: 'request', requestID: 'approval_worker' },
    });
  });

  test('a question badge leads to the question and a permission badge not to it', () => {
    askQuestion('/repo', 'sub-a');
    expect(findBlockingRequestTarget(family(), 'form')).toEqual({ sessionID: 'sub-a', directory: '/repo', reveal: { kind: 'request', requestID: 'question_sub-a' } });
    expect(findBlockingRequestTarget(family(), 'permission')).toBeNull();
  });

  test('a directory store that finished loading answers alone, as the badge does', () => {
    const childStores = new ChildStoreManager();
    installRefs(childStores, '');
    askPermission('/repo', 'sub-a');
    const store = childStores.ensureChild('/repo', { bootstrap: false });
    store.setState({ status: 'complete' });
    // The store is authoritative now and holds no request: the stale index entry must not produce a target.
    expect(findBlockingRequestTarget(family(), 'permission')).toBeNull();

    store.setState({ permission: { 'sub-b': [approval('approval_store', 'sub-b')] } });
    expect(findBlockingRequestTarget(family(), 'permission')).toEqual({ sessionID: 'sub-b', directory: '/repo', reveal: { kind: 'request', requestID: 'approval_store' } });
  });

  test('a directory given with a trailing slash reads the same store the badge reads', () => {
    const childStores = new ChildStoreManager();
    installRefs(childStores, '');
    childStores.ensureChild('/repo', { bootstrap: false }).setState({
      status: 'complete',
      permission: { parent: [approval('approval_store', 'parent')] },
    });
    expect(findBlockingRequestTarget([{ sessionID: 'parent', directory: '/repo/' }], 'permission')).toEqual({
      sessionID: 'parent',
      directory: '/repo',
      reveal: { kind: 'request', requestID: 'approval_store' },
    });
  });
});

describe('opening the target', () => {
  test('opens its session, then asks the docks to reveal the request', () => {
    const steps: string[] = [];
    const unsubscribe = subscribeRequestReveal(() => steps.push('reveal'));
    openBlockingRequestTarget(
      { sessionID: 'worker', directory: '/worktrees/feature', reveal: { kind: 'request', requestID: 'approval_worker' } },
      (sessionID, directory) => steps.push(`open ${sessionID} ${directory}`),
    );
    unsubscribe();
    expect(steps).toEqual(['open worker /worktrees/feature', 'reveal']);
  });
});
