import { afterEach, describe, expect, test } from 'bun:test';
import type { GoalControlRequest, Message as CanonicalMessage, SessionControlAck, SessionCreateRequest } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionGoalArmStore } from '@/stores/useSessionGoalArmStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { AmbiguousSendAdoptedError } from './session-send-actions';
import { deleteSession, deleteSessions } from './session-lifecycle';
import { archiveSessions, unarchiveSessions } from './session-archive';
import { submitSessionMessage } from './draft-submit';
import type { SendMessageOptions } from './draft-submit';
import type { NewSessionDraftState } from './draft-session-state';
import { useSessionUIStore } from './session-ui-store';
import { ROOT_SELECTION_AGENT, useSelectionStore } from './selection-store';
import { deferred } from './session-message-loader-test-fixtures';
import { installHarness } from './session-ui-store-test-harness';

type GoalInput = Omit<GoalControlRequest, 'type'>;

const draftState = (overrides: Partial<NewSessionDraftState>): NewSessionDraftState => ({
  draftId: 1, open: false, directoryOverride: null, parentID: null, target: 'chat', ...overrides,
});

type GoalAck = Extract<SessionControlAck, { type: 'goal' }>;

const goalAck = (input: GoalInput): GoalAck => ({
  type: 'goal',
  mode: { kind: 'goal', status: 'active', objective: input.objective ?? 'objective', tokenBudget: input.tokenBudget ?? null, tokensUsed: 0 },
});

const h = installHarness();
const { hostSession, stub, seedCanonicalSession } = h;

const send = (content = 'hello', options: SendMessageOptions = {}, variant?: string, agent: string | null | undefined = 'build') =>
  submitSessionMessage(
    content, 'provider-a', 'model-a', agent, undefined, undefined, undefined, variant, 'normal', options,
  );

