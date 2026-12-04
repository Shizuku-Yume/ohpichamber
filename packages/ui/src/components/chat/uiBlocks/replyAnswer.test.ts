import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { ProblemCode, Session, SessionMetadataPatch } from '@ohpichamber/agent-contract';
import { CanonicalApiError, canonicalClient } from '@/api/canonicalClient';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from '@/stores/globalSessions';
import { useConfigStore } from '@/stores/useConfigStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { ChildStoreManager } from '@/sync/child-store';
import { replaceGlobalSessionStatusById } from '@/sync/global-session-status';
import { nativeSnapshot } from '@/sync/session-message-loader-test-fixtures';
import { createSyncActionDeps, installSyncActionDepsForTests } from '@/sync/sync-runtime-registry';
import { resetSendReconciliationForTests, setSendReconciliationTestClock } from '@/sync/send-reconciliation';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { sendUiBlockReplyAnswer } from './replyAnswer';
import type { UiBlockReplyAnswerData } from './answer';

const originalRuntime = getRuntimeKey();
const originalBase = getRuntimeApiBaseUrl();
const directory = '/repo/ui-blocks';
const target = { sessionId: 'session-a', directory, messageId: 'message-a', block: 'block-a' };
const answer: UiBlockReplyAnswerData = { picks: [{ button: 'Yes', value: 'Deploy' }], values: {}, skipped: [] };
const answerText = 'The user answered the UI block in your previous reply:\n- Deploy: Yes';

let manager: ChildStoreManager;
let releaseActionDeps: (() => void) | null = null;

function session(sessionId = 'session-a', changes: Partial<Session> = {}): Session {
 return { ...nativeSnapshot(sessionId, []).session, title: 'Before', metadata: {}, metadataRevision: '1', archiveRevision: '0', ...changes };
}

function seed(status: 'idle' | 'running' = 'idle') {
 const item = session();
 registerWorkspaceDirectory(item.workspaceId, directory);
 const store = manager.ensureChild(directory, { bootstrap: false });
 store.setState({ session: [item], session_status: { [item.sessionId]: status } });
 useGlobalSessionsStore.getState().upsertSessions([item]);
 return store;
}

function refusal(code: ProblemCode, status: number) {
 return new CanonicalApiError({
  type: `urn:ohpichamber:problem:${code}`, title: code, status,
  detail: code, code, retryable: false,
 });
}

/**
 * The Host's metadata store starts empty in every test; the patch writes are
 * captured verbatim, because the patch contract — not a reimplemented merge —
 * is what the answer record is written through.
 */
function mockMetadataStore() {
 const patches: SessionMetadataPatch[] = [];
 spyOn(canonicalClient, 'getSessionMetadata').mockImplementation(async (sessionId) => ({
  sessionId,
  revision: '0',
  metadata: null,
 }));
 spyOn(canonicalClient, 'patchSessionMetadata').mockImplementation(async (sessionId, patch) => {
  patches.push(patch);
  return { sessionId, revision: String(patches.length), metadata: {} };
 });
 return patches;
}

const recordedAnswers = (patches: SessionMetadataPatch[]) => patches.flatMap((patch) => (
 Object.values(patch.changes.ohpichamber?.uiBlockAnswers ?? {})
));

beforeEach(() => {
 switchRuntimeEndpoint({ apiBaseUrl: 'https://reply.test', runtimeKey: 'reply' });
 setSendReconciliationTestClock((() => {
  let virtualNow = 0;
  return {
   pollDelays: [1, 2, 4],
   steadyDelay: 5,
   retentionMs: 60_000,
   sleep: async (ms) => { virtualNow += ms; },
   now: () => virtualNow,
  };
 })());
 resetWorkspaceDirectories();
 replaceGlobalSessionStatusById(new Map());
 useGlobalSessionsStore.getState().applySnapshot([], []);
 useGlobalSessionsStore.setState({ hasLoaded: true });
 useConfigStore.setState({ isConnected: true, hasEverConnected: true, currentProviderId: 'provider-a', currentModelId: 'model-a', currentVariant: undefined });
 useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
 spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network request'));
 manager = new ChildStoreManager();
 releaseActionDeps = installSyncActionDepsForTests(createSyncActionDeps({
  runtimeKey: getRuntimeKey(),
  childStores: manager,
  messageLoader: null,
  getDirectory: () => directory,
 }));
});

