import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { JsonValueSchema } from '@openchamber/agent-contract';
import { cfgToolsApprovalMode, cfgWebSearchEnabled } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { cfgProvidersWebSearchTimeoutSeconds, cfgRetryFallbackChains } from '@oh-my-pi/pi-coding-agent/session/settings';
import { cfgModelRoles } from '@oh-my-pi/pi-coding-agent/config/model-settings';
import { resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { InteractionManager } from '../interaction/manager.ts';
import { SessionJournal } from '../projection/journal.ts';
import type { ProjectionInput } from '../projection/protocol.ts';
import type { HostActionRequest } from '../host-action-protocol.ts';
import { WorkerSession } from './session.ts';
import type { WorkerBootstrapMessage } from '../protocol.ts';
import { NativeWebSearch } from './catalog-websearch.ts';
import { syncNativeConfigPair } from './native-runtime.ts';
import { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { discoverAuthStorage } from '@oh-my-pi/pi-coding-agent/sdk';
import { ModelRegistry } from '@oh-my-pi/pi-coding-agent/config/model-registry';
// Mirrors the memory-env pinning of session-native-approval.test.ts: ambient
// endpoints must never leak into a worker process test.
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

const rootSessionId = 'websearch-apply-root';
const generation = 'websearch-apply-generation';
const ProviderRequestSchema = z.object({
 messages: z.array(z.object({ role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']) }).catchall(JsonValueSchema)),
}).catchall(JsonValueSchema);

function completion(): Response {
 const chunk = {
  id: 'websearch-response', object: 'chat.completion.chunk', created: 1, model: 'websearch-model', choices: [{
   index: 0, delta: { role: 'assistant', content: 'Done.' }, finish_reason: null
  }]
 };
 const finish = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } };
 return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
}

/**
 * The real seated session worker, exactly the shape session-native-approval
 * tests use: the watcher seats at open, so the session's persisted layers are
 * frozen against mid-session file edits — the freeze this delivery exists to
 * survive. No prompt is ever driven: the assertions read the session's live
 * settings and its reconciled built-in tool set, so the provider server only
 * exists because seating resolves a model.
 */
async function fixture() {
 const root = await mkdtemp(join(tmpdir(), 'websearch-apply-'));
 const home = process.env.HOME;
 process.env.HOME = root;
 const cwd = join(root, 'workspace');
 const agentDirectory = join(root, 'agent');
 await mkdir(join(cwd, '.omp', 'agents'), { recursive: true });
 await mkdir(agentDirectory);
 const events: ProjectionInput[] = [];
 let journal: SessionJournal | undefined;
 let worker: WorkerSession | undefined;
 let fatal = false;
 const interactions = new InteractionManager(300_000, async () => ({ policyId: 'policy-fixture', revision: '1' }), undefined);
 const provider = Bun.serve({
  hostname: '127.0.0.1', port: 0, async fetch(request) {
   ProviderRequestSchema.parse(await request.json());
   return completion();
  }
 });
 try {
  const bootstrap: WorkerBootstrapMessage = {
   type: 'bootstrap', rootSessionId, workerGeneration: generation,
   projectId: 'project', workspaceId: 'workspace', agentDirectoryId: 'source', cwd, agentDirectory,
   mcpConfigPath: join(agentDirectory, 'mcp.json'), sessionsDirectory: join(root, 'sessions'),
  };
  worker = await WorkerSession.open(bootstrap, inputs => {
   events.push(...inputs);
   journal?.append(inputs);
  }, interaction => {
   interactions.onRequest(rootSessionId, generation, interaction);
  }, () => { fatal = true; }, async (_request: HostActionRequest) => {
   throw new Error('Host action was not part of this scenario');
  }, () => { });
  journal = new SessionJournal({ sessionId: rootSessionId, rootSessionId, projectId: 'project', workspaceId: 'workspace', displayPath: '.' }, worker.seed());
  interactions.openSession(rootSessionId, journal.runtime().epoch, generation, 'workspace', async operation => { await worker!.operation(operation); }, input => { events.push(input); journal!.append([input]); });
  interactions.loadPolicies(rootSessionId, 'workspace', []);
  await worker.operation({
   type: 'catalog', revision: '1', operation: {
    type: 'catalog.provider.configure', request: {
     expectedRevision: '0', configuration: {
      providerId: 'websearch-fixture', name: 'WebSearch fixture', endpoint: `http://127.0.0.1:${provider.port}/v1`, protocol: 'chat-completions', credentialRef: null,
     }
    }
   }
  });
  await worker.operation({
   type: 'catalog', revision: '2', operation: {
    type: 'catalog.model.configure', request: {
     expectedRevision: '1', model: {
      modelId: 'websearch-model', provider: 'websearch-fixture', name: 'WebSearch model', modalities: ['text'], contextWindow: 65536, maxOutputTokens: 128,
      reasoningEffortSupported: false, reasoningOptions: [], variants: [], toolsSupported: true, enabled: true, pricing: null,
     }
    }
   }
  });
  const initialModel = worker.session.modelRegistry.find('websearch-fixture', 'websearch-model');
  if (!initialModel) throw new Error('Fixture main model is unavailable');
  await worker.session.setModelTemporary(initialModel);
  // The stateless writer the production mutation path owns: its own settings
  // instance, never the session's. `Settings.init` returns the process-global
  // singleton — the instance the session runtime already claimed — so a writer
  // built through `openNativeRuntime` would share the session's own instance,
  // apply writes in memory without the replay, and pass with delivery cut.
  // `loadIsolated` is the same persisted-instance construction minus the
  // singleton: the write reaches the session ONLY through the apply replay.
  const writerSettings = await Settings.loadIsolated({ cwd, agentDir: agentDirectory });
  const { modelsPath } = syncNativeConfigPair(agentDirectory);
  const writerAuth = await discoverAuthStorage(agentDirectory, { cwd, settings: writerSettings });
  const writerRegistry = new ModelRegistry(writerAuth, modelsPath, { settings: writerSettings });
  await writerRegistry.refresh('offline');
  const writerRuntime = {
   authStorage: writerAuth, modelRegistry: writerRegistry, settings: writerSettings,
  };
  const writer = new NativeWebSearch(writerRuntime, 'workspace');
  return {
   root: cwd, agentDirectory, writer,
   get worker() { return worker!; }, events,
   fatal: () => fatal,
   close: async () => {
    interactions.closeSession(rootSessionId);
    journal?.close();
    writerRuntime.authStorage.close();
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

/**
 * The production sequence end-to-end: the stateless writer persists the
 * mutation, and the coordinator's fan-out delivers the writer-returned changes
 * into the live session through the `web-search`/`apply` operation — exactly
 * the operation `WebSearchCoordinator.mutate` builds from `reply.result.applied`.
 */
async function writeAndApply(
 worker: WorkerSession,
 writer: NativeWebSearch,
 expectedRevision: string,
 request: { enabled?: boolean; timeoutSeconds?: number; selectedProviderId?: string | null },
): Promise<{ type: string }> {
 const mutated = await writer.operation({ type: 'update', request: { expectedRevision, ...request } });
 if (mutated.type !== 'mutated' || mutated.applied === undefined) {
  throw new Error('The writer returned no replayable changes — the coordinator cannot deliver this write');
 }
 const changes = mutated.applied;
 const result = await worker.operation({ type: 'web-search', operation: { type: 'apply', changes: changes.map(change => ({ ...change })) } });
 if (result.type !== 'web-search') throw new Error('The worker reply did not match the web-search operation');
 return result.result;
}

test('a Web Search disable then enable governs the live session tool set in both directions', async () => {
 const harness = await fixture();
 try {
  // Seated with the default: web search is on and the tool is mounted.
  expect(cfgWebSearchEnabled.get(harness.worker.session.settings)).toBe(true);
  expect(harness.worker.session.getEnabledToolNames()).toContain('web_search');

  // Disable through the stateless write path, deliver through the apply replay.
  const disabled = await writeAndApply(harness.worker, harness.writer, '0', { enabled: false });
  expect(disabled.type).toBe('applied');
  expect(cfgWebSearchEnabled.get(harness.worker.session.settings)).toBe(false);
  expect(harness.worker.session.getEnabledToolNames()).not.toContain('web_search');
  // The write is durable either way: the file is the persistence, the replay the delivery.
  expect(await readFile(join(harness.agentDirectory, 'config.yml'), 'utf8')).toContain('enabled: false');

  // Enable again: the return direction proves delivery is not a one-way ratchet.
  const enabled = await writeAndApply(harness.worker, harness.writer, '1', { enabled: true });
  expect(enabled.type).toBe('applied');
  expect(cfgWebSearchEnabled.get(harness.worker.session.settings)).toBe(true);
  expect(harness.worker.session.getEnabledToolNames()).toContain('web_search');
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a Web Search timeout and web role write governs the live session settings', async () => {
 const harness = await fixture();
 try {
  const applied = await writeAndApply(harness.worker, harness.writer, '0', { timeoutSeconds: 42, selectedProviderId: 'web/brave' });
  expect(applied.type).toBe('applied');
  const settings = harness.worker.session.settings;
  expect(settings.getModelRole('web')).toBe('web/brave');
  expect(cfgProvidersWebSearchTimeoutSeconds.get(settings)).toBe(42);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('an apply carrying no changes is never reported applied — the honest reload-required outcome', async () => {
 const harness = await fixture();
 try {
  const result = await harness.worker.operation({ type: 'web-search', operation: { type: 'apply' } });
  if (result.type !== 'web-search') throw new Error('The worker reply did not match the web-search operation');
  expect(result.result.type).toBe('reload-required');
  // And nothing in the session moved.
  expect(cfgWebSearchEnabled.get(harness.worker.session.settings)).toBe(true);
  expect(harness.worker.session.getEnabledToolNames()).toContain('web_search');
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('an apply carrying a key outside the Web Search allowlist is refused and never reaches the session', async () => {
 const harness = await fixture();
 try {
  // The attack shape: a malformed fan-out message trying to smuggle the
  // approval mode through the web-search channel. The receiving worker must
  // refuse before any layer is touched, and the session's mode must not move.
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  const result = await harness.worker.operation({
   type: 'web-search', operation: { type: 'apply', changes: [{ id: 'tools.approvalMode', value: 'yolo' }] },
  });
  if (result.type !== 'web-search') throw new Error('The worker reply did not match the web-search operation');
  expect(result.result.type).toBe('reload-required');
  expect(cfgToolsApprovalMode.get(harness.worker.session.settings)).toBe('write');
  // A constrained record entry outside `web` is refused the same way.
  const recordResult = await harness.worker.operation({
   type: 'web-search', operation: { type: 'apply', changes: [{ id: 'modelRoles', entry: 'default', value: 'evil/model' }] },
  });
  if (recordResult.type !== 'web-search') throw new Error('The worker reply did not match the web-search operation');
  expect(recordResult.result.type).toBe('reload-required');
  expect(harness.worker.session.settings.getModelRole('default')).not.toBe('evil/model');
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a null web-role clear under a runtime-layer shadow is never reported applied — the role is genuinely cleared', async () => {
 const harness = await fixture();
 try {
  const settings = harness.worker.session.settings;
  // Seat the web role in the file exactly as the GUI write would.
  const selected = await writeAndApply(harness.worker, harness.writer, '0', { selectedProviderId: 'web/brave' });
  expect(selected.type).toBe('applied');
  expect(settings.getModelRole('web')).toBe('web/brave');
  // The reviewer probe: OMP's project-storage model-role machinery installs a
  // whole-record runtime override, and an entry-scoped global clear cannot
  // touch that slot. Unfixed, the session reads the shadow while the vacuous
  // null-clear verification answers `applied`.
  cfgModelRoles.override(settings, { web: 'web/override' });
  expect(settings.getModelRole('web')).toBe('web/override');
  // The user returns the provider selection to the default mode: the writer
  // clears `modelRoles.web` (`selectedProviderId: null`) and the fan-out
  // carries the null entry write.
  const cleared = await writeAndApply(harness.worker, harness.writer, '1', { selectedProviderId: null });
  // The replay routes through the native `setModelRole` writer, which
  // synchronizes the runtime-override slot: delivery succeeds and the clear
  // is genuinely live — never a false `applied` over the shadow.
  expect(cleared.type).toBe('applied');
  expect(settings.getModelRole('web')).toBeUndefined();
  cfgModelRoles.clearOverride(settings);
  expect(settings.getModelRole('web')).toBeUndefined();
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a fallback-chain clear under a runtime-layer shadow answers reload-required, never a false applied', async () => {
 const harness = await fixture();
 try {
  const settings = harness.worker.session.settings;
  const withChain = await writeAndApply(harness.worker, harness.writer, '0', { selectedProviderId: 'web/brave', fallbackProviderIds: ['web/exa'] });
  expect(withChain.type).toBe('applied');
  const seatedChain = cfgRetryFallbackChains.get(settings).web;
  expect(Array.isArray(seatedChain) && seatedChain.length > 0).toBe(true);
  // The shadow this test pins: a whole-record runtime override the entry write
  // cannot clear — the chain keeps reading through it.
  const shadowed = { ...cfgRetryFallbackChains.get(settings) };
  cfgRetryFallbackChains.override(settings, shadowed);
  // Clearing the visible fallbacks makes the writer unset the `web` chain
  // entry; the fan-out carries the null entry write.
  const cleared = await writeAndApply(harness.worker, harness.writer, '1', { fallbackProviderIds: null });
  expect(cleared.type).toBe('reload-required');
  expect(cfgRetryFallbackChains.get(settings).web).toBe(seatedChain);
  cfgRetryFallbackChains.clearOverride(settings);
  // The global entry write itself did land in memory: without the shadow the
  // session reads the clear — the verdict was honest, not the delivery broken.
  expect(cfgRetryFallbackChains.get(settings).web).toBeUndefined();
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a batch mixing a valid change with an invalid one changes nothing — validation is all-or-nothing', async () => {
 const harness = await fixture();
 try {
  const settings = harness.worker.session.settings;
  const before = await readFile(join(harness.agentDirectory, 'config.yml'), 'utf8');
  expect(cfgProvidersWebSearchTimeoutSeconds.get(settings)).toBe(60);
  const result = await harness.worker.operation({
   type: 'web-search', operation: {
    type: 'apply', changes: [
     { id: 'providers.webSearchTimeoutSeconds', value: 42 },
     { id: 'web_search.enabled', value: 'not-a-boolean' },
    ],
   },
  });
  if (result.type !== 'web-search') throw new Error('The worker reply did not match the web-search operation');
  expect(result.result.type).toBe('reload-required');
  // The valid prefix never lands: validation of the whole batch precedes every
  // write, so nothing reaches memory and nothing is staged for the file.
  expect(cfgProvidersWebSearchTimeoutSeconds.get(settings)).toBe(60);
  await settings.flush();
  expect(await readFile(join(harness.agentDirectory, 'config.yml'), 'utf8')).toBe(before);
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a batch whose valid prefix precedes a smuggled key changes nothing either', async () => {
 const harness = await fixture();
 try {
  const settings = harness.worker.session.settings;
  expect(cfgProvidersWebSearchTimeoutSeconds.get(settings)).toBe(60);
  const result = await harness.worker.operation({
   type: 'web-search', operation: {
    type: 'apply', changes: [
     { id: 'providers.webSearchTimeoutSeconds', value: 42 },
     { id: 'tools.approvalMode', value: 'yolo' },
    ],
   },
  });
  if (result.type !== 'web-search') throw new Error('The worker reply did not match the web-search operation');
  expect(result.result.type).toBe('reload-required');
  expect(cfgProvidersWebSearchTimeoutSeconds.get(settings)).toBe(60);
  expect(cfgToolsApprovalMode.get(settings)).toBe('write');
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

test('a web-role write under a runtime-layer shadow genuinely governs the session through the native writer path', async () => {
 const harness = await fixture();
 try {
  const settings = harness.worker.session.settings;
  cfgModelRoles.override(settings, { web: 'web/override' });
  expect(settings.getModelRole('web')).toBe('web/override');
  const applied = await writeAndApply(harness.worker, harness.writer, '0', { selectedProviderId: 'web/brave' });
  expect(applied.type).toBe('applied');
  expect(settings.getModelRole('web')).toBe('web/brave');
  cfgModelRoles.clearOverride(settings);
  expect(settings.getModelRole('web')).toBe('web/brave');
  expect(harness.fatal()).toBe(false);
 } finally { await harness.close(); }
}, 60000);

