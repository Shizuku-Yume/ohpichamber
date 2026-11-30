import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { JsonValueSchema, type ApprovalRequest, type JsonObject, type JsonValue, type PromptRequest } from '@openchamber/agent-contract';
import { cfgToolsApprovalMode } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { InteractionManager, type ApprovalPolicyRecord, type PermissionAuthority } from '../interaction/manager.ts';
import { SessionJournal } from '../projection/journal.ts';
import type { ProjectionInput } from '../projection/protocol.ts';
import type { HostActionRequest } from '../host-action-protocol.ts';
import { WorkerSession } from './session.ts';
import type { WorkerBootstrapMessage } from '../protocol.ts';

// Memory-capable environments leak ambient MNEMOPI_*/provider variables into
// the worker process, and the memory pipeline's env fallbacks would silently
// reroute remote endpoints or keys, so every test pins them empty.
const MEMORY_ENV_VARS = [
 'MNEMOPI_EMBEDDING_API_URL', 'OPENROUTER_BASE_URL', 'MNEMOPI_EMBEDDINGS_VIA_API',
 'MNEMOPI_LLM_BASE_URL', 'MNEMOPI_LLM_MODEL', 'MNEMOPI_LLM_API_KEY',
 'OPENROUTER_API_KEY', 'MNEMOPI_EMBEDDING_API_KEY', 'OPENAI_API_KEY',
] as const;
const previousMemoryEnv = new Map<string, string | undefined>(MEMORY_ENV_VARS.map(name => [name, process.env[name]]));
const previousNoTitle = process.env.PI_NO_TITLE;
beforeEach(() => {
 resetSettingsForTest();
 process.env.PI_NO_TITLE = '1';
 for (const name of MEMORY_ENV_VARS) delete process.env[name];
});
afterEach(() => {
 resetSettingsForTest();
 if (previousNoTitle === undefined) delete process.env.PI_NO_TITLE;
 else process.env.PI_NO_TITLE = previousNoTitle;
 for (const name of MEMORY_ENV_VARS) {
  const previous = previousMemoryEnv.get(name);
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
 }
});

const rootSessionId = 'approval-root';
const generation = 'approval-generation';
const options = { providerId: 'approval-fixture', modelId: 'approval-model', agentId: null, variant: null, reasoningEffort: null };
const prompt = (text: string): PromptRequest => ({ input: { text, context: [], attachments: [] }, options });
const ProviderRequestSchema = z.object({
 messages: z.array(z.object({ role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']) }).catchall(JsonValueSchema)),
}).catchall(JsonValueSchema);
type ProviderRequest = z.infer<typeof ProviderRequestSchema>;

function completion(tool?: { name: string; input: JsonObject; id: string }): Response {
 const chunk = {
  id: 'approval-response', object: 'chat.completion.chunk', created: 1, model: 'approval-model', choices: [{
   index: 0,
   delta: tool
    ? { role: 'assistant', tool_calls: [{ index: 0, id: tool.id, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.input) } }] }
    : { role: 'assistant', content: 'Native operation finished.' }, finish_reason: null
  }]
 };
 const finish = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } };
 return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
}

/**
 * The worker harness mirrors session-native.test.ts minus the deleted Host
 * authorization channel: the worker is opened with no policy callback, exactly
 * the shape production has after the authorization layer's removal. The
 * permission authority is the Host policy seam that survives: it answers cards
 * the way `ask`/`safety`/`auto` modes do, and `policies` carries the saved
 * workspace/session rules the approval-policy store persists.
 */
