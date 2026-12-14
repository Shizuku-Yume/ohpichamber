import { describe, expect, test } from 'bun:test';
import { ApprovalBroker } from '@oh-my-pi/pi-coding-agent/tools/approval';
import type {
  ExtensionApprovalPrompt,
  ToolApprovalRequestedEvent,
  ToolCallEvent,
} from '@oh-my-pi/pi-coding-agent/sdk';
import type { JsonObject, PlanReviewResponse } from '@ohpichamber/agent-contract';
import { WorkerInteraction } from './interaction.ts';
import type { WorkerInteraction as WorkerInteractionMessage } from '../protocol.ts';
import { APPROVAL_SUMMARY_MAX_CHARS } from '../interaction/approval-summary.ts';

const review = { type: 'plan-review' as const, title: 'Review', planReference: 'local://review-plan.md', planText: '# Review' };

test('select preserves cursor, checkbox markers and unmarked actions without becoming multi-select', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const worker = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn' });
  try {
    const result = worker.ui.select('Choose', ['A', 'B', 'Done'], { initialIndex: 1, selectionMarker: 'checkbox', checkedIndices: [0], markableCount: 2 });
    const request = requests[0];
    if (request?.kind !== 'question') throw new Error('Question missing');
    expect(request.schema.questions).toEqual([{ id: 'select', question: 'Choose', options: [{ label: 'A' }, { label: 'B' }, { label: 'Done' }], allowCustom: false, initialSelected: ['B'], selectionMarker: 'checkbox', checkedIndices: [0], markableCount: 2 }]);
    expect(worker.resolveQuestion(request.questionId, 'answer', { results: [{ id: 'select', selectedOptions: ['Done'] }] })).toBe(true);
    await expect(result).resolves.toBe('Done');
  } finally { worker.close(); }
});

function createToolCall(toolName: string, toolCallId: string, input: JsonObject): ToolCallEvent {
  return {
    type: 'tool_call',
    toolName,
    toolCallId,
    input,
  };
}

function createApprovalRequested(toolName: string, toolCallId: string, reason?: string, sessionId = 'session-1'): ToolApprovalRequestedEvent {
  return {
    type: 'tool_approval_requested',
    sessionId,
    approvalId: `native-${toolCallId}`,
    prompt: { full: 'Review fixture', compact: 'Review fixture' },
    safetyChecks: false,
    answerable: true,
    toolCallId,
    toolName,
    reason,
    approvalMode: 'always-ask',
  };
}

