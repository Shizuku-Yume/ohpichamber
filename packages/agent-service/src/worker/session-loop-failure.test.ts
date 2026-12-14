import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { JsonValueSchema, type JsonValue, type NoticePart } from '@ohpichamber/agent-contract';
import type { SubagentLifecyclePayload } from '@oh-my-pi/pi-coding-agent/task';
import type { AgentState } from '@oh-my-pi/pi-agent-core';
import { resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { InteractionManager } from '../interaction/manager.ts';
import { SessionJournal } from '../projection/journal.ts';
import type { ProjectionInput } from '../projection/protocol.ts';
import type { HostActionRequest } from '../host-action-protocol.ts';
import { WorkerSession } from './session.ts';
import { credentialReference } from './catalog-models.ts';

const previousNoTitle = process.env.PI_NO_TITLE;
const MEMORY_ENV_VARS = [
  'MNEMOPI_EMBEDDING_API_URL', 'OPENROUTER_BASE_URL', 'MNEMOPI_EMBEDDINGS_VIA_API',
  'MNEMOPI_LLM_BASE_URL', 'MNEMOPI_LLM_MODEL', 'MNEMOPI_LLM_API_KEY',
  'OPENROUTER_API_KEY', 'MNEMOPI_EMBEDDING_API_KEY', 'OPENAI_API_KEY',
] as const;
const previousMemoryEnv = new Map<string, string | undefined>(MEMORY_ENV_VARS.map(name => [name, process.env[name]]));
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

const rootSessionId = 'loop-failure-root';
const generation = 'loop-failure-generation';

const ProviderRequestSchema = z.object({
  messages: z.array(z.object({ role: z.enum(['system', 'developer', 'user', 'assistant', 'tool']) }).catchall(JsonValueSchema)),
}).catchall(JsonValueSchema);
type ProviderRequest = z.infer<typeof ProviderRequestSchema>;


async function pollEvents(predicate: () => boolean, description: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
    await Bun.sleep(25);
  }
}