describe('native UI submit lifecycle', () => {
  test('uses the target captured before active selection changes', async () => {
    await send('captured', { target: { runtimeKey: getRuntimeKey(), sessionId: 'captured-session', directory: '/alpha' } });
    expect(h.runCalls[0].sessionId).toBe('captured-session');
    expect(h.runCalls[0].request.input.text).toBe('captured');
    expect(useSessionUIStore.getState().currentSessionId).toBe('session-a');
  });
  test('keeps draft admission and prompt selection captured across a project switch', async () => {
    useProjectsStore.setState({
      projects: [
        { id: 'project-alpha', path: '/alpha', label: 'Alpha' },
        { id: 'project-beta', path: '/beta', label: 'Beta' },
      ], activeProjectId: 'project-alpha'
    });
    useSessionUIStore.setState({
      currentSessionId: null, currentSessionDirectory: null,
      newSessionDraft: draftState({ draftId: 42, open: true, target: 'project', selectedProjectId: 'project-alpha', directoryOverride: '/alpha', preserveDirectoryOverride: true }),
    });
    const admission = deferred<{ session: ReturnType<typeof hostSession> }>();
    const started = deferred<void>();
    let captured: SessionCreateRequest | undefined;
    stub(canonicalClient, 'createSession', async (request: SessionCreateRequest) => { captured = request; started.resolve(); return admission.promise; });
    const sending = send('draft message', { reasoningEffort: 'medium' }, 'high');
    await started.promise;
    useProjectsStore.setState({ activeProjectId: 'project-beta' });
    useSessionUIStore.setState({
      currentSessionId: 'existing-beta', currentSessionDirectory: '/beta',
      newSessionDraft: draftState({ draftId: 43, open: false, directoryOverride: null }),
    });
    admission.resolve({ session: hostSession('materialized-alpha', captured!.workspaceId) });
    await sending;
    expect(h.resolvedDirectories).toEqual(['/alpha']);
    expect(captured!.options).toEqual({ providerId: 'provider-a', modelId: 'model-a', agentId: 'build', variant: 'high', reasoningEffort: 'medium' });
    expect(h.runCalls[0].sessionId).toBe('materialized-alpha');
    expect(h.runCalls[0].request.options).toEqual(captured!.options);
    expect(useSessionUIStore.getState().currentSessionId).toBe('existing-beta');
  });
  test('dispatch leaves an inherited native selection entirely unset without mutating the composer', async () => {
    const store = useSelectionStore.getState();
    store.saveSessionModelSelection('session-a', 'other', 'newer');
    store.saveSessionAgentSelection('session-a', 'scout');
    store.pickSessionModel('session-a', 'other', 'newer');
    await send('follow the session', { keepSessionModel: true, reasoningEffort: 'high' }, 'stale', 'stale');
    expect(h.runCalls[0].request.options).toEqual({
      providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null,
    });
    expect(store.getSessionModelSelection('session-a')).toEqual({ providerId: 'other', modelId: 'newer' });
    expect(store.getSessionModelPick('session-a')).toEqual({ providerId: 'other', modelId: 'newer' });
    expect(store.getSessionAgentSelection('session-a')).toBe('scout');
  });

  test('explicit queue replay carries the captured pair without overwriting later picks', async () => {
    const store = useSelectionStore.getState();
    store.saveSessionModelSelection('session-a', 'other', 'newer');
    store.pickSessionModel('session-a', 'other', 'newer');
    await send('replay', { replayQueuedSelection: true, reasoningEffort: 'high' }, undefined, null);
    expect(h.runCalls[0].request.options).toEqual({
      providerId: 'provider-a', modelId: 'model-a', agentId: null, variant: null, reasoningEffort: 'high',
    });
    expect(store.getSessionModelSelection('session-a')?.modelId).toBe('newer');
    expect(store.getSessionModelPick('session-a')?.modelId).toBe('newer');
  });

  test('only the accepted prompt settles the matching pick; failed dispatch leaves it pending', async () => {
    const store = useSelectionStore.getState();
    store.pickSessionModel('session-a', 'provider-a', 'model-a');
    const settleModelPick = store.captureSessionModelPickSettlement('session-a', 'provider-a', 'model-a');
    let fail = true;
    stub(canonicalClient, 'createRun', async () => {
      if (fail) throw new Error('not admitted');
      return h.runAck('session-a');
    });
    await expect(send('first', { settleModelPick }, undefined, null)).rejects.toThrow('not admitted');
    expect(store.getSessionModelPick('session-a')?.modelId).toBe('model-a');
    fail = false;
    await send('second', { settleModelPick }, undefined, null);
    expect(store.getSessionModelPick('session-a')).toBeNull();
  });

  test('records a root chat effort under the root key and keeps explicit off', async () => {
    await send('root effort', { reasoningEffort: 'high' }, undefined, null);
    expect(useSelectionStore.getState().getAgentModelReasoningEffortForSession(
      'session-a', ROOT_SELECTION_AGENT, 'provider-a', 'model-a',
    )).toBe('high');
    await send('root off', { reasoningEffort: 'off' }, undefined, null);
    expect(useSelectionStore.getState().getAgentModelReasoningEffortForSession(
      'session-a', ROOT_SELECTION_AGENT, 'provider-a', 'model-a',
    )).toBe('off');
  });
  test('a verbatim null agent reaches the wire as agentId null even when a current agent is configured', async () => {
    useSelectionStore.getState().saveSessionAgentSelection('session-a', 'scout');
    await send('send-now root', {}, undefined, null);
    expect(h.runCalls[0].request.options.agentId).toBeNull();
    expect('agentId' in h.runCalls[0].request.options).toBe(true);
  });
  test('an undefined agent still inherits the session agent selection', async () => {
    useSelectionStore.getState().saveSessionAgentSelection('session-a', 'scout');
    await submitSessionMessage('inherited', 'provider-a', 'model-a', undefined);
    expect(h.runCalls[0].request.options.agentId).toBe('scout');
  });
  test('a failed draft admission preserves the draft and never dispatches a prompt', async () => {
    const draft = draftState({ draftId: 42, open: true, target: 'project', directoryOverride: '/alpha', preserveDirectoryOverride: true });
    useSessionUIStore.setState({ currentSessionId: null, newSessionDraft: draft });
    stub(canonicalClient, 'createSession', async () => { throw new Error('offline'); });
    await expect(send()).rejects.toBeInstanceOf(Error);
    expect(useSessionUIStore.getState().newSessionDraft).toEqual(draft);
    expect(h.runCalls).toEqual([]);
  });
  test('an adopted ambiguous draft send does not restore the draft shell', async () => {
    h.testDeps.optimisticAdd = () => { };
    h.testDeps.optimisticRemove = () => { };
    h.testDeps.optimisticConfirm = () => { };
    const draft = draftState({ draftId: 42, open: true, target: 'project', directoryOverride: '/alpha', preserveDirectoryOverride: true });
    useSessionUIStore.setState({ currentSessionId: null, newSessionDraft: draft });
    stub(canonicalClient, 'createSession', async () => ({ session: hostSession('materialized-chat-session', 'workspace-a') }));
    const dispatch = deferred<never>();
    const dispatched = deferred<void>();
    stub(canonicalClient, 'createRun', async () => { dispatched.resolve(); return dispatch.promise; });
    stub(canonicalClient, 'getPromptReceipt', async (queriedSession: string, queriedCorrelation: string) => ({
      status: 'unknown', correlationId: queriedCorrelation, sessionId: queriedSession,
    }));

    const sending = send('uncertain draft prompt');
    await dispatched.promise;

    // The session materialized and the draft shell closed; the user then
    // navigates back to a fresh no-selection view before the answer is lost.
    expect(useSessionUIStore.getState().currentSessionId).toBe('materialized-chat-session');
    useSessionUIStore.setState({ currentSessionId: null });

    dispatch.reject(new TypeError('Failed to fetch'));
    await expect(sending).rejects.toBeInstanceOf(AmbiguousSendAdoptedError);

    // The materialized session and its adopted echo are the visible truth:
    // the closed draft shell must not come back.
    expect(useSessionUIStore.getState().newSessionDraft.open).toBe(false);
  });

  test('a new chat renders the user bubble before POST /sessions resolves', async () => {
    const optimisticMessages = new Map<string, CanonicalMessage[]>();
    h.testDeps.optimisticAdd = (input) => {
      const list = optimisticMessages.get(input.sessionId) ?? [];
      list.push(input.message);
      optimisticMessages.set(input.sessionId, list);
    };
    h.testDeps.optimisticRemove = (input) => {
      const list = optimisticMessages.get(input.sessionId) ?? [];
      optimisticMessages.set(input.sessionId, list.filter(m => m.messageId !== input.messageId));
    };
    h.testDeps.optimisticConfirm = null;

    const draft = draftState({ draftId: 42, open: true, target: 'project', directoryOverride: '/alpha', preserveDirectoryOverride: true });
    useSessionUIStore.setState({ currentSessionId: null, newSessionDraft: draft });

    const admission = deferred<{ session: ReturnType<typeof hostSession> }>();
    const started = deferred<void>();
    let captured: SessionCreateRequest | undefined;
    stub(canonicalClient, 'createSession', async (request: SessionCreateRequest) => {
      captured = request;
      started.resolve();
      return admission.promise;
    });

    const sending = send('optimistic echo prompt');
    await started.promise;

    // Verify: Before POST /sessions resolves, the temporary user bubble is already rendered
    const temporarySessionId = useSessionUIStore.getState().currentSessionId;
    expect(temporarySessionId).toBe('draft_42');
    const pendingEcho = optimisticMessages.get('draft_42');
    expect(pendingEcho).toHaveLength(1);
    expect(pendingEcho?.[0]?.parts[0]?.type === 'text' ? pendingEcho[0].parts[0].content : undefined).toBe('optimistic echo prompt');

    // Settle session creation (POST /sessions resolves)
    admission.resolve({ session: hostSession('materialized-chat-session', captured!.workspaceId) });
    await sending;

    // Verify: The optimistic bubble is carried over to the created session
    expect(useSessionUIStore.getState().currentSessionId).toBe('materialized-chat-session');
    const carried = optimisticMessages.get('materialized-chat-session');
    expect(carried).toHaveLength(1);
    expect(carried?.[0]?.parts[0]?.type === 'text' ? carried[0].parts[0].content : undefined).toBe('optimistic echo prompt');
  });

  test('a failed draft send does not override navigation that happened later', async () => {
    const draft = draftState({ draftId: 42, open: true, target: 'project', directoryOverride: '/alpha', preserveDirectoryOverride: true });
    useSessionUIStore.setState({ currentSessionId: null, newSessionDraft: draft });

    const admission = deferred<never>();
    const started = deferred<void>();
    stub(canonicalClient, 'createSession', async () => {
      started.resolve();
      return admission.promise;
    });

    const sending = send('will fail');
    await started.promise;

    // While POST /sessions is in flight, the user navigates to another session and opens a newer draft
    useSessionUIStore.setState({
      currentSessionId: 'newer-selected-session',
      currentSessionDirectory: '/beta',
      newSessionDraft: draftState({ draftId: 99, open: false, directoryOverride: '/beta' }),
    });

    // Now creation fails
    admission.reject(new Error('offline failure'));
    await expect(sending).rejects.toBeInstanceOf(Error);

    // Verify: The newer navigation is NOT overridden by the failed send of draft 42
    expect(useSessionUIStore.getState().currentSessionId).toBe('newer-selected-session');
    expect(useSessionUIStore.getState().newSessionDraft.draftId).toBe(99);
  });
  test('a draft creation completed on an obsolete runtime never admits its prompt', async () => {
    const admission = deferred<{ session: ReturnType<typeof hostSession> }>();
    let captured: SessionCreateRequest | undefined;
    const started = deferred<void>();
    useSessionUIStore.setState({
      currentSessionId: null,
      newSessionDraft: draftState({ draftId: 42, open: true, target: 'project', directoryOverride: '/alpha', preserveDirectoryOverride: true }),
    });
    stub(canonicalClient, 'createSession', async (request: SessionCreateRequest) => { captured = request; started.resolve(); return admission.promise; });
    const sending = send();
    await started.promise;
    switchRuntimeEndpoint({ apiBaseUrl: 'https://new-host.test', runtimeKey: 'new-host' });
    useSessionUIStore.setState({ currentSessionId: 'new-host-session', currentSessionDirectory: '/new-host' });
    admission.resolve({ session: hostSession('obsolete-created', captured!.workspaceId) });
    await expect(sending).rejects.toBeInstanceOf(Error);
    expect(h.runCalls).toEqual([]);
    expect(useSessionUIStore.getState().currentSessionId).toBe('new-host-session');
    expect(useGlobalSessionsStore.getState().entityById.has('obsolete-created')).toBe(false);
  });
  test('a stale captured target cannot delete or archive sessions', async () => {
    const remove = stub(canonicalClient, 'deleteSession', async (sessionId: string) => ({ sessionId, deletedSessionIds: [sessionId] }));
    const archive = stub(canonicalClient, 'archiveSessions', async () => ({ archived: [], failedIds: [] }));
    const restore = stub(canonicalClient, 'unarchiveSessions', async () => ({ restored: [], failedIds: [] }));
    const options = { expectedRuntimeKey: 'different-runtime' };
    expect(await deleteSession('session-x', options)).toBe(false);
    expect(await deleteSessions(['session-x', 'session-y'], options)).toEqual({ deletedIds: [], failedIds: ['session-x', 'session-y'] });
    expect(await archiveSessions(['session-x', 'session-y'], options)).toEqual({ archivedIds: [], failedIds: ['session-x', 'session-y'] });
    expect(await unarchiveSessions(['session-x', 'session-y'], options)).toEqual({ restoredIds: [], failedIds: ['session-x', 'session-y'] });
    expect(remove).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });
});