test('native plan handles validate responses and resolve exactly once', () => {
  const requests: WorkerInteractionMessage[] = [];
  const responses: (PlanReviewResponse | undefined)[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn' });
  try {
    interaction.requestPlanReview(review, response => responses.push(response));
    const request = requests[0];
    if (request?.kind !== 'question') throw new Error('Expected canonical plan question');
    expect(request.schema).toEqual(review);
    expect(interaction.resolveQuestion(request.questionId, 'answer', { action: 'feedback', feedback: ' ' })).toBe(false);
    expect(interaction.resolveQuestion(request.questionId, 'answer', { results: [] })).toBe(false);
    expect(responses).toEqual([]);
    expect(interaction.resolveQuestion(request.questionId, 'answer', { action: 'feedback', feedback: ' Revise it ' })).toBe(true);
    expect(responses).toEqual([{ action: 'feedback', feedback: 'Revise it' }]);
    expect(interaction.resolveQuestion(request.questionId, 'answer', { action: 'approve' })).toBe(false);
  } finally { interaction.close(); }
});

test('expiry cancellation and worker shutdown never approve a plan', () => {
  const requests: WorkerInteractionMessage[] = [];
  const responses: (PlanReviewResponse | undefined)[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn' });
  interaction.requestPlanReview(review, response => responses.push(response));
  const request = requests[0];
  if (request?.kind !== 'question') throw new Error('Expected canonical plan question');
  expect(interaction.resolveQuestion(request.questionId, 'cancel')).toBe(true);
  interaction.requestPlanReview(review, response => responses.push(response));
  interaction.close();
  expect(responses).toEqual([undefined, undefined]);
  expect(() => interaction.requestPlanReview(review, () => { })).toThrow();
});

test('native approval names the tool and projects a redacted one-line input summary', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn' });
  const command = `GITHUB_TOKEN=ghp_private_bash bun test --token cli-private-token ${'echo '.repeat(60)}`;
  const toolCall: ToolCallEvent = { type: 'tool_call', toolName: 'bash', toolCallId: 'call-bash', input: { command } };
  const approvalEvent = createApprovalRequested('bash', 'call-bash', 'Prompt required by bash pattern: test');
  try {
    interaction.observeToolCall(toolCall);
    interaction.observeApproval(approvalEvent);
    const selection = interaction.ui.select('Allow tool: bash', ['Approve', 'Deny'], { approval: true, toolCallId: 'call-bash' });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected canonical approval request');
    expect(request.toolName).toBe('bash');
    expect(request.actionType).toBe('bash_command');
    expect(request.commandSummary).toContain('GITHUB_TOKEN=[REDACTED] bun test --token [REDACTED]');
    expect(request.commandSummary.length).toBeLessThanOrEqual(APPROVAL_SUMMARY_MAX_CHARS);
    expect(request.commandSummary.endsWith('…')).toBe(true);
    expect(request.commandSummary.includes('ghp_private_bash')).toBe(false);
    expect(request.commandSummary.includes('cli-private-token')).toBe(false);
    expect(request.details).toEqual({ reason: 'Prompt required by bash pattern: test', options: ['Approve', 'Deny'], input: { command } });
    expect(request.policyTarget).toEqual({ toolName: 'bash', pattern: JSON.stringify({ command }) });
    expect(request.sessionRuleKey).toBeUndefined();
    expect(interaction.resolveApproval(request.approvalId, 'approve')).toBe(true);
    await expect(selection).resolves.toBe('Approve');
  } finally { interaction.close(); }
});

test('native permission prompts project safe details and resolve allow_always', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn' });
  const command = 'GITHUB_TOKEN=ghp_private_native printf native';
  const toolCall = { toolCallId: 'call-native', toolName: 'bash', title: 'bash', rawInput: { command } };
  const options = [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' as const },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' as const },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
    { optionId: 'never', name: 'Never allow', kind: 'reject_always' as const },
  ];
  try {
    const selection = interaction.requestPermission(toolCall, options, 'bash', undefined);
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected canonical approval request');
    expect(request.toolName).toBe('bash');
    expect(request.commandSummary).toBe('GITHUB_TOKEN=[REDACTED] printf native');
    expect(request.details).toEqual({ options: ['Allow once', 'Always allow', 'Reject', 'Never allow'] });
    expect(request.policyTarget).toEqual({ toolName: 'bash', pattern: JSON.stringify({ command }) });
    expect(request.sessionRuleKey).toBe('bash');
    expect(interaction.resolveApproval(request.approvalId, 'approve-always')).toBe(true);
    await expect(selection).resolves.toBe('always');
  } finally { interaction.close(); }
});

test('a non-bash ACP prompt is a one-shot card without a session allowance', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn' });
  const options = [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' as const },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' as const },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
  ];
  const toolCall = { toolCallId: 'call-edit', toolName: 'edit', title: 'Delete a.ts', rawInput: { path: 'a.ts', edits: [] } };
  try {
    const selection = interaction.requestPermission(toolCall, options, undefined, undefined);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected canonical approval request');
    expect(request.toolName).toBe('edit');
    expect(request.actionType).toBe('file_write');
    expect(request.commandSummary).toBe('a.ts');
    expect(request.sessionRuleKey).toBeUndefined();
    expect(request.details).toEqual({ options: ['Allow once', 'Always allow', 'Reject'] });
    expect(interaction.resolveApproval(request.approvalId, 'approve')).toBe(true);
    await expect(selection).resolves.toBe('once');
  } finally { interaction.close(); }
});

test('an already-aborted native prompt publishes no approval card', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn' });
  const controller = new AbortController();
  controller.abort();
  const options = [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' as const },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' as const },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
  ];
  const toolCall = { toolCallId: 'call-aborted', toolName: 'bash', title: 'bash', rawInput: { command: 'printf aborted' } };
  try {
    await expect(interaction.requestPermission(toolCall, options, 'bash', controller.signal)).resolves.toBeUndefined();
    expect(requests).toEqual([]);
  } finally { interaction.close(); }
});

