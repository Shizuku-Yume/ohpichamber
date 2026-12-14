import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistry } from './workers.ts';

const fixture = `
let requestId;
process.on('message', message => {
  const { workerGeneration, rootSessionId } = message;
  if (message.type === 'bootstrap') {
    requestId = 'request-' + rootSessionId;
    process.send({ type: 'ready', workerGeneration });
    process.send({ type: 'action.request', workerGeneration, requestId,
      request: { sessionId: rootSessionId, toolName: 'ohpichamber', action: 'projects.list', input: {} } });
  } else if (message.type === 'operation') {
    process.send({ type: 'action.cancel', workerGeneration, requestId });
    process.send({ type: 'result', workerGeneration, commandId: message.commandId,
      result: { type: 'mcp.configuration', configuration: null } });
  } else if (message.type === 'stop') process.exit(0);
});
process.on('disconnect', () => process.exit(0));
`;

test('a pending Host action holds its lease; stopping one worker and cancelling another are isolated', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-actions-'));
  const cwd = join(root, 'repo');
  const workerEntrypoint = join(root, 'worker.mjs');
  const first = Promise.withResolvers<AbortSignal>();
  const second = Promise.withResolvers<AbortSignal>();
  const registry = new WorkerRegistry({
    workerEntrypoint, sparePolicy: { sparePoolSize: 0 },
    invokeHostAction: async (id, request, signal) => {
      expect(request.sessionId).toBe(id);
      (id === 'one' ? first : second).resolve(signal);
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: false, code: 'SERVICE_UNAVAILABLE', status: 503 };
    },
  });
  try {
    await mkdir(cwd);
    await writeFile(workerEntrypoint, fixture);
    const input = { cwd, projectId: 'project', workspaceId: 'workspace', agentDirectory: root, agentDirectoryId: 'owner' };
    const one = await registry.start({ ...input, rootSessionId: 'one' });
    const two = await registry.start({ ...input, rootSessionId: 'two' });
    const [a, b] = await Promise.all([first.promise, second.promise]);
    expect(registry.authorizationScope('one')).toEqual({ ...input, rootSessionId: 'one', workerGeneration: one.workerGeneration });
    await expect(registry.acquireWorktreeLease('lease', cwd)).rejects.toMatchObject({ code: 'COMMAND_IN_FLIGHT' });
    await registry.stopGeneration('one', one.workerGeneration);
    expect(a.aborted).toBe(true);
    expect(b.aborted).toBe(false);
    expect(registry.authorizationScope('one')).toBeUndefined();
    expect(registry.authorizationScope('two')?.workerGeneration).toBe(two.workerGeneration);
    await registry.request('two', { type: 'mcp.configuration.read' }, two.workerGeneration);
    expect(b.aborted).toBe(true);
  } finally {
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
});
