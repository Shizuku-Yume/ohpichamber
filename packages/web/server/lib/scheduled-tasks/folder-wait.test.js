import { afterEach, describe, expect, it, vi } from 'vitest';
import fsPromises, { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createProjectConfigRuntime } from '../projects/project-config.js';
import { createScheduledTasksRuntime } from './runtime.js';

// A one-time task whose project folder does not answer is parked with
// `waitingForFolder` instead of running against a dead disk or being consumed.
// It survives restarts, runs once when the folder returns, and stops waiting
// when the task is edited, paused or deleted.
const PAST = { kind: 'once', date: '2026-01-02', time: '03:04', timezone: 'UTC' };
const DUE = Date.UTC(2026, 0, 2, 3, 4);
const cleanups = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const setUp = async ({ offline = true, sessionFails = false, schedule = PAST, waiting = true } = {}) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'oc-folder-wait-'));
  cleanups.push(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const store = createProjectConfigRuntime({ fsPromises, path, projectsDirPath: root });
  const { task } = await store.upsertScheduledTask('proj', {
    name: 'Report', enabled: true, schedule, execution: { prompt: 'Write it', providerID: 'openai', modelID: 'gpt-5' },
  });
  if (waiting) await store.updateScheduledTaskState('proj', task.id, { waitingForFolder: DUE, lastStatus: 'queued', lastError: 'offline' });

  const workspace = { hostProjectId: 'proj', projectId: 'proj', workspaceId: 'ws', cwd: '/repo' };
  const state = { offline, sessionFails, checks: 0, prompts: 0, witnessed: 0, events: [] };
  const sessionService = {
    create: async () => {
      if (state.sessionFails) throw new Error('refused');
      return {
        session: {
          sessionId: 'ses_run', rootSessionId: 'ses_run', projectId: 'proj', workspaceId: 'ws',
          displayPath: '.', createdAt: 1, updatedAt: 1, epoch: 'epoch', headSequence: '0',
          runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }, metadata: null,
          metadataRevision: '0', archiveRevision: '0',
        },
      };
    },
    open: async () => { throw new Error('not needed'); },
    control: async () => { throw new Error('no goal'); },
    send: async (_sessionId, request) => {
      const text = request?.input?.text ?? '';
      if (text === 'Witness') state.witnessed += 1;
      else state.prompts += 1;
      return { run: { sessionId: 'ses_run', runId: 'run', status: 'running', createdAt: 1 } };
    },
  };

  const start = async () => {
    const runtime = createScheduledTasksRuntime({
      projectConfigRuntime: store,
      listProjects: async () => [{ id: 'proj', path: '/repo' }],
      resolveWorkspaceScope: async () => workspace,
      listWorkspaceScopes: async () => ({ items: [{ workspaceId: 'ws' }], errors: {} }),
      sessionService,
      messageQueueRuntime: {
        hasScheduledTask: async () => false,
        getState: async () => ({ revision: '0', items: [] }),
        append: async () => { },
        cancelScheduledTask: async () => { },
      },
      isFolderUnreachable: async () => {
        state.checks += 1;
        await state.onCheck?.();
        return state.offline;
      },
      folderRecheckMs: 20,
      emitTaskRunEvent: (event) => state.events.push(event.status),
      logger: { info: () => { }, warn: () => { } },
    });
    cleanups.push(() => runtime.stop());
    await runtime.start();
    return runtime;
  };
  const stored = async () => (await store.listScheduledTasks('proj')).find((entry) => entry.id === task.id);
  const checksAgain = async () => {
    const before = state.checks;
    await expect.poll(() => state.checks).toBeGreaterThan(before + 2);
  };
  const witness = async () => {
    const { task: second } = await store.upsertScheduledTask('proj', {
      name: 'Witness', enabled: true, schedule: PAST, execution: { prompt: 'Witness', providerID: 'openai', modelID: 'gpt-5' },
    });
    await store.updateScheduledTaskState('proj', second.id, { waitingForFolder: DUE, lastStatus: 'queued' });
  };
  const witnessRan = () => expect.poll(() => state.witnessed, { timeout: 5000 }).toBe(1);
  return { store, task, state, start, stored, checksAgain, witness, witnessRan };
};