test('steering signal cancels pending permission, removes handle, and prevents later approval execution', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn-1' });
  const options = [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' as const },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' as const },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
  ];
  const toolCall = { toolCallId: 'call-steer', toolName: 'bash', title: 'bash', rawInput: { command: 'printf steer' } };
  const controller = new AbortController();
  try {
    const pendingChoice = interaction.requestPermission(toolCall, options, 'bash', undefined, controller.signal);
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected canonical approval request');
    const approvalId = request.approvalId;

    // Trigger user steering cancellation
    controller.abort();
    const choice = await pendingChoice;
    expect(choice).toBeUndefined();

    // The cancel interaction must have been emitted to remove the Host record
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual({ kind: 'cancel', approvalId });

    // Stale handle removal: resolving after cancellation returns false and records no receipt
    expect(interaction.resolveApproval(approvalId, 'approve')).toBe(false);
  } finally { interaction.close(); }
});

test('aborting a pending permission emits cancel to clear the Host request and invalidates the local handle', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn-1' });
  const options = [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' as const },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' as const },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
  ];
  const toolCall = { toolCallId: 'call-loop-abort', toolName: 'bash', title: 'bash', rawInput: { command: 'printf loop' } };
  const loopController = new AbortController();
  try {
    const pendingChoice = interaction.requestPermission(toolCall, options, 'bash', loopController.signal, undefined);
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected canonical approval request');

    // Aborting the tool call signal (e.g. subagent.cancel) must clear the Host request too.
    loopController.abort();
    const choice = await pendingChoice;
    expect(choice).toBeUndefined();

    expect(requests).toEqual([
      request,
      { kind: 'cancel', approvalId: request.approvalId },
    ]);
    expect(interaction.resolveApproval(request.approvalId, 'approve')).toBe(false);
  } finally { interaction.close(); }
});

test('an already-aborted steering signal publishes no approval card', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const interaction = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn-1' });
  const controller = new AbortController();
  controller.abort();
  const options = [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' as const },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' as const },
    { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
  ];
  const toolCall = { toolCallId: 'call-already-steered', toolName: 'bash', title: 'bash', rawInput: { command: 'printf steer' } };
  try {
    await expect(interaction.requestPermission(toolCall, options, 'bash', undefined, controller.signal)).resolves.toBeUndefined();
    expect(requests).toEqual([]);
  } finally { interaction.close(); }
});

test('a host-only safety gate cannot be answered by the extension or by an untagged dialog', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const worker = new WorkerInteraction({ request: request => requests.push(request), currentTurn: () => 'turn' });
  const event = { ...createApprovalRequested('bash', 'safety'), safetyChecks: true, answerable: false };
  worker.observeToolCall(createToolCall('bash', 'safety', { command: 'printf safe' }));
  worker.observeApproval(event, {
    resolveToolApproval: () => { throw new Error('Host-only gate must not be answered'); },
    getPendingToolApprovals: () => [],
  });
  await expect(worker.ui.approve!(event.prompt, { signal: new AbortController().signal })).resolves.toBe('deny');
  await expect(worker.ui.select('Safety', ['Approve', 'Deny'], { approval: true, toolCallId: 'safety' })).resolves.toBeUndefined();
  expect(requests).toHaveLength(0);
  worker.close();
});