async function fixture({ respond, invoke, onSubagent = () => { } }: {
  respond: (payload: ProviderRequest, root: string, request: Request) => Promise<Response> | Response;
  invoke?: (request: HostActionRequest, signal: AbortSignal, root: string) => Promise<JsonValue>;
  onSubagent?: (payload: SubagentLifecyclePayload) => void;
}) {
  const root = await mkdtemp(join(tmpdir(), 'loop-failure-seams-'));
  const home = process.env.HOME;
  process.env.HOME = root;
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  const mcpConfigPath = join(agentDirectory, 'mcp.json');
  await mkdir(join(cwd, '.omp', 'agents'), { recursive: true });
  await writeFile(join(cwd, '.omp', 'agents', 'child.md'), '---\nname: child\ndescription: Loop failure proof agent\nblocking: true\n---\nReturn the child proof marker.\n');
  await mkdir(agentDirectory);
  const events: ProjectionInput[] = [];
  const requests: ProviderRequest[] = [];
  let journal: SessionJournal | undefined;
  let worker: WorkerSession | undefined;
  let fatal = false;
  const interactions = new InteractionManager();
  const provider = Bun.serve({
    hostname: '127.0.0.1', port: 0, async fetch(request) {
      const payload = ProviderRequestSchema.parse(await request.json());
      requests.push(payload);
      return respond(payload, cwd, request);
    }
  });
  const openWorker = (sessionFile?: string) => WorkerSession.open({
    type: 'bootstrap', rootSessionId, workerGeneration: generation,
    projectId: 'project', workspaceId: 'workspace', agentDirectoryId: 'source', cwd, agentDirectory, mcpConfigPath, sessionFile, sessionsDirectory: join(root, 'sessions'),
  }, inputs => {
    events.push(...inputs);
    journal?.append(inputs);
  }, interaction => {
    interactions.onRequest(rootSessionId, generation, interaction);
  }, () => { fatal = true; }, async (request, signal) => {
    if (!invoke) throw new Error('Host action was not part of this scenario');
    return invoke(request, signal, cwd);
  }, onSubagent);
  try {
    worker = await openWorker();
    const storage = worker.session.modelRegistry.authStorage;
    await storage.credentials.upsert('native-fixture', { type: 'api_key', key: 'fixture-key', source: 'login' });
    await storage.credentials.reload();
    const row = worker.session.modelRegistry.authStorage.credentials.list('native-fixture')[0];
    if (!row) throw new Error('Fixture credential is required');
    const credentialRef = credentialReference('native-fixture', row.id);
    journal = new SessionJournal({ sessionId: rootSessionId, rootSessionId, projectId: 'project', workspaceId: 'workspace', displayPath: '.' }, worker.seed());
    interactions.openSession(rootSessionId, journal.runtime().epoch, generation, 'workspace', async operation => { await worker!.operation(operation); }, input => { events.push(input); journal!.append([input]); });
    await worker.operation({
      type: 'catalog', revision: '1', operation: {
        type: 'catalog.provider.configure', request: {
          expectedRevision: '0', configuration: {
            providerId: 'native-fixture', name: 'Native fixture', endpoint: `http://127.0.0.1:${provider.port}/v1`, protocol: 'chat-completions', credentialRef,
          }
        }
      }
    });
    await worker.operation({
      type: 'catalog', revision: '2', operation: {
        type: 'catalog.model.configure', request: {
          expectedRevision: '1', model: {
            modelId: 'native-model', provider: 'native-fixture', name: 'Native model', modalities: ['text'], contextWindow: 65536, maxOutputTokens: 128,
            reasoningEffortSupported: false, reasoningOptions: [], variants: [], toolsSupported: true, enabled: true, pricing: null,
          }
        }
      }
    });
    const initialModel = worker.session.modelRegistry.find('native-fixture', 'native-model');
    if (!initialModel) throw new Error('Fixture main model is unavailable');
    await worker.session.setModelTemporary(initialModel);
    return {
      root: cwd, agentDirectory, get worker() { return worker!; }, events, requests, interactions, journal, mcpConfigPath,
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

function loopInactiveUpdate(events: ProjectionInput[]) {
  return events.find(input => input.event.type === 'session.updated'
    && input.event.loop !== undefined && input.event.loop.active === false);
}

function loopFailedNoticePart(events: ProjectionInput[]): Extract<NoticePart, { noticeType: 'loop_failed' }> | undefined {
  for (const input of events) {
    if ((input.event.type === 'part.started' || input.event.type === 'part.completed')
      && input.event.part.type === 'notice' && input.event.part.noticeType === 'loop_failed') {
      return input.event.part;
    }
  }
  return undefined;
}


function streamingResponse(): Response {
  const chunk = {
    id: 'native-response', object: 'chat.completion.chunk', created: 1, model: 'native-model', choices: [{
      index: 0,
      delta: { role: 'assistant', content: 'Native operation finished.' }, finish_reason: null,
    }],
  };
  const finish = { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
}

function persistedLoopFailedNotices(worker: WorkerSession): Array<{ iteration: number; error: string }> {
  const found: Array<{ iteration: number; error: string }> = [];
  for (const entry of worker.session.sessionManager.getEntries()) {
    if (entry.type !== 'custom' || entry.customType !== 'ohpichamber.notice.v1') continue;
    // SAFETY: the projection writes every `ohpichamber.notice.v1` custom entry
    // with a `part` payload of the canonical notice shape, so the entry data is
    // the persisted notice envelope rather than arbitrary extension state.
    const part = (entry.data as { part?: { noticeType?: string; details?: { iteration: number; error: string } } } | undefined)?.part;
    if (part?.noticeType === 'loop_failed' && part.details) found.push(part.details);
  }
  return found;
}

function clearSessionModel(worker: WorkerSession): void {
  // SAFETY: prompt admission treats the model as optional (`get model(): Model
  // | undefined`), while the exported `AgentState` interface types it as
  // required. The agent honors the optional reading at runtime, so deselecting
  // through the widened state exercises the documented no-model rejection.
  const state = worker.session.agent.state as AgentState & { model: undefined };
  state.model = undefined;
}

test('loop start prompt rejection ends the loop visibly with a session update and timeline notice', async () => {
  // The /loop command is a local state transition; its start prompt validates
  // the model 10ms later at admission. With the model deselected before that
  // admission, the start prompt rejects and the loop must end visibly instead
  // of silently staying active.
  const harness = await fixture({ respond: () => streamingResponse() });
  try {
    clearSessionModel(harness.worker);
    const loopRes = await harness.worker.operation({ type: 'command', text: '/loop 5 iterate the fixture work' });
    expect(loopRes.type).toBe('command');
    expect(harness.worker.seed().loop).toMatchObject({ active: true, iteration: 1, maxIterations: 5 });

    await pollEvents(() => loopInactiveUpdate(harness.events) !== undefined, 'the loop-inactive session update');
    const update = loopInactiveUpdate(harness.events);
    expect(update).toBeDefined();
    expect(harness.worker.seed().loop).toBeUndefined();

    // No message is visible before the first turn, so the notice publishes into
    // the timeline deferred; its durable record is the transcript notice entry.
    await pollEvents(() => persistedLoopFailedNotices(harness.worker).length > 0, 'the persisted loop_failed notice');
    const persisted = persistedLoopFailedNotices(harness.worker);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.iteration).toBe(1);
    expect(persisted[0]!.error.length).toBeGreaterThan(0);
    expect(harness.fatal()).toBe(false);
  } finally { await harness.close(); }
}, 30000);

test('loop continuation prompt rejection ends the loop visibly with a session update and timeline notice', async () => {
  // Iteration 1's provider response is gated open. The model is deselected
  // while that turn streams: the turn completes on its captured model, but the
  // continuation the loop schedules at agent_end re-validates at admission,
  // rejects, and must end the loop visibly instead of dropping silently.
  const gate = Promise.withResolvers<void>();
  let requestCount = 0;
  const harness = await fixture({
    respond: async () => {
      requestCount += 1;
      if (requestCount === 1) await gate.promise;
      return streamingResponse();
    },
  });
  try {
    const loopRes = await harness.worker.operation({ type: 'command', text: '/loop 5 iterate the fixture work' });
    expect(loopRes.type).toBe('command');
    expect(harness.worker.seed().loop).toMatchObject({ active: true, iteration: 1, maxIterations: 5 });

    await pollEvents(() => requestCount === 1, 'the first iteration to reach the gated provider');
    clearSessionModel(harness.worker);
    gate.resolve();

    await pollEvents(() => loopInactiveUpdate(harness.events) !== undefined, 'the loop-inactive session update');
    expect(harness.worker.seed().loop).toBeUndefined();

    await pollEvents(() => loopFailedNoticePart(harness.events) !== undefined, 'the loop_failed timeline notice');
    const notice = loopFailedNoticePart(harness.events);
    if (!notice) throw new Error('A loop_failed notice part is required');
    expect(notice.level).toBe('error');
    expect(notice.details.iteration).toBeGreaterThanOrEqual(2);
    expect(notice.details.error.length).toBeGreaterThan(0);
    expect(harness.fatal()).toBe(false);
  } finally { await harness.close(); }
}, 30000);

