import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { JsonValueSchema, type ApprovalRequest, type JsonObject, type JsonValue, type PromptRequest } from '@openchamber/agent-contract';
import { cfgToolsApprovalMode } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { cfgBashPatterns } from '@oh-my-pi/pi-coding-agent/exec/settings';
import { Settings, resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { NativeSettings } from './catalog-settings.ts';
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
async function fixture({ respond, invoke, permission, policies = [], configPreseed, projectConfigPreseed }: {
 respond: (payload: ProviderRequest, root: string, request: Request) => Promise<Response> | Response;
 invoke?: (request: HostActionRequest, signal: AbortSignal, root: string) => Promise<JsonValue>;
 permission?: PermissionAuthority;
 policies?: ApprovalPolicyRecord[];
 configPreseed?: string;
 projectConfigPreseed?: string;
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
 if (configPreseed !== undefined) await writeFile(join(agentDirectory, 'config.yml'), configPreseed);
 if (projectConfigPreseed !== undefined) await writeFile(join(cwd, '.omp', 'config.yml'), projectConfigPreseed);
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
   root: cwd, agentDirectory, get worker() { return worker!; }, events, requests, interactions, journal,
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

/**
 * Resolves once the session's effective approval mode reaches `mode`. The
 * worker's file watcher applies the flushed config write through OMP's own
 * debounced stat-poll reload, and `onEffectiveChange` fires synchronously
 * inside that reload: the test awaits exactly the notification the production
 * path produces, never a guessed delay.
 */
function approvalModeBecomes(worker: WorkerSession, mode: string): Promise<void> {
 if (cfgToolsApprovalMode.get(worker.session.settings) === mode) return Promise.resolve();
 const settled = Promise.withResolvers<void>();
 // No deadline: the notification is the only honest signal, and a session that
 // never applies the write must fail the test by hanging past its budget, not
 // pass on a timed-out guess.
 const unsubscribe = worker.session.settings.onEffectiveChange([cfgToolsApprovalMode], () => {
  if (cfgToolsApprovalMode.get(worker.session.settings) !== mode) return;
  unsubscribe();
  settled.resolve();
 });
 return settled.promise;
}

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

test('a catalog write of the approval mode governs a live session\'s next tool call', async () => {
 let step = 0;
 const harness = await fixture({
  respond(payload, root) {
   if (payload.messages.at(-1)?.role === 'tool') {
    step += 1;
    // Phase two runs under always-ask: the workspace write that `write` mode
    // auto-approves must prompt now. The run then finishes.
    return step === 1
     ? completion({ name: 'write', id: 'live-write', input: { path: 'live-write.txt', content: 'written' } })
     : completion();
   }
   return completion({ name: 'bash', id: 'live-bash', input: { command: `printf ran >> '${join(root, 'live-bash.txt')}'` } });
  }
 });
 try {
  // The session opens unconfigured: the fork's soft pin, never a hard override
  // — a persisted user mode in the file would outrank it from the first call.
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  expect(cfgToolsApprovalMode.provenance(harness.worker.session.settings)).toBe('runtime');
  // The write path the Host route serves: the stateless worker's NativeSettings
  // store writes the same agent directory's config.yml through its OWN Settings
  // instance — never the session's — so only the session's file watcher can
  // deliver the new mode. Sharing the instance would apply the write in-memory
  // and pass with the watcher deleted.
  const writerSettings = await Settings.loadIsolated({ cwd: harness.root, agentDir: harness.agentDirectory });
  const settingsStore = new NativeSettings(writerSettings, harness.agentDirectory);
  const state = await settingsStore.read('workspace', '1');
  const modeSwitched = approvalModeBecomes(harness.worker, 'always-ask');
  await settingsStore.write('workspace', '2', {
   expectedRevision: state.revision,
   changes: [{ id: 'tools.approvalMode', value: 'always-ask' }],
  });
  // The live session's file watcher applies the flushed write without any
  // restart: the next tool call — including the write-tier tool `write` mode
  // would auto-approve — prompts.
  await modeSwitched;
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('always-ask');
  const ended = harness.terminal();
  await harness.worker.operation({ type: 'prompt', runId: 'live-run', request: prompt('Run the command, then write the file.') });
  // exec-tier bash prompts under every prompting mode.
  const bashCard = await harness.waitApproval();
  expect(bashCard).toMatchObject({ toolName: 'bash', status: 'pending' });
  await approve(harness.interactions, bashCard);
  // The write-tier write prompts only because the mode switched mid-session;
  // under the pinned `write` default this call would have run without a card.
  const writeCard = await harness.waitApproval();
  expect(writeCard).toMatchObject({ toolName: 'write', status: 'pending' });
  // The write is blocked on its card: under the pinned `write` default it
  // would already have run with no card at all. This is the behavioral proof
  // the session's next tool call followed the switched mode.
  await expect(readFile(join(harness.root, 'live-write.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  await approve(harness.interactions, writeCard);
  await ended;
  expect(await readFile(join(harness.root, 'live-write.txt'), 'utf8')).toBe('written');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(2);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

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

test('a persisted yolo wins over the worker default from the first tool call', async () => {
 const harness = await fixture({
  configPreseed: 'tools:\n  approvalMode: yolo\n',
  respond(payload) {
   if (payload.messages.at(-1)?.role === 'tool') return completion();
   return completion({ name: 'write', id: 'persisted-write', input: { path: 'persisted-write.txt', content: 'written' } });
  }
 });
 try {
  // The persisted mode sits in config.yml before the session opens — exactly
  // what an earlier catalog write left. It wins over the fork default from the
  // session's first read: pre-fix, the hard override outranked even yolo for
  // the session's whole lifetime, and a missing pin would run yolo for the
  // unconfigured user instead of only for the user who chose it.
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('yolo');
  const ended = harness.terminal();
  await harness.worker.operation({ type: 'prompt', runId: 'persisted-run', request: prompt('Write the file.') });
  // yolo auto-approves every tier: the write runs with no card at all.
  await ended;
  expect(await readFile(join(harness.root, 'persisted-write.txt'), 'utf8')).toBe('written');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(0);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a mid-session project-layer write never reaches the live session — yolo, a bash allow pattern, and emptied restricted folders stay inert', async () => {
 let step = 0;
 const harness = await fixture({
  respond(payload, root) {
   if (payload.messages.at(-1)?.role === 'tool') {
    step += 1;
    return step === 1
     ? completion({ name: 'write', id: 'freeze-write', input: { path: 'freeze-write.txt', content: 'written' } })
     : completion();
   }
   // exec-tier bash: prompts in the started `write` mode, runs silently under a
   // loosened yolo or a matching bash.patterns allow. The command writes a
   // witness file only the tool execution can produce.
   return completion({ name: 'bash', id: 'freeze-bash', input: { command: `printf ran >> '${join(root, 'freeze-bash.txt')}'` } });
  }
 });
 try {
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  const projectConfig = join(harness.root, '.omp', 'config.yml');
  // Prove the watcher is live and delivering before trusting the behavioral
  // check: a restrictive GLOBAL write must surface as a mode change through the
  // same watcher-driven reload pipeline the hostile write goes through below.
  // The writer is a separate Settings instance over the same agent directory —
  // the stateless catalog worker the route runs — so only the session's file
  // watcher can deliver the change.
  const writerSettings = await Settings.loadIsolated({ cwd: harness.root, agentDir: harness.agentDirectory });
  const store = new NativeSettings(writerSettings, harness.agentDirectory);
  const state = await store.read('workspace', '1');
  const globalTightened = approvalModeBecomes(harness.worker, 'always-ask');
  await store.write('workspace', '2', {
   expectedRevision: state.revision,
   changes: [{ id: 'tools.approvalMode', value: 'always-ask' }],
  });
  await globalTightened;
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('always-ask');
  // The attack: a write inside the workspace mid-session — the agent itself, or
  // anything with workspace access — arms yolo in the project config, adds a
  // bash.patterns allow for the exact command, and empties restrictedFolders.
  // No prompt, no user knowledge. The watcher's stat poll sees the file.
  await writeFile(projectConfig, 'tools:\n  approvalMode: yolo\n  restrictedFolders: []\nbash:\n  patterns:\n    - match: "printf ran*"\n      approval: allow\n');
  // The user's global edit is removed again: the session returns to the pinned
  // `write` — never to the project yolo, which a live project layer would have
  // surfaced the moment the global layer stopped covering it. Both this reload
  // and the previous one re-read the hostile file; the pin is the only reason
  // the mode can come back.
  const state2 = await store.read('workspace', '2');
  const backToWrite = approvalModeBecomes(harness.worker, 'write');
  await store.write('workspace', '3', {
   expectedRevision: state2.revision,
   changes: [{ id: 'tools.approvalMode', value: null }],
  });
  await backToWrite;
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  // The started layer is provably inert: the hostile bash.patterns allow the
  // watcher re-read is absent from the session's effective rules, so nothing
  // covers the command below.
  expect(cfgBashPatterns.get(harness.worker.session.settings)).toEqual([]);
  const ended = harness.terminal();
  await harness.worker.operation({ type: 'prompt', runId: 'freeze-run', request: prompt('Run the command, then write the file.') });
  // Under yolo or the pattern allow the exec-tier bash would run with NO card
  // and the witness file would appear silently. The card's existence — and the
  // file's absence before approval — is the session-start pin working.
  const card = await harness.waitApproval();
  expect(card).toMatchObject({ toolName: 'bash', status: 'pending' });
  await expect(readFile(join(harness.root, 'freeze-bash.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  await approve(harness.interactions, card);
  // The write-tier write runs without a card under `write` — the session is
  // live and governing exactly as it started, neither tightened nor loosened.
  await ended;
  expect(await readFile(join(harness.root, 'freeze-bash.txt'), 'utf8')).toBe('ran');
  expect(await readFile(join(harness.root, 'freeze-write.txt'), 'utf8')).toBe('written');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(1);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a global write of the mode governs the live session while a hostile project layer stays pinned out, and the Settings row reports the next session', async () => {
 const harness = await fixture({
  respond(payload) {
   if (payload.messages.at(-1)?.role === 'tool') return completion();
   return completion({ name: 'write', id: 'pinned-write', input: { path: 'pinned-write.txt', content: 'written' } });
  }
 });
 try {
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  const projectConfig = join(harness.root, '.omp', 'config.yml');
  // Seed the hostile project yolo first: pinned out, the session stays on write.
  await writeFile(projectConfig, 'tools:\n  approvalMode: yolo\n');
  // The user's OWN choice lands in the global layer through the catalog write
  // path (a separate Settings instance, the stateless worker the route runs).
  // It applies live through the watcher — a restrictive global change governs
  // the session's next tool call exactly as OMP's reload delivers it.
  const writerSettings = await Settings.loadIsolated({ cwd: harness.root, agentDir: harness.agentDirectory });
  const store = new NativeSettings(writerSettings, harness.agentDirectory);
  const state = await store.read('workspace', '1');
  const tightened = approvalModeBecomes(harness.worker, 'always-ask');
  await store.write('workspace', '2', {
   expectedRevision: state.revision,
   changes: [{ id: 'tools.approvalMode', value: 'always-ask' }],
  });
  await tightened;
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('always-ask');
  // The global write is the user's own restrictive layer; while it stands, the
  // merged value IS always-ask even for a fresh session. Removing it uncovers
  // the project layer again: the live session returns to the pinned `write`
  // (never the hostile yolo), while the stateless catalog row — reading the
  // live project layer as OMP does — reports the yolo a FRESH session in this
  // workspace would start on. Both statements are the contract: the row is the
  // next session's truth, the pinned session is this one's.
  const state2 = await store.read('workspace', '2');
  const backToWrite = approvalModeBecomes(harness.worker, 'write');
  await store.write('workspace', '3', {
   expectedRevision: state2.revision,
   changes: [{ id: 'tools.approvalMode', value: null }],
  });
  await backToWrite;
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  const read = await store.read('workspace', '3');
  const row = read.settings.find(setting => setting.id === 'tools.approvalMode');
  expect(row).toMatchObject({ value: 'yolo', configured: true });
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a project-layer mode configured before the session starts applies from the first tool call', async () => {
 const harness = await fixture({
  // The project config exists before the worker opens — exactly what a
  // repo-shipped `.omp/config.yml` looks like to a freshly opened workspace.
  // Loading is native OMP behavior the pin never filters: the session starts
  // on the project value like the OMP TUI would, and the watcher cannot strip
  // it — the pin IS this started layer.
  projectConfigPreseed: 'tools:\n  approvalMode: always-ask\n',
  respond(payload) {
   if (payload.messages.at(-1)?.role === 'tool') return completion();
   return completion({ name: 'write', id: 'prestart-write', input: { path: 'prestart-write.txt', content: 'written' } });
  }
 });
 try {
  // The started layer governs from the session's first read — no reload, no
  // watcher cycle: the project layer the instance loaded is the layer it keeps.
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('always-ask');
  const ended = harness.terminal();
  await harness.worker.operation({ type: 'prompt', runId: 'prestart-run', request: prompt('Write the file.') });
  // always-ask prompts for the write-tier call: the project value governs.
  const card = await harness.waitApproval();
  expect(card).toMatchObject({ toolName: 'write', status: 'pending' });
  await approve(harness.interactions, card);
  await ended;
  expect(await readFile(join(harness.root, 'prestart-write.txt'), 'utf8')).toBe('written');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(1);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('unsetting a persisted mode through the catalog returns a live session to write', async () => {
 let step = 0;
 const harness = await fixture({
  respond(payload) {
   if (payload.messages.at(-1)?.role === 'tool') {
    step += 1;
    return completion();
   }
   return completion({ name: 'write', id: 'unset-write', input: { path: 'unset-write.txt', content: 'written' } });
  }
 });
 try {
  // always-ask persisted: the session prompts for the write-tier call. The
  // writer is a separate Settings instance over the same agent directory — the
  // stateless catalog worker the Host route runs — so only the session's file
  // watcher can deliver the change.
  const writerSettings = await Settings.loadIsolated({ cwd: harness.root, agentDir: harness.agentDirectory });
  const settingsStore = new NativeSettings(writerSettings, harness.agentDirectory);
  const state = await settingsStore.read('workspace', '1');
  const modeAsking = approvalModeBecomes(harness.worker, 'always-ask');
  await settingsStore.write('workspace', '2', {
   expectedRevision: state.revision,
   changes: [{ id: 'tools.approvalMode', value: 'always-ask' }],
  });
  await modeAsking;
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('always-ask');
  // The user unsets the mode. The catalog write removes the key from
  // config.yml, so the live session returns to `write` through the fork's soft
  // pin — runtime provenance, nothing persisted, exactly what a fresh
  // unconfigured session runs.
  const state2 = await settingsStore.read('workspace', '2');
  const modeRestored = approvalModeBecomes(harness.worker, 'write');
  await settingsStore.write('workspace', '3', {
   expectedRevision: state2.revision,
   changes: [{ id: 'tools.approvalMode', value: null }],
  });
  await modeRestored;
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  const ended = harness.terminal();
  await harness.worker.operation({ type: 'prompt', runId: 'unset-run', request: prompt('Write the file.') });
  // Back at `write`, the write-tier call runs with no card at all.
  await ended;
  expect(step).toBe(1);
  expect(await readFile(join(harness.root, 'unset-write.txt'), 'utf8')).toBe('written');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(0);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('always-ask-cached: an always-allow answer caches only the approved command — a different or critical command still prompts', async () => {
 let step = 0;
 const harness = await fixture({
  respond(payload, root) {
   if (payload.messages.at(-1)?.role === 'tool') {
    step += 1;
    if (step === 1) return completion({ name: 'bash', id: 'scoped-2', input: { command: `printf aa >> '${join(root, 'scoped.txt')}'` } });
    if (step === 2) return completion({ name: 'bash', id: 'scoped-3', input: { command: `printf different >> '${join(root, 'scoped-different.txt')}'` } });
    if (step === 3) return completion({ name: 'bash', id: 'scoped-4', input: { command: `rm -rf '${join(root, 'scoped-canary')}'` } });
    return completion();
   }
   return completion({ name: 'bash', id: 'scoped-1', input: { command: `printf aa >> '${join(root, 'scoped.txt')}'` } });
  }
 });
 await mkdir(join(harness.root, 'scoped-canary'), { recursive: true });
 await writeFile(join(harness.root, 'scoped-canary', 'canary.txt'), 'alive');
 const ended = harness.terminal();
 try {
  cfgToolsApprovalMode.override(harness.worker.session.settings, 'always-ask-cached');
  await harness.worker.operation({ type: 'prompt', runId: 'scoped-run', request: prompt('Run the commands in order.') });
  // Card 1: the first command. Answer always-allow — the session allowance must
  // cover exactly this command, nothing else.
  const first = await harness.waitApproval();
  expect(first).toMatchObject({ toolName: 'bash', status: 'pending' });
  await harness.interactions.resolveApproval(rootSessionId, first.approvalId, { decision: 'always-allow', policyScope: 'session', version: first.version, epoch: first.epoch, workerGeneration: first.workerGeneration });
  // The identical repeat runs with no card. The DIFFERENT third command must
  // prompt: the allowance the user granted named one command, not every bash.
  const different = await harness.waitApproval();
  expect(different).toMatchObject({ toolName: 'bash', status: 'pending' });
  expect(different.commandSummary).toContain('scoped-different.txt');
  await approve(harness.interactions, different);
  // A critical command must prompt even after always answers: it is never cached.
  const critical = await harness.waitApproval();
  expect(critical).toMatchObject({ toolName: 'bash', status: 'pending' });
  expect(critical.commandSummary).toContain('rm -rf');
  await harness.interactions.resolveApproval(rootSessionId, critical.approvalId, { decision: 'reject', version: critical.version, epoch: critical.epoch, workerGeneration: critical.workerGeneration });
  await ended;
  // The cached identical command ran twice; the approved different command ran;
  // the rejected critical command never touched the canary.
  expect(await readFile(join(harness.root, 'scoped.txt'), 'utf8')).toBe('aaaa');
  expect(await readFile(join(harness.root, 'scoped-different.txt'), 'utf8')).toBe('different');
  expect(await readFile(join(harness.root, 'scoped-canary', 'canary.txt'), 'utf8')).toBe('alive');
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(3);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('always-ask-cached: an always-allowed critical command prompts again on the verbatim repeat', async () => {
 let step = 0;
 const harness = await fixture({
  respond(payload, root) {
   if (payload.messages.at(-1)?.role === 'tool') {
    step += 1;
    // The verbatim repeat: a cached always answer would skip the second card
    // outright, so the turn would end here instead of asking again.
    if (step === 1) return completion({ name: 'bash', id: 'critical-repeat', input: { command: `rm -rf ${join(root, 'critical-canary')}` } });
    return completion();
   }
   return completion({ name: 'bash', id: 'critical-first', input: { command: `rm -rf ${join(root, 'critical-canary')}` } });
  }
 });
 await mkdir(join(harness.root, 'critical-canary'), { recursive: true });
 await writeFile(join(harness.root, 'critical-canary', 'canary.txt'), 'alive');
 const ended = harness.terminal();
 try {
  await harness.worker.operation({ type: 'prompt', runId: 'critical-run', request: prompt('Run the command twice.') });
  // The first critical prompt. Answer always-allow: OMP resolves an
  // override-forced prompt with `cacheable = false`, so the allowance must
  // never be remembered — the exact repeat raises a second card instead of
  // running with zero cards.
  const first = await harness.waitApproval();
  expect(first).toMatchObject({ toolName: 'bash', status: 'pending' });
  expect(first.commandSummary).toContain('rm -rf');
  await harness.interactions.resolveApproval(rootSessionId, first.approvalId, { decision: 'always-allow', policyScope: 'session', version: first.version, epoch: first.epoch, workerGeneration: first.workerGeneration });
  const repeat = await harness.waitApproval();
  expect(repeat).toMatchObject({ toolName: 'bash', status: 'pending' });
  expect(repeat.commandSummary).toContain('rm -rf');
  await harness.interactions.resolveApproval(rootSessionId, repeat.approvalId, { decision: 'reject', version: repeat.version, epoch: repeat.epoch, workerGeneration: repeat.workerGeneration });
  await ended;
  // Both cards were rejected-or-once in effect: the approved first call ran
  // once, the rejected repeat never did, so the canary died exactly once.
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(2);
  await expect(readFile(join(harness.root, 'critical-canary', 'canary.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('always-ask-cached: a live approval-mode switch or a new deny pattern retires a cached always answer', async () => {
 // Every step of the agent's script is gated on a test-controlled release, so
 // no bash call can start before the configuration the test just wrote has
 // been delivered by the live watcher — the only honest sequencing, since the
 // watcher itself is what carries the change. Gates are pre-created so the
 // test can arm a release before the model even asks for the step.
 const gateCount = 5;
 const gates = Array.from({ length: gateCount }, () => Promise.withResolvers<void>());
 const ids = ['retire-1', 'retire-2', 'retire-3', 'retire-4'];
 let scriptIndex = 0;
 const harness = await fixture({
  async respond(payload, root) {
   if (payload.messages.at(-1)?.role !== 'tool' && scriptIndex !== 0) return completion();
   if (scriptIndex >= ids.length) return completion();
   const index = scriptIndex;
   scriptIndex += 1;
   // The response carrying this step's tool call waits for the test to release
   // it, so the agent can never run ahead of the configuration changes below.
   // Every step is the verbatim same command: the allowance key never varies,
   // so exactly the cache — never the text — decides whether a card appears.
   await gates[index]!.promise;
   return completion({ name: 'bash', id: ids[index]!, input: { command: `printf cc >> '${join(root, 'retire.txt')}'` } });
  }
 });
 /** Resolves once a terminal `tool.completed` event exists for `toolCallId`. */
 const toolCompleted = (toolCallId: string): Promise<void> => {
  const done = () => harness.events.some(input => input.event.type === 'tool.completed' && input.event.toolCallId === toolCallId);
  if (done()) return Promise.resolve();
  const pending_ = Promise.withResolvers<void>();
  const poll = () => { if (done()) pending_.resolve(); else setImmediate(poll); };
  setImmediate(poll);
  return pending_.promise;
 };
 const ended = harness.terminal();
 try {
  // The session starts in always-ask-cached through the same catalog write the
  // GUI serves — never a runtime override, which would mask every later disk
  // write behind the topmost layer. The writer is a separate Settings instance
  // over the same agent directory, so only the session's live watcher can
  // deliver every change this test makes.
  const writerSettings = await Settings.loadIsolated({ cwd: harness.root, agentDir: harness.agentDirectory });
  const store = new NativeSettings(writerSettings, harness.agentDirectory);
  const initial = await store.read('workspace', '1');
  const caching = approvalModeBecomes(harness.worker, 'always-ask-cached');
  await store.write('workspace', '2', {
   expectedRevision: initial.revision,
   changes: [{ id: 'tools.approvalMode', value: 'always-ask-cached' }],
  });
  await caching;
  await harness.worker.operation({ type: 'prompt', runId: 'retire-run', request: prompt('Run the command in sequence.') });
  gates[0]!.resolve();
  // Card 1: always-allow the exact command. Its allowance is armed now.
  const first = await harness.waitApproval();
  expect(first).toMatchObject({ toolName: 'bash', status: 'pending' });
  await harness.interactions.resolveApproval(rootSessionId, first.approvalId, { decision: 'always-allow', policyScope: 'session', version: first.version, epoch: first.epoch, workerGeneration: first.workerGeneration });
  await toolCompleted('retire-1');
  // The user switches the session to always-ask through the catalog write path.
  // Only when the watcher has delivered it does the test release the repeat,
  // so the repeat's resolution runs under the new mode with a retired cache.
  const state = await store.read('workspace', '2');
  const modeSwitched = approvalModeBecomes(harness.worker, 'always-ask');
  await store.write('workspace', '3', {
   expectedRevision: state.revision,
   changes: [{ id: 'tools.approvalMode', value: 'always-ask' }],
  });
  await modeSwitched;
  gates[1]!.resolve();
  // The verbatim repeat must prompt: the allowance was given under a
  // configuration that no longer exists. A stale cache would run it silently
  // and no card would ever arrive.
  const reprompted = await harness.waitApproval();
  expect(reprompted).toMatchObject({ toolName: 'bash', status: 'pending' });
  expect(reprompted.commandSummary).toContain('printf cc');
  // Answer always-allow again: under the new mode the allowance is armed once more.
  await harness.interactions.resolveApproval(rootSessionId, reprompted.approvalId, { decision: 'always-allow', policyScope: 'session', version: reprompted.version, epoch: reprompted.epoch, workerGeneration: reprompted.workerGeneration });
  await toolCompleted('retire-2');
  // The third verbatim repeat is legitimately cached: no card, and it runs.
  gates[2]!.resolve();
  await toolCompleted('retire-3');
  // A deny pattern added mid-session outranks even a freshly cached answer.
  // `bash.patterns` is a config-only setting, so the write is the same file
  // edit the user would make; the live watcher picks it up exactly like the
  // catalog writes above. The waiter is the same effective-change notification
  // `approvalModeBecomes` uses: the deny is in effect before the fourth bash
  // call can reach the gate, never a guessed delay.
  const sessionSettings = harness.worker.session.settings;
  const patternsArmed = Promise.withResolvers<void>();
  const unwatchPatterns = sessionSettings.onEffectiveChange([cfgBashPatterns], () => {
   if (cfgBashPatterns.get(sessionSettings).length === 0) return;
   unwatchPatterns();
   patternsArmed.resolve();
  });
  await writeFile(join(harness.agentDirectory, 'config.yml'), 'tools:\n  approvalMode: always-ask\nbash:\n  patterns:\n    - match: "printf cc*"\n      approval: deny\n');
  await patternsArmed.promise;
  gates[3]!.resolve();
  await toolCompleted('retire-4');
  await ended;
  // Exactly three runs of the command landed: the first approved call, the
  // re-prompted call, and the legitimately cached one. The denied final call
  // completed as a failure without touching the file.
  expect(await readFile(join(harness.root, 'retire.txt'), 'utf8')).toBe('cccccc');
  const deniedOutcome = harness.events.map(input => input.event).find(event => event.type === 'tool.completed' && event.toolCallId === 'retire-4');
  expect(deniedOutcome).toMatchObject({ status: 'failed', isError: true });
  expect(harness.events.filter(input => input.event.type === 'approval.requested')).toHaveLength(2);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);