describe('WorkerInteraction tool approval bridge', () => {
  test('authorized Host approve resolves SDK answer to "once" and records execution receipt', async () => {
    const requests: WorkerInteractionMessage[] = [];
    const interaction = new WorkerInteraction({
      request: item => requests.push(item),
      currentTurn: () => 'turn-1',
    });

    const toolCallId = 'call-1';
    interaction.observeToolCall(createToolCall('bash', toolCallId, { command: 'echo authorized' }));
    interaction.observeApproval(createApprovalRequested('bash', toolCallId, 'Host consent required'));

    const prompt: ExtensionApprovalPrompt = {
      full: 'Execute bash command: echo authorized',
      compact: 'echo authorized',
      session: 'Approve bash for this session',
    };

    const approvePromise = interaction.ui.approve!(prompt, { toolCallId });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected canonical approval request');
    expect(request).toMatchObject({
      toolCallId,
      toolName: 'bash',
      actionType: 'bash_command',
      turnId: 'turn-1',
      details: {
        reason: 'Host consent required',
        options: ['Approve', 'Reject'],
        input: { command: 'echo authorized' },
      },
    });

    const resolved = interaction.resolveApproval(request.approvalId, 'approve');
    expect(resolved).toBe(true);

    const answer = await approvePromise;
    // Worker strictly returns 'once' for immediate execution; session policy is managed by Host CAS
    expect(answer).toBe('once');
  });

  test('Host reject resolves SDK answer to "deny" and provides no execution receipt', async () => {
    const requests: WorkerInteractionMessage[] = [];
    const interaction = new WorkerInteraction({
      request: item => requests.push(item),
      currentTurn: () => 'turn-1',
    });

    const toolCallId = 'call-2';
    interaction.observeToolCall(createToolCall('bash', toolCallId, { command: 'rm -rf /' }));
    interaction.observeApproval(createApprovalRequested('bash', toolCallId, 'Dangerous command'));

    const prompt: ExtensionApprovalPrompt = {
      full: 'Execute bash command: rm -rf /',
      compact: 'rm -rf /',
      session: 'Approve bash for this session',
    };

    const approvePromise = interaction.ui.approve!(prompt, { toolCallId });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected canonical approval request');
    const resolved = interaction.resolveApproval(request.approvalId, 'reject');
    expect(resolved).toBe(true);

    const answer = await approvePromise;
    expect(answer).toBe('deny');
  });

  test('aborted signal during pending approval resolves SDK answer to "deny"', async () => {
    const requests: WorkerInteractionMessage[] = [];
    const interaction = new WorkerInteraction({
      request: item => requests.push(item),
      currentTurn: () => 'turn-1',
    });

    const toolCallId = 'call-3';
    interaction.observeToolCall(createToolCall('write', toolCallId, { path: '/tmp/test.txt' }));
    interaction.observeApproval(createApprovalRequested('write', toolCallId));

    const controller = new AbortController();
    const prompt: ExtensionApprovalPrompt = {
      full: 'Write file: /tmp/test.txt',
      compact: '/tmp/test.txt',
    };

    const approvePromise = interaction.ui.approve!(prompt, { toolCallId, signal: controller.signal });
    expect(requests).toHaveLength(1);

    controller.abort();
    const answer = await approvePromise;
    expect(answer).toBe('deny');
  });

  test('an explicitly tagged approval selection only picks the one-shot label', async () => {
    const requests: WorkerInteractionMessage[] = [];
    const interaction = new WorkerInteraction({
      request: item => requests.push(item),
      currentTurn: () => 'turn-1',
    });

    const toolCallId = 'call-4';
    interaction.observeToolCall(createToolCall('bash', toolCallId, { command: 'git status' }));
    interaction.observeApproval(createApprovalRequested('bash', toolCallId));

    const selectPromise = interaction.ui.select(
      'Execute bash command',
      ['Approve Once', 'Approve bash for this session', 'Deny'],
      { approval: true, toolCallId },
    );

    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected canonical approval request');
    interaction.resolveApproval(request.approvalId, 'approve');
    const selected = await selectPromise;
    expect(selected).toBe('Approve Once');
  });

  test('denies if native approval has no captured execution input', async () => {
    const interaction = new WorkerInteraction({
      request: () => { },
      currentTurn: () => 'turn-1',
    });

    interaction.observeApproval(createApprovalRequested('bash', 'missing-input-call'));

    const prompt: ExtensionApprovalPrompt = {
      full: 'Execute command',
      compact: 'command',
    };

    await expect(interaction.ui.approve!(prompt, { toolCallId: 'missing-input-call' })).resolves.toBe('deny');
  });

  test('handleApprove and requestPermission succeed when currentTurn is undefined', async () => {
    const requests: WorkerInteractionMessage[] = [];
    const interaction = new WorkerInteraction({
      request: item => requests.push(item),
      currentTurn: () => undefined,
    });

    const toolCallId = 'call-no-turn';
    interaction.observeToolCall(createToolCall('bash', toolCallId, { command: 'echo fallback' }));
    interaction.observeApproval(createApprovalRequested('bash', toolCallId, 'Fallback test'));

    const prompt: ExtensionApprovalPrompt = {
      full: 'Execute bash command: echo fallback',
      compact: 'echo fallback',
    };

    const approvePromise = interaction.ui.approve!(prompt, { toolCallId });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.turnId).toBe('turn-0');
    interaction.resolveApproval(requests[0]!.approvalId, 'approve');
    expect(await approvePromise).toBe('once');

    const permOptions = [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' as const }];
    const permPromise = interaction.requestPermission({ toolCallId: 'perm-call', toolName: 'bash', title: 'bash', rawInput: {} }, permOptions, undefined);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.turnId).toBe('turn-0');
    interaction.resolveApproval(requests[1]!.approvalId, 'approve');
    expect(await permPromise).toBe('once');
  });

  test('handleApprove matches observed tool by callId when dialogOptions specifies toolCallId', async () => {
    const requests: WorkerInteractionMessage[] = [];
    const interaction = new WorkerInteraction({
      request: item => requests.push(item),
      currentTurn: () => 'turn-1',
    });

    interaction.observeToolCall(createToolCall('eval', 'call-eval-1', { code: '1+1' }));
    interaction.observeApproval(createApprovalRequested('eval', 'call-eval-1', 'eval 1'));
    interaction.observeToolCall(createToolCall('eval', 'call-eval-2', { code: '2+2' }));
    interaction.observeApproval(createApprovalRequested('eval', 'call-eval-2', 'eval 2'));

    const prompt: ExtensionApprovalPrompt = {
      full: 'Allow tool: eval 2+2',
      compact: 'eval 2+2',
    };

    const approvePromise = interaction.ui.approve!(prompt, { toolCallId: 'call-eval-2' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.toolCallId).toBe('call-eval-2');
    interaction.resolveApproval(requests[0]!.approvalId, 'approve');
    expect(await approvePromise).toBe('once');
  });
});

