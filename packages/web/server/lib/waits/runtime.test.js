import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createWaitsRuntime, registerWaitsRoutes } from './runtime.js';
import { createOhPiChamberControlService } from '../ohpichamber-control/service.js';
import { extensionWaitsSnapshotSchema, extensionWaitsUpdatedEventSchema } from '../../../../ui/src/sync/extension-waits';

const SESSION = 'ses_agent';
const DIRECTORY = '/repo';
const MINUTE = 60_000;

const temporaryDirectories = [];
const runtimes = [];

afterEach(async () => {
  vi.restoreAllMocks();
  const stopping = runtimes.splice(0);
  for (const runtime of stopping) runtime.stop();
  await Promise.all(stopping.map((runtime) => runtime.flush()));
  vi.useRealTimers();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const makeDataDir = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-waits-'));
  temporaryDirectories.push(directory);
  return directory;
};

const eventLog = () => {
  const events = [];
  const listeners = new Set();
  return {
    events,
    publish: (event) => {
      events.push(event);
      for (const listener of listeners) listener(event);
    },
    waitFor: (matches) => {
      if (events.some(matches)) return Promise.resolve();
      return new Promise((resolve) => {
        const listener = (event) => {
          if (!matches(event)) return;
          listeners.delete(listener);
          resolve();
        };
        listeners.add(listener);
      });
    },
  };
};

const createAgent = () => {
  const admissions = eventLog();
  const state = { sessions: {}, admitted: admissions.events, seen: new Set() };
  const sessionService = {
    open: vi.fn(async (sessionID) => ({ session: { sessionId: sessionID, runtimeStatus: state.sessions[sessionID] ?? 'idle' } })),
    send: vi.fn(async (sessionID, payload, id) => {
      if (state.sessions[sessionID] === 'running') {
        throw Object.assign(new Error('Run active'), { statusCode: 409, code: 'RUN_ACTIVE', refusalVerified: true });
      }
      if (!state.seen.has(id)) {
        state.seen.add(id);
        admissions.publish({ sessionID, payload, id, steered: false });
      }
      return { run: { sessionId: sessionID, runId: id } };
    }),
    steer: vi.fn(async (sessionID, payload, id) => {
      if (!state.seen.has(id)) {
        state.seen.add(id);
        admissions.publish({ sessionID, payload: payload.request, id, steered: true });
      }
      return { sessionId: sessionID, runId: 'run_1', acceptedAt: Date.now() };
    }),
  };
  return { state, sessionService, admitted: () => admissions.waitFor(() => true) };
};

const createRuntime = async ({ dataDir, agent = createAgent(), timers, retryDelayMs = () => 5, scriptWaitsEnabled = async () => true } = {}) => {
  let eventHandler = () => { };
  const clock = { now: 1_000_000 };
  const updates = eventLog();
  const warnings = [];
  const runtime = createWaitsRuntime({
    broadcastUiEvent: updates.publish,
    sessionService: agent.sessionService,
    dataDir: dataDir ?? await makeDataDir(),
    now: () => clock.now,
    quietMs: 0,
    retryDelayMs,
    warn: (...args) => { warnings.push(args.map((part) => String(part)).join(' ')); },
    timers,
    scriptWaitsEnabled,
  });
  runtimes.push(runtime);
  const retainSession = vi.fn(async () => ({ release: vi.fn(async () => { }) }));
  runtime.start({
    retainSession,
    subscribeEvent(handler) { eventHandler = handler; return () => { }; },
    subscribeStatus() { return () => { }; },
  });
  return {
    runtime,
    agent,
    clock,
    warnings,
    broadcasts: updates.events,
    retainSession,
    removed: (sessionID = SESSION) => updates.waitFor((event) => event.properties.sessionID === sessionID && event.properties.waits.length === 0),
    emit: (payload) => eventHandler(payload),
    // Moves the clock past the due time and runs the checks that came due.
    advance: async (ms = MINUTE) => {
      clock.now += ms;
      await runtime.runChecks();
    },
  };
};

/**
 * Fails the next `count` writes of the waits file whose content `matches`;
 * answers the content of every write that reached the disk.
 */
const failWrites = ({ count = 1, matches = () => true } = {}) => {
  const rename = fsSync.promises.rename.bind(fsSync.promises);
  const saved = [];
  let left = count;
  vi.spyOn(fsSync.promises, 'rename').mockImplementation(async (from, to) => {
    const content = await fs.readFile(from, 'utf8');
    if (left > 0 && matches(content)) {
      left -= 1;
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    }
    await rename(from, to);
    saved.push(content);
  });
  return saved;
};

const startTimer = (runtime, args, sessionID = SESSION) => runtime.startWait({ sessionID, directory: DIRECTORY, source: 'timer', args });
const startScript = (runtime, args, sessionID = SESSION) => runtime.startWait({ sessionID, directory: DIRECTORY, source: 'script', args });

describe('createWaitsRuntime', () => {
  it('exposes agent-started waits through the UI snapshot, update and stop contracts', async () => {
    const { runtime, broadcasts, agent, advance } = await createRuntime();
    const scope = { rootSessionId: SESSION, projectId: 'project', workspaceId: 'workspace', cwd: DIRECTORY, agentDirectory: DIRECTORY };
    const control = createOhPiChamberControlService({
      waits: runtime,
      readSettingsFromDiskMigrated: async () => ({ agentControlToolEnabled: true }),
      service: { request: vi.fn() },
      sessionService: { ...agent.sessionService, history: vi.fn() },
      resolveSessionScope: async () => scope,
      resolveWorkspaceScope: vi.fn(),
      listWorkspaceScopes: vi.fn(),
      listProjects: vi.fn(),
    });
    const app = express();
    registerWaitsRoutes(app, runtime);

    const result = await control.invokeHostAction(scope, {
      toolName: 'ohpichamber', action: 'wait.start', sessionId: SESSION, input: { source: 'timer', args: { minutes: 1 } },
    });
    expect(result).toMatchObject({ ok: true, value: { waiting: { sessionID: SESSION, directory: DIRECTORY, source: 'timer' } } });
    const snapshot = await request(app).get('/api/extension-waits').expect(200);
    expect(extensionWaitsSnapshotSchema.parse(snapshot.body).waits).toEqual([result.value.waiting]);
    expect(extensionWaitsUpdatedEventSchema.parse(broadcasts.at(-1)).properties.waits).toEqual([result.value.waiting]);

    await request(app).delete(`/api/extension-waits/sessions/${encodeURIComponent(SESSION)}`).expect(200, { waiting: [], stopped: 1 });
    const afterStop = await request(app).get('/api/extension-waits').expect(200);
    expect(extensionWaitsSnapshotSchema.parse(afterStop.body).waits).toEqual([]);
    expect(extensionWaitsUpdatedEventSchema.parse(broadcasts.at(-1)).properties.waits).toEqual([]);
    await advance(60_000);
    expect(agent.sessionService.send).not.toHaveBeenCalled();
  });

  it('answers a control failure on stop as a problem with the control status and message', async () => {
    const { runtime } = await createRuntime();
    const app = express();
    registerWaitsRoutes(app, runtime);
    vi.spyOn(runtime, 'stopWaits').mockRejectedValueOnce(Object.assign(new Error('the session is gone'), { statusCode: 404 }));

    const res = await request(app).delete(`/api/extension-waits/sessions/${encodeURIComponent(SESSION)}`);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({
      type: 'urn:ohpichamber:problem:NOT_FOUND',
      code: 'NOT_FOUND',
      status: 404,
      detail: 'the session is gone',
    });
  });

  it('answers a load failure without a status as a 500 problem with the fallback sentence', async () => {
    const { runtime } = await createRuntime();
    const app = express();
    registerWaitsRoutes(app, runtime);
    vi.spyOn(runtime, 'load').mockRejectedValueOnce(Object.assign(new Error(''), { statusCode: 'not-a-number' }));

    const res = await request(app).get('/api/extension-waits');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({
      type: 'urn:ohpichamber:problem:OPERATION_FAILED',
      title: 'Host operation failed',
      code: 'OPERATION_FAILED',
      status: 500,
      detail: 'Failed to load waits',
      retryable: true,
    });
  });

  it('retries a canonical conflict under the persisted command key', async () => {
    const agent = createAgent();
    agent.sessionService.send.mockRejectedValueOnce(Object.assign(new Error('In flight'), { statusCode: 409, code: 'COMMAND_IN_FLIGHT' }));
    const { runtime, advance, removed } = await createRuntime({ agent });
    await startTimer(runtime, { minutes: 1 });
    await advance(60_000);
    await agent.admitted();
    await removed();
    expect(agent.sessionService.send).toHaveBeenCalledTimes(2);
    expect(agent.sessionService.send.mock.calls[0]).toEqual(agent.sessionService.send.mock.calls[1]);
  });

  it('uses a fresh command key after a verified busy refusal races the idle check', async () => {
    vi.useFakeTimers();
    const schedule = setTimeout;
    let busyScheduled;
    const busy = new Promise((resolve) => { busyScheduled = resolve; });
    const agent = createAgent();
    agent.sessionService.send.mockRejectedValueOnce(Object.assign(new Error('Run active'), {
      statusCode: 409, code: 'RUN_ACTIVE', refusalVerified: true,
    }));
    agent.sessionService.steer.mockRejectedValueOnce(Object.assign(new Error('Run not found'), {
      statusCode: 404, code: 'RUN_NOT_FOUND', refusalVerified: true,
    }));
    const { runtime, advance, emit, removed } = await createRuntime({
      agent,
      timers: {
        setTimeout(callback, delay) {
          if (delay === 5_000) busyScheduled();
          return schedule(callback, delay);
        },
        clearTimeout,
      },
    });
    await startTimer(runtime, { minutes: 1 });
    await advance(60_000);
    await vi.advanceTimersByTimeAsync(0);
    await busy;
    expect(agent.state.admitted).toHaveLength(0);
    emit({ type: 'session.status', sessionId: SESSION, runtimeStatus: 'idle' });
    await vi.advanceTimersByTimeAsync(0);
    await agent.admitted();
    await removed();
    expect(agent.sessionService.send).toHaveBeenCalledTimes(2);
    expect(agent.sessionService.send.mock.calls[0][2]).not.toBe(agent.sessionService.send.mock.calls[1][2]);
  });

  it('tells clients what each session waits on, while it waits, wakes and after', async () => {
    const { runtime, agent, broadcasts, advance, removed } = await createRuntime();
    await startTimer(runtime, { minutes: 5 });

    const updates = () => broadcasts.filter((event) => event.type === 'ohpichamber:extension-waits.updated').map((event) => event.properties);
    expect(updates()).toMatchObject([{ sessionID: SESSION, waits: [{ source: 'timer', extension: 'OhPiChamber', label: '5 min', status: 'waiting' }] }]);
    expect(runtime.snapshot()).toMatchObject({ revision: updates()[0].revision, waits: [{ sessionID: SESSION, directory: DIRECTORY }] });

    await advance(5 * MINUTE);
    await agent.admitted();
    expect(agent.state.admitted).toHaveLength(1);
    await removed();
    expect(updates().at(-1).waits).toHaveLength(0);
    expect(updates().map((update) => update.waits.map((wait) => wait.status))).toEqual([['waiting'], ['waking'], []]);
    expect(updates().map((update) => update.revision)).toEqual([...updates().map((update) => update.revision)].sort((a, b) => a - b));
  });

  it('checks a due wait once although a second run starts meanwhile', async () => {
    const agent = createAgent();
    const { runtime, clock } = await createRuntime({ agent });
    await startScript(runtime, { code: 'return undefined', minutes: 1 });
    clock.now += MINUTE;
    // Two overlapping passes must not run the script twice for the same due wait;
    // a script that throws ends its wait, so a double-run would end it before its time.
    await Promise.all([runtime.runChecks(), runtime.runChecks()]);
    expect((await runtime.listWaits(SESSION)).waiting).toHaveLength(1);
  });

  it('takes arguments a model sent as JSON text', async () => {
    const { runtime } = await createRuntime();
    const started = await startTimer(runtime, '{"minutes":5}');
    expect(started.waiting.args).toEqual({ minutes: 5 });
    await expect(startTimer(runtime, 'five minutes'))
      .rejects.toMatchObject({ status: 400 });
  });


  it('refuses a wait past the cap instead of dropping one an agent still counts on', async () => {
    const { runtime } = await createRuntime();
    for (let session = 0; session < 10; session += 1) {
      for (let index = 0; index < 20; index += 1) {
        await startTimer(runtime, { minutes: 100 + index }, `ses_${session}`);
      }
    }
    await expect(startTimer(runtime, { minutes: 30 }))
      .rejects.toMatchObject({ status: 409 });
    expect((await runtime.listWaits('ses_0')).waiting).toHaveLength(20);
  });

  it('wakes the session at once, also while its turn runs', async () => {
    vi.useFakeTimers();
    const agent = createAgent();
    agent.state.sessions[SESSION] = 'running';
    const { runtime, advance, removed } = await createRuntime({ agent });
    await startTimer(runtime, { minutes: 5 });

    await advance(5 * MINUTE);
    await vi.advanceTimersByTimeAsync(0);
    await agent.admitted();
    expect(agent.state.admitted).toHaveLength(1);
    expect(agent.state.admitted[0]).toMatchObject({ sessionID: SESSION, steered: true });
    await removed();
  });

  it('keeps the revision rising across a restart, even when the file is behind', async () => {
    const dataDir = await makeDataDir();
    await fs.writeFile(path.join(dataDir, 'extension-waits.json'), JSON.stringify({ version: 1, revision: 3, waits: [] }));
    const { runtime } = await createRuntime({ dataDir });
    await runtime.load();
    expect(runtime.snapshot().revision).toBeGreaterThanOrEqual(1_000_000);
  });

  it('keeps its waits across a restart and drops them with the session', async () => {
    const dataDir = await makeDataDir();
    const first = await createRuntime({ dataDir });
    await startTimer(first.runtime, { minutes: 5 });
    first.runtime.stop();
    await first.runtime.flush();

    const second = await createRuntime({ dataDir });
    expect((await second.runtime.listWaits(SESSION)).waiting).toMatchObject([{ source: 'timer' }]);
    second.emit({ type: 'session.deleted', sessionId: SESSION, deletedSessionIds: [SESSION] });
    await second.removed();
    expect((await second.runtime.listWaits(SESSION)).waiting).toHaveLength(0);
  });

  it('ignores a stored wait of a removed extension and wakes only the built-ins', async () => {
    const dataDir = await makeDataDir();
    const stored = {
      version: 1,
      revision: 1,
      waits: [{
        id: 'wait_extension1', sessionID: SESSION, directory: DIRECTORY, guestId: 'wait-kit', extensionName: 'Wait Kit',
        type: 'timer', title: 'Timer', label: '5 s', args: { seconds: 5 }, state: null,
        startedAt: 1, nextCheckAt: 1, failingSince: null, wake: null,
      }, {
        id: 'wait_builtin1', sessionID: SESSION, directory: DIRECTORY, guestId: null, extensionName: null,
        type: 'timer', title: 'Timer', label: '1 min', args: { minutes: 1 }, state: null,
        startedAt: 1, nextCheckAt: 1, failingSince: null, wake: null,
      }],
    };
    await fs.writeFile(path.join(dataDir, 'extension-waits.json'), JSON.stringify(stored));
    const { runtime, agent, advance, removed } = await createRuntime({ dataDir });
    expect((await runtime.listWaits(SESSION)).waiting).toMatchObject([{ source: 'timer' }]);

    await advance(MINUTE);
    await agent.admitted();
    expect(agent.state.admitted).toHaveLength(1);
    await removed();
    expect(runtime.snapshot().waits).toHaveLength(0);
  });

  it('keeps a stored wait of a removed extension byte-for-byte on disk through other writes', async () => {
    const dataDir = await makeDataDir();
    const legacy = {
      id: 'wait_extension1', sessionID: SESSION, directory: DIRECTORY, guestId: 'wait-kit', extensionName: 'Wait Kit',
      type: 'timer', title: 'Timer', label: '5 s', args: { seconds: 5 }, state: null,
      startedAt: 1, nextCheckAt: 1, failingSince: null, wake: null,
    };
    const stored = {
      version: 1,
      revision: 1,
      waits: [legacy, {
        id: 'wait_builtin1', sessionID: SESSION, directory: DIRECTORY, guestId: null, extensionName: null,
        type: 'timer', title: 'Timer', label: '30 min', args: { minutes: 30 }, state: null,
        startedAt: 1, nextCheckAt: 1_000_000 + 30 * MINUTE, failingSince: null, wake: null,
      }],
    };
    await fs.writeFile(path.join(dataDir, 'extension-waits.json'), JSON.stringify(stored));
    const { runtime } = await createRuntime({ dataDir });

    const started = await startTimer(runtime, { minutes: 9 });
    expect(await runtime.stopWaits(SESSION, started.waiting.waitId)).toMatchObject({ stopped: 1 });

    const onDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'extension-waits.json'), 'utf8'));
    expect(onDisk.waits).toContainEqual(legacy);
  });

  it('stops one wait, or every wait of the session', async () => {
    const { runtime } = await createRuntime();
    const one = await startTimer(runtime, { minutes: 5 });
    await startTimer(runtime, { minutes: 9 });

    expect(await runtime.stopWaits(SESSION, one.waiting.waitId)).toMatchObject({ stopped: 1, waiting: [{ args: { minutes: 9 } }] });
    await expect(runtime.stopWaits(SESSION, one.waiting.waitId)).rejects.toMatchObject({ status: 404 });
    expect(await runtime.stopWaits(SESSION)).toMatchObject({ stopped: 1, waiting: [] });
  });

  it('leaves no wait behind a start it could not save, here or after a restart', async () => {
    const dataDir = await makeDataDir();
    const first = await createRuntime({ dataDir });
    failWrites();
    await expect(startTimer(first.runtime, { minutes: 5 }))
      .rejects.toMatchObject({ status: 500, message: expect.stringContaining('not waiting') });

    expect((await first.runtime.listWaits(SESSION)).waiting).toHaveLength(0);
    expect(first.runtime.snapshot().waits).toHaveLength(0);
    // Clients never heard of the wait as one that goes on.
    expect(first.broadcasts.every((event) => event.properties.waits.length === 0)).toBe(true);
    first.runtime.stop();
    await first.runtime.flush();

    const second = await createRuntime({ dataDir });
    expect((await second.runtime.listWaits(SESSION)).waiting).toHaveLength(0);
  });

  it('keeps a wait whose stop it could not save, here and after a restart', async () => {
    const dataDir = await makeDataDir();
    const first = await createRuntime({ dataDir });
    const started = await startTimer(first.runtime, { minutes: 5 });
    failWrites();
    await expect(first.runtime.stopWaits(SESSION, started.waiting.waitId))
      .rejects.toMatchObject({ status: 500, message: expect.stringContaining('the wait goes on') });

    expect((await first.runtime.listWaits(SESSION)).waiting).toMatchObject([{ waitId: started.waiting.waitId }]);
    expect(first.broadcasts.at(-1).properties.waits).toMatchObject([{ waitId: started.waiting.waitId, status: 'waiting' }]);
    first.runtime.stop();
    await first.runtime.flush();

    const second = await createRuntime({ dataDir });
    expect((await second.runtime.listWaits(SESSION)).waiting).toMatchObject([{ waitId: started.waiting.waitId }]);
  });

  it('wakes once, under a saved message id, after saving that id failed', async () => {
    vi.useFakeTimers();
    const retryMs = 5;
    let retrying;
    const retryScheduled = new Promise((resolve) => { retrying = resolve; });
    const { runtime, agent, advance, removed } = await createRuntime({ retryDelayMs: () => { retrying(); return retryMs; } });
    await startTimer(runtime, { minutes: 5 });
    const saved = failWrites({ matches: (content) => /"messageID":"/.test(content) });

    // No idle event follows: the retry alone gets the wake out.
    await advance(5 * MINUTE);
    await vi.advanceTimersByTimeAsync(0);
    await retryScheduled;
    await vi.advanceTimersByTimeAsync(retryMs);
    await agent.admitted();
    expect(agent.state.admitted).toHaveLength(1);
    await removed();
    expect(agent.state.admitted).toHaveLength(1);
    const savedIds = saved.flatMap((content) => JSON.parse(content).waits.map((wait) => wait.wake?.messageID).filter(Boolean));
    expect(savedIds).toContain(agent.state.admitted[0].id);
    expect((await runtime.listWaits(SESSION)).waiting).toHaveLength(0);
  });

  it('logs the failure when the wake a check applied in memory does not persist, and never reports it durable', async () => {
    // Held-back timers: the wake is armed but never delivered, so the test isolates the persist failure of the check result.
    const timers = {
      setTimeout: () => ({ unref: () => { } }),
      clearTimeout: () => { },
    };
    const dataDir = await makeDataDir();
    const first = await createRuntime({ dataDir, timers });
    await startTimer(first.runtime, { minutes: 5 });
    failWrites({ count: 1, matches: (content) => /"outcome":"fired"/.test(content) });

    await first.advance(5 * MINUTE);

    expect(first.warnings.some((line) => line.includes('the outcome of 1 wait(s) stays in memory'))).toBe(true);
    first.runtime.stop();
    await first.runtime.flush();
    vi.mocked(fsSync.promises.rename).mockRestore();

    // The fired wake never reached the disk, so the wait on disk is still pending and a restart re-checks it instead of losing the wake.
    const second = await createRuntime({ dataDir, timers });
    const onDisk = JSON.parse(await fs.readFile(path.join(dataDir, 'extension-waits.json'), 'utf8'));
    expect(onDisk.waits.every((wait) => wait.wake === null || wait.wake === undefined)).toBe(true);
    expect((await second.runtime.listWaits(SESSION)).waiting).toMatchObject([{ status: 'waiting' }]);
  });

  it('holds both caps against racing starts', async () => {
    const { runtime } = await createRuntime();
    const start = (sessionID) => runtime.startWait({ sessionID, directory: DIRECTORY, source: 'timer', args: { minutes: 5 } });

    const perSession = Array.from({ length: 21 }, () => start(SESSION));
    const results = await Promise.race([
      Promise.allSettled(perSession),
      // The excess call is refused at once, while the others are still in flight.
      Promise.allSettled([perSession[20]]).then(() => null),
    ]);
    expect(results).toBeNull();
    await expect(perSession[20]).rejects.toMatchObject({ status: 409 });

    const overall = [];
    for (let session = 0; session < 9; session += 1) {
      for (let index = 0; index < 20; index += 1) overall.push(start(`ses_${session}`));
    }
    await expect(start('ses_extra')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('200 waits') });

    const settled = await Promise.allSettled([...perSession.slice(0, 20), ...overall]);
    expect(settled.every((result) => result.status === 'fulfilled')).toBe(true);
    expect(runtime.snapshot().waits).toHaveLength(200);
    expect((await runtime.listWaits(SESSION)).waiting).toHaveLength(20);
    await expect(start('ses_extra')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses sources that are not a built-in wait', async () => {
    const { runtime } = await createRuntime();
    const start = (input) => runtime.startWait({ sessionID: SESSION, directory: DIRECTORY, ...input });
    await expect(start({ source: 'alarm', args: {} })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('"timer" or "script"') });
    await expect(start({ source: 'wait-kit/timer', args: { seconds: 5 } })).rejects.toMatchObject({ status: 400 });
    expect((await runtime.listWaits(SESSION)).waiting).toHaveLength(0);
  });

  describe('the built-in script', () => {
    const CODE = 'return state && state.done ? "deployed" : undefined;';

    it('runs the script and wakes the session with what it returned', async () => {
      const { runtime, agent, advance, removed } = await createRuntime();
      const answer = await startScript(runtime, { code: 'return "deployed"', minutes: 5 });
      expect(answer.waiting).toMatchObject({ source: 'script', extension: 'OhPiChamber', title: 'Script', label: 'every 5 minutes', args: { code: 'return "deployed"', minutes: 5, hours: 24 }, status: 'waiting' });
      await advance(5 * MINUTE);
      await agent.admitted();
      expect(agent.state.admitted[0]).toMatchObject({ sessionID: SESSION });
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('outcome="fired"');
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('deployed');
      await removed();
    });

    it('keeps state between runs and fires when the script returns a wake', async () => {
      const { runtime, agent, advance, removed } = await createRuntime();
      await startScript(runtime, { code: 'const count = (state?.count ?? 0) + 1; if (count >= 2) return { wake: "ready", state: { count } }; return { state: { count } };', minutes: 1 });
      await advance(MINUTE);
      expect(agent.state.admitted).toHaveLength(0);
      await advance(MINUTE);
      await agent.admitted();
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('ready');
      await removed();
    });

    it('ends the wait with the error of a run that threw', async () => {
      const { runtime, agent, advance, removed } = await createRuntime();
      await startScript(runtime, { code: 'throw new Error("boom")', minutes: 1 });
      await advance(MINUTE);
      await agent.admitted();
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('outcome="ended"');
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('boom');
      await removed();
    });

    it('ends the wait when its time runs out without the script waking the session', async () => {
      const { runtime, agent, advance, removed } = await createRuntime();
      await startScript(runtime, { code: 'return undefined', minutes: 1, hours: 1 });
      await advance(MINUTE);
      expect(agent.state.admitted).toHaveLength(0);
      await advance(61 * MINUTE);
      await agent.admitted();
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('time ran out');
      await removed();
    });

    it('refuses a script wait while the user has script waits turned off', async () => {
      const { runtime } = await createRuntime({ scriptWaitsEnabled: async () => false });
      await expect(startScript(runtime, { code: 'return "x"', minutes: 5 })).rejects.toMatchObject({
        status: 403,
        message: expect.stringContaining('Settings > General > OhPiChamber Tools'),
      });
      expect(runtime.snapshot().waits).toHaveLength(0);
      expect((await runtime.listWaits(SESSION)).sources).toMatchObject([{ source: 'timer' }]);
      expect((await runtime.listWaits(SESSION)).sources.some((source) => source.source === 'script')).toBe(false);
    });

    it('never runs the script of a wait started before the setting turned off', async () => {
      const state = { enabled: true };
      const { runtime, agent, advance } = await createRuntime({ scriptWaitsEnabled: async () => state.enabled });
      await startScript(runtime, { code: 'return "deployed"', minutes: 1 });
      state.enabled = false;
      await advance(MINUTE);
      await advance(MINUTE);
      expect(agent.state.admitted).toHaveLength(0);
      // The wait survives the off-time and fires once the user turns it back on.
      state.enabled = true;
      await advance(MINUTE);
      await agent.admitted();
      expect(agent.state.admitted).toHaveLength(1);
    });

    it('runs a script at its own minutes, not more often', async () => {
      const { runtime, agent, advance } = await createRuntime();
      await startScript(runtime, { code: 'const count = (state?.count ?? 0) + 1; return count >= 2 ? { wake: "second", state: { count } } : { state: { count } };', minutes: 5 });
      // Four minutes pass without a single run: the script runs every 5 minutes.
      await advance(4 * MINUTE);
      await advance(MINUTE);
      expect(agent.state.admitted).toHaveLength(0);
      await advance(5 * MINUTE);
      await agent.admitted();
      expect(agent.state.admitted).toHaveLength(1);
    });

    it('caps a wake text at the summary maximum before it is persisted or delivered', async () => {
      const { runtime, agent, advance } = await createRuntime();
      await startScript(runtime, { code: 'return { wake: "x".repeat(5000) };', minutes: 1 });
      await advance(MINUTE);
      await agent.admitted();
      const text = agent.state.admitted[0].payload.input.context[0].text;
      // 2000 characters plus the ellipsis, never the script's 5000.
      expect(text).not.toContain('x'.repeat(2001));
      expect(text).toContain('x'.repeat(1999));
    });

    it('refuses arguments it cannot run, and keeps nothing', async () => {
      const { runtime } = await createRuntime();
      const refusals = [
        [{ minutes: 5 }, 'code is required'],
        [{ code: '  ', minutes: 5 }, 'code is required'],
        [{ code: CODE }, 'minutes must be a number'],
        [{ code: CODE, minutes: 0 }, 'minutes must be a whole number from 1 to 1440'],
        [{ code: CODE, minutes: 5, hours: 200 }, 'hours must be a whole number from 1 to 168'],
        [{ code: 'x'.repeat(8_001), minutes: 5 }, 'code is longer than 8000 characters'],
        [{ code: CODE, minutes: 5, every: 1 }, 'Unknown argument "every"; a script takes code, minutes and hours'],
      ];
      for (const [args, message] of refusals) {
        await expect(startScript(runtime, args)).rejects.toMatchObject({ status: 400, message });
      }
      expect(runtime.snapshot().waits).toHaveLength(0);
    });

    it('clamps minutes and hours into range', async () => {
      const { runtime } = await createRuntime();
      await expect(startScript(runtime, { code: CODE, minutes: 1.5 })).rejects.toMatchObject({ status: 400 });
      await expect(startScript(runtime, { code: CODE, minutes: 1441 })).rejects.toMatchObject({ status: 400 });
      await expect(startScript(runtime, { code: CODE, minutes: 5, hours: 0 })).rejects.toMatchObject({ status: 400 });
      await expect(startScript(runtime, { code: CODE, minutes: 5, hours: 169 })).rejects.toMatchObject({ status: 400 });
    });
  });

  describe('the built-in timer', () => {
    it('wakes the session once after its minutes', async () => {
      const { runtime, agent, advance, removed } = await createRuntime();

      const answer = await startTimer(runtime, { minutes: 5 });
      expect(answer.waiting).toMatchObject({ source: 'timer', extension: 'OhPiChamber', title: 'Timer', label: '5 min', args: { minutes: 5 }, status: 'waiting' });
      expect(answer.next).toContain('in 5 minutes');

      await advance(4 * MINUTE);
      expect(agent.state.admitted).toHaveLength(0);
      await advance(MINUTE);
      await agent.admitted();
      expect(agent.state.admitted).toHaveLength(1);
      expect(agent.state.admitted[0]).toMatchObject({
        sessionID: SESSION,
        payload: {
          input: { text: '', attachments: [], context: [{ kind: 'synthetic', text: expect.stringContaining('outcome="fired"') }] },
        },
      });
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('<ohpichamber-wait source="timer"');
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('Timer (5 min) fired: 5 minutes passed.');
      await removed();
      expect(runtime.snapshot().waits).toHaveLength(0);
    });

    it('wakes the idle session on time while its subagent and workflow agent still run', async () => {
      const { runtime, agent, advance, removed } = await createRuntime();
      agent.state.sessions = { sub: 'running', agent: 'running' };

      await startTimer(runtime, { minutes: 20 });
      await advance(20 * MINUTE);
      await agent.admitted();
      expect(agent.state.admitted).toHaveLength(1);
      expect(agent.state.admitted[0].sessionID).toBe(SESSION);
      expect(agent.state.admitted[0].payload.input.context[0].text).toContain('Timer (20 min) fired: 20 minutes passed.');
      await removed();
    });

    it('refuses minutes that are not whole, in range and alone, and keeps nothing', async () => {
      const { runtime } = await createRuntime();
      const refusals = [
        [{ minutes: 0 }, 'minutes must be a whole number from 1 to 1440'],
        [{ minutes: -1 }, 'minutes must be a whole number from 1 to 1440'],
        [{ minutes: 1.5 }, 'minutes must be a whole number from 1 to 1440'],
        [{ minutes: 1441 }, 'minutes must be a whole number from 1 to 1440'],
        [{ minutes: '5' }, 'Argument "minutes" must be a number'],
        [{}, 'Argument "minutes" is required'],
        [{ minutes: 5, seconds: 1 }, 'Unknown argument "seconds"; this wait takes minutes'],
      ];
      for (const [args, message] of refusals) {
        await expect(startTimer(runtime, args)).rejects.toMatchObject({ status: 400, message });
      }
      expect(runtime.snapshot().waits).toHaveLength(0);
    });

    it('is a source wait.list names beside the built-in script', async () => {
      const timerSource = { source: 'timer', extension: 'OhPiChamber', title: 'Timer', params: { minutes: { type: 'number', required: true } } };
      const scriptSource = { source: 'script', extension: 'OhPiChamber', title: 'Script', params: { code: { type: 'string', required: true } } };
      const { runtime } = await createRuntime();
      expect((await runtime.listWaits(SESSION)).sources).toMatchObject([timerSource, scriptSource]);
    });

    it('fires once after a restart, from the saved file', async () => {
      const dataDir = await makeDataDir();
      const first = await createRuntime({ dataDir });
      await startTimer(first.runtime, { minutes: 1 });
      first.runtime.stop();
      await first.runtime.flush();

      const agent = createAgent();
      const second = await createRuntime({ dataDir, agent });
      await second.advance(MINUTE);
      await agent.admitted();
      expect(agent.state.admitted).toHaveLength(1);
      await second.removed();
      expect(second.runtime.snapshot().waits).toHaveLength(0);
      second.runtime.stop();
      await second.runtime.flush();

      const third = await createRuntime({ dataDir, agent });
      await third.advance(MINUTE);
      // The due-check pass completed with no restored wait to deliver.
      expect(agent.state.admitted).toHaveLength(1);
      expect(third.runtime.snapshot().waits).toHaveLength(0);
    });

    it('stops with wait.stop, and then never wakes', async () => {
      const { runtime, agent, advance } = await createRuntime();
      const started = await startTimer(runtime, { minutes: 1 });
      expect(await runtime.stopWaits(SESSION, started.waiting.waitId)).toMatchObject({ stopped: 1, waiting: [] });
      await advance(2 * MINUTE);
      // Stop and the later due-check pass have both completed.
      expect(agent.state.admitted).toHaveLength(0);
    });

    it('counts against the per-session cap', async () => {
      const { runtime } = await createRuntime();
      for (let index = 0; index < 20; index += 1) await startTimer(runtime, { minutes: 1 + index });
      await expect(startTimer(runtime, { minutes: 30 })).rejects.toMatchObject({ status: 409 });
      expect(runtime.snapshot().waits).toHaveLength(20);
    });
  });
});