async function fixture({ respond, invoke, permission, policies = [] }: {
 respond: (payload: ProviderRequest, root: string, request: Request) => Promise<Response> | Response;
 invoke?: (request: HostActionRequest, signal: AbortSignal, root: string) => Promise<JsonValue>;
 permission?: PermissionAuthority;
 policies?: ApprovalPolicyRecord[];
}) {
 const root = await mkdtemp(join(tmpdir(), 'native-approval-'));
 const home = process.env.HOME;
 process.env.HOME = root;
 const cwd = join(root, 'workspace');
 const agentDirectory = join(root, 'agent');
 const mcpConfigPath = join(agentDirectory, 'mcp.json');
 await mkdir(join(cwd, '.omp', 'agents'), { recursive: true });
 await writeFile(join(cwd, '.omp', 'agents', 'child.md'), '---\nname: child\ndescription: Native child proof agent\nblocking: true\n---\nReturn the child proof marker.\n');
 await mkdir(agentDirectory);
 const events: ProjectionInput[] = [];
 const requests: ProviderRequest[] = [];
 const pendingApprovals: ApprovalRequest[] = [];
 let approvalWaiter: ((approval: ApprovalRequest) => void) | undefined;
 let journal: SessionJournal | undefined;
 let worker: WorkerSession | undefined;
 let fatal = false;
 const interactions = new InteractionManager(300_000, async () => ({ policyId: 'policy-fixture', revision: '1' }), permission);
 const provider = Bun.serve({
  hostname: '127.0.0.1', port: 0, async fetch(request) {
   const payload = ProviderRequestSchema.parse(await request.json());
   requests.push(payload);
   return respond(payload, cwd, request);
  }
 });
 try {
  const bootstrap: WorkerBootstrapMessage = {
   type: 'bootstrap', rootSessionId, workerGeneration: generation,
   projectId: 'project', workspaceId: 'workspace', agentDirectoryId: 'source', cwd, agentDirectory, mcpConfigPath, sessionsDirectory: join(root, 'sessions'),
  };
  worker = await WorkerSession.open(bootstrap, inputs => {
   events.push(...inputs);
   journal?.append(inputs);
  }, interaction => {
   interactions.onRequest(rootSessionId, generation, interaction);
   if (interaction.kind === 'cancel') return;
   if (interaction.kind === 'question') return;
   const approval = interactions.approvals(rootSessionId).find(record => record.approvalId === interaction.approvalId);
   if (!approval) return;
   if (approvalWaiter) { const waiter = approvalWaiter; approvalWaiter = undefined; waiter(approval); }
   else pendingApprovals.push(approval);
  }, () => { fatal = true; }, async (request: HostActionRequest, signal: AbortSignal) => {
   if (!invoke) throw new Error('Host action was not part of this scenario');
   return invoke(request, signal, cwd);
  }, () => { });
  journal = new SessionJournal({ sessionId: rootSessionId, rootSessionId, projectId: 'project', workspaceId: 'workspace', displayPath: '.' }, worker.seed());
  interactions.openSession(rootSessionId, journal.runtime().epoch, generation, 'workspace', async operation => { await worker!.operation(operation); }, input => { events.push(input); journal!.append([input]); });
  interactions.loadPolicies(rootSessionId, 'workspace', policies);
  await worker.operation({
   type: 'catalog', revision: '1', operation: {
    type: 'catalog.provider.configure', request: {
     expectedRevision: '0', configuration: {
      providerId: 'approval-fixture', name: 'Approval fixture', endpoint: `http://127.0.0.1:${provider.port}/v1`, protocol: 'chat-completions', credentialRef: null,
     }
    }
   }
  });
  await worker.operation({
   type: 'catalog', revision: '2', operation: {
    type: 'catalog.model.configure', request: {
     expectedRevision: '1', model: {
      modelId: 'approval-model', provider: 'approval-fixture', name: 'Approval model', modalities: ['text'], contextWindow: 65536, maxOutputTokens: 128,
      reasoningEffortSupported: false, reasoningOptions: [], variants: [], toolsSupported: true, enabled: true, pricing: null,
     }
    }
   }
  });
  const initialModel = worker.session.modelRegistry.find('approval-fixture', 'approval-model');
  if (!initialModel) throw new Error('Fixture main model is unavailable');
  await worker.session.setModelTemporary(initialModel);
  return {
   root: cwd, get worker() { return worker!; }, events, requests, interactions, journal,
   /** Waits for the next published approval card. */
   waitApproval: (): Promise<ApprovalRequest> => {
    const pending = pendingApprovals.shift();
    if (pending) return Promise.resolve(pending);
    const pending_ = Promise.withResolvers<ApprovalRequest>();
    approvalWaiter = pending_.resolve;
    return pending_.promise;
   },
   /** Resolves once `count` terminal approval resolutions exist, or immediately when they already do. */
   approvalsSettled: (count: number): Promise<void> => {
    const settled = () => events.filter(input => input.event.type === 'approval.resolved').length >= count;
    if (settled()) return Promise.resolve();
    const pending_ = Promise.withResolvers<void>();
    const poll = () => { if (settled()) pending_.resolve(); else setImmediate(poll); };
    setImmediate(poll);
    return pending_.promise;
   },
   terminal: () => {
    const settled = Promise.withResolvers<void>();
    const unsubscribe = worker!.session.subscribe(event => {
     if (event.type === 'agent_end') { unsubscribe(); settled.resolve(); }
    });
    return settled.promise;
   },
   fatal: () => fatal,
   close: async () => {
    interactions.closeSession(rootSessionId);
    journal?.close();
    await worker!.close();
    provider.stop(true);
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    resetSettingsForTest();
    await rm(root, { recursive: true, force: true });
   },
  };
 } catch (error) {
  interactions.closeSession(rootSessionId);
  await worker?.close();
  journal?.close();
  provider.stop(true);
  if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
  await rm(root, { recursive: true, force: true });
  throw error;
 }
}