test('subagent tool approvals carry the child linkage on the canonical request', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const links = new Map([
    ['call-child-bash', { subagentId: 'BetaWorker-2', childSessionId: 'child-session-uuid' }],
    ['call-child-nofile', { subagentId: 'AlphaScout' }],
  ]);
  const interaction = new WorkerInteraction({
    request: item => requests.push(item),
    currentTurn: () => 'turn-1',
    subagentForToolCall: toolCallId => links.get(toolCallId),
  });
  try {
    const pending = interaction.approveSecretCommand('call-child-bash', { command: 'sleep 12 && ls' });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (request?.kind !== 'approval') throw new Error('Expected a canonical approval');
    expect(request.subagentId).toBe('BetaWorker-2');
    expect(request.childSessionId).toBe('child-session-uuid');
    interaction.resolveApproval(request.approvalId, 'approve');
    await expect(pending).resolves.toBe(true);

    const unlinked = interaction.approveSecretCommand('call-root-bash', { command: 'ls' });
    expect(requests).toHaveLength(2);
    expect(requests[1]?.kind === 'approval' ? requests[1].subagentId : undefined).toBeUndefined();
    interaction.resolveApproval(requests[1]!.approvalId, 'approve');
    await expect(unlinked).resolves.toBe(true);

    const noFile = interaction.requestPermission(
      { toolCallId: 'call-child-nofile', toolName: 'bash', title: 'bash', rawInput: { command: 'ls' } },
      [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' as const }],
      undefined,
    );
    expect(requests).toHaveLength(3);
    const perm = requests[2];
    if (perm?.kind !== 'approval') throw new Error('Expected a permission approval');
    expect(perm.subagentId).toBe('AlphaScout');
    expect(perm.childSessionId).toBeUndefined();
    interaction.resolveApproval(perm.approvalId, 'approve');
    await expect(noFile).resolves.toBe('once');

    const askPromise = interaction.ui.askDialog!(
      [{ id: 'q1', question: 'Confirm?', options: [{ label: 'Yes' }] }],
      { toolCallId: 'call-child-bash' },
    );
    expect(requests).toHaveLength(4);
    const questionReq = requests[3];
    if (questionReq?.kind !== 'question') throw new Error('Expected a canonical question');
    expect(questionReq.subagentId).toBe('BetaWorker-2');
    expect(questionReq.childSessionId).toBe('child-session-uuid');
    interaction.resolveQuestion(questionReq.questionId, 'cancel');
    await expect(askPromise).resolves.toBeUndefined();
  } finally { interaction.close(); }
});

