import { expect, test } from 'bun:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import type { HostSkillSourceResult } from './file-resources-host-protocol.ts';
import { AgentService } from './service.ts';
import { mergeOmpSettings } from './omp-settings-merge.ts';
import { WorkerRegistry } from './workers.ts';

const workerEntrypoint = fileURLToPath(new URL('./fixtures/bootstrap-dump-worker.mjs', import.meta.url));

const ListeningPortSchema = z.object({ port: z.number().int().positive() });
const freePort = () => {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const address = ListeningPortSchema.safeParse(probe.address());
    probe.close(() => address.success ? resolve(address.data.port) : reject(new Error('A free loopback port is required')));
  });
  return promise;
};

const BootstrapDumpSchema = z.looseObject({
  type: z.string(),
  rootSessionId: z.string().optional(),
  authorizationRootId: z.string().optional(),
  ompSettings: z.record(z.string(), z.unknown()).optional(),
});
type BootstrapDump = z.infer<typeof BootstrapDumpSchema>;

const readDump = async (path: string): Promise<BootstrapDump[]> => {
  const text = await readFile(path, 'utf8').catch(() => '');
  return text.split('\n').filter(line => line.trim().length > 0).map(line => BootstrapDumpSchema.parse(JSON.parse(line)));
};

/**
 * The dump is written by a child process the test does not control, so the only
 * observable signal is the file itself. Polling the file is the awaited event.
 * Integration test: AgentService spawns real child processes, so deterministic
 * time control will not work.
 */
