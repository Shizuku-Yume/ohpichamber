import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkerOperationError, WorkerRegistry, type WorkerDiagnostic, type WorkerRegistryOptions } from '../supervisor/workers.ts';
import type { ProjectionInput } from '../projection/protocol.ts';
import { SessionRegistry } from './registry.ts';

const workerEntrypoint = fileURLToPath(new URL('../supervisor/fixtures/capacity-worker.mjs', import.meta.url));

const waitFor = async (predicate: () => boolean, timeoutMs = 8_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await Bun.sleep(10);
  }
  throw new Error('Timed out waiting for the worker lifecycle');
};

// SAFETY: the runId is deliberately malformed so the journal append rejects
// the projection input; a schema-valid event would never exercise the failure.
const malformedEvent = { type: 'run.failed', runId: 'not-a-valid-entity-id' } as ProjectionInput['event'];
const malformedInput: ProjectionInput = { timestamp: Date.now(), event: malformedEvent };

type StopResult = { kind: 'false-after-stop' } | { kind: 'reject' };

class StopFailingWorkerRegistry extends WorkerRegistry {
  constructor(options: WorkerRegistryOptions, private readonly stopResult: StopResult) {
    super(options);
  }
  override async stop(rootSessionId: string, { cooperativeGraceMs = 0 } = {}): Promise<boolean> {
    if (this.stopResult.kind === 'reject')
      throw new WorkerOperationError(503, 'SERVICE_UNAVAILABLE', 'Simulated stop channel failure');
    await super.stop(rootSessionId, { cooperativeGraceMs });
    return false;
  }
}

async function fixture({ ignoreStop, stopResult }: { ignoreStop: boolean; stopResult: StopResult }) {
  const root = await mkdtemp(join(tmpdir(), 'registry-stop-failure-'));
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  await Promise.all([mkdir(cwd), mkdir(agentDirectory)]);
  const sessionFile = join(root, 'session.jsonl');
  const env = { WORKER_SESSION_FILE: sessionFile };
  if (ignoreStop) env.WORKER_IGNORE_STOP = '1';
  const rootSessionId = 'root-stop-failure';
  const diagnostics: WorkerDiagnostic[] = [];
  const sessionsRef: { current: SessionRegistry | undefined } = { current: undefined };
  const workers = new StopFailingWorkerRegistry({
    workerEntrypoint, workerRuntime: process.execPath,
    startupTimeoutMs: 15_000, stopTimeoutMs: 300,
    onDiagnostic: entry => diagnostics.push(entry),
    callbacks: {
      onOpened: (...args) => sessionsRef.current?.onOpened(...args), onEvents: (...args) => sessionsRef.current?.onEvents(...args),
      onInteraction: (...args) => sessionsRef.current?.onInteraction(...args), onExit: (...args) => sessionsRef.current?.onExit(...args),
    },
  }, stopResult);
  sessionsRef.current = new SessionRegistry(
    join(root, 'service-state'),
    workers,
    undefined, undefined, undefined, undefined, undefined,
    entry => diagnostics.push(entry),
  );
  const registry = sessionsRef.current;
  const openedRuntime = async () => {
    await registry.initialize();
    await registry.open({
      rootSessionId, projectId: 'project', workspaceId: 'workspace',
      cwd, agentDirectory, displayPath: 'workspace', sessionFile, env,
    });
  };
  return {
    root, rootSessionId, workers, sessions: registry, diagnostics, openedRuntime,
    close: async () => {
      await registry.close().catch(() => { });
      await workers.close().catch(() => { });
      await rm(root, { recursive: true, force: true });
    },
  };
}

const callerDiagnostic = (entry: WorkerDiagnostic) =>
  entry.message.includes('Worker stop failed or was rejected after a session projection failure');

test('a failed worker stop after a journal append failure is reported through the registry diagnostics', async () => {
  const harness = await fixture({ ignoreStop: false, stopResult: { kind: 'false-after-stop' } });
  try {
    await harness.openedRuntime();
    const generation = harness.workers.authorizationScope(harness.rootSessionId)?.workerGeneration;
    if (generation === undefined) throw new Error('The worker generation is required');
    harness.sessions.onEvents(harness.rootSessionId, generation, [malformedInput]);
    expect(harness.sessions.runtime(harness.rootSessionId).runtimeStatus).toBe('unavailable');
    await waitFor(() => harness.diagnostics.some(callerDiagnostic));
    const diagnostic = harness.diagnostics.find(callerDiagnostic)!;
    expect(diagnostic.level).toBe('error');
    expect(diagnostic.rootSessionId).toBe(harness.rootSessionId);
    expect(diagnostic.workerGeneration).toBe(generation);
    expect(diagnostic.message).toContain('ZodError');
  } finally {
    await harness.close();
  }
}, 15_000);

test('an unkillable worker escalates to a process-tree kill and reports the failed stop', async () => {
  const harness = await fixture({ ignoreStop: true, stopResult: { kind: 'false-after-stop' } });
  try {
    await harness.openedRuntime();
    const generation = harness.workers.authorizationScope(harness.rootSessionId)?.workerGeneration;
    if (generation === undefined) throw new Error('The worker generation is required');
    harness.sessions.onEvents(harness.rootSessionId, generation, [malformedInput]);
    await waitFor(() => harness.diagnostics.some(entry => entry.message.includes('Worker stop failed after escalation to a process-tree kill')));
    await waitFor(() => harness.diagnostics.some(callerDiagnostic));
    await waitFor(() => harness.workers.info(harness.rootSessionId) === undefined);
    const escalation = harness.diagnostics.find(entry => entry.message.includes('Worker stop failed after escalation to a process-tree kill'))!;
    expect(escalation.level).toBe('error');
    expect(escalation.rootSessionId).toBe(harness.rootSessionId);
    expect(escalation.workerGeneration).toBe(generation);
    expect(harness.diagnostics.filter(entry => entry.level === 'error').length).toBeGreaterThanOrEqual(2);
  } finally {
    await harness.close();
  }
}, 15_000);

test('a stop that fails with a rejection after a journal append failure is reported', async () => {
  const harness = await fixture({ ignoreStop: false, stopResult: { kind: 'reject' } });
  try {
    await harness.openedRuntime();
    const generation = harness.workers.authorizationScope(harness.rootSessionId)?.workerGeneration;
    if (generation === undefined) throw new Error('The worker generation is required');
    harness.sessions.onEvents(harness.rootSessionId, generation, [malformedInput]);
    await waitFor(() => harness.diagnostics.some(callerDiagnostic));
    const diagnostic = harness.diagnostics.find(callerDiagnostic)!;
    expect(diagnostic.level).toBe('error');
    expect(diagnostic.rootSessionId).toBe(harness.rootSessionId);
    expect(diagnostic.workerGeneration).toBe(generation);
    expect(diagnostic.message).toContain('ZodError');
  } finally {
    await harness.close();
  }
}, 15_000);