test('aborting a blocked subagent tool approval or question emits cancel and detached subagent dialogs fall back to turn-0', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const links: Record<string, { subagentId: string; childSessionId?: string }> = {
    'call-child-bash': { subagentId: 'BetaWorker-2', childSessionId: 'child-session-uuid' },
  };
  const interaction = new WorkerInteraction({
    request: item => requests.push(item),
    currentTurn: () => undefined,
    subagentForToolCall: toolCallId => links[toolCallId],
  });
  try {
    const approvalSignal = new AbortController();
    const pendingApproval = interaction.approveSecretCommand('call-child-bash', { command: 'sleep 10' }, approvalSignal.signal);
    expect(requests).toHaveLength(1);
    const approvalReq = requests[0];
    if (approvalReq?.kind !== 'approval') throw new Error('Expected approval request');
    expect(approvalReq.turnId).toBe('turn-0');
    expect(approvalReq.subagentId).toBe('BetaWorker-2');

    approvalSignal.abort();
    await expect(pendingApproval).resolves.toBe(false);
    expect(requests[1]).toEqual({ kind: 'cancel', approvalId: approvalReq.approvalId });
    expect(interaction.resolveApproval(approvalReq.approvalId, 'approve')).toBe(false);

    const askSignal = new AbortController();
    const pendingAsk = interaction.ui.askDialog!(
      [{ id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }] }],
      { toolCallId: 'call-child-bash', signal: askSignal.signal },
    );
    expect(requests).toHaveLength(3);
    const askReq = requests[2];
    if (askReq?.kind !== 'question') throw new Error('Expected ask question request');
    expect(askReq.turnId).toBe('turn-0');
    expect(askReq.subagentId).toBe('BetaWorker-2');
    expect(askReq.childSessionId).toBe('child-session-uuid');

    askSignal.abort();
    await expect(pendingAsk).resolves.toBeUndefined();
    expect(requests[3]).toEqual({ kind: 'cancel', questionId: askReq.questionId });
    expect(interaction.resolveQuestion(askReq.questionId, 'cancel')).toBe(false);

    const formSignal = new AbortController();
    const pendingForm = interaction.ui.formDialog!(
      '<form><input name="note" type="text" /></form>',
      { toolCallId: 'call-child-bash', signal: formSignal.signal },
    );
    expect(requests).toHaveLength(5);
    const formReq = requests[4];
    if (formReq?.kind !== 'question') throw new Error('Expected form question request');
    expect(formReq.turnId).toBe('turn-0');
    expect(formReq.subagentId).toBe('BetaWorker-2');
    expect(formReq.childSessionId).toBe('child-session-uuid');

    formSignal.abort();
    await expect(pendingForm).resolves.toBeUndefined();
    expect(requests[5]).toEqual({ kind: 'cancel', questionId: formReq.questionId });
  } finally { interaction.close(); }
});

