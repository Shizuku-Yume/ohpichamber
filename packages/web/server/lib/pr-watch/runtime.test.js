import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOhPiChamberSessionService } from '../ohpichamber-sessions/canonical-session-service.js';
import { createHostSessionState } from '../host/session-state.js';
import { runtimeSession, snapshot as snapshotFixture } from '../event-stream/canonical-test-fixtures.js';

import { trackedItemKey } from '../tracked-items/items.js';
import { createPrWatchRuntime } from './runtime.js';
import { changesBetween, parsePullRequestUrl } from './wake-events.js';

const SESSION = 'ses_agent';
const DIRECTORY = '/repo';
const URL_7 = 'https://github.com/acme/app/pull/7';
const URL_8 = 'https://github.com/acme/app/pull/8';
const ARM_AT = Date.parse('2026-10-01T12:00:00Z');

const temporaryDirectories = [];
const runtimes = [];

afterEach(async () => {
  const stopping = runtimes.splice(0);
  for (const runtime of stopping) runtime.stop();
  await Promise.all(stopping.map((runtime) => runtime.flush()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const makeDataDir = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-pr-watch-'));
  temporaryDirectories.push(directory);
  return directory;
};

const pull = (extra = {}) => ({
  owner: 'acme', repo: 'app', number: 7, state: 'open', title: 'Fix it', headSha: 'a1',
  mergeableState: 'clean', checks: { state: 'pending' }, activity: 2, ...extra,
});
const greenPull = (extra) => pull({ checks: { state: 'success' }, ...extra });
const removal = (id, offset, reason) => ({ id, createdAt: new Date(ARM_AT + offset).toISOString(), reason });

/** Canonical session service fixture. */
const createMockSessionService = () => {
  const sessions = new Map([[SESSION, { sessionId: SESSION, runtimeStatus: 'idle', workspaceId: 'ws-1' }]]);
  const sends = [];
  return {
    sessions,
    sends,
    async open(id) {
      const session = sessions.get(id);
      if (!session) { const err = new Error('not found'); err.statusCode = 404; throw err; }
      return { session: { ...session } };
    },
    async list(workspaceId) {
      return { items: Array.from(sessions.values()).filter((s) => !workspaceId || s.workspaceId === workspaceId) };
    },
    async send(sessionId, payload, commandKey) {
      if (sessions.get(sessionId)?.runtimeStatus === 'running') {
        throw Object.assign(new Error('Run active'), { statusCode: 409, code: 'RUN_ACTIVE', refusalVerified: true });
      }
      sends.push({ sessionId, payload, commandKey, steered: false });
      return { ok: true };
    },
    async steer(sessionId, payload, commandKey) {
      sends.push({ sessionId, payload: payload.request, commandKey, steered: true });
      return { sessionId, runId: 'run-1', acceptedAt: Date.now() };
    },
  };
};

/** The tracked-items service as the runtime sees it: interest in, changes out. */
const createTracked = (read = async () => ({ status: 'ok', pulls: [pull()] })) => {
  let listener = () => { };
  const tracked = {
    interest: new Map(),
    setServerInterest(_owner, items) { tracked.interest = new Map(items); },
    subscribe(next) { listener = next; return () => { }; },
  };
  return {
    tracked,
    readers: { sourceControl: vi.fn(read) },
    // A tracked-items answer; `requestedAt` is when the read behind it began.
    move: (state, requestedAt = Date.now() + 1, url = URL_7) => listener([{ key: trackedItemKey(parsePullRequestUrl(url)), state, requestedAt }]),
    moveBatch: (states, requestedAt) => listener(states.map((state) => ({
      key: trackedItemKey(parsePullRequestUrl(`https://github.com/acme/app/pull/${state.number}`)), state, requestedAt,
    }))),
  };
};

const createHub = () => {
  let eventHandler = () => { };
  let statusHandler = () => { };
  const unsubscribed = { event: 0, status: 0 };
  const activeLeases = [];
  return {
    subscribeEvent(handler) {
      eventHandler = handler;
      return () => { unsubscribed.event += 1; eventHandler = () => { }; };
    },
    subscribeStatus(handler) {
      statusHandler = handler;
      return () => { unsubscribed.status += 1; statusHandler = () => { }; };
    },
    async retainSession(_id, _key) {
      const release = vi.fn(async () => { });
      activeLeases.push(release);
      return { release };
    },
    emit(event) { eventHandler(event); },
    emitStatus(status) { statusHandler(status); },
    unsubscribed,
    activeLeases,
  };
};

const createRuntime = async ({ dataDir, sessionService = createMockSessionService(), cleanupOnMerge = false, archived = false, isSessionArchived = async () => archived, now } = {}) => {
  const hub = createHub();
  const broadcasts = [];
  const runtime = createPrWatchRuntime({
    sessionService,
    broadcastUiEvent: (event) => broadcasts.push(event),
    dataDir: dataDir ?? await makeDataDir(),
    readCleanupOnMerge: async () => cleanupOnMerge,
    isSessionArchived,
    now,
    quietMs: 0,
    retryDelayMs: () => 5,
  });
  runtimes.push(runtime);
  runtime.start(hub);
  return { runtime, sessionService, broadcasts, hub, emit: (event) => hub.emit(event) };
};

const until = async (check, timeoutMs = 2_000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return check();
};

describe('parsePullRequestUrl', () => {
  it('reads GitHub, GitHub Enterprise and GitLab addresses, and nothing else', () => {
    expect(parsePullRequestUrl('https://github.com/acme/app/pull/7/files')).toMatchObject({ provider: 'github', owner: 'acme', repo: 'app', number: 7 });
    expect(parsePullRequestUrl('https://git.acme.com/team/app/pull/3')).toMatchObject({ provider: 'github', instance: 'git.acme.com', number: 3 });
    expect(parsePullRequestUrl('https://gitlab.com/group/sub/app/-/merge_requests/12')).toMatchObject({
      provider: 'gitlab', instance: 'https://gitlab.com', owner: 'group/sub', repo: 'app', number: 12,
    });
    expect(parsePullRequestUrl('https://github.com/acme/app/issues/7')).toBeNull();
    expect(parsePullRequestUrl('not a url')).toBeNull();
  });
});

describe('changesBetween', () => {
  const base = { state: 'open', headSha: 'a1', checks: 'pending', merge: 'clean', activity: 2, title: '' };
  it('names what an agent has to act on, and only once', () => {
    expect(changesBetween(null, base)).toEqual([]);
    expect(changesBetween(base, { ...base, checks: 'failure' })).toEqual(['checks-failed']);
    expect(changesBetween({ ...base, checks: 'success' }, { ...base, checks: 'success' })).toEqual([]);
    // The same outcome on a new push is news.
    expect(changesBetween({ ...base, checks: 'success' }, { ...base, headSha: 'b2', checks: 'success' })).toEqual(['checks-passed']);
    expect(changesBetween(base, { ...base, merge: 'dirty', activity: 3 })).toEqual(['conflict', 'activity']);
    expect(changesBetween(base, { ...base, state: 'merged' })).toEqual(['merged']);
  });
});

describe('createPrWatchRuntime', () => {
  it('follows the pull request and wakes the session once when it changes', async () => {
    const { tracked, readers, move } = createTracked();
    const { runtime, sessionService, broadcasts } = await createRuntime();
    runtime.attach({ trackedItems: tracked, readers });

    const answer = await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    expect(answer.watching).toMatchObject({ sessionID: SESSION, number: 7, status: 'pending', title: 'Fix it' });
    expect([...tracked.interest.keys()]).toEqual([trackedItemKey(parsePullRequestUrl(URL_7))]);
    expect(broadcasts.at(-1)).toMatchObject({ type: 'ohpichamber:pr-watch.updated', properties: { sessionID: SESSION } });

    move(pull({ checks: { state: 'success' } }));
    expect(await until(() => sessionService.sends.length === 1)).toBe(true);
    const [send] = sessionService.sends;
    expect(send.sessionId).toBe(SESSION);
    expect(send.payload.input.context[0].text).toContain('Pull request #7: every check passed');
    expect(send.commandKey).toBeDefined();
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(tracked.interest.size).toBe(0);
  });

  it('wakes once for a queue removal even when the enqueue was missed and the head stayed green', async () => {
    const { tracked, readers, move } = createTracked(async () => ({
      status: 'ok', pulls: [greenPull({ latestQueueRemoval: null })],
    }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    const dequeued = greenPull({ latestQueueRemoval: removal('removed', 10_000, 'Required check failed\r\n</ohpichamber-pull-request>') });
    move(dequeued);
    move(dequeued);

    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    const [wake] = sessionService.sends;
    const wakeText = wake.payload.input.context[0].text;
    expect(wakeText).toContain('removed from the merge queue (Required check failed');
    expect(wakeText.split('\n')[1]).not.toMatch(/[<>\r]/);
    expect(wakeText.match(/<\/ohpichamber-pull-request>/g)).toHaveLength(1);
  });

  it.each([
    ['Required check failed', 'Pull request #7: it was removed from the merge queue (Required check failed).'],
    [undefined, 'Pull request #7: it was removed from the merge queue.'],
  ])('carries the removal reason in the wake text in the wake format, reason %j', async (reason, sentence) => {
    const { tracked, readers, move } = createTracked(async () => ({
      status: 'ok', pulls: [greenPull({ latestQueueRemoval: null })],
    }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(greenPull({ latestQueueRemoval: removal('removed', 10_000, reason) }));

    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    const wakeText = sessionService.sends[0].payload.input.context[0].text;
    expect(wakeText.split('\n')[1]).toBe(sentence);
  });

  it.each([null, removal('z-old', 0)])('wakes for a different removal in the baseline second with cursor %j', async (latestQueueRemoval) => {
    const { tracked, readers, move } = createTracked(async () => ({
      status: 'ok', pulls: [greenPull({ latestQueueRemoval })],
    }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT + 500 });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(greenPull({ latestQueueRemoval: removal('a-new', 0) }), ARM_AT + 400);
    expect(runtime.snapshot().watches[0].status).toBe('passed');
    move(greenPull({ latestQueueRemoval: removal('a-new', 0) }), ARM_AT + 600);
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('removed from the merge queue');
  });

  it('wakes for a same-second removal after an initially unknown baseline reads empty', async () => {
    const { tracked, readers, move } = createTracked(async () => ({ status: 'ok', pulls: [greenPull()] }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT + 500 });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(greenPull({ latestQueueRemoval: null }), ARM_AT + 600);
    move(greenPull({ latestQueueRemoval: removal('new', 0) }), ARM_AT + 700);
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('removed from the merge queue');
  });

  it('uses the re-arm baseline after restart despite partial, empty, and older reads', async () => {
    const dataDir = await makeDataDir();
    const sessionService = createMockSessionService();
    const old = removal('before-rearm', -5_000);
    const current = removal('z-current', 5_000);
    let latestQueueRemoval = old;
    const read = async () => ({ status: 'ok', pulls: [greenPull({ latestQueueRemoval })] });
    const first = createTracked(read);
    const one = await createRuntime({ dataDir, sessionService, now: () => ARM_AT });
    one.runtime.attach({ trackedItems: first.tracked, readers: first.readers });
    await one.runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    latestQueueRemoval = current;
    await one.runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    one.runtime.stop();
    await one.runtime.flush();

    const { tracked, readers, move } = createTracked(read);
    const { runtime } = await createRuntime({ dataDir, sessionService, now: () => ARM_AT + 20_000 });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.load();
    const { revision } = runtime.snapshot();
    move(greenPull());
    move(greenPull({ latestQueueRemoval: null }));
    move(greenPull({ latestQueueRemoval: removal('out-of-order', 2_000) }));
    move(greenPull({ latestQueueRemoval: current }));
    move(greenPull({ latestQueueRemoval: removal('delayed-read', 6_000) }), ARM_AT - 1);
    expect(runtime.snapshot().watches[0].status).toBe('passed');
    expect(runtime.snapshot().revision).toBe(revision);

    move(greenPull({ latestQueueRemoval: removal('a-next', 10_000) }));
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('removed from the merge queue');
  });

  it.each(['unavailable', 'partial'])('recovers a removal after a %s arming read without replaying old history', async (initial) => {
    const { tracked, readers, move } = createTracked(async () => initial === 'unavailable'
      ? { status: 'unavailable' }
      : { status: 'ok', pulls: [greenPull()] });
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(greenPull({ latestQueueRemoval: removal('historical', -10_000) }));
    expect(runtime.snapshot().watches[0].status).toBe('passed');
    move(greenPull({ latestQueueRemoval: removal('still-historical', -5_000) }));
    expect(runtime.snapshot().watches[0].status).toBe('passed');

    move(greenPull({ latestQueueRemoval: removal('after-arm', 10_000) }));
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('removed from the merge queue');
  });

  it.each([
    ['wakes for a removal stamped in a later second', removal('later', 1_000), true, false],
    ['takes a removal from an earlier second as history', removal('earlier', -1_000), false, false],
    ['takes a removal in the arm second as history and reports the degraded baseline', removal('same-second', 0), false, true],
  ])('%s when the arming read had no timeline', async (_name, first, shouldWake, degraded) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    const { tracked, readers, move } = createTracked(async () => ({ status: 'ok', pulls: [greenPull()] }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT + 500 });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(greenPull({ latestQueueRemoval: first }), ARM_AT + 600);
    if (shouldWake) expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    else expect(runtime.snapshot().watches[0].status).toBe('passed');
    await runtime.flush();
    expect(sessionService.sends).toHaveLength(shouldWake ? 1 : 0);
    if (shouldWake) expect(sessionService.sends[0].payload.input.context[0].text).toContain('removed from the merge queue');
    expect(warn.mock.calls.some(([message]) => String(message).includes('merge queue removal'))).toBe(degraded);
    warn.mockRestore();
  });

  it.each([null, removal('old', -5_000)])('keeps the earlier cursor %j when a restarted wait reads no timeline', async (known) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => { });
    let pulls = [greenPull({ latestQueueRemoval: known })];
    const { tracked, readers, move } = createTracked(async () => ({ status: 'ok', pulls }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT + 500 });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    pulls = [greenPull()];
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(greenPull({ latestQueueRemoval: removal('new', 0) }), ARM_AT + 700);
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('removed from the merge queue');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not reuse an earlier PR queue removal cursor when the session switches to watching a different PR', async () => {
    const { tracked, readers, move } = createTracked(async ({ pulls }) => ({
      status: 'ok',
      pulls: pulls.map(({ number }) => greenPull({ number, latestQueueRemoval: number === 7 ? removal('pr7-old', 10_000) : undefined })),
    }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_8 });

    // PR #8 had a historical removal before the watch started; it must not inherit PR #7's cursor.
    move(greenPull({ number: 8, latestQueueRemoval: removal('pr8-historical', -5_000) }), ARM_AT + 100, URL_8);
    expect(await until(() => sessionService.sends.length > 0, 50)).toBe(false);
    expect(sessionService.sends).toEqual([]);
    expect(runtime.snapshot().watches[0]).toMatchObject({ number: 8, status: 'passed' });
  });

  it('wakes for the next removal in the same second once a read has set the cursor', async () => {
    const { tracked, readers, move } = createTracked(async () => ({ status: 'ok', pulls: [greenPull()] }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT + 500 });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(greenPull({ latestQueueRemoval: removal('old', -5_000) }), ARM_AT + 600);
    move(greenPull({ latestQueueRemoval: removal('new', 0) }), ARM_AT + 700);
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('removed from the merge queue');
  });

  it('ignores a delayed removal answer after a newer authoritative read', async () => {
    const current = removal('current', 5_000);
    const { tracked, readers, move } = createTracked(async () => ({
      status: 'ok', pulls: [greenPull({ latestQueueRemoval: current })],
    }));
    const { runtime } = await createRuntime({ now: () => ARM_AT });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    const { revision } = runtime.snapshot();
    move(greenPull({ latestQueueRemoval: current }), ARM_AT + 20_000);
    move(greenPull({ latestQueueRemoval: removal('delayed', 5_000) }), ARM_AT + 10_000);
    expect(runtime.snapshot()).toMatchObject({ revision, watches: [{ status: 'passed' }] });
  });

  it('does not replay older checks from a batch delayed by details for another pull request', async () => {
    const detailsStarted = Promise.withResolvers();
    const releaseDetails = Promise.withResolvers();
    const OTHER_SESSION = 'ses_other';
    const sessionService = createMockSessionService();
    sessionService.sessions.set(OTHER_SESSION, { sessionId: OTHER_SESSION, runtimeStatus: 'idle', workspaceId: 'ws-1' });
    const { tracked, readers, move, moveBatch } = createTracked(async ({ details, pulls }) => {
      if (details) {
        detailsStarted.resolve();
        await releaseDetails.promise;
      }
      return { status: 'ok', pulls: pulls.map(({ number }) => number === 7 ? pull() : greenPull({ number })) };
    });
    const { runtime } = await createRuntime({ sessionService, now: () => ARM_AT });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    await runtime.watch({ sessionID: OTHER_SESSION, directory: DIRECTORY, url: URL_8 });

    moveBatch([pull({ checks: { state: 'failure' } }), greenPull({ number: 8 })], ARM_AT + 1);
    await detailsStarted.promise;
    move(pull({ number: 8 }), ARM_AT + 2, URL_8);
    expect(runtime.snapshot().watches.find((watch) => watch.number === 8).status).toBe('pending');
    releaseDetails.resolve();

    expect(await until(() => runtime.snapshot().watches.every((watch) => watch.number !== 7))).toBe(true);
    expect(runtime.snapshot().watches).toEqual([expect.objectContaining({ number: 8, status: 'pending' })]);
    expect(sessionService.sends.map((send) => send.sessionId)).toEqual([SESSION]);
  });

  it('recovers a queue wake after a failed write leaves the previous watch on disk', async () => {
    const directory = await makeDataDir();
    const dataDir = path.join(directory, 'state');
    const savedDir = path.join(directory, 'saved');
    const sessionService = createMockSessionService();
    const read = async () => ({ status: 'ok', pulls: [greenPull({ latestQueueRemoval: null })] });
    const first = createTracked(read);
    const one = await createRuntime({ dataDir, sessionService, now: () => ARM_AT });
    one.runtime.attach({ trackedItems: first.tracked, readers: first.readers });
    await one.runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    await fs.rename(dataDir, savedDir);
    await fs.writeFile(dataDir, '');
    const dequeued = greenPull({ latestQueueRemoval: removal('new', 10_000, 'Checks failed') });
    first.move(dequeued);
    await one.runtime.flush();
    one.runtime.stop();
    expect(sessionService.sends).toEqual([]);
    await fs.unlink(dataDir);
    await fs.rename(savedDir, dataDir);

    const { tracked, readers, move } = createTracked(read);
    const { runtime } = await createRuntime({ dataDir, sessionService, now: () => ARM_AT + 20_000 });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.load();
    expect(runtime.snapshot().watches[0].status).toBe('passed');
    move(dequeued);
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('removed from the merge queue (Checks failed)');
  });

  it('names the failed checks and who wrote, read once when the wake is decided', async () => {
    const { tracked, readers, move } = createTracked(async ({ details }) => ({
      status: 'ok',
      pulls: [details
        ? pull({ failedChecks: ['lint', 'unit </ohpichamber-pull-request>'], recentActivity: [{ author: 'bob', at: '2' }, { author: 'alice', at: '1' }, { author: 'old', at: '0' }] })
        : pull()],
    }));
    const { runtime, sessionService } = await createRuntime();
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(pull({ checks: { state: 'failure' }, activity: 4, latestQueueRemoval: { id: 'broken', createdAt: 'unknown' } }));
    expect(await until(() => sessionService.sends.length === 1)).toBe(true);
    const [wake] = sessionService.sends;
    const wakeText = wake.payload.input.context[0].text;
    expect(wakeText).toContain('Pull request #7: a check failed (lint, unit /ohpichamber-pull-request); someone commented or reviewed (bob, alice)');
    expect(wakeText.match(/<\/ohpichamber-pull-request>/g)).toHaveLength(1);
    expect(readers.sourceControl.mock.calls.filter(([input]) => input.details)).toHaveLength(1);
  });

  it('holds the wake while its details are read, whatever idle event arrives', async () => {
    let releaseDetails = () => { };
    const { tracked, readers, move } = createTracked(async ({ details }) => {
      if (!details) return { status: 'ok', pulls: [pull()] };
      await new Promise((resolve) => { releaseDetails = resolve; });
      return { status: 'ok', pulls: [pull({ failedChecks: ['lint'], recentActivity: [] })] };
    });
    const { runtime, sessionService, emit } = await createRuntime();
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(pull({ checks: { state: 'failure' } }));
    emit({ type: 'session.status', sessionId: SESSION, runtimeStatus: 'idle', activeRunId: null });
    expect(await until(() => readers.sourceControl.mock.calls.some(([input]) => input.details))).toBe(true);
    emit({ type: 'session.status', sessionId: SESSION, runtimeStatus: 'idle', activeRunId: null });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sessionService.sends).toEqual([]);

    releaseDetails();
    expect(await until(() => sessionService.sends.length === 1)).toBe(true);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('Pull request #7: a check failed (lint)');
  });

  it('logs when the wake details read for the message do not persist, and still delivers the wake', async () => {
    const dataDir = await makeDataDir();
    const warnings = [];
    const realWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.map((part) => String(part)).join(' ')); };
    try {
      const { tracked, readers, move } = createTracked(async ({ details }) => ({
        status: 'ok',
        pulls: [details ? pull({ failedChecks: ['lint'], recentActivity: [] }) : pull()],
      }));
      const { runtime, sessionService } = await createRuntime({ dataDir });
      runtime.attach({ trackedItems: tracked, readers });
      await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

      // Only the write carrying the failed-check names fails; the wake itself still reaches the session.
      const rename = fsSync.promises.rename.bind(fsSync.promises);
      let failed = false;
      vi.spyOn(fsSync.promises, 'rename').mockImplementation(async (from, to) => {
        const content = await fs.readFile(from, 'utf8').catch(() => '');
        if (!failed && String(from).includes('pr-watch.json') && content.includes('lint')) {
          failed = true;
          throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
        }
        return rename(from, to);
      });
      try {
        move(pull({ checks: { state: 'failure' } }));
        expect(await until(() => warnings.some((line) => line.includes('the wake details stay in memory')))).toBe(true);
      } finally {
        vi.mocked(fsSync.promises.rename).mockRestore();
      }
      expect(await until(() => sessionService.sends.length === 1)).toBe(true);
    } finally {
      console.warn = realWarn;
    }
  });

  it('wakes without the details when they cannot be read', async () => {
    const { tracked, readers, move } = createTracked(async ({ details }) => {
      if (details) throw new Error('rate limited');
      return { status: 'ok', pulls: [pull()] };
    });
    const { runtime, sessionService } = await createRuntime();
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(pull({ checks: { state: 'failure' } }));
    expect(await until(() => sessionService.sends.length === 1)).toBe(true);
    expect(sessionService.sends[0].payload.input.context[0].text).toContain('Pull request #7: a check failed');
  });

  it('wakes the session at once, also while its turn runs', async () => {
    const { tracked, readers, move } = createTracked();
    const { runtime, sessionService } = await createRuntime();
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    sessionService.sessions.get(SESSION).runtimeStatus = 'running';

    move(pull({ checks: { state: 'failure' } }));
    expect(await until(() => sessionService.sends.length === 1)).toBe(true);
    expect(sessionService.sends[0].steered).toBe(true);
  });

  it('logs when the reset of the wake command key does not persist while the session stays busy', async () => {
    const dataDir = await makeDataDir();
    const warnings = [];
    const realWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.map((part) => String(part)).join(' ')); };
    try {
      const { tracked, readers, move } = createTracked();
      const { runtime, sessionService } = await createRuntime({ dataDir });
      runtime.attach({ trackedItems: tracked, readers });
      await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
      sessionService.sessions.get(SESSION).runtimeStatus = 'running';
      // The run the steer would attach to is already gone, so the wake rearms for a later pass.
      sessionService.steer = async () => {
        throw Object.assign(new Error('run not found'), { statusCode: 404, code: 'RUN_NOT_FOUND' });
      };

      // The wake carries a fresh command key once armed; the reset after the failed steer writes
      // `commandKey: null` again. Fail exactly that rewrite so it stays in memory only.
      const rename = fsSync.promises.rename.bind(fsSync.promises);
      let armed = false;
      vi.spyOn(fsSync.promises, 'rename').mockImplementation(async (from, to) => {
        if (String(from).includes('pr-watch.json')) {
          const content = await fs.readFile(from, 'utf8').catch(() => '');
          const key = /"commandKey":"([^"]+)"/.exec(content)?.[1];
          if (key) armed = true;
          if (armed && !key && content.includes('"wake"')) {
            throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
          }
        }
        return rename(from, to);
      });
      try {
        move(pull({ checks: { state: 'failure' } }));
        expect(await until(() => warnings.some((line) => line.includes('the reset of the wake command key stays in memory')), 4_000)).toBe(true);
      } finally {
        vi.mocked(fsSync.promises.rename).mockRestore();
      }
    } finally {
      console.warn = realWarn;
    }
  });

  it('ends quietly on a merge when the merged worktree is about to be archived', async () => {
    const { tracked, readers, move } = createTracked();
    const { runtime, sessionService } = await createRuntime({ cleanupOnMerge: true, now: () => ARM_AT });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(pull({ state: 'merged', checks: null, latestQueueRemoval: removal('terminal-removal', 10_000) }));
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sessionService.sends).toEqual([]);
  });
  it('refuses what it cannot follow, with the reason', async () => {
    const { runtime } = await createRuntime();
    const attach = (read) => runtime.attach({ trackedItems: createTracked().tracked, readers: { sourceControl: read } });

    await expect(runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: 'https://example.com/x' })).rejects.toMatchObject({ status: 400 });
    attach(async () => ({ status: 'disconnected' }));
    await expect(runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 })).rejects.toThrow('no GitHub account');
    attach(async () => ({ status: 'ok', pulls: [] }));
    await expect(runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 })).rejects.toMatchObject({ status: 404 });
    attach(async () => ({ status: 'ok', pulls: [pull({ state: 'merged' })] }));
    await expect(runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 })).rejects.toMatchObject({ status: 409 });
    // A rate limit is not a refusal: the watch reads it later.
    attach(async () => ({ status: 'unavailable' }));
    await expect(runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 })).resolves.toMatchObject({ watching: { status: 'unknown' } });
  });

  it('delivers a wake left pending across a restart once, with the same id', async () => {
    const dataDir = await makeDataDir();
    const sessionService = createMockSessionService();
    const origSend = sessionService.send;
    sessionService.send = vi.fn(async () => {
      throw Object.assign(new Error('Unavailable'), { statusCode: 503 });
    });
    const first = createTracked();
    const one = await createRuntime({ dataDir, sessionService });
    one.runtime.attach({ trackedItems: first.tracked, readers: first.readers });
    await one.runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    first.move(pull({ checks: { state: 'failure' } }));
    expect(await until(() => one.runtime.snapshot().watches[0]?.status === 'waking')).toBe(true);
    one.runtime.stop();
    await one.runtime.flush();

    sessionService.send = origSend;
    const two = await createRuntime({ dataDir, sessionService });
    expect(await until(() => sessionService.sends.length === 1)).toBe(true);
    expect(await until(() => two.runtime.snapshot().watches.length === 0)).toBe(true);
    expect(sessionService.sends).toHaveLength(1);
  });

  it('drops an answer to a read that began before the watch, so an older push does not end the wait', async () => {
    const { tracked, readers, move } = createTracked(async () => ({ status: 'ok', pulls: [pull({ headSha: 'b2' })] }));
    const { runtime, sessionService } = await createRuntime();
    runtime.attach({ trackedItems: tracked, readers });
    const before = Date.now() - 1_000;
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(pull({ headSha: 'a1', checks: { state: 'success' } }), before);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sessionService.sends).toEqual([]);
    expect(runtime.snapshot().watches[0].status).toBe('pending');
  });

  it.each(['merged', 'closed'])('wakes only for %s on a terminal snapshot with a queue removal and no baseline', async (state) => {
    const { tracked, readers, move } = createTracked(async () => ({ status: 'unavailable' }));
    const { runtime, sessionService } = await createRuntime({ now: () => ARM_AT });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    move(pull({ state, checks: null, latestQueueRemoval: removal('terminal-removal', 10_000, 'Closed') }));
    expect(await until(() => sessionService.sends.length === 1)).toBe(true);
    const wakeText = sessionService.sends[0].payload.input.context[0].text;
    expect(wakeText).toContain(state === 'merged' ? 'merged' : 'closed without merging');
    expect(wakeText).not.toContain('removed from the merge queue');
  });

  it('does not wake after a stop that lands while the wake is checking the session', async () => {
    const { tracked, readers, move } = createTracked();
    const sessionService = createMockSessionService();
    let release = () => { };
    const gate = new Promise((resolve) => { release = resolve; });
    const checking = Promise.withResolvers();
    const { runtime } = await createRuntime({
      sessionService,
      isSessionArchived: async () => {
        checking.resolve();
        await gate;
        return false;
      },
    });
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    move(pull({ checks: { state: 'failure' } }));
    await checking.promise;

    await runtime.unwatch(SESSION);
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sessionService.sends).toEqual([]);
  });

  it('stops on request, and when the session is deleted', async () => {
    const { tracked, readers } = createTracked();
    const { runtime, emit } = await createRuntime();
    runtime.attach({ trackedItems: tracked, readers });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    await expect(runtime.unwatch(SESSION)).resolves.toEqual({ watching: false, stopped: true });
    expect(tracked.interest.size).toBe(0);

    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });
    emit({ type: 'session.deleted', deletedSessionIds: [SESSION] });
    expect(await until(() => runtime.snapshot().watches.length === 0)).toBe(true);
  });

  it('logs when the watch of a deleted session cannot be dropped durably, keeping exactly one warning per failure', async () => {
    const dataDir = await makeDataDir();
    const warnings = [];
    const realWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.map((part) => String(part)).join(' ')); };
    try {
      const { tracked, readers } = createTracked();
      const { runtime, emit } = await createRuntime({ dataDir });
      runtime.attach({ trackedItems: tracked, readers });
      await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

      // The drop persist fails: the in-memory delete never reaches the disk.
      vi.spyOn(fsSync.promises, 'rename').mockRejectedValue(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
      try {
        emit({ type: 'session.deleted', deletedSessionIds: [SESSION] });
        expect(await until(() => warnings.some((line) => line.includes('the watch of the deleted session could not be removed')))).toBe(true);
      } finally {
        vi.mocked(fsSync.promises.rename).mockRestore();
      }
      const persistWarnings = warnings.filter((line) => line.includes('persist'));
      expect(persistWarnings.filter((line) => line.includes('failed to persist watches'))).toEqual([]);
      await runtime.flush();
    } finally {
      console.warn = realWarn;
    }
  });

  it('releases observation leases, unsubscribes hub listeners, and ignores events after stop()', async () => {
    const { runtime, sessionService, hub } = await createRuntime();
    runtime.attach({ trackedItems: createTracked().tracked, readers: { sourceControl: vi.fn(async () => ({ status: 'ok', pulls: [pull()] })) } });
    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    expect(await until(() => hub.activeLeases.length >= 1)).toBe(true);
    for (const release of hub.activeLeases) expect(release).not.toHaveBeenCalled();

    runtime.stop();
    for (const release of hub.activeLeases) expect(release).toHaveBeenCalled();
    expect(hub.unsubscribed.event).toBe(1);
    expect(hub.unsubscribed.status).toBe(1);

    hub.emit({ type: 'session.status', sessionId: SESSION, runtimeStatus: 'idle', activeRunId: null });
    await new Promise((r) => setTimeout(r, 20));
    expect(sessionService.sends).toHaveLength(0);

    expect(() => runtime.stop()).not.toThrow();
  });

  it('composes the real createOhPiChamberSessionService and proves the wake payload passes canonical admission', async () => {
    const dataDir = await makeDataDir();
    const stateDataDir = path.join(dataDir, 'state');
    await fs.mkdir(stateDataDir, { recursive: true });
    const hostState = createHostSessionState({ dataDir: stateDataDir });
    await hostState.initialize();

    const workspaceDir = path.join(dataDir, 'repo');
    const agentDir = path.join(workspaceDir, '.agents');
    await fs.mkdir(agentDir, { recursive: true });

    await hostState.agentScopeStore.ensureWorkspace({
      hostProjectId: 'proj_1',
      projectId: 'proj_1',
      workspaceId: 'ws_1',
      projectDirectory: workspaceDir,
      workspaceDirectory: workspaceDir,
      agentDirectory: agentDir,
      name: 'Project',
    });

    const scope = (id) => ({
      sessionId: id,
      rootSessionId: id,
      projectId: 'proj_1',
      workspaceId: 'ws_1',
      cwd: workspaceDir,
      agentDirectoryId: 'agent-dir-1',
      agentDirectory: agentDir,
      displayPath: 'repo',
    });

    const requests = [];
    const service = {
      request: vi.fn(async (pathname, init = {}) => {
        requests.push({ pathname, method: init.method ?? 'GET', body: init.body, headers: init.headers });
        if (pathname.includes('/reopen')) {
          const id = decodeURIComponent(pathname.split('/').at(-2));
          return Response.json(runtimeSession({ sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1' }));
        }
        if (pathname.includes('/snapshot')) {
          const id = decodeURIComponent(pathname.split('/').at(-2));
          return Response.json(snapshotFixture([], [], { sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', runtimeStatus: 'idle' }));
        }
        if (pathname.includes('/sessions?workspaceId=')) {
          return Response.json({
            items: [runtimeSession({ sessionId: SESSION, rootSessionId: SESSION, projectId: 'proj_1', workspaceId: 'ws_1', runtimeStatus: 'idle' })],
            errors: [],
          });
        }
        if (pathname.endsWith('/runs')) {
          const id = decodeURIComponent(pathname.split('/').at(-2));
          const body = typeof init.body === 'string' ? JSON.parse(init.body) : (init.body ?? {});
          const runId = body.runId ?? `run-${requests.length}`;
          return Response.json({
            run: { runId, sessionId: id, status: 'running', createdAt: Date.now() },
          });
        }
        return Response.json({});
      }),
    };

    const sessionMetadataStore = {
      get: async () => null,
      getState: async () => null,
      setSessionMetadata: async () => ({ metadata: {}, revision: '1', changed: false }),
      updateSessionMetadata: async () => ({ metadata: {}, revision: '1', changed: false }),
    };
    const archiveStore = {
      isArchived: () => false,
      getState: async () => null,
      archive: async () => ({ archived: [], failedIds: [] }),
      unarchive: async () => ({ restored: [], failedIds: [] }),
    };

    const realSessionService = createOhPiChamberSessionService({
      agentScopeStore: hostState.agentScopeStore,
      directCommandAdmissionStore: hostState.directCommandAdmissionStore,
      archiveStore,
      sessionMetadataStore,
      service,
      resolveWorkspaceScope: async () => scope('workspace'),
      resolveSessionScope: async (id) => scope(id),
      resolveHostSessionScope: async (id) => scope(id),
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
    });

    const hub = createHub();
    const broadcasts = [];
    const runtime = createPrWatchRuntime({
      sessionService: realSessionService,
      broadcastUiEvent: (e) => broadcasts.push(e),
      dataDir,
      quietMs: 0,
      retryDelayMs: () => 5,
    });
    runtimes.push(runtime);
    runtime.start(hub);

    let listener = () => { };
    const tracked = {
      setServerInterest: vi.fn(),
      subscribe(next) { listener = next; return () => { }; },
    };
    const readers = {
      sourceControl: vi.fn(async () => ({
        status: 'ok',
        pulls: [pull()],
      })),
    };
    runtime.attach({ trackedItems: tracked, readers });

    await runtime.watch({ sessionID: SESSION, directory: DIRECTORY, url: URL_7 });

    listener([{
      key: trackedItemKey(parsePullRequestUrl(URL_7)),
      state: pull({ checks: { state: 'success' } }),
      requestedAt: Date.now() + 10,
    }]);

    expect(await until(() => requests.some((r) => r.pathname.endsWith('/runs')))).toBe(true);

    const runReq = requests.find((r) => r.pathname.endsWith('/runs'));
    expect(runReq).toBeDefined();
    const body = JSON.parse(runReq.body);
    expect(body.request.input.context[0].text).toContain('Pull request #7: every check passed');
    expect(body.request.options).toMatchObject({ providerId: null, modelId: null, agentId: null });

    const db = new DatabaseSync(hostState.databasePath);
    const commandRows = db.prepare('SELECT * FROM host_direct_command WHERE session_id = ?').all(SESSION);
    expect(commandRows.length).toBeGreaterThanOrEqual(1);
    expect(commandRows[0].state).toBe('accepted');
    expect(commandRows[0].command_id).toBeDefined();
    db.close();

    await hostState.close();
  });
});