async function waitForDump(path: string, predicate: (entries: BootstrapDump[]) => boolean, timeoutMs = 10_000): Promise<BootstrapDump[]> {
  const deadline = Date.now() + timeoutMs;
  for (; ;) {
    const entries = await readDump(path);
    if (predicate(entries)) return entries;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for the worker bootstrap dump; saw ${JSON.stringify(entries)}`);
    await Bun.sleep(20);
  }
}

function hostSkillSource(operation: { action: string }): Promise<HostSkillSourceResult> {
  return Promise.resolve(operation.action === 'reconcile' ? { status: 'reconciled', sources: { workspace: '0', agent: '0' } } : { status: 'failed', code: 'SERVICE_UNAVAILABLE' });
}

test('workspace registration ompSettings reach the stateless worker bootstrap through the running service', async () => {
  const root = await mkdtemp(join(tmpdir(), 'service-omp-settings-'));
  const previousHome = process.env.HOME;
  process.env.HOME = root;
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  await Promise.all([cwd, agentDirectory].map(directory => mkdir(directory, { recursive: true })));
  const dumpPath = join(root, 'bootstrap-dump.jsonl');
  const secret = randomBytes(32).toString('hex');
  const projectId = randomUUID();
  const workspaceId = randomUUID();
  const port = await freePort();
  const ompSettings = { 'web_search.enabled': false, 'memory.backend': 'off' };
  const service = new AgentService({
    workerEntrypoint,
    internalSecret: secret,
    stateDirectory: join(root, 'service-state'),
    port,
    invokeHostAction: async () => { throw new Error('Unexpected Host action'); },
    hostSkillSource,
  });
  try {
    await service.start();
    const request = async (pathname: string, init: RequestInit = {}) => {
      const headers = new Headers({ 'x-internal-secret': secret, accept: 'application/json' });
      if (init.body) headers.set('content-type', 'application/json');
      const response = await fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, headers });
      return { status: response.status, body: await response.json().catch(() => null) };
    };

    const registered = await request(`/internal/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: 'POST',
      body: JSON.stringify({
        projectId, cwd, agentDirectory, agentDirectoryId: 'owner-omp',
        env: { WORKER_BOOTSTRAP_DUMP: dumpPath }, ompSettings,
      }),
    });
    expect(registered.status).toBe(201);

    const entries = await waitForDump(dumpPath, dump => dump.some(entry => entry.type === 'completion.bootstrap'));
    const stateless = entries.find(entry => entry.type === 'completion.bootstrap');
    expect(stateless?.ompSettings).toEqual(ompSettings);
  } finally {
    await service.stop();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

test('a session worker bootstrap carries the merged ompSettings to the worker process', async () => {
  const root = await mkdtemp(join(tmpdir(), 'session-omp-settings-'));
  const dumpPath = join(root, 'bootstrap-dump.jsonl');
  const registry = new WorkerRegistry({ workerEntrypoint, startupTimeoutMs: 5_000, stopTimeoutMs: 1_000 });
  try {
    const ompSettings = { 'web_search.enabled': false, 'memory.backend': 'off' };
    const info = await registry.start({
      rootSessionId: 'root-session-omp', projectId: 'project', workspaceId: 'workspace',
      cwd: root, agentDirectory: join(root, 'agent'),
      env: { WORKER_BOOTSTRAP_DUMP: dumpPath },
      ompSettings,
    });
    expect(info.state).toBe('ready');
    const entries = await waitForDump(dumpPath, dump => dump.some(entry => entry.type === 'bootstrap' && entry.rootSessionId === 'root-session-omp'));
    const session = entries.find(entry => entry.type === 'bootstrap' && entry.rootSessionId === 'root-session-omp');
    expect(session?.ompSettings).toEqual(ompSettings);
  } finally {
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

test('a changed ompSettings pin restarts the stateless worker instead of reusing it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stateless-omp-identity-'));
  const dumpPath = join(root, 'bootstrap-dump.jsonl');
  const registry = new WorkerRegistry({ workerEntrypoint, startupTimeoutMs: 5_000, stopTimeoutMs: 1_000 });
  const input = {
    rootSessionId: 'stateless-omp-root', projectId: 'project', workspaceId: 'workspace',
    cwd: root, agentDirectory: join(root, 'agent'), agentDirectoryId: 'agent-owner', catalogRevision: '0',
    env: { WORKER_BOOTSTRAP_DUMP: dumpPath },
  };
  try {
    const pinned = { 'web_search.enabled': false as const, 'memory.backend': 'off' as const };
    const first = await registry.startStateless({ ...input, ompSettings: pinned });
    expect(first.state).toBe('ready');
    const reused = await registry.startStateless({ ...input, ompSettings: pinned });
    expect(reused.workerGeneration).toBe(first.workerGeneration);
    const changed = await registry.startStateless({ ...input, ompSettings: { ...pinned, 'web_search.enabled': true } });
    expect(changed.state).toBe('ready');
    expect(changed.workerGeneration).not.toBe(first.workerGeneration);
    const dropped = await registry.startStateless(input);
    expect(dropped.state).toBe('ready');
    expect(dropped.workerGeneration).not.toBe(changed.workerGeneration);
  } finally {
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

test('workspace enterprise pins win over a session bootstrap carrying a colliding ompSettings key', async () => {
  const root = await mkdtemp(join(tmpdir(), 'service-omp-merge-order-'));
  const dumpPath = join(root, 'bootstrap-dump.jsonl');
  // The merge is `prepareBootstrap`'s contract; the test drives the seam
  // through the same exported helper the service installs, so re-inverting
  // the spread order in service.ts fails here. A full `/internal/sessions`
  // round-trip would re-prove the routing the other service tests already
  // cover, at the cost of the whole catalog-admission chain — nothing about
  // the merge itself needs it.
  const workspaceSettings = { 'web_search.enabled': false, 'memory.backend': 'off' } as const;
  const registry = new WorkerRegistry({
    workerEntrypoint,
    startupTimeoutMs: 5_000,
    stopTimeoutMs: 1_000,
    prepareBootstrap: async input => {
      const merged = mergeOmpSettings(input.ompSettings, workspaceSettings);
      return { ...input, ompSettings: merged };
    },
  });
  try {
    // The session bootstrap carries a COLLIDING key — the inversion the merge
    // order exists to refuse. The workspace pin must win: the bootstrap fills
    // gaps, never overrides a Host-controlled key the workspace pinned.
    const info = await registry.start({
      rootSessionId: 'root-merge-order', projectId: 'project', workspaceId: 'workspace',
      cwd: root, agentDirectory: join(root, 'agent'),
      env: { WORKER_BOOTSTRAP_DUMP: dumpPath },
      ompSettings: { 'web_search.enabled': true },
    });
    expect(info.state).toBe('ready');
    const entries = await waitForDump(dumpPath, dump => dump.some(entry => entry.type === 'bootstrap' && entry.rootSessionId === 'root-merge-order'));
    const session = entries.find(entry => entry.type === 'bootstrap' && entry.rootSessionId === 'root-merge-order');
    expect(session?.ompSettings).toEqual({ 'web_search.enabled': false, 'memory.backend': 'off' });
  } finally {
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