const approve = (interactions: InteractionManager, approval: ApprovalRequest) =>
 interactions.resolveApproval(rootSessionId, approval.approvalId, { decision: 'approve', version: approval.version, epoch: approval.epoch, workerGeneration: approval.workerGeneration });

test('default approval mode: a Bash call raises exactly one approval card and a workspace write raises none', async () => {
 let step = 0;
 const harness = await fixture({
  respond(payload, root) {
   if (payload.messages.at(-1)?.role === 'tool') {
    step += 1;
    // Step 2: after bash ran, write inside the workspace; then finish.
    return step === 1
     ? completion({ name: 'write', id: 'default-write', input: { path: 'workspace-write.txt', content: 'written' } })
     : completion();
   }
   return completion({ name: 'bash', id: 'default-bash', input: { command: `printf ran >> '${join(root, 'bash-ran.txt')}'` } });
  }
 });
 const ended = harness.terminal();
 try {
  // No approval-mode override: the worker's own default must be in effect.
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  await harness.worker.operation({ type: 'prompt', runId: 'default-run', request: prompt('Run the command, then write the file.') });
  const card = await harness.waitApproval();
  expect(card).toMatchObject({ toolName: 'bash', actionType: 'bash_command', status: 'pending' });
  await expect(readFile(join(harness.root, 'bash-ran.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  await approve(harness.interactions, card);
  // Exactly one card: the run completes after exactly one resolution, and the
  // workspace write that follows runs without any card at all.
  await harness.approvalsSettled(1);
  await ended;
  expect(await readFile(join(harness.root, 'bash-ran.txt'), 'utf8')).toBe('ran');
  expect(await readFile(join(harness.root, 'workspace-write.txt'), 'utf8')).toBe('written');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(1);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 30000);

test('the auto permission mode answers the card without the user', async () => {
 let step = 0;
 const modeConsultations: string[] = [];
 const harness = await fixture({
  permission: { resolveMode: async sessionId => { modeConsultations.push(sessionId); return 'auto'; }, evaluate: async () => 'accept' },
  respond(payload, root) {
   if (payload.messages.at(-1)?.role === 'tool') {
    step += 1;
    // A distinct second command: a cached always-allow or a re-entering Host
    // grant could satisfy the first command's shape, never this one's.
    return step === 1
     ? completion({ name: 'bash', id: 'auto-bash-2', input: { command: `printf second >> '${join(root, 'auto-second.txt')}'` } })
     : completion();
   }
   return completion({ name: 'bash', id: 'auto-bash-1', input: { command: `printf first >> '${join(root, 'auto-first.txt')}'` } });
  }
 });
 const ended = harness.terminal();
 try {
  await harness.worker.operation({ type: 'prompt', runId: 'auto-run', request: prompt('Run both commands in order.') });
  await ended;
  // `auto` answered before publication: no card was ever advertised, and both
  // commands still ran because the policy itself approved each one.
  expect(await readFile(join(harness.root, 'auto-first.txt'), 'utf8')).toBe('first');
  expect(await readFile(join(harness.root, 'auto-second.txt'), 'utf8')).toBe('second');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(0);
  // Each bash card is a permission request the mode answered: the authority was
  // consulted once per command. Pre-removal bash never consulted it at all.
  expect(modeConsultations.length).toBeGreaterThanOrEqual(2);
  // The cards exist because the worker default is `write`: exec-tier bash prompts.
  // Pre-removal the worker shipped `yolo` and no bash card existed to answer.
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 30000);

test('a saved deny rule refuses the call before any card reaches the user', async () => {
 const harness = await fixture({
  respond(payload) {
   if (payload.messages.at(-1)?.role === 'tool') return completion();
   return completion({ name: 'write', id: 'denied-write', input: { path: 'denied-write.txt', content: 'must-never-exist' } });
  }
 });
 const ended = harness.terminal();
 try {
  // always-ask mode: the write-tier tool must prompt, so its card exists for
  // the deny to refuse. The workspace deny is saved exactly the way the Host
  // store persists a user's always-deny answer: the card's own exact target.
  // The scenario anchors the post-removal worker default: pre-removal workers
  // shipped `yolo` and Host authorization, never this permission-CAS world.
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  cfgToolsApprovalMode.override(harness.worker.session.settings, 'always-ask');
  const input = { path: 'denied-write.txt', content: 'must-never-exist' };
  harness.interactions.loadPolicies(rootSessionId, 'workspace', [
   { policyId: 'deny-1', revision: '1', scope: 'workspace', decision: 'deny', target: { toolName: 'write', pattern: JSON.stringify(input) } },
  ]);
  await harness.worker.operation({ type: 'prompt', runId: 'deny-run', request: prompt('Write the file.') });
  await ended;
  const outcome = harness.events.map(inputEvent => inputEvent.event).find(event => event.type === 'tool.completed' && event.toolCallId === 'denied-write');
  expect(outcome).toMatchObject({ status: 'failed', isError: true });
  await expect(readFile(join(harness.root, 'denied-write.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  expect(harness.events.filter(inputEvent => inputEvent.event.type === 'approval.requested')).toHaveLength(0);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 30000);

test('a Task subagent spawned after approval runs its Bash with no further card', async () => {
 let requests = 0;
 let childBashCommand = '';
 const harness = await fixture({
  respond(payload, root) {
   requests += 1;
   if (requests === 1) return completion({ name: 'task', id: 'spawn-task', input: { agent: 'child', name: 'child-proof', task: 'Run the Bash command then return the marker.' } });
   if (requests === 2) {
    childBashCommand = `printf child-ran >> '${join(root, 'child-ran.txt')}'`;
    return completion({ name: 'bash', id: 'child-bash', input: { command: childBashCommand } });
   }
   return completion();
  }
 });
 const ended = harness.terminal();
 try {
  // The spawn card exists because the worker default is `write`: exec-tier `task`
  // prompts. Pre-removal the worker shipped `yolo`, no card existed, and the child
  // ran through the removed Host authorization round-trip instead.
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  await harness.worker.operation({ type: 'prompt', runId: 'task-run', request: prompt('Spawn one child and wait for its result.') });
  // The spawn itself is an exec-tier tool call: exactly one card, for `task`.
  const spawnCard = await harness.waitApproval();
  expect(spawnCard).toMatchObject({ toolName: 'task', status: 'pending' });
  await approve(harness.interactions, spawnCard);
  // The child session is OMP-built: forced yolo, no UI. Its Bash must run to
  // completion after exactly that one resolution — no further card exists.
  await harness.approvalsSettled(1);
  await ended;
  expect(childBashCommand).not.toBe('');
  expect(await readFile(join(harness.root, 'child-ran.txt'), 'utf8')).toBe('child-ran');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(1);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);