afterEach(() => {
 resetSendReconciliationForTests();
 releaseActionDeps?.();
 releaseActionDeps = null;
 manager.disposeAll();
 mock.restore();
 replaceGlobalSessionStatusById(new Map());
 resetWorkspaceDirectories();
 switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime });
 useConfigStore.setState({ isConnected: false, hasEverConnected: false, currentProviderId: '', currentModelId: '', currentVariant: undefined });
 useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });
 useGlobalSessionsStore.getState().applySnapshot([], []);
});

describe('sendUiBlockReplyAnswer', () => {
 test('an idle session takes a fresh run with the synthetic answer and records metadata', async () => {
  seed('idle');
  const patches = mockMetadataStore();
  const create = spyOn(canonicalClient, 'createRun').mockResolvedValue({
   run: { runId: 'run-a', sessionId: 'session-a', status: 'running', origin: 'host', createdAt: 1 },
  });
  const follow = spyOn(canonicalClient, 'followUp');

  await sendUiBlockReplyAnswer(target, answer, answerText);

  expect(create).toHaveBeenCalledTimes(1);
  const request = create.mock.calls[0]?.[1];
  expect(request?.input.text).toBe('');
  expect(request?.input.context).toEqual([{ kind: 'synthetic', text: answerText }]);
  expect(follow).not.toHaveBeenCalled();
  expect(recordedAnswers(patches)).toHaveLength(1);
  expect(recordedAnswers(patches)[0]?.answer).toEqual(answer);
 });

 test('a busy session delivers the answer as a follow-up instead of a refused run', async () => {
  seed('running');
  const patches = mockMetadataStore();
  const create = spyOn(canonicalClient, 'createRun');
  const follow = spyOn(canonicalClient, 'followUp').mockResolvedValue({ sessionId: 'session-a', followUpId: 'follow-a', acceptedAt: 2 });

  await sendUiBlockReplyAnswer(target, answer, answerText);

  expect(create).not.toHaveBeenCalled();
  expect(follow).toHaveBeenCalledTimes(1);
  const request = follow.mock.calls[0]?.[1];
  expect(request?.input.context).toEqual([{ kind: 'synthetic', text: answerText }]);
  expect(recordedAnswers(patches)).toHaveLength(1);
 });

 test('a run refused RUN_ACTIVE falls back to a follow-up', async () => {
  seed('idle');
  mockMetadataStore();
  spyOn(canonicalClient, 'createRun').mockRejectedValue(refusal('RUN_ACTIVE', 409));
  const follow = spyOn(canonicalClient, 'followUp').mockResolvedValue({ sessionId: 'session-a', followUpId: 'follow-a', acceptedAt: 2 });

  await sendUiBlockReplyAnswer(target, answer, answerText);

  expect(follow).toHaveBeenCalledTimes(1);
 });

 test('a follow-up refused RUN_NOT_FOUND falls back to a fresh run', async () => {
  seed('running');
  mockMetadataStore();
  const create = spyOn(canonicalClient, 'createRun').mockResolvedValue({
   run: { runId: 'run-a', sessionId: 'session-a', status: 'running', origin: 'host', createdAt: 1 },
  });
  spyOn(canonicalClient, 'followUp').mockRejectedValue(refusal('RUN_NOT_FOUND', 404));

  await sendUiBlockReplyAnswer(target, answer, answerText);

  expect(create).toHaveBeenCalledTimes(1);
 });

 test('a run boundary refusing both modes retried until the run streams', async () => {
  seed('running');
  const patches = mockMetadataStore();
  // The session sits on a run boundary: the follow-up sees no streaming run,
  // the fresh run sees the active one. Once streaming begins the follow-up
  // accepts, so the answer still lands instead of being lost.
  let followAttempts = 0;
  spyOn(canonicalClient, 'followUp').mockImplementation(async (sessionId) => {
   followAttempts += 1;
   if (followAttempts < 2) throw refusal('RUN_NOT_FOUND', 404);
   return { sessionId, followUpId: 'follow-a', acceptedAt: 2 };
  });
  spyOn(canonicalClient, 'createRun').mockRejectedValue(refusal('RUN_ACTIVE', 409));

  await sendUiBlockReplyAnswer(target, answer, answerText);

  expect(followAttempts).toBe(2);
  expect(recordedAnswers(patches)).toHaveLength(1);
 });

 test('a definite delivery failure leaves no record, so the block stays answerable', async () => {
  seed('idle');
  const patches = mockMetadataStore();
  spyOn(canonicalClient, 'createRun').mockRejectedValue(refusal('SESSION_NOT_FOUND', 404));

  await expect(sendUiBlockReplyAnswer(target, answer, answerText)).rejects.toThrow();

  expect(recordedAnswers(patches)).toHaveLength(0);
 });

 test('a follow-up delivery failure also leaves no record', async () => {
  seed('running');
  const patches = mockMetadataStore();
  spyOn(canonicalClient, 'followUp').mockRejectedValue(refusal('SESSION_NOT_FOUND', 404));

  await expect(sendUiBlockReplyAnswer(target, answer, answerText)).rejects.toThrow();

  expect(recordedAnswers(patches)).toHaveLength(0);
 });

 test('an ambiguous transport failure confirmed by an accepted receipt delivers and records the answer', async () => {
  seed('idle');
  const patches = mockMetadataStore();
  spyOn(canonicalClient, 'createRun').mockRejectedValue(new TypeError('Failed to fetch'));
  spyOn(canonicalClient, 'getPromptReceipt').mockImplementation(async (sessionId, correlationId) => ({
   status: 'accepted',
   receipt: {
    outcome: 'accepted', correlationId, sessionId, operation: 'send', runId: 'run-a', acceptedAt: 1, expiresAt: 2,
   },
  }));

  await sendUiBlockReplyAnswer(target, answer, answerText);

  expect(recordedAnswers(patches)).toHaveLength(1);
 });

 test('an ambiguous transport failure with no receipt leaves no record', async () => {
  seed('idle');
  const patches = mockMetadataStore();
  spyOn(canonicalClient, 'createRun').mockRejectedValue(new TypeError('Failed to fetch'));
  spyOn(canonicalClient, 'getPromptReceipt').mockImplementation(async (sessionId, correlationId) => ({
   status: 'unknown', correlationId, sessionId,
  }));

  await expect(sendUiBlockReplyAnswer(target, answer, answerText)).rejects.toThrow();

  expect(recordedAnswers(patches)).toHaveLength(0);
 });

 test('an ambiguous failure whose receipt refused RUN_ACTIVE falls back to a follow-up', async () => {
  seed('idle');
  mockMetadataStore();
  spyOn(canonicalClient, 'createRun').mockRejectedValue(new TypeError('Failed to fetch'));
  spyOn(canonicalClient, 'getPromptReceipt').mockImplementation(async (sessionId, correlationId) => ({
   status: 'rejected',
   receipt: {
    outcome: 'rejected', correlationId, sessionId, operation: 'send', code: 'RUN_ACTIVE', detail: 'The session already has an active run', rejectedAt: 1, expiresAt: 2,
   },
  }));
  const follow = spyOn(canonicalClient, 'followUp').mockResolvedValue({ sessionId: 'session-a', followUpId: 'follow-a', acceptedAt: 2 });

  await sendUiBlockReplyAnswer(target, answer, answerText);

  expect(follow).toHaveBeenCalledTimes(1);
 });

 test('a metadata failure after accepted delivery still resolves the submit', async () => {
  seed('idle');
  spyOn(canonicalClient, 'getSessionMetadata').mockResolvedValue({ sessionId: 'session-a', revision: '0', metadata: null });
  spyOn(canonicalClient, 'patchSessionMetadata').mockRejectedValue(new Error('metadata store offline'));
  spyOn(canonicalClient, 'createRun').mockResolvedValue({
   run: { runId: 'run-a', sessionId: 'session-a', status: 'running', origin: 'host', createdAt: 1 },
  });
  spyOn(console, 'error').mockImplementation(() => { });

  // The agent already has the answer, so the block freezes as sent rather
  // than inviting a duplicate retry.
  await expect(sendUiBlockReplyAnswer(target, answer, answerText)).resolves.toBeUndefined();
 });
});
