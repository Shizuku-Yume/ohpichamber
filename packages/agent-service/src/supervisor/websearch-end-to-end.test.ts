import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { JsonValueSchema } from '@openchamber/agent-contract';
import { cfgWebSearchEnabled } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { cfgRetryFallbackChains } from '@oh-my-pi/pi-coding-agent/session/settings';
import { resetSettingsForTest, Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { discoverAuthStorage } from '@oh-my-pi/pi-coding-agent/sdk';
import { ModelRegistry } from '@oh-my-pi/pi-coding-agent/config/model-registry';
import { InteractionManager } from '../interaction/manager.ts';
import { SessionJournal } from '../projection/journal.ts';
import type { ProjectionInput } from '../projection/protocol.ts';
import type { HostActionRequest } from '../host-action-protocol.ts';
import { WorkerSession } from '../worker/session.ts';
import type { WorkerBootstrapMessage, WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import { NativeWebSearch } from '../worker/catalog-websearch.ts';
import { syncNativeConfigPair } from '../worker/native-runtime.ts';
import { WorkerOperationError, WorkerRegistry, type RegisteredWorkerInfo, type StatelessWorkerInput, type WorkerInfo } from './workers.ts';
import { WorkspaceCatalogs } from './workspaces.ts';
import { WebSearchCoordinator } from './websearch.ts';

// Mirrors the memory-env pinning of session-websearch-apply.test.ts: ambient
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

const ProviderRequestSchema = z.object({
  messages: z.array(z.object({ role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']) }).catchall(JsonValueSchema)),
}).catchall(JsonValueSchema);

function completion(): Response {
  return Response.json({
    id: 'chatcmpl-fixture', object: 'chat.completion', created: 0, model: 'websearch-model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'fixture' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

/**
 * The transport seam the coordinator drives in production: a real stateless
 * `NativeWebSearch` writer answers stateless operations, and the fan-out apply
 * dispatches into a REAL seated frozen session worker — never a double. The
 * regression this pins: a fan-out `{ type: 'apply' }` without the writer's
 * changes reaches the real session worker, which honestly answers
 * `reload-required`, and the mutation surfaces `partial` instead of `applied`.
 */
class EndToEndWorkers extends WorkerRegistry {
  writer: NativeWebSearch | undefined;
  sessionWorker: WorkerSession | undefined;
  sessionBootstraps = new Map<string, { rootSessionId: string; workspaceId: string; agentDirectoryId: string }>();

  constructor() { super({ workerEntrypoint: '/unused-test-worker' }); }

  override list(): RegisteredWorkerInfo[] {
    if (!this.sessionWorker) return [];
    return [{
      rootSessionId: 'session-root', workspaceId: 'workspace', projectId: 'project',
      workerGeneration: 'session-generation', state: 'ready', kind: 'session',
    }];
  }

  override bootstrap(rootSessionId: string) {
    const entry = this.sessionBootstraps.get(rootSessionId);
    if (!entry) return undefined;
    // The real bootstrap shape; only the ownership fields the fan-out reads matter.
    return {
      rootSessionId: entry.rootSessionId, projectId: 'project', workspaceId: entry.workspaceId,
      cwd: '/workspace', agentDirectory: '/agent', agentDirectoryId: entry.agentDirectoryId,
    };
  }

  override async startStateless(input: StatelessWorkerInput): Promise<WorkerInfo> {
    return { rootSessionId: input.rootSessionId, workspaceId: input.workspaceId, projectId: input.projectId, workerGeneration: 'stateless-generation', state: 'ready' };
  }

  override async request(rootSessionId: string, operation: WorkerOperation, generation?: string): Promise<WorkerOperationResult> {
    if (operation.type !== 'web-search') throw new Error('Unrelated operation');
    if (this.sessionBootstraps.has(rootSessionId)) {
      // The real session worker, frozen layers and all. Generation must match
      // like the production transport asserts.
      if (generation !== 'session-generation') throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'stale generation');
      if (!this.sessionWorker) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'no session worker');
      return this.sessionWorker.operation(operation);
    }
    // Stateless root: the real writer.
    if (!this.writer) throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'no writer');
    const result = await this.writer.operation(operation.operation);
    return { type: 'web-search', result };
  }
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'websearch-e2e-'));
  const home = process.env.HOME;
  process.env.HOME = root;
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  await mkdir(join(cwd, '.omp', 'agents'), { recursive: true });
  await mkdir(agentDirectory);
  const provider = Bun.serve({
    hostname: '127.0.0.1', port: 0, async fetch(request) {
      ProviderRequestSchema.parse(await request.json());
      return completion();
    },
  });
  const events: ProjectionInput[] = [];
  const interactions = new InteractionManager(300_000, async () => ({ policyId: 'policy-fixture', revision: '1' }), undefined);
  let journal: SessionJournal | undefined;
  let worker: WorkerSession | undefined;
  let fatal = false;
  try {
    const bootstrap: WorkerBootstrapMessage = {
      type: 'bootstrap', rootSessionId: 'session-root', workerGeneration: 'session-generation',
      projectId: 'project', workspaceId: 'workspace', agentDirectoryId: 'shared', cwd, agentDirectory,
      mcpConfigPath: join(agentDirectory, 'mcp.json'), sessionsDirectory: join(root, 'sessions'),
    };
    worker = await WorkerSession.open(bootstrap, inputs => {
      events.push(...inputs);
      journal?.append(inputs);
    }, interaction => {
      interactions.onRequest('session-root', 'session-generation', interaction);
    }, () => { fatal = true; }, async (_request: HostActionRequest) => {
      throw new Error('Host action was not part of this scenario');
    }, () => { });
    journal = new SessionJournal({ sessionId: 'session-root', rootSessionId: 'session-root', projectId: 'project', workspaceId: 'workspace', displayPath: '.' }, worker.seed());
    interactions.openSession('session-root', journal.runtime().epoch, 'session-generation', 'workspace', async operation => { await worker!.operation(operation); }, input => { events.push(input); journal!.append([input]); });
    interactions.loadPolicies('session-root', 'workspace', []);
    await worker.operation({
      type: 'catalog', revision: '1', operation: {
        type: 'catalog.provider.configure', request: {
          expectedRevision: '0', configuration: {
            providerId: 'websearch-fixture', name: 'WebSearch fixture', endpoint: `http://127.0.0.1:${provider.port}/v1`, protocol: 'chat-completions', credentialRef: null,
          },
        },
      },
    });
    await worker.operation({
      type: 'catalog', revision: '2', operation: {
        type: 'catalog.model.configure', request: {
          expectedRevision: '1', model: {
            modelId: 'websearch-model', provider: 'websearch-fixture', name: 'WebSearch model', modalities: ['text'], contextWindow: 65536, maxOutputTokens: 128,
            reasoningEffortSupported: false, reasoningOptions: [], variants: [], toolsSupported: true, enabled: true, pricing: null,
          },
        },
      },
    });
    const initialModel = worker.session.modelRegistry.find('websearch-fixture', 'websearch-model');
    if (!initialModel) throw new Error('Fixture main model is unavailable');
    await worker.session.setModelTemporary(initialModel);

    // The stateless writer: its own isolated settings instance, never the
    // session's — the write reaches the session only through the coordinator.
    const writerSettings = await Settings.loadIsolated({ cwd, agentDir: agentDirectory });
    const { modelsPath } = syncNativeConfigPair(agentDirectory);
    const writerAuth = await discoverAuthStorage(agentDirectory, { cwd, settings: writerSettings });
    const writerRegistry = new ModelRegistry(writerAuth, modelsPath, { settings: writerSettings });
    await writerRegistry.refresh('offline');
    const writerRuntime = { authStorage: writerAuth, modelRegistry: writerRegistry, settings: writerSettings };

    const workers = new EndToEndWorkers();
    workers.writer = new NativeWebSearch(writerRuntime, 'workspace');
    workers.sessionWorker = worker;
    workers.sessionBootstraps.set('session-root', { rootSessionId: 'session-root', workspaceId: 'workspace', agentDirectoryId: 'shared' });

    const stateDirectory = join(root, 'state');
    await mkdir(stateDirectory, { recursive: true });
    const workspaces = new WorkspaceCatalogs(stateDirectory, workers);
    await workspaces.initialize();
    await workspaces.register('workspace', { projectId: 'project', cwd, agentDirectory, agentDirectoryId: 'shared' });
    const coordinator = new WebSearchCoordinator(workspaces, workers);
    return {
      worker, coordinator, writerAuth,
      fatal: () => fatal,
      close: async () => {
        interactions.closeSession('session-root');
        journal?.close();
        writerAuth.close();
        await worker!.close();
        provider.stop(true);
        if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
        resetSettingsForTest();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    interactions.closeSession('session-root');
    await worker?.close();
    journal?.close();
    provider.stop(true);
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test('the real coordinator mutation governs the seated session tool set in both directions', async () => {
  const harness = await fixture();
  try {
    expect(cfgWebSearchEnabled.get(harness.worker.session.settings)).toBe(true);
    expect(harness.worker.session.getEnabledToolNames()).toContain('web_search');
    const disabled = await harness.coordinator.mutate('workspace', { type: 'update', request: { expectedRevision: '0', enabled: false } });
    expect(disabled.status).toBe('applied');
    expect(disabled.workers).toEqual([{ sessionId: 'session-root', workerGeneration: 'session-generation', status: 'applied', code: null }]);
    expect(cfgWebSearchEnabled.get(harness.worker.session.settings)).toBe(false);
    expect(harness.worker.session.getEnabledToolNames()).not.toContain('web_search');
    const enabled = await harness.coordinator.mutate('workspace', { type: 'update', request: { expectedRevision: '1', enabled: true } });
    expect(enabled.status).toBe('applied');
    expect(cfgWebSearchEnabled.get(harness.worker.session.settings)).toBe(true);
    expect(harness.worker.session.getEnabledToolNames()).toContain('web_search');
    expect(harness.fatal()).toBe(false);
  } finally { await harness.close(); }
}, 60000);

test('a change the session cannot take surfaces partial with RELOAD_REQUIRED through the real worker', async () => {
  const harness = await fixture();
  try {
    const settings = harness.worker.session.settings;
    // First mutation: seat a real fallback chain through the coordinator. The
    // session genuinely reads it.
    const seated = await harness.coordinator.mutate('workspace', {
      type: 'update',
      request: { expectedRevision: '0', selectedProviderId: 'web/brave', fallbackProviderIds: ['web/exa'] },
    });
    expect(seated.status).toBe('applied');
    const chain = cfgRetryFallbackChains.get(settings).web;
    expect(Array.isArray(chain) && chain.length > 0).toBe(true);
    // The runtime-layer shadow no entry write can clear: the project-storage
    // machinery's whole-record override keeps the old chain reading.
    cfgRetryFallbackChains.override(settings, { web: Array.isArray(chain) ? [...chain] : [] });
    // Second mutation: the user clears every fallback, so the writer unsets
    // the `web` chain entry and the fan-out carries the null entry write. The
    // session's read-back verification cannot see the clear through the
    // shadow, so the worker honestly answers reload-required.
    const cleared = await harness.coordinator.mutate('workspace', {
      type: 'update',
      request: { expectedRevision: '1', fallbackProviderIds: null },
    });
    expect(cleared.status).toBe('partial');
    expect(cleared.persistence).toBe('persisted');
    expect(cleared.workers).toEqual([{ sessionId: 'session-root', workerGeneration: 'session-generation', status: 'failed', code: 'RELOAD_REQUIRED' }]);
    expect(harness.fatal()).toBe(false);
  } finally { await harness.close(); }
}, 60000);