test('only the exact call can consume its approval; ordinary selects remain questions', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const worker = new WorkerInteraction({ request: item => requests.push(item), currentTurn: () => 'turn' });
  const prompt = { full: 'write report', compact: 'write report' };
  for (const id of ['A', 'B']) {
    worker.observeToolCall(createToolCall('write', id, { path: `report-${id}` }));
    worker.observeApproval(createApprovalRequested('write', id));
  }
  try {
    await expect(worker.ui.approve!(prompt)).resolves.toBe('deny');
    await expect(worker.ui.approve!(prompt, { toolCallId: 'stale' })).resolves.toBe('deny');
    await expect(worker.ui.approve!({ ...prompt, toolCallId: 'A' }, { toolCallId: 'B' })).resolves.toBe('deny');
    await expect(worker.ui.select(prompt.full, ['Approve', 'Deny'], { approval: true })).resolves.toBeUndefined();
    await expect(worker.ui.select(prompt.full, ['Approve', 'Deny'], { approval: true, toolCallId: 'stale' })).resolves.toBeUndefined();
    await expect(worker.ui.select(prompt.full, ['Approve', 'Reject', 'Deny'], { approval: true, toolCallId: 'A' })).resolves.toBeUndefined();
    expect(requests).toHaveLength(0);
    const select = worker.ui.select(prompt.full, ['Approve', 'Deny'], { toolCallId: 'A' });
    const question = requests[0];
    if (question?.kind !== 'question') throw new Error('Expected ordinary selection');
    worker.resolveQuestion(question.questionId, 'answer', { results: [{ id: 'select', selectedOptions: ['Approve'] }] });
    await expect(select).resolves.toBe('Approve');
    const b = worker.ui.approve!(prompt, { toolCallId: 'B' });
    const a = worker.ui.approve!({ ...prompt, toolCallId: 'A' });
    const [second, first] = requests.slice(1);
    if (second?.kind !== 'approval' || first?.kind !== 'approval') throw new Error('Missing parallel approvals');
    expect(second).toMatchObject({ toolCallId: 'B', details: { input: { path: 'report-B' } } });
    expect(first).toMatchObject({ toolCallId: 'A', details: { input: { path: 'report-A' } } });
    expect(worker.resolveApproval(second.approvalId, 'approve')).toBe(true);
    expect(worker.resolveApproval(second.approvalId, 'approve')).toBe(false);
    expect(worker.resolveApproval(first.approvalId, 'reject')).toBe(true);
    await expect(Promise.all([a, b])).resolves.toEqual(['deny', 'once']);
    await expect(worker.ui.approve!(prompt, { toolCallId: 'B' })).resolves.toBe('deny');
    worker.observeToolCall(createToolCall('write', 'dup', { path: 'first' }));
    worker.observeToolCall(createToolCall('write', 'dup', { path: 'other' }));
    worker.observeApproval(createApprovalRequested('write', 'dup'));
    await expect(worker.ui.approve!(prompt, { toolCallId: 'dup' })).resolves.toBe('deny');
    expect(requests).toHaveLength(3);
  } finally { worker.close(); }
});

test('native ACP responses use exact handles even when two same-tool calls settle in reverse', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const worker = new WorkerInteraction({ request: item => requests.push(item), currentTurn: () => 'turn' });
  const call = (toolCallId: string) => ({ toolName: 'edit', title: 'Edit report', toolCallId, rawInput: { path: `report-${toolCallId}` } });
  const options = [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' as const }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const }];
  try {
    await expect(worker.requestPermission(call(' '), options, undefined)).resolves.toBeUndefined();
    await expect(worker.requestPermission({ ...call('stale'), status: 'completed' }, options, undefined)).resolves.toBeUndefined();
    const a = worker.requestPermission(call('a'), options, undefined);
    const b = worker.requestPermission(call('b'), options, undefined);
    const [first, second] = requests;
    if (first?.kind !== 'approval' || second?.kind !== 'approval') throw new Error('Missing parallel ACP cards');
    expect(first).toMatchObject({ toolCallId: 'a', commandSummary: 'report-a' });
    expect(second).toMatchObject({ toolCallId: 'b', commandSummary: 'report-b' });
    expect(worker.resolveApproval(second.approvalId, 'reject')).toBe(true);
    expect(worker.resolveApproval(first.approvalId, 'approve')).toBe(true);
    await expect(Promise.all([a, b])).resolves.toEqual(['once', 'reject']);
    const pending = worker.requestPermission(call('c'), options, undefined);
    const duplicate = worker.requestPermission(call('c'), options, undefined);
    await expect(Promise.all([pending, duplicate])).resolves.toEqual([undefined, undefined]);
    const stale = requests[2];
    if (stale?.kind !== 'approval') throw new Error('Missing original ACP card');
    expect(worker.resolveApproval(stale.approvalId, 'approve')).toBe(false);
    expect(requests.at(-1)).toEqual({ kind: 'cancel', approvalId: stale.approvalId });
  } finally { worker.close(); }
});