describe('submit-time effort recording', () => {
  const readRecord = () => useSelectionStore.getState().getAgentModelVariantForSession('session-a', 'build', 'provider-a', 'model-a');
  afterEach(() => useSelectionStore.getState().saveAgentModelVariantForSession('session-a', 'build', 'provider-a', 'model-a', undefined));
  test('keeps an explicit Default instead of replacing it with inherited effort', async () => {
    useSelectionStore.getState().saveAgentModelVariantForSession('session-a', 'build', 'provider-a', 'model-a', null);
    useConfigStore.setState({ currentVariantSelection: { override: null, inherited: 'high' } });
    await send();
    expect(readRecord()).toBeNull();
  });
  test('records a chosen effort and sends it in the canonical options', async () => {
    useConfigStore.setState({ currentVariantSelection: { override: 'high', inherited: 'high' } });
    await send('hello', {}, 'high');
    expect(readRecord()).toBe('high');
    expect(h.runCalls[0].request.options.variant).toBe('high');
  });
  test('does not turn an inherited effort into a manual choice', async () => {
    useConfigStore.setState({ currentVariant: 'high', currentVariantSelection: { override: undefined, inherited: 'high' } });
    await send('hello', {}, 'high');
    expect(readRecord()).toBeUndefined();
  });
});