describe('one-time tasks whose folder does not answer', () => {
  it('stays armed over a restart, then runs once', async () => {
    const { state, start, stored, checksAgain } = await setUp();
    const first = await start();
    await checksAgain();
    expect(await stored()).toMatchObject({ enabled: true, state: { lastStatus: 'queued', waitingForFolder: DUE } });
    await first.stop();

    await start();
    await checksAgain();
    expect(state.prompts).toBe(0);
    state.offline = false;
    await expect.poll(async () => (await stored()).state.lastStatus, { timeout: 5000 }).toBe('success');
    expect(state.prompts).toBe(1);
    expect((await stored()).enabled).toBe(false);
    expect((await stored()).state.waitingForFolder).toBeUndefined();
    expect((await stored()).state.lastError).toBeUndefined();
  });

  it('runs once while the folder comes and goes, and not again after another restart', async () => {
    const { state, start, stored, witness, witnessRan } = await setUp({ offline: false });
    const runtime = await start();
    await expect.poll(async () => (await stored()).state.lastStatus, { timeout: 5000 }).toBe('success');
    await runtime.stop();
    await witness();
    state.offline = true;
    await start();
    await expect.poll(() => state.checks, { timeout: 5000 }).toBeGreaterThan(1);
    expect(state.witnessed).toBe(0);
    state.offline = false;
    await witnessRan();
    expect(state.prompts).toBe(1);
  });

  it('counts a manual run as the run it was waiting for', async () => {
    const { state, start, stored, checksAgain, task } = await setUp();
    const runtime = await start();
    expect(await runtime.runNow('proj', task.id)).toMatchObject({ ok: false, statusCode: 503 });
    expect(await stored()).toMatchObject({ enabled: true, state: { lastStatus: 'queued', waitingForFolder: DUE } });
    await checksAgain();
    state.offline = false;
    await expect.poll(async () => (await stored()).enabled, { timeout: 5000 }).toBe(false);
    expect(state.prompts).toBe(1);
  });

  it.each([
    ['moved to another time', { schedule: { ...PAST, date: '2099-01-02' } }],
    ['made recurring', { schedule: { kind: 'daily', times: ['03:00'], timezone: 'UTC' } }],
    ['paused', { enabled: false }],
  ])('stops waiting when it is %s', async (_name, change) => {
    const { store, state, start, stored, checksAgain, witness, witnessRan } = await setUp();
    const runtime = await start();
    await checksAgain();
    await witness();
    await store.upsertScheduledTask('proj', { ...await stored(), ...change });
    await runtime.syncProject('proj');
    state.offline = false;
    await witnessRan();
    expect(state.prompts).toBe(0);
    expect((await stored()).state).toMatchObject({ lastStatus: 'idle' });
    expect((await stored()).state.waitingForFolder).toBeUndefined();
    expect((await stored()).state.lastError).toBeUndefined();
  });

  it('keeps waiting with the new prompt when only the prompt changes', async () => {
    const { store, state, start, stored, checksAgain } = await setUp();
    const runtime = await start();
    await checksAgain();
    const old = await stored();
    await store.upsertScheduledTask('proj', { ...old, execution: { ...old.execution, prompt: 'Changed' } });
    await runtime.syncProject('proj');
    expect((await stored()).state.waitingForFolder).toBe(DUE);
    state.offline = false;
    await expect.poll(async () => (await stored()).enabled, { timeout: 5000 }).toBe(false);
    expect(state.prompts).toBe(1);
  });

  it('never runs after it was deleted', async () => {
    const { store, state, start, task, witness, witnessRan } = await setUp();
    const runtime = await start();
    await witness();
    await store.deleteScheduledTask('proj', task.id);
    await runtime.syncProject('proj');
    state.offline = false;
    await witnessRan();
    expect(state.prompts).toBe(0);
  });

  it('goes back to waiting when the folder drops before a session exists', async () => {
    const { state, start, stored } = await setUp({ offline: false, sessionFails: true });
    state.onCheck = undefined;
    // folder offline again when the run is attempted: the task re-parks instead of erroring out.
    state.offline = true;
    await start();
    await expect.poll(async () => (await stored()).state.lastStatus, { timeout: 5000 }).toBe('queued');
    expect(await stored()).toMatchObject({ enabled: true, state: { waitingForFolder: DUE } });
    expect(state.prompts).toBe(0);
  });

  it('leaves recurring tasks as they were', async () => {
    const { state, start, stored, task } = await setUp({ schedule: { kind: 'daily', times: ['03:00'], timezone: 'UTC' }, sessionFails: true, waiting: false });
    const runtime = await start();
    expect(await runtime.runNow('proj', task.id)).toMatchObject({ ok: false });
    expect(await stored()).toMatchObject({ enabled: true, state: { lastStatus: 'error' } });
    expect((await stored()).state.waitingForFolder).toBeUndefined();
    expect(state.prompts).toBe(0);
  });

  it('keeps a due run that had not started when the task list was refreshed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(DUE - 8000);
    const { state, start, stored } = await setUp({ offline: false, waiting: false });
    const runtime = await start();
    expect((await stored()).state.nextRunAt).toBe(DUE);
    for (const at of [DUE - 3000, DUE + 100]) {
      vi.setSystemTime(at);
      await runtime.syncProject('proj');
    }
    vi.useRealTimers();
    await expect.poll(async () => (await stored()).state.lastStatus, { timeout: 5000 }).toBe('success');
    expect(state.prompts).toBe(1);
  });
});