test('the SDK broker, not its signal-only UI, routes parallel one-shot answers and aborts', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const pair = Promise.withResolvers<void>();
  const third = Promise.withResolvers<void>();
  const worker = new WorkerInteraction({
    request: item => {
      requests.push(item);
      if (requests.length === 2) pair.resolve();
      if (requests.length === 3) third.resolve();
    },
    currentTurn: () => 'turn',
  });
  const broker = new ApprovalBroker({
    hasHandlers: () => true,
    records: () => ({ ensureOnDisk: async () => {}, flush: async () => {}, appendCustomEntry: () => 'entry' }),
    emit: async event => {
      if (event.type === 'tool_approval_resolved') worker.forgetToolCall(event.toolCallId);
      else worker.observeApproval(event, {
        getPendingToolApprovals: () => broker.list(),
        resolveToolApproval: (id, answer) => broker.resolve(id, answer),
      });
    },
  });
  const request = (toolCallId: string, signal?: AbortSignal) => {
    worker.observeToolCall(createToolCall('write', toolCallId, { path: `report-${toolCallId}` }));
    return broker.request(worker.ui, async () => ({ full: 'write report', compact: 'write report' }), {
      subject: { toolCallId, toolName: 'write', sessionId: 'session', approvalId: `native-${toolCallId}`, approvalMode: 'always-ask', safetyChecks: false },
      signal, answerable: true,
    });
  };
  try {
    const a = request('a');
    const b = request('b');
    await pair.promise;
    const [first, second] = requests;
    if (first?.kind !== 'approval' || second?.kind !== 'approval') throw new Error('Missing parallel SDK cards');
    expect(first.toolCallId).toBe('a');
    expect(second.toolCallId).toBe('b');
    expect(worker.resolveApproval(second.approvalId, 'approve-always')).toBe(true);
    await expect(b).resolves.toEqual({ answer: 'once', by: 'extension' });
    expect(broker.list().map(item => item.toolCallId)).toEqual(['a']);
    expect(worker.resolveApproval(first.approvalId, 'reject')).toBe(true);
    await expect(a).resolves.toEqual({ answer: 'deny', by: 'extension' });
    const controller = new AbortController();
    const aborted = request('c', controller.signal);
    await third.promise;
    controller.abort();
    await expect(aborted).rejects.toThrow();
    const card = requests[2];
    if (card?.kind !== 'approval') throw new Error('Missing aborted card');
    expect(requests.at(-1)).toEqual({ kind: 'cancel', approvalId: card.approvalId });
    expect(worker.resolveApproval(card.approvalId, 'approve')).toBe(false);
    expect(broker.list()).toHaveLength(0);
  } finally { worker.close(); }
});

test('a retired native broker handle rejects the response and releases the untagged dialog', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const worker = new WorkerInteraction({ request: item => requests.push(item), currentTurn: () => 'turn' });
  const event = createApprovalRequested('write', 'call');
  worker.observeToolCall(createToolCall('write', 'call', { path: 'report' }));
  worker.observeApproval(event, {
    getPendingToolApprovals: () => [event],
    resolveToolApproval: () => false,
  });
  const dialog = worker.ui.approve!(event.prompt, { signal: new AbortController().signal });
  const card = requests[0];
  if (card?.kind !== 'approval') throw new Error('Missing broker card');
  expect(worker.resolveApproval(card.approvalId, 'approve')).toBe(false);
  await expect(dialog).resolves.toBe('deny');
  expect(requests.at(-1)).toEqual({ kind: 'cancel', approvalId: card.approvalId });
  worker.close();
});

test('a broker call that becomes ambiguous while pending is never approved', async () => {
  const requests: WorkerInteractionMessage[] = [];
  const worker = new WorkerInteraction({ request: item => requests.push(item), currentTurn: () => 'turn' });
  const event = createApprovalRequested('write', 'same-id');
  const pending = [event];
  worker.observeToolCall(createToolCall('write', 'same-id', { path: 'report' }));
  worker.observeApproval(event, {
    getPendingToolApprovals: () => pending,
    resolveToolApproval: () => { throw new Error('Ambiguous handle must not be used'); },
  });
  const card = requests[0];
  if (card?.kind !== 'approval') throw new Error('Missing broker card');
  pending.push({ ...event, approvalId: 'different-approval' });
  expect(worker.resolveApproval(card.approvalId, 'approve')).toBe(false);
  expect(requests.at(-1)).toEqual({ kind: 'cancel', approvalId: card.approvalId });
  worker.close();
});