describe('armed canonical goal submission', () => {
  test('creates a goal from submitted text without sending a prompt', async () => {
    seedCanonicalSession();
    const createGoal = stub(canonicalClient, 'goal', async (_sessionId, input: GoalInput) => goalAck(input));
    useSessionGoalArmStore.getState().setArmed(true, null, true);
    await send('Ship the feature');
    expect(createGoal).toHaveBeenCalledWith('session-a', { op: 'create', objective: 'Ship the feature', tokenBudget: null });
    expect(h.runCalls).toEqual([]);
  });
  test('creates an OMP goal before sending the armed goal prompt', async () => {
    seedCanonicalSession();
    const createGoal = stub(canonicalClient, 'goal', async (_sessionId, input: GoalInput) => goalAck(input));
    useSessionGoalArmStore.getState().setArmed(true, 'Implement the plan');
    await send('Implement the plan now');
    expect(createGoal).toHaveBeenCalledWith('session-a', { op: 'create', objective: 'Implement the plan', tokenBudget: null });
    expect(h.runCalls).toHaveLength(1);
    expect(h.runCalls[0].request.input.context ?? []).toEqual([]);
  });
  test('uses the configured default token budget for an armed goal', async () => {
    seedCanonicalSession();
    const state = useUIStore.getState();
    const createGoal = stub(canonicalClient, 'goal', async (_sessionId, input: GoalInput) => goalAck(input));
    useUIStore.setState({ sessionGoalDefaultBudgetEnabled: true, sessionGoalDefaultBudget: 12000 });
    try {
      useSessionGoalArmStore.getState().setArmed(true, 'Finish the work');
      await send('Finish the work');
      expect(createGoal).toHaveBeenCalledWith('session-a', { op: 'create', objective: 'Finish the work', tokenBudget: 12000 });
    } finally {
      useUIStore.setState({ sessionGoalDefaultBudgetEnabled: state.sessionGoalDefaultBudgetEnabled, sessionGoalDefaultBudget: state.sessionGoalDefaultBudget });
    }
  });

  test('a captured arm token budget overrides the configured default', async () => {
    seedCanonicalSession();
    const state = useUIStore.getState();
    const createGoal = stub(canonicalClient, 'goal', async (_sessionId, input: GoalInput) => goalAck(input));
    useUIStore.setState({ sessionGoalDefaultBudgetEnabled: true, sessionGoalDefaultBudget: 12000 });
    try {
      useSessionGoalArmStore.getState().setArmed(true, 'Finish the work', false, 4000);
      await send('Finish the work');
      expect(createGoal).toHaveBeenCalledWith('session-a', { op: 'create', objective: 'Finish the work', tokenBudget: 4000 });
    } finally {
      useUIStore.setState({ sessionGoalDefaultBudgetEnabled: state.sessionGoalDefaultBudgetEnabled, sessionGoalDefaultBudget: state.sessionGoalDefaultBudget });
    }
  });

  test('does not write goal metadata or dispatch after A-B-A during objective file write', async () => {
    seedCanonicalSession();
    const session = hostSession('session-a'); useGlobalSessionsStore.getState().upsertSession(session);
    const gate = deferred<void>(); const started = deferred<void>(); const key = getRuntimeKey(); const base = getRuntimeApiBaseUrl();
    const patch = stub(canonicalClient, 'patchSessionMetadata', async () => { throw new Error('unexpected patch'); });
    stub(canonicalClient, 'goal', async (_sessionId, input: GoalInput) => {
      started.resolve();
      await gate.promise;
      return goalAck(input);
    });
    useSessionGoalArmStore.getState().setArmed(true, 'Goal objective');
    const sending = send('goal'); await started.promise;
    switchRuntimeEndpoint({ apiBaseUrl: 'https://other.test', runtimeKey: 'other-native' });
    switchRuntimeEndpoint({ apiBaseUrl: base, runtimeKey: key });
    gate.resolve();
    await expect(sending).rejects.toThrow(/runtime changed/i); expect(patch).not.toHaveBeenCalled(); expect(h.runCalls).toEqual([]);
  });
});
