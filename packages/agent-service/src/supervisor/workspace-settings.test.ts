import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Settings, resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import type { WorkerOperationResult } from '../protocol.ts';
import { NativeSettings } from '../worker/catalog-settings.ts';
import { WorkspaceCatalogs } from './workspaces.ts';
import { WorkerRegistry } from './workers.ts';

beforeEach(resetSettingsForTest);
afterEach(resetSettingsForTest);

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-settings-'));
  const cwd = join(directory, 'workspace');
  const agentDirectory = join(directory, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDirectory, { recursive: true });
  const settings = await Settings.loadIsolated({ cwd, agentDir: agentDirectory });
  const native = new NativeSettings(settings);
  const workers = new WorkerRegistry({ workerEntrypoint: 'unused-test-entrypoint' });
  const catalogs = new WorkspaceCatalogs(directory, workers);
  await catalogs.initialize();
  await catalogs.register('workspace', { projectId: 'project', agentDirectoryId: 'agent', cwd, agentDirectory, env: {} });
  const owner = spyOn(catalogs, 'stateless').mockResolvedValue('owner');
  let requests = 0;
  const applyCaptures: { rootSessionId: string; changes: unknown }[][] = [];
  const request = spyOn(workers, 'request').mockImplementation(async (root, operation): Promise<WorkerOperationResult> => {
    if (operation.type !== 'catalog') throw new Error('Unexpected operation');
    requests += 1;
    if (operation.operation.type === 'catalog.settings.apply') {
      for (const capture of applyCaptures) capture.push({ rootSessionId: root, changes: operation.operation.changes });
      return { type: 'catalog', result: { type: 'catalog.settings.applied' } };
    }
    if (operation.operation.type === 'catalog.settings.read') {
      return { type: 'catalog', result: { type: 'catalog.settings', state: await native.read('workspace', operation.revision) } };
    }
    if (operation.operation.type === 'catalog.settings.write') {
      const written = await native.write('workspace', operation.revision, operation.operation.request);
      return { type: 'catalog', result: { type: 'catalog.settings.mutated', state: written.state, applied: written.applied } };
    }
    throw new Error('Unexpected catalog operation');
  });
  return {
    catalogs, calls: () => requests, workers, cwdValue: cwd, agentDirectoryValue: agentDirectory,
    captureApply(capture: { rootSessionId: string; changes: unknown }[]) { applyCaptures.push(capture); },
    async close() {
      request.mockRestore();
      owner.mockRestore();
      settings.cancelPendingSaves();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test('settings reads and writes advance the workspace revision with stale-write rejection', async () => {
  const f = await fixture();
  try {
    const read = await f.catalogs.operation('workspace', { type: 'catalog.settings.read' });
    expect(read).toMatchObject({ type: 'catalog.settings', state: { workspaceId: 'workspace', revision: '0' } });
    const write = await f.catalogs.operation('workspace', {
      type: 'catalog.settings.write',
      request: { expectedRevision: '0', changes: [{ id: 'compaction.thresholdPercent', value: 40 }] },
    });
    expect(write).toMatchObject({ type: 'catalog.settings.mutated', state: { revision: '1' } });
    expect(f.catalogs.revision('workspace')).toBe('1');
    const before = f.calls();
    await expect(f.catalogs.operation('workspace', {
      type: 'catalog.settings.write',
      request: { expectedRevision: '0', changes: [{ id: 'compaction.thresholdPercent', value: 50 }] },
    })).rejects.toMatchObject({ status: 409, code: 'CATALOG_CONFLICT' });
    expect(f.calls()).toBe(before);
  } finally { await f.close(); }
});

test('a catalog settings write replays the writer-transformed changes into the workspace\'s ready live session workers', async () => {
  const f = await fixture();
  try {
    // The fanout wiring this pins: the write the catalog owner performs must
    // reach every ready session worker of the workspace as a
    // `catalog.settings.apply` carrying the writer's transformed changes —
    // stripped of project-shadowed keys — never the raw request record.
    const applied: { rootSessionId: string; changes: unknown }[] = [];
    const liveWorker = {
      rootSessionId: 'live-session', workspaceId: 'workspace', projectId: 'project',
      workerGeneration: 'generation-live', state: 'ready', kind: 'session',
    } as const;
    const list = spyOn(f.workers, 'list').mockReturnValue([{ ...liveWorker }]);
    const bootstrap = spyOn(f.workers, 'bootstrap').mockReturnValue({
      rootSessionId: 'live-session', projectId: 'project', workspaceId: 'workspace',
      cwd: f.cwdValue, agentDirectory: f.agentDirectoryValue, agentDirectoryId: 'agent',
    });
    f.captureApply(applied);
    await mkdir(join(f.cwdValue, '.omp'), { recursive: true });
    await writeFile(join(f.cwdValue, '.omp', 'config.yml'), 'modelRoles:\n  default: project/model\n');
    const read = await f.catalogs.operation('workspace', { type: 'catalog.settings.read' });
    expect(read.type).toBe('catalog.settings');
    const merged = { default: 'project/model', smol: 'shared/smol-model' };
    await f.catalogs.operation('workspace', {
      type: 'catalog.settings.write',
      request: { expectedRevision: '0', changes: [{ id: 'modelRoles', value: merged }] },
    });
    expect(applied).toHaveLength(1);
    expect(applied[0]?.rootSessionId).toBe('live-session');
    const changes = z.array(z.strictObject({ id: z.string(), entry: z.string().optional(), value: z.record(z.string(), z.unknown()) })).parse(applied[0]?.changes);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.id).toBe('modelRoles');
    expect(changes[0]?.value).not.toHaveProperty('default');
    expect(changes[0]?.value).toMatchObject({ smol: 'shared/smol-model' });
    list.mockRestore();
    bootstrap.mockRestore();
  } finally { await f.close(); }
});

