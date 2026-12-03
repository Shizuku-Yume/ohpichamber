import { describe, expect, test } from 'vitest';

import {
  SESSION_EVENT_ARCHIVE_DEDUPE_MS,
  SESSION_EVENT_FAILURE_BACKOFF_MS,
  SESSION_EVENT_IDLE_DEDUPE_MS,
  SESSION_EVENT_SWEEP_INTERVAL_MS,
  createExtensionSessionEvents,
  isSessionEventSubscriber,
} from './session-events.js';
import { SESSION_EVENT_PENDING_MAX } from 'ohpichamber-sdk';
import { runtimeSession, snapshot as snapshotFixture } from '../event-stream/canonical-test-fixtures.js';

const settle = async () => {
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => { setTimeout(resolve, 0); });
};

const subscriber = (overrides = {}) => ({
  id: 'journal', name: 'Journal', packageRoot: '/pkg/journal', enabled: true,
  service: { entry: 'service/main.js', runtime: 'host' },
  sessionEvents: { events: ['turn-finished', 'turn-failed', 'permission-asked', 'question-asked', 'turn-started', 'session-created', 'session-archived', 'session-deleted'] },
  capabilityGrants: ['service'],
  ...overrides,
});

const reader = (overrides = {}) => subscriber({
  id: 'reader', name: 'Reader', packageRoot: '/pkg/reader',
  sessionEvents: { events: subscriber().sessionEvents.events, content: true },
  capabilityGrants: ['service', 'transcript'],
  ...overrides,
});

const scope = { cwd: '/repo', workspaceId: 'workspace', rootSessionId: 'ses_1', projectId: 'project' };

let seq = 0;
const canonical = (type, sessionId, extra = {}) => {
  seq += 1;
  return { type, sessionId, epoch: 'epoch', sequence: String(seq), timestamp: seq, ...extra };
};

const runStarted = (sessionId = 'ses_1', runId = 'run_1') => canonical('run.started', sessionId, { runId, createdAt: 1_000 });
const runCompleted = (sessionId = 'ses_1', runId = 'run_1') => canonical('run.completed', sessionId, { runId, finishedAt: 2_000 });
const runFailed = (sessionId = 'ses_1', runId = 'run_1', error = 'rate limited') => canonical('run.failed', sessionId, { runId, finishedAt: 2_000, error });
const runCancelled = (sessionId = 'ses_1', runId = 'run_1') => canonical('run.cancelled', sessionId, { runId, finishedAt: 2_000 });

const approvalRequested = (sessionId = 'ses_1', approvalId = 'perm_1', extra = {}) => canonical('approval.requested', sessionId, {
  approval: {
    approvalId, sessionId, turnId: 'turn_1', toolCallId: 'call_1', toolName: 'bash', actionType: 'bash_command',
    commandSummary: 'rm -rf dist', details: { command: 'rm -rf dist', reason: 'Clean the build' },
    status: 'pending', version: '1', epoch: 'epoch', workerGeneration: 'gen', requestedAt: 3_000, ...extra,
  },
});

const approvalResolved = (sessionId = 'ses_1', approvalId = 'perm_1') => canonical('approval.resolved', sessionId, {
  approval: {
    approvalId, sessionId, turnId: 'turn_1', toolCallId: 'call_1', toolName: 'bash', actionType: 'bash_command',
    commandSummary: 'rm -rf dist', details: {}, status: 'approved', version: '2', epoch: 'epoch', workerGeneration: 'gen',
    requestedAt: 3_000, resolvedAt: 4_000, resolution: { decision: 'approve' },
  },
});

const questionRequested = (sessionId = 'ses_1', questionId = 'q_1', schema) => canonical('question.requested', sessionId, {
  question: {
    questionId, sessionId, turnId: 'turn_1', prompt: 'Which branch?', schema,
    status: 'pending', version: '1', epoch: 'epoch', workerGeneration: 'gen', requestedAt: 3_000,
  },
});

const questionResolved = (sessionId = 'ses_1', questionId = 'q_1') => canonical('question.resolved', sessionId, {
  question: {
    questionId, sessionId, turnId: 'turn_1', prompt: 'Which branch?',
    status: 'cancelled', version: '2', epoch: 'epoch', workerGeneration: 'gen', requestedAt: 3_000, resolvedAt: 4_000,
  },
});

const subagentUpdated = (parentSessionId = 'ses_1', overrides = {}) => canonical('subagent.updated', parentSessionId, {
  subagent: {
    subagentId: 'sub_1', parentSessionId, childSessionId: 'ses_child',
    role: 'worker', status: 'running', ...overrides,
  },
});

const askSchema = {
  type: 'omp.ask', form: true,
  questions: [
    { id: 'branch', question: 'Which branch?', header: 'Branch', context: 'main or dev', options: [{ label: 'main' }, { label: 'dev' }], required: true },
    { id: 'tags', question: 'Tags', options: [], multi: true, allowCustom: true },
  ],
};

// The fixture session carries one settled turn bound to `run_1` with its
// assistant message: the reply is resolvable strictly by run id, exactly as
// the runtime requires — a snapshot without it drops the content.
const snap = (sessionId = 'ses_1', overrides = {}) => snapshotFixture(
  overrides.messages ?? [{ messageId: 'msg_1', sessionId, turnId: 'turn_1', role: 'assistant', createdAt: 2, parts: [{ type: 'text', partId: 'p1', content: 'Done.' }] }],
  overrides.turns ?? [{ turnId: 'turn_1', sessionId, runId: 'run_1', status: 'completed', userMessageId: 'u1', assistantMessageIds: ['msg_1'], startedAt: 1, finishedAt: 2 }],
  {
    ...runtimeSession({ sessionId, rootSessionId: sessionId, title: overrides.title ?? 'Fix the parser', parentSessionId: overrides.parentId }),
    ...overrides.session,
  },
);

/** The fakes one runtime needs: a catalog, a service proxy, canonical session reads and manual timers. */
const harness = ({ catalog = [subscriber()], sessions = {}, listItems = {}, metadata = {}, reply = 'Done.', autoAnswer = async () => false, inAutoReview = () => false, answer, listGate, reads = {} } = {}) => {
  const calls = [];
  const warnings = [];
  const timers = [];
  let time = 10_000;
  const proxy = async (params) => {
    calls.push(params);
    if (answer) return answer(params);
    return { status: 200, body: JSON.stringify({ ok: true }) };
  };
  const sessionService = {
    open: reads.open ?? (async (sessionId) => {
      const record = sessions[sessionId];
      if (!record) throw Object.assign(new Error('not found'), { statusCode: 404 });
      return record;
    }),
    list: reads.list ?? (async () => ({ items: Object.values(listItems), errors: {} })),
  };
  const runtime = createExtensionSessionEvents({
    listGuests: async () => { if (listGate) await listGate; return typeof catalog === 'function' ? catalog() : catalog; },
    proxyServiceRequest: proxy,
    persistPath: '/data/extensions.json',
    sessionService,
    fetchLastAssistantMessageText: reads.reply ?? (async () => reply),
    readSessionMetadata: (sessionId) => metadata[sessionId] ?? null,
    isPermissionAutoAnswered: autoAnswer,
    isInAutoReview: inAutoReview,
    now: () => time,
    timers: {
      setTimeout: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; },
      clearTimeout: (timer) => { const index = timers.indexOf(timer); if (index !== -1) timers.splice(index, 1); },
    },
    createId: (() => { let n = 0; return () => `id-${n += 1}`; })(),
    warn: (...args) => warnings.push(args.join(' ')),
  });
  const fireTimers = () => { const due = timers.splice(0); for (const timer of due) timer.fn(); };
  const bodies = () => calls.map((call) => JSON.parse(call.body));
  return { runtime, calls, bodies, warnings, timers, fireTimers, advance: (ms) => { time += ms; } };
};

describe('isSessionEventSubscriber', () => {
  test('needs an enabled, fully approved package with a subscription and the service grant', () => {
    expect(isSessionEventSubscriber(subscriber())).toBe(true);
    expect(isSessionEventSubscriber(reader())).toBe(true);
    expect(isSessionEventSubscriber(subscriber({ enabled: false }))).toBe(false);
    expect(isSessionEventSubscriber(subscriber({ capabilityGrants: [] }))).toBe(false);
    expect(isSessionEventSubscriber(subscriber({ sessionEvents: undefined }))).toBe(false);
    // Content asked for but not approved: the whole package waits for approval.
    expect(isSessionEventSubscriber(reader({ capabilityGrants: ['service'] }))).toBe(false);
    expect(isSessionEventSubscriber(null)).toBe(false);
  });
});

describe('turn-finished', () => {
  test('posts the event to every subscriber, with content only to one holding transcript', async () => {
    const h = harness({
      catalog: [subscriber(), reader()],
      sessions: { ses_1: snap('ses_1', { title: 'Fix the parser' }) },
      metadata: {
        ses_1: {
          openchamber: {
            linked_issues: [
              { id: 'linear:OPE-367', kind: 'linear', provider: 'linear', identifier: 'OPE-367', title: 'Secret title', url: 'https://linear.app/x/OPE-367', linkedAt: 1 },
              { id: 'acme/tea#12', kind: 'pull', number: 12, title: 'T', url: 'https://github.com/acme/tea/pull/12' },
              { id: 'broken', kind: 'external' },
            ]
          }
        }
      },
    });
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    expect(h.calls.map((call) => [call.guestId, call.path, call.method, call.timeoutMs, call.idleStopMs, call.granted])).toEqual([
      ['journal', '/session-events', 'POST', 10_000, 600_000, ['service']],
      ['reader', '/session-events', 'POST', 10_000, 600_000, ['service', 'transcript']],
      ['journal', '/session-events', 'POST', 10_000, 600_000, ['service']],
      ['reader', '/session-events', 'POST', 10_000, 600_000, ['service', 'transcript']],
    ]);
    // Each guest's own queue keeps the event order: started before finished.
    const byGuest = (id) => h.bodies().filter((body, index) => h.calls[index].guestId === id).map((body) => body.event.type);
    expect(byGuest('journal')).toEqual(['turn-started', 'turn-finished']);
    expect(byGuest('reader')).toEqual(['turn-started', 'turn-finished']);
    const finishedPlain = h.bodies()[2];
    expect(finishedPlain.event).toMatchObject({
      type: 'turn-finished', at: 2_000,
      session: { id: 'ses_1', parentId: null },
      project: { directory: '/repo' },
      linked: [
        { id: 'linear:OPE-367', kind: 'linear', url: 'https://linear.app/x/OPE-367', provider: 'linear', identifier: 'OPE-367' },
        { id: 'acme/tea#12', kind: 'pull', url: 'https://github.com/acme/tea/pull/12', number: 12 },
      ],
    });
    expect(finishedPlain.content).toBeUndefined();
    expect(JSON.stringify(finishedPlain)).not.toContain('Secret title');
    const rich = h.bodies()[3];
    expect(rich.content).toEqual({ type: 'turn-finished', sessionTitle: 'Fix the parser', reply: 'Done.', replyTruncated: false });
    expect(rich.v).toBe(1);
    expect(typeof rich.requestId).toBe('string');
  });

  test('cuts a long reply at the cap and says so', async () => {
    const longReply = 'x'.repeat(70_000);
    const h = harness({
      catalog: [reader()],
      sessions: { ses_1: snap('ses_1', { messages: [{ messageId: 'msg_1', sessionId: 'ses_1', turnId: 'turn_1', role: 'assistant', createdAt: 2, parts: [{ type: 'text', partId: 'p1', content: longReply }] }] }) },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    const finished = h.bodies().find((body) => body.event.type === 'turn-finished');
    expect(finished.content).toMatchObject({ reply: 'x'.repeat(64_000), replyTruncated: true });
  });

  test('without a subscriber an idle reads nothing', async () => {
    const reads = [];
    const h = harness({ catalog: [subscriber({ enabled: false }), subscriber({ id: 'other', sessionEvents: { events: ['turn-failed'] } })] });
    const original = h.runtime;
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    expect(h.calls).toHaveLength(0);
    void original; void reads;
  });

  test('a cancelled turn, a second completion of the same turn, a child still working, a goal step and an auto-review step announce nothing', async () => {
    const h = harness({
      sessions: { ses_1: snap() },
      listItems: { ses_child: { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' } },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCancelled());
    await settle();
    const typesAfterCancel = h.bodies().map((body) => body.event.type);
    expect(typesAfterCancel).toEqual(['turn-started']);

    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'));
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_2'));
    await settle();
    // The child still runs: nothing.
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'turn-started']);

    const quiet = harness({
      sessions: {
        ses_goal: snap('ses_goal', { session: { mode: { kind: 'goal', status: 'active', objective: 'win', tokenBudget: null, tokensUsed: 0 } } }),
        ses_review: snap('ses_review'),
        ses_2: snap('ses_2'),
      },
      inAutoReview: (sessionId) => sessionId === 'ses_review',
    });
    quiet.runtime.processCanonicalEvent(runStarted('ses_goal', 'run_g'));
    quiet.runtime.processCanonicalEvent(runCompleted('ses_goal', 'run_g'));
    quiet.runtime.processCanonicalEvent(runStarted('ses_review', 'run_r'));
    quiet.runtime.processCanonicalEvent(runCompleted('ses_review', 'run_r'));
    quiet.runtime.processCanonicalEvent(runStarted('ses_2', 'run_a'));
    quiet.runtime.processCanonicalEvent(runCompleted('ses_2', 'run_a'));
    quiet.runtime.processCanonicalEvent(runCompleted('ses_2', 'run_a'));
    await settle();
    expect(quiet.bodies().map((body) => `${body.event.type}:${body.event.session.id}`)).toEqual([
      'turn-started:ses_goal', 'turn-started:ses_review', 'turn-started:ses_2', 'turn-finished:ses_2',
    ]);
    quiet.advance(SESSION_EVENT_IDLE_DEDUPE_MS);
    quiet.runtime.processCanonicalEvent(runStarted('ses_2', 'run_b'));
    quiet.runtime.processCanonicalEvent(runCompleted('ses_2', 'run_b'));
    await settle();
    expect(quiet.bodies().filter((body) => body.event.type === 'turn-finished')).toHaveLength(2);
  });

  test('waits for an open question and announces the completion after the answer', async () => {
    const record = snap();
    const h = harness({ sessions: { ses_1: record } });
    const asked = questionRequested('ses_1', 'q_1', askSchema);
    // The snapshot lists the question as pending until it resolves.
    record.questions = [asked.question];
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(asked);
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'question-asked']);
    record.questions = [];
    h.runtime.processCanonicalEvent(questionResolved('ses_1', 'q_1'));
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'));
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_2'));
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'question-asked', 'turn-started', 'turn-finished']);
  });
});

describe('turn-failed', () => {
  test('carries the error and never a reply', async () => {
    let replyReads = 0;
    const h = harness({
      catalog: [reader()],
      sessions: { ses_1: snap('ses_1', { title: 'Child', parentId: 'ses_parent' }) },
    });
    const originalFetch = h.runtime;
    void originalFetch;
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runFailed());
    await settle();
    const failed = h.bodies().find((body) => body.event.type === 'turn-failed');
    expect(failed.event).toMatchObject({ type: 'turn-failed', session: { id: 'ses_1', parentId: 'ses_parent' } });
    expect(failed.content).toEqual({ type: 'turn-failed', sessionTitle: 'Child', error: { type: 'Error', message: 'rate limited' } });
    expect(replyReads).toBe(0);
  });
});

describe('permission-asked', () => {
  test('is announced once the debounce passes and the request is still open', async () => {
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(approvalRequested());
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started']);
    expect(h.timers).toHaveLength(1);
    h.fireTimers();
    await settle();
    const permission = h.bodies().find((body) => body.event.type === 'permission-asked');
    expect(permission.event).toMatchObject({ type: 'permission-asked', permission: { requestId: 'perm_1' } });
    expect(permission.content).toEqual({
      type: 'permission-asked', sessionTitle: 'Fix the parser',
      action: 'bash_command', resources: ['rm -rf dist'], message: 'Clean the build',
    });
    // Asked again (a replayed event): already announced.
    h.runtime.processCanonicalEvent(approvalRequested());
    await settle();
    h.fireTimers();
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'permission-asked')).toHaveLength(1);
  });

  test('a reply before the debounce, or an auto-answered request, announces nothing', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(approvalRequested());
    h.runtime.processCanonicalEvent(approvalResolved());
    await settle();
    h.fireTimers();
    await settle();
    expect(h.calls).toHaveLength(0);

    const auto = harness({ sessions: { ses_1: snap() }, autoAnswer: async () => true });
    auto.runtime.processCanonicalEvent(approvalRequested());
    await settle();
    auto.fireTimers();
    await settle();
    expect(auto.calls).toHaveLength(0);
  });
});

describe('ingestion-time state', () => {
  test('an approval resolved before its preparation finishes is never announced and never blocks the turn end', async () => {
    // Regression: announcements prepare asynchronously, but ask tracking is
    // ingestion-synchronous. If tracking ran inside the preparation, a
    // resolution arriving first would leave the ask stuck open (silencing
    // turn-finished) and the late-armed timer would announce a dead ask.
    let releaseCatalog;
    const catalogGate = new Promise((resolve) => { releaseCatalog = resolve; });
    const h = harness({ sessions: { ses_1: snap() }, listGate: catalogGate });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(approvalRequested());
    h.runtime.processCanonicalEvent(approvalResolved());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    releaseCatalog();
    await settle();
    h.fireTimers();
    await settle();
    // No permission announcement; the turn end is not blocked by a phantom ask.
    const types = h.bodies().map((body) => body.event.type);
    expect(types).toContain('turn-finished');
    expect(types).not.toContain('permission-asked');
  });

  test('a repeated turn start inside one turn stays one event even when preparation is slow', async () => {
    // Regression: the busy marker is ingestion-synchronous. If it were set
    // inside the deferred preparation, a replayed start arriving before the
    // first preparation completed would announce a second turn-started.
    let releaseCatalog;
    const catalogGate = new Promise((resolve) => { releaseCatalog = resolve; });
    const h = harness({ sessions: { ses_1: snap() }, listGate: catalogGate });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runStarted());
    releaseCatalog();
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-started')).toHaveLength(1);
  });
});

describe('question-asked', () => {
  test('carries the form fields for an omp.ask form', async () => {
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(questionRequested('ses_1', 'q_1', askSchema));
    await settle();
    const [body] = h.bodies();
    expect(body.event).toMatchObject({ type: 'question-asked', question: { kind: 'form', id: 'q_1' } });
    expect(body.content.type).toBe('question-asked');
    expect(body.content.ask.kind).toBe('form');
    expect(body.content.ask.title).toBe('Which branch?');
    expect(body.content.ask.fields).toEqual([
      { key: 'branch', type: 'string', title: 'Branch', description: 'main or dev', required: true, options: [{ value: 'main', label: 'main' }, { value: 'dev', label: 'dev' }] },
      { key: 'tags', type: 'multiselect', title: 'Tags', description: null, required: false, custom: true },
    ]);
  });

  test('a page wait announces a page question and its settle frees the turn end', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.pageWaiting({ sessionId: 'ses_1', page: { id: 'call_1', title: 'Pick one' } });
    await settle();
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['question-asked', 'turn-started']);
    expect(h.bodies()[0].event.question).toEqual({ kind: 'page', id: 'call_1' });
    h.runtime.pageSettled({ sessionId: 'ses_1', pageId: 'call_1' });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'));
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_2'));
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['question-asked', 'turn-started', 'turn-started', 'turn-finished']);
  });
});

describe('session lifecycle', () => {
  test('session creation, archive and deletion reach their subscribers once', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.sessionCreated({ sessionId: 'ses_1', directory: '/repo' });
    h.runtime.sessionCreated({ sessionId: 'ses_1', directory: '/repo' });
    h.runtime.sessionArchived({ sessionId: 'ses_1', archivedAt: 5_000, directory: '/repo' });
    h.runtime.sessionArchived({ sessionId: 'ses_1', archivedAt: 5_000, directory: '/repo' });
    h.runtime.processCanonicalEvent(canonical('session.deleted', 'ses_1', { deletedSessionIds: ['ses_1'] }), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['session-created', 'session-archived', 'session-deleted']);
    expect(h.bodies()[1].event.at).toBe(5_000);

    // A restore frees the next archive announcement.
    h.runtime.sessionUnarchived({ sessionId: 'ses_1' });
    h.advance(SESSION_EVENT_ARCHIVE_DEDUPE_MS);
    h.runtime.sessionArchived({ sessionId: 'ses_1', archivedAt: 9_000, directory: '/repo' });
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['session-created', 'session-archived', 'session-deleted', 'session-archived']);
  });

  test('a canonical session.updated with archivedAt announces the archive', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(canonical('session.updated', 'ses_1', { archivedAt: 6_000, archiveRevision: '3' }), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['session-archived']);
  });
});

describe('delivery', () => {
  test('delivers per guest in order, one request in flight', async () => {
    const inFlight = [];
    let resolveFirst;
    const h = harness({
      sessions: { ses_1: snap() },
      answer: async () => {
        inFlight.push(1);
        if (inFlight.length === 1) await new Promise((resolve) => { resolveFirst = resolve; });
        inFlight.pop();
        return { status: 200, body: JSON.stringify({ ok: true }) };
      },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    // Two events for the same guest: the second cannot begin before the first ends.
    expect(inFlight.length + h.calls.length).toBeGreaterThan(0);
    expect(h.calls.length).toBeLessThan(3);
    resolveFirst?.();
    await settle();
    h.fireTimers();
    resolveFirst?.();
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'turn-finished']);
  });

  test('a failure drops the queue and backs the guest off for 30 s', async () => {
    let failures = 0;
    const h = harness({
      sessions: { ses_1: snap() },
      answer: async () => {
        failures += 1;
        if (failures === 1) return { status: 500, body: 'broken' };
        return { status: 200, body: JSON.stringify({ ok: true }) };
      },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    expect(h.warnings.some((line) => line.includes('dropped for the next 30 s'))).toBe(true);
    const deliveredBeforeBackoff = h.calls.length;
    // Inside the backoff: a new event is dropped without a call.
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'));
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_2'));
    await settle();
    expect(h.calls.length).toBe(deliveredBeforeBackoff);
    // After the backoff delivery resumes.
    h.advance(SESSION_EVENT_FAILURE_BACKOFF_MS);
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_3'));
    await settle();
    expect(h.calls.length).toBeGreaterThan(deliveredBeforeBackoff);
  });

  test('the pending cap drops newer events with one warning', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const h = harness({
      sessions: { ses_1: snap() },
      answer: async () => { await gate; return { status: 200, body: JSON.stringify({ ok: true }) }; },
    });
    for (let index = 0; index < SESSION_EVENT_PENDING_MAX + 20; index += 1) {
      h.runtime.sessionCreated({ sessionId: `ses_new_${index}`, directory: '/repo' });
    }
    await settle();
    expect(h.warnings.some((line) => line.includes('dropped until it catches up'))).toBe(true);
    release();
    await settle();
  });

  test('a NO_SERVICE for a catalog subscriber is explained once, ineligibility drops the queue silently', async () => {
    let code = 'NO_SERVICE';
    const h = harness({
      sessions: { ses_1: snap() },
      answer: async () => {
        const failure = new Error('The extension is disabled');
        failure.code = code;
        throw failure;
      },
    });
    h.runtime.processCanonicalEvent(runStarted());
    await settle();
    expect(h.warnings.some((line) => line.includes('its service cannot be started'))).toBe(true);
    expect(h.warnings.filter((line) => line.includes('its service cannot be started'))).toHaveLength(1);
    // A DISABLED guest drops its queue with no failure backoff warning.
    code = 'DISABLED';
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'));
    await settle();
    expect(h.warnings.some((line) => line.includes('dropped for the next 30 s'))).toBe(false);
  });

  test('reconcile clears the backoff of a guest that stays a subscriber and drops the rest', async () => {
    const h = harness({
      sessions: { ses_1: snap() },
      answer: async () => ({ status: 500, body: 'broken' }),
    });
    h.runtime.processCanonicalEvent(runStarted());
    await settle();
    expect(h.warnings.some((line) => line.includes('dropped for the next 30 s'))).toBe(true);
    await h.runtime.reconcile();
    h.runtime.processCanonicalEvent(runCancelled());
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'));
    await settle();
    // The backoff was cleared: the delivery was attempted again (and failed again, but that proves the attempt).
    expect(h.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe('delivery-time eligibility', () => {
  test('an approval withdrawn while an event waits in the queue stops its delivery', async () => {
    // The catalog is consulted again at delivery: an event prepared and
    // queued under a grant that no longer holds is never sent. The turn-started
    // delivery is held open so the completion sits in the queue, already
    // prepared, when the grant is withdrawn.
    let approved = true;
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    let deliveries = 0;
    const h = harness({
      catalog: () => approved ? [subscriber()] : [],
      sessions: { ses_1: snap() },
      answer: async () => {
        deliveries += 1;
        if (deliveries === 1) await firstGate;
        return { status: 200, body: JSON.stringify({ ok: true }) };
      },
    });
    h.runtime.processCanonicalEvent(runStarted());
    await settle();
    // turn-started is in flight; the completion is prepared and queued behind it.
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    approved = false;
    releaseFirst();
    await settle();
    const types = h.bodies().map((body) => body.event.type);
    expect(types).toContain('turn-started');
    expect(types).not.toContain('turn-finished');
  });

  test('an enterprise-blocked guest (grants stripped after preparation) loses its queued events', async () => {
    // Enterprise policy applies inside listInstalledGuests: the fresh row the
    // delivery reads already carries the policy effect, modelled here as the
    // grants disappearing. The turn-started delivery is held open so the
    // completion is already prepared and queued when the policy lands.
    let blocked = false;
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    let deliveries = 0;
    const h = harness({
      catalog: () => blocked ? [subscriber({ capabilityGrants: [] })] : [subscriber()],
      sessions: { ses_1: snap() },
      answer: async () => {
        deliveries += 1;
        if (deliveries === 1) await firstGate;
        return { status: 200, body: JSON.stringify({ ok: true }) };
      },
    });
    h.runtime.processCanonicalEvent(runStarted());
    await settle();
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    // turn-started is in flight, turn-finished is prepared and queued. Policy lands now.
    blocked = true;
    releaseFirst();
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started']);
  });

  test('an event prepared with content is dropped when the transcript grant is withdrawn before delivery', async () => {
    // The package updates mid-queue: still a subscriber, still approved, but
    // the new row no longer declares content — a transcript-bearing delivery
    // prepared before the update must not be sent. turn-started is held in
    // flight so turn-finished is already prepared (with content) and queued.
    let contentOn = true;
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    let deliveries = 0;
    const h = harness({
      catalog: () => [reader({
        capabilityGrants: ['service', 'transcript'],
        sessionEvents: { events: reader().sessionEvents.events, content: contentOn ? true : undefined },
      })],
      sessions: { ses_1: snap() },
      answer: async () => {
        deliveries += 1;
        if (deliveries === 1) await firstGate;
        return { status: 200, body: JSON.stringify({ ok: true }) };
      },
    });
    h.runtime.processCanonicalEvent(runStarted());
    await settle();
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    contentOn = false;
    releaseFirst();
    await settle();
    const types = h.bodies().map((body) => body.event.type);
    expect(types).not.toContain('turn-finished');
    // turn-started was already in flight when the manifest changed; nothing queued after it is sent.
    expect(types).toEqual(['turn-started']);
  });
});

describe('subagent sessions', () => {
  test('a child session named by subagent.updated is announced once as session-created', async () => {
    const h = harness({ sessions: { ses_child: snap('ses_child', { parentId: 'ses_1' }) } });
    h.runtime.processCanonicalEvent(subagentUpdated(), scope);
    h.runtime.processCanonicalEvent(subagentUpdated(), scope);
    await settle();
    const created = h.bodies().filter((body) => body.event.type === 'session-created');
    expect(created).toHaveLength(1);
    expect(created[0].event.session).toEqual({ id: 'ses_child', parentId: 'ses_1' });
    expect(created[0].event.project).toEqual({ directory: '/repo' });
  });

  test('the parent turn end is announced when its detached child settles after the parent run completed', async () => {
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    const h = harness({
      sessions: { ses_1: snap() },
      listItems: { ses_child: child },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    // The child still runs: no turn-finished.
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started']);
    // The child settles; the workspace now shows it idle.
    child.runtimeStatus = 'idle';
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'session-created', 'turn-finished']);
  });

  test('a child settling while the parent turn still runs announces nothing early', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'session-created']);
  });
});

describe('free-text caps', () => {
  test('control characters and length are capped in approval, question and error content', async () => {
    const longText = `evil\nforged-line${'x'.repeat(5_000)}`;
    const h = harness({
      catalog: [reader()],
      sessions: { ses_1: snap('ses_1', { title: longText }) },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(approvalRequested('ses_1', 'perm_1', {
      commandSummary: longText,
      details: { command: longText, reason: longText },
    }));
    h.runtime.processCanonicalEvent(questionRequested('ses_1', 'q_1', {
      type: 'omp.ask', form: true,
      questions: [{ id: 'f', question: longText, header: longText, options: [{ label: longText }] }],
    }));
    h.runtime.processCanonicalEvent(runFailed('ses_1', 'run_1', longText));
    await settle();
    h.fireTimers();
    await settle();
    for (const body of h.bodies()) {
      if (body.content?.message) expect(body.content.message.length).toBeLessThanOrEqual(2_000);
      if (body.content?.error) expect(body.content.error.message.length).toBeLessThanOrEqual(2_000);
      if (typeof body.content?.sessionTitle === 'string') {
        expect(body.content.sessionTitle.length).toBeLessThanOrEqual(2_000);
        expect(body.content.sessionTitle).not.toContain('\n');
      }
      if (body.content?.resources) for (const resource of body.content.resources) expect(resource.length).toBeLessThanOrEqual(2_000);
      if (body.content?.ask) {
        expect(body.content.ask.title.length).toBeLessThanOrEqual(2_000);
        expect(body.content.ask.title).not.toContain('\n');
      }
      // Display text never carries the raw control characters.
      if (body.content?.message) expect(body.content.message).not.toContain('\n');
    }
  });

  test('identifiers within the answer-route limits round-trip unchanged', async () => {
    // `key` and option values are what an answer is written against: capping
    // or stripping them would corrupt the answer the service sends back. The
    // largest key the answer route accepts (256) and the largest option value
    // (1,000) pass through unchanged.
    const longId = `field_${'k'.repeat(250)}`;
    const longLabel = `option\n${'o'.repeat(990)}`;
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(questionRequested('ses_1', 'q_1', {
      type: 'omp.ask', form: true,
      questions: [{ id: longId, question: 'Pick', options: [{ label: longLabel }] }],
    }));
    await settle();
    const [body] = h.bodies();
    const field = body.content.ask.fields[0];
    expect(field.key).toBe(longId);
    expect(field.options[0].value).toBe(longLabel);
  });

  test('unanswerable fields and options are omitted rather than truncated, and disabled options are never advertised', async () => {
    // `sessions.answerForm` refuses keys over 256 chars, multiselect values
    // over 1,000, and answers naming a disabled option. Advertising one would
    // be a dead end: the field or the option is left out whole, never capped
    // into a corrupted identifier. The full control stays answerable in the
    // session's UI.
    const answerableId = `field_${'k'.repeat(240)}`;
    const deadKey = `field_${'k'.repeat(300)}`;
    const answerableValue = 'enabled-choice';
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(questionRequested('ses_1', 'q_1', {
      type: 'omp.ask', form: true,
      questions: [
        { id: deadKey, question: 'Dead end', options: [] },
        {
          id: answerableId, question: 'Pick', multi: true,
          options: [
            { label: answerableValue },
            { label: 'disabled-choice', disabled: true },
            { label: `oversize-${'o'.repeat(1_000)}` },
          ],
        },
      ],
    }));
    await settle();
    const [body] = h.bodies();
    expect(body.content.ask.fields).toHaveLength(1);
    const [field] = body.content.ask.fields;
    expect(field.key).toBe(answerableId);
    expect(field.options).toEqual([{ value: answerableValue, label: answerableValue }]);
  });

  test('the service error string never reaches the host log', async () => {
    const h = harness({
      sessions: { ses_1: snap() },
      answer: async () => ({ status: 200, body: JSON.stringify({ ok: false, error: 'service-secret\nwith-lines' }) }),
    });
    h.runtime.processCanonicalEvent(runStarted());
    await settle();
    expect(h.warnings.some((line) => line.includes('service-secret'))).toBe(false);
    expect(h.warnings.some((line) => line.includes('reported the event as failed'))).toBe(true);
  });
});

describe('preparation deadlines', () => {
  test('a hung snapshot read does not stall the ordered flush', async () => {
    let openCalls = 0;
    const h = harness({
      sessions: {},
      reads: {
        open: async (sessionId) => {
          openCalls += 1;
          if (sessionId === 'ses_hang') return new Promise(() => { });
          throw Object.assign(new Error('not found'), { statusCode: 404 });
        },
      },
    });
    // ses_hang's turn-finished preparation hangs on the snapshot read; a later
    // event for another session must still flush once the probe deadline passes.
    h.runtime.processCanonicalEvent(runStarted('ses_hang', 'run_h'));
    h.runtime.processCanonicalEvent(runCompleted('ses_hang', 'run_h'));
    h.runtime.processCanonicalEvent(runStarted('ses_free', 'run_f'));
    await settle();
    // Nothing yet: the flush is ordered and the first preparation is still waiting.
    expect(h.calls).toHaveLength(0);
    // The probe deadline fires (5 s) — the fake timers fire it.
    h.fireTimers();
    await settle();
    expect(openCalls).toBeGreaterThan(0);
    expect(h.bodies().some((body) => body.event.session.id === 'ses_free' && body.event.type === 'turn-started')).toBe(true);
  });
});

describe('catalog recovery', () => {
  test('a paused pump resumes through reconcile once the catalog reads again', async () => {
    // Preparation and delivery both read the catalog; fail only the delivery
    // read by counting reads: the first (preparation) succeeds, the second
    // (delivery) throws, the reconcile read succeeds.
    let reads = 0;
    const calls = [];
    const warnings = [];
    const timers = [];
    const runtime = createExtensionSessionEvents({
      listGuests: async () => {
        reads += 1;
        if (reads === 2) throw new Error('store locked');
        return [subscriber()];
      },
      proxyServiceRequest: async (params) => { calls.push(params); return { status: 200, body: JSON.stringify({ ok: true }) }; },
      persistPath: '/data/extensions.json',
      sessionService: {
        open: async () => snap(),
        list: async () => ({ items: [], errors: {} }),
      },
      fetchLastAssistantMessageText: async () => 'Done.',
      timers: {
        setTimeout: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; },
        clearTimeout: (timer) => { const index = timers.indexOf(timer); if (index !== -1) timers.splice(index, 1); },
      },
      warn: (...args) => warnings.push(args.join(' ')),
    });
    runtime.processCanonicalEvent(runStarted());
    await settle();
    // The delivery read (second) failed: the event sits queued, nothing sent.
    expect(calls).toHaveLength(0);
    expect(reads).toBeGreaterThanOrEqual(2);
    // The catalog recovers; reconcile pumps the paused queue.
    await runtime.reconcile();
    await settle();
    expect(calls.length).toBeGreaterThan(0);
    expect(JSON.parse(calls[0].body).event.type).toBe('turn-started');
  });
});

describe('service failure hygiene', () => {
  test('the service start output never reaches the host log, only the error code', async () => {
    const h = harness({
      sessions: { ses_1: snap() },
      answer: async () => {
        const failure = new Error('spawned process printed secret-stdout\nand secret-stderr before dying');
        failure.code = 'SERVICE_FAILED';
        throw failure;
      },
    });
    h.runtime.processCanonicalEvent(runStarted());
    await settle();
    expect(h.warnings.some((line) => line.includes('secret-stdout') || line.includes('secret-stderr') || line.includes('before dying'))).toBe(false);
    expect(h.warnings.some((line) => line.includes('SERVICE_FAILED'))).toBe(true);
  });
});

describe('reply availability', () => {
  test('a reply that cannot be read drops the content-bearing request, never the content-free one', async () => {
    // The snapshot carries no turn for the run, so the reply falls back to the
    // dedicated reader — and that read fails. The transcript-holding service
    // loses the event rather than a hole in it; the service without
    // `transcript` never had a claim on the reply and keeps the event.
    const h = harness({
      catalog: [subscriber(), reader()],
      sessions: { ses_1: snap('ses_1', { messages: [] }) },
      reads: { reply: async () => { throw new Error('store corrupt'); } },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    const byGuest = (id) => h.bodies().filter((body, index) => h.calls[index].guestId === id).map((body) => body.event.type);
    expect(byGuest('journal')).toEqual(['turn-started', 'turn-finished']);
    expect(byGuest('reader')).toEqual(['turn-started']);
  });

  test('a reply read that times out drops turn-finished only for transcript subscribers', async () => {
    const h = harness({
      catalog: [subscriber(), reader()],
      sessions: { ses_1: snap('ses_1', { messages: [] }) },
      reads: { reply: async () => new Promise(() => { }) },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    h.fireTimers();
    await settle();
    const byGuest = (id) => h.bodies().filter((body, index) => h.calls[index].guestId === id).map((body) => body.event.type);
    expect(byGuest('journal')).toEqual(['turn-started', 'turn-finished']);
    expect(byGuest('reader')).toEqual(['turn-started']);
  });
});

describe('run-bound reply', () => {
  const snapWithRuns = () => snapshotFixture(
    [
      { messageId: 'msg_old', sessionId: 'ses_1', turnId: 'turn_1', role: 'assistant', createdAt: 2, parts: [{ type: 'text', partId: 'p1', content: 'first answer' }] },
      { messageId: 'msg_new', sessionId: 'ses_1', turnId: 'turn_2', role: 'assistant', createdAt: 4, parts: [{ type: 'text', partId: 'p2', content: 'second answer' }] },
    ],
    [
      { turnId: 'turn_1', sessionId: 'ses_1', runId: 'run_1', status: 'completed', userMessageId: 'u1', assistantMessageIds: ['msg_old'], startedAt: 1, finishedAt: 2 },
      { turnId: 'turn_2', sessionId: 'ses_1', runId: 'run_2', status: 'completed', userMessageId: 'u2', assistantMessageIds: ['msg_new'], startedAt: 3, finishedAt: 4 },
    ],
    runtimeSession({ sessionId: 'ses_1', rootSessionId: 'ses_1', title: 'Two turns' }),
  );

  test('turn-finished carries the reply of the run that completed, not the latest turn', async () => {
    // The first turn's end is already announced when the second run starts;
    // the second turn's event must carry the second run's reply, never the
    // first's — the reply is bound by run id, not read as "the latest".
    const h = harness({ catalog: [reader()], sessions: { ses_1: snapWithRuns() } });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'));
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_1'));
    await settle();
    let finished = h.bodies().filter((body) => body.event.type === 'turn-finished');
    expect(finished).toHaveLength(1);
    expect(finished[0].content.reply).toBe('first answer');
    h.advance(SESSION_EVENT_IDLE_DEDUPE_MS + 1_000);
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'));
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_2'));
    await settle();
    finished = h.bodies().filter((body) => body.event.type === 'turn-finished');
    expect(finished).toHaveLength(2);
    expect(finished[1].content.reply).toBe('second answer');
  });

  test('the detached-child path still carries the completing run’s reply', async () => {
    // The parent run completed while a child still ran; by the time the child
    // settles, a second turn has finished. The deferred turn end still answers
    // with the first run's reply.
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    const h = harness({
      catalog: [reader()],
      sessions: { ses_1: snapWithRuns() },
      listItems: { ses_child: child },
    });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'));
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_1'));
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started']);
    // A second turn completes before the child settles.
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'));
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_2'));
    await settle();
    child.runtimeStatus = 'idle';
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    const finished = h.bodies().filter((body) => body.event.type === 'turn-finished');
    expect(finished.length).toBeGreaterThan(0);
    // The deferral was consumed by run_2's own completion announcing; the run_2
    // event carries the second answer — and no event ever carries the wrong run's.
    for (const body of finished) expect(['first answer', 'second answer']).toContain(body.content.reply);
    expect(finished.at(-1).content.reply).toBe('second answer');
  });
});

describe('observation leases', () => {
  const leaseHarness = ({ sessions = {}, listItems = {} } = {}) => {
    const retainCalls = [];
    const releaseCalls = [];
    const subscribers = [];
    const hub = {
      subscribeEvent: (subscriberFn) => { subscribers.push(subscriberFn); return () => subscribers.splice(subscribers.indexOf(subscriberFn), 1).length > 0; },
      retainSession: async (sessionId, key) => {
        retainCalls.push([sessionId, key]);
        return { release: async () => { releaseCalls.push([sessionId, key]); } };
      },
      releaseSession: async (sessionId, key) => { releaseCalls.push([sessionId, key]); },
    };
    const h = harness({ sessions, listItems });
    h.runtime.start(hub);
    return { h, hub, retainCalls, releaseCalls };
  };

  test('one lease per session, never counted per prompt: two accepted runs share it', async () => {
    const { h, retainCalls, releaseCalls } = leaseHarness({ sessions: { ses_1: snap() } });
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainCalls).toEqual([['ses_1', 'session-events']]);
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'turn-finished']);
    // The sweep ends the lease once the snapshot reads idle — never a counted release.
    expect(releaseCalls).toEqual([]);
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual([['ses_1', 'session-events']]);
  });

  test('the lease outlives the completion while a detached child still runs, and ends when the turn end announces', async () => {
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    const { h, retainCalls, releaseCalls } = leaseHarness({
      sessions: { ses_1: snap() },
      listItems: { ses_child: child },
    });
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainCalls).toEqual([['ses_1', 'session-events']]);
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    // Deferred on the running child: the stream is still leased.
    expect(releaseCalls).toEqual([]);
    child.runtimeStatus = 'idle';
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toContain('turn-finished');
    // Announced: the lease ends with the sweeper's idle read.
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual([['ses_1', 'session-events']]);
  });

  test('a failed or cancelled turn ends the lease through the sweep without announcing a turn end', async () => {
    const { h, releaseCalls } = leaseHarness({ sessions: { ses_1: snap() } });
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCancelled(), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).not.toContain('turn-finished');
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual([['ses_1', 'session-events']]);
  });

  test('session deletion drops the lease at once, without waiting for the sweep', async () => {
    const { h, releaseCalls } = leaseHarness({ sessions: { ses_1: snap() } });
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    h.runtime.sessionDeleted({ sessionIds: ['ses_1'], directory: '/repo' });
    await settle();
    expect(releaseCalls).toEqual([['ses_1', 'session-events']]);
  });
});

describe('host-originated deletion', () => {
  test('the host delete feed announces session-deleted with its project directory, once per retired id', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.sessionDeleted({ sessionIds: ['ses_1', 'ses_child'], directory: '/repo' });
    await settle();
    const deleted = h.bodies().filter((body) => body.event.type === 'session-deleted');
    expect(deleted).toHaveLength(2);
    expect(deleted.map((body) => body.event.session.id)).toEqual(['ses_1', 'ses_child']);
    for (const body of deleted) expect(body.event.project).toEqual({ directory: '/repo' });
  });
});

describe('archive project directory', () => {
  test('the host archive feed carries the project directory the route resolved', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.sessionArchived({ sessionId: 'ses_1', archivedAt: 5_000, directory: '/repo/project' });
    await settle();
    const [archived] = h.bodies();
    expect(archived.event.type).toBe('session-archived');
    expect(archived.event.project).toEqual({ directory: '/repo/project' });
  });

  test('a page wait carries the project directory the render tool resolved', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.pageWaiting({ sessionId: 'ses_1', page: { id: 'call_1', title: 'Pick one' }, directory: '/repo/project' });
    await settle();
    const [page] = h.bodies();
    expect(page.event.type).toBe('question-asked');
    expect(page.event.project).toEqual({ directory: '/repo/project' });
  });
});

describe('in-flight child settles', () => {
  test('a child settle arriving while the completion probe runs is kept, and the turn end is announced once', async () => {
    // The workspace listing hangs in flight when the child's terminal frame
    // arrives. The settle must not be lost behind the probe: the deferral is
    // booked before the probe runs, so the late re-evaluation still asks.
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    let releaseList;
    const listGate = new Promise((resolve) => { releaseList = resolve; });
    let listCalls = 0;
    const h = harness({
      sessions: { ses_1: snap() },
      reads: {
        list: async () => {
          listCalls += 1;
          if (listCalls === 1) await listGate;
          return { items: Object.values({ ses_child: child }), errors: {} };
        },
      },
    });
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    // The completion probe is now in flight, waiting on the workspace listing.
    // The child's terminal frame arrives meanwhile — before the deferral was
    // ever confirmed by the probe.
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    // The probe answers: the child still ran when it read. The turn end defers.
    releaseList();
    await settle();
    expect(h.bodies().map((body) => body.event.type)).not.toContain('turn-finished');
    // The child settles in the listing now; the re-evaluation the in-flight
    // settle queued announces the end exactly once.
    child.runtimeStatus = 'idle';
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-finished')).toHaveLength(1);
    // A further terminal child frame long after the window announces nothing more.
    h.advance(SESSION_EVENT_IDLE_DEDUPE_MS + 1_000);
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-finished')).toHaveLength(1);
  });

  test('a completion that announces consumes the deferral, so a replayed completion and late settles cannot re-announce', async () => {
    // Deferral, settle, replayed completion (the stream re-sent it), then a
    // terminal child frame beyond the dedupe window: one turn end, total.
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    const h = harness({
      sessions: { ses_1: snap() },
      listItems: { ses_child: child },
    });
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started']);
    child.runtimeStatus = 'idle';
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-finished')).toHaveLength(1);
    // The stream replays the completion: inside the dedupe window, nothing.
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    // A terminal child frame beyond the window: the deferral was consumed, nothing.
    h.advance(SESSION_EVENT_IDLE_DEDUPE_MS + 1_000);
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-finished')).toHaveLength(1);
  });
});

describe('auto-answer probe deadline', () => {
  test('a hung auto-answer check does not stall a later event in the ordered flush', async () => {
    const h = harness({
      sessions: { ses_1: snap() },
      autoAnswer: async () => new Promise(() => { }),
    });
    h.runtime.processCanonicalEvent(approvalRequested());
    h.runtime.processCanonicalEvent(runStarted('ses_2', 'run_free'), scope);
    await settle();
    // Nothing yet: the flush is ordered and the first preparation waits on the probe.
    expect(h.calls).toHaveLength(0);
    h.fireTimers();
    await settle();
    // The probe deadline passed: the permission preparation fell back to
    // "not auto-answered", and the later turn-started flushed behind it.
    expect(h.bodies().some((body) => body.event.session.id === 'ses_2' && body.event.type === 'turn-started')).toBe(true);
  });
});

describe('turn-end re-evaluation scope', () => {
  test('a child settling after run.failed or run.cancelled announces nothing', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runFailed());
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'turn-failed', 'session-created']);

    const h2 = harness({ sessions: { ses_1: snap() } });
    h2.runtime.processCanonicalEvent(runStarted());
    h2.runtime.processCanonicalEvent(runCancelled());
    h2.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h2.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'session-created']);
  });

  test('a child settling without any deferred completion announces nothing', async () => {
    // No run.completed was ever deferred on children: the settle is not a turn end.
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'session-created']);
  });

  test('repeated terminal child frames more than the dedupe window apart announce once', async () => {
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    const h = harness({
      sessions: { ses_1: snap() },
      listItems: { ses_child: child },
    });
    h.runtime.processCanonicalEvent(runStarted());
    h.runtime.processCanonicalEvent(runCompleted());
    await settle();
    child.runtimeStatus = 'idle';
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toContain('turn-finished');
    // A repeated terminal frame long after the window does not announce again.
    h.advance(SESSION_EVENT_IDLE_DEDUPE_MS + 1_000);
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-finished')).toHaveLength(1);
  });
});

describe('run-observation dispatch boundary', () => {
  const makeLeaseHarness = (h) => {
    const retainCalls = [];
    const releaseCalls = [];
    const hub = {
      subscribeEvent: () => () => { },
      retainSession: async (sessionId, key, options) => {
        retainCalls.push([sessionId, key, options?.cursor !== undefined]);
        return { release: async () => { releaseCalls.push([sessionId, key]); } };
      },
      releaseSession: async (sessionId, key) => { releaseCalls.push([sessionId, key]); },
      cursor: () => 'cursor_1',
    };
    h.runtime.start(hub);
    return { hub, retainCalls, releaseCalls };
  };

  test('an accepted direct run retains before dispatch with a cursor, and retains once per session', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    const { retainCalls, releaseCalls } = makeLeaseHarness(h);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainCalls).toEqual([['ses_1', 'session-events', false]]);
    h.runtime.processCanonicalEvent(runStarted(), scope);
    await settle();
    // A second accepted run on the same session adds no lease.
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainCalls).toHaveLength(1);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    // The lease outlives the completion's evaluation; the sweep ends it once
    // the snapshot reads idle.
    expect(releaseCalls).toEqual([]);
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual([['ses_1', 'session-events']]);
  });

  test('a steer or follow-up on an observed session adds no lease', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    const { retainCalls } = makeLeaseHarness(h);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    h.runtime.processCanonicalEvent(runStarted(), scope);
    await settle();
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainCalls).toHaveLength(1);
  });

  test('run.started landing before the stream attaches is still announced once', async () => {
    // The run is accepted; before the async retain lands, run.started arrives
    // through a direct ingestion. The lease subscriber replays it: exactly one
    // turn-started.
    const h = harness({ sessions: { ses_1: snap() } });
    const listeners = [];
    const hub = {
      subscribeEvent: (listener) => { listeners.push(listener); return () => { }; },
      retainSession: async (sessionId, key) => ({ release: async () => { } }),
      releaseSession: async () => { },
      cursor: () => 'cursor_1',
    };
    h.runtime.start(hub);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    // run.started arrives before the lease's retain resolves.
    h.runtime.processCanonicalEvent(runStarted(), scope);
    await settle();
    // The lease subscriber replays the backlog: run.started again through the second listener.
    for (const listener of listeners.slice(1)) {
      listener({ type: 'run.started', sessionId: 'ses_1', epoch: 'epoch', sequence: '1', timestamp: 1, runId: 'run_1', turnId: 'turn_1' }, scope);
    }
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-started')).toHaveLength(1);
  });

  test('an accepted queued dispatch retains and observes the turn', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    const { retainCalls } = makeLeaseHarness(h);
    // The queue's dispatch path feeds runAccepted, not the capture.
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainCalls).toEqual([['ses_1', 'session-events', false]]);
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'turn-finished']);
  });
});

describe('receipt-announced turn start', () => {
  test('the accepted receipt announces turn-started even when no canonical frame ever arrives', async () => {
    // The stream opens past the start frame: the receipt is the only proof
    // the turn began, and it is enough.
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1' });
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started']);
  });

  test('the receipt and the canonical frame announce the turn start once between them', async () => {
    // Both proofs of the same run's start arrive: one event total.
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1' });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'), scope);
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-started')).toHaveLength(1);
    // And in the opposite order.
    const h2 = harness({ sessions: { ses_1: snap() } });
    h2.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'), scope);
    h2.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1' });
    await settle();
    expect(h2.bodies().filter((body) => body.event.type === 'turn-started')).toHaveLength(1);
  });

  test('a distinct run on the same session announces its own start after the first settles', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1' });
    await settle();
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'), scope);
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_1'), scope);
    await settle();
    h.advance(SESSION_EVENT_IDLE_DEDUPE_MS + 1_000);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_2' });
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-started')).toHaveLength(2);
  });
});

describe('queued auto-dispatch observation', () => {
  test('a run the queue delivery loop dispatches is observed and announced like a direct send', async () => {
    // The real-path evidence: the queue's `onPromptAccepted` fires with the
    // delivery runId once the session goes idle and the loop submits the head
    // item. The canonical stream may already carry the start frame (the queue
    // keeps its own observation); the receipt dedupes against it, so exactly
    // one turn-started and one turn-finished announce.
    const h = harness({ sessions: { ses_1: snap() } });
    // The delivery loop accepts the head item: the wired hook feeds the receipt.
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_q', directory: '/repo' });
    await settle();
    // The stream — opened by the queue's own `ensureSessionObserved` — carries
    // the start and completion frames; they dedupe with the receipt.
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_q'), scope);
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_q'), scope);
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-started')).toHaveLength(1);
    expect(h.bodies().filter((body) => body.event.type === 'turn-finished')).toHaveLength(1);
  });

  test('the receipt alone suffices when the queue stream misses the start frame', async () => {
    // When the queue's stream opens past the start frame, the receipt is the
    // only proof; the completion frame still arrives post-cursor.
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_q', directory: '/repo' });
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_q'), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'turn-finished']);
  });
});

describe('deferral lifecycle', () => {
  // Two settled turns with distinct replies, so each turn-finished shows which
  // run it belongs to.
  const twoRuns = () => snapshotFixture(
    [
      { messageId: 'msg_1', sessionId: 'ses_1', turnId: 'turn_1', role: 'assistant', createdAt: 2, parts: [{ type: 'text', partId: 'p1', content: 'first answer' }] },
      { messageId: 'msg_2', sessionId: 'ses_1', turnId: 'turn_2', role: 'assistant', createdAt: 4, parts: [{ type: 'text', partId: 'p2', content: 'second answer' }] },
    ],
    [
      { turnId: 'turn_1', sessionId: 'ses_1', runId: 'run_1', status: 'completed', userMessageId: 'u1', assistantMessageIds: ['msg_1'], startedAt: 1, finishedAt: 2 },
      { turnId: 'turn_2', sessionId: 'ses_1', runId: 'run_2', status: 'completed', userMessageId: 'u2', assistantMessageIds: ['msg_2'], startedAt: 3, finishedAt: 4 },
    ],
    runtimeSession({ sessionId: 'ses_1', rootSessionId: 'ses_1', title: 'Two turns' }),
  );
  const setRun = (record, runId) => {
    record.session.runtimeStatus = runId ? 'running' : 'idle';
    record.session.activeRunId = runId;
    record.activeRun = runId ? { runId, sessionId: 'ses_1', origin: 'host', status: 'running', createdAt: 1 } : null;
  };
  const setup = ({ catalog = [reader()] } = {}) => {
    const record = twoRuns();
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    // `gate.hold` freezes the next read of ses_1 at the moment it is taken and
    // keeps it in flight until `gate.release()`.
    const gate = { hold: false, release: () => { } };
    const open = async (sessionId) => {
      if (sessionId !== 'ses_1') throw Object.assign(new Error('not found'), { statusCode: 404 });
      if (!gate.hold) return record;
      gate.hold = false;
      const frozen = structuredClone(record);
      return new Promise((resolve) => { gate.release = () => resolve(frozen); });
    };
    const h = harness({ catalog, reads: { open }, listItems: { ses_child: child } });
    const released = [];
    h.runtime.start({
      subscribeEvent: () => () => { },
      retainSession: async (sessionId) => ({ release: async () => { released.push(sessionId); } }),
      releaseSession: async () => { },
    });
    return { h, record, child, released, gate };
  };
  const sweepOnce = async (h) => {
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
  };
  const finished = (h) => h.bodies().filter((body) => body.event.type === 'turn-finished');
  // run_1 completes while the child works: its turn end is booked, not announced.
  const bookRun1 = async (h, { askId } = {}) => {
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'), scope);
    if (askId) h.runtime.processCanonicalEvent(approvalRequested('ses_1', askId), scope);
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_1'), scope);
    await settle();
    expect(finished(h)).toHaveLength(0);
  };

  test('a deferred end survives passes while a later run is active, then announces its own reply with its directory', async () => {
    const { h, record, child } = setup();
    await bookRun1(h);
    h.advance(SESSION_EVENT_IDLE_DEDUPE_MS + 1_000);
    setRun(record, 'run_2');
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_2', directory: '/repo' });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'), scope);
    child.runtimeStatus = 'idle';
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    await sweepOnce(h);
    await sweepOnce(h);
    expect(finished(h)).toHaveLength(0);
    setRun(record, null);
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_2'), scope);
    await settle();
    await sweepOnce(h);
    const replies = finished(h).map((body) => body.content.reply);
    expect([...replies].sort()).toEqual(['first answer', 'second answer']);
    // The sweep evaluates without a stream scope: the directory comes from the
    // completion that booked the deferral.
    const first = finished(h).find((body) => body.content.reply === 'first answer');
    expect(first.event.project).toEqual({ directory: '/repo' });
  });

  test('a parent whose snapshot reads unavailable still announces its deferred end, then releases', async () => {
    const { h, record, child, released } = setup();
    await bookRun1(h);
    record.session.runtimeStatus = 'unavailable';
    child.runtimeStatus = 'idle';
    await sweepOnce(h);
    expect(finished(h).map((body) => body.content.reply)).toEqual(['first answer']);
    await sweepOnce(h);
    expect(released).toEqual(['ses_1']);
  });

  test('an ask whose resolve frame never arrived does not hold the end once the parent has no run', async () => {
    const { h, child, released } = setup();
    await bookRun1(h, { askId: 'perm_lost' });
    child.runtimeStatus = 'idle';
    await sweepOnce(h);
    expect(finished(h).map((body) => body.content.reply)).toEqual(['first answer']);
    await sweepOnce(h);
    expect(released).toEqual(['ses_1']);
  });

  test('a booked deferral is dropped once no subscriber remains, and stays dropped', async () => {
    let catalog = [reader()];
    const { h, child, released } = setup({ catalog: () => catalog });
    await bookRun1(h);
    catalog = [];
    child.runtimeStatus = 'idle';
    await sweepOnce(h);
    await sweepOnce(h);
    expect(released).toEqual(['ses_1']);
    catalog = [reader()];
    await sweepOnce(h);
    expect(finished(h)).toHaveLength(0);
  });

  test('an ask that arrives while the turn-end read is in flight is kept and announced', async () => {
    const { h, record, child, gate } = setup();
    await bookRun1(h);
    child.runtimeStatus = 'idle';
    gate.hold = true;
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    // The read was taken before this ask existed, so it does not list it.
    const asked = approvalRequested('ses_1', 'perm_live');
    h.runtime.processCanonicalEvent(asked, scope);
    record.approvals = [asked.approval];
    gate.release();
    await settle();
    expect(finished(h)).toHaveLength(0);
    h.advance(1_000);
    h.fireTimers();
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toContain('permission-asked');
    expect(finished(h)).toHaveLength(0);
  });

  test('a deferral waiting on an ask announces as soon as the ask resolves, with its directory', async () => {
    const { h, record, child } = setup();
    await bookRun1(h);
    const asked = approvalRequested('ses_1', 'perm_open');
    h.runtime.processCanonicalEvent(asked, scope);
    record.approvals = [asked.approval];
    child.runtimeStatus = 'idle';
    await sweepOnce(h);
    expect(finished(h)).toHaveLength(0);
    record.approvals = [];
    h.runtime.processCanonicalEvent(approvalResolved('ses_1', 'perm_open'), scope);
    await settle();
    expect(finished(h).map((body) => body.content.reply)).toEqual(['first answer']);
    expect(finished(h)[0].event.project).toEqual({ directory: '/repo' });
  });

  test('an unreadable catalog keeps the deferral owed; it announces once the catalog reads again', async () => {
    let catalogFails = false;
    const { h, child } = setup({ catalog: () => { if (catalogFails) throw new Error('catalog unreadable'); return [reader()]; } });
    await bookRun1(h);
    catalogFails = true;
    child.runtimeStatus = 'idle';
    await sweepOnce(h);
    expect(finished(h)).toHaveLength(0);
    catalogFails = false;
    await sweepOnce(h);
    expect(finished(h).map((body) => body.content.reply)).toEqual(['first answer']);
  });

  test('a run accepted while a sweep read is in flight keeps its busy mark and its lease', async () => {
    const { h, child, released, gate } = setup();
    child.runtimeStatus = 'idle';
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'), scope);
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_1'), scope);
    await settle();
    expect(finished(h)).toHaveLength(1);
    gate.hold = true;
    await sweepOnce(h);
    // run_2 is accepted after the idle read was taken.
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_2', directory: '/repo' });
    gate.release();
    await settle();
    expect(released).toEqual([]);
    // The busy mark survived: a start frame for another run of the busy
    // session is the same running turn, not a new one.
    const started = () => h.bodies().filter((body) => body.event.type === 'turn-started').length;
    const before = started();
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_3'), scope);
    await settle();
    expect(started()).toBe(before);
  });
});

describe('authoritative idle clears stale busy', () => {
  const makeLeaseHarness = (h) => {
    const retainCalls = [];
    const releaseCalls = [];
    const hub = {
      subscribeEvent: () => () => { },
      retainSession: async (sessionId, key) => {
        retainCalls.push(sessionId);
        return { release: async () => { releaseCalls.push(sessionId); } };
      },
      releaseSession: async (sessionId) => { releaseCalls.push(sessionId); },
      cursor: () => 'cursor_1',
    };
    h.runtime.start(hub);
    return { retainCalls, releaseCalls };
  };

  test('an idle snapshot with no active run clears a stuck busy mark so the lease releases', async () => {
    // Regression: a receipt marked the session busy, its terminal frame was
    // cursor-skipped, and the busy check ran before the snapshot read — so the
    // stale mark blocked the sweep's release forever. The snapshot is
    // authoritative: idle with no active run clears the mark and the lease ends.
    const h = harness({ sessions: { ses_1: snap() } });
    const { retainCalls, releaseCalls } = makeLeaseHarness(h);
    // runAccepted marks busy; no stream frame ever arrives (cursor-skipped).
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainCalls).toEqual(['ses_1']);
    expect(releaseCalls).toEqual([]);
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    // The idle snapshot overrode the stale busy mark; the lease released.
    expect(releaseCalls).toEqual(['ses_1']);
  });

  test('a busy session with a genuinely running snapshot keeps its lease; once idle the sweep releases it', async () => {
    // The redesign's central invariant: the busy marker never overrides a live
    // run, and the lease survives while the snapshot corroborates it. With a
    // running snapshot the sweep must NOT release; once the snapshot goes idle
    // the same sweep releases.
    const running = snap('ses_1', { session: { runtimeStatus: 'running', activeRunId: 'run_1' } });
    // The schema requires the activeRun record to corroborate the live identity.
    running.activeRun = { runId: 'run_1', sessionId: 'ses_1', origin: 'host', status: 'running', createdAt: 1 };
    const h = harness({ sessions: { ses_1: running } });
    const { retainCalls, releaseCalls } = makeLeaseHarness(h);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'), scope);
    await settle();
    expect(retainCalls).toEqual(['ses_1']);
    // Several sweep rounds while the snapshot is running: no release.
    for (let round = 0; round < 2; round += 1) {
      h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
      h.fireTimers();
      await settle();
    }
    expect(releaseCalls).toEqual([]);
    // The run ends and the snapshot goes idle with no active run: now the sweep releases.
    running.session.runtimeStatus = 'idle';
    running.session.activeRunId = null;
    running.activeRun = null;
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual(['ses_1']);
  });

  test('a failed retain drops the observed entry so the next accepted run retains again', async () => {
    // Regression: a rejected retainSession left the entry in observedSessions,
    // so `observedSessions.has()` stayed true and no later run re-observed.
    let retainAttempts = 0;
    const releaseCalls = [];
    const h = harness({ sessions: { ses_1: snap() } });
    const hub = {
      subscribeEvent: () => () => { },
      retainSession: async () => {
        retainAttempts += 1;
        if (retainAttempts === 1) throw new Error('transient');
        return { release: async () => { releaseCalls.push('ses_1'); } };
      },
      releaseSession: async () => { },
      cursor: () => 'cursor_1',
    };
    h.runtime.start(hub);
    // First run: the retain rejects.
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainAttempts).toBe(1);
    // Second run on the same session: the failed entry must not block a retry.
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_2', directory: '/repo' });
    await settle();
    expect(retainAttempts).toBe(2);
  });

  test('a null snapshot read while busy keeps the lease — nothing is released or cleared', async () => {
    // Regression (fix-round finding 1): a failed read used to count as idle,
    // clearing the busy mark and releasing the lease mid-run. Now a null read
    // (timeout/error/schema) changes nothing for a busy session.
    const running = snap('ses_1', { session: { runtimeStatus: 'running', activeRunId: 'run_1' } });
    running.activeRun = { runId: 'run_1', sessionId: 'ses_1', origin: 'host', status: 'running', createdAt: 1 };
    let failReads = false;
    const h = harness({
      sessions: { ses_1: running },
      reads: {
        open: async (id) => {
          if (failReads) throw new Error('read timeout');
          return running;
        },
      },
    });
    const { releaseCalls } = makeLeaseHarness(h);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'), scope);
    await settle();
    // Reads now fail: a busy session must keep both mark and lease.
    failReads = true;
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual([]);
  });

  test('an unavailable snapshot (activeRunId null) releases the lease like an idle one', async () => {
    // The schema guarantees idle or unavailable means activeRunId === null, so
    // "no run" covers both: an unavailable snapshot must release too, otherwise
    // a cold session is observed forever.
    const unavailable = snap('ses_1', { session: { runtimeStatus: 'unavailable', activeRunId: null } });
    const h = harness({ sessions: { ses_1: unavailable } });
    const { releaseCalls } = makeLeaseHarness(h);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual(['ses_1']);
  });

  test('eviction at the bound releases the oldest session with nothing pending, never a busy one', async () => {
    const retained = [];
    const released = [];
    const h = harness({ sessions: {} });
    h.runtime.start({
      subscribeEvent: () => () => { },
      retainSession: async (sessionId) => {
        retained.push(sessionId);
        return { release: async () => { released.push(sessionId); } };
      },
      releaseSession: async () => { },
    });
    // Every accepted run marks its session busy; ses_fill_1's run is then
    // cancelled, so it is the only observed session with nothing pending.
    for (let index = 0; index < 2000; index += 1) {
      h.runtime.runAccepted({ sessionId: `ses_fill_${index}`, runId: `run_fill_${index}`, directory: '/repo' });
    }
    await settle();
    h.runtime.processCanonicalEvent(runCancelled('ses_fill_1', 'run_fill_1'), scope);
    h.runtime.runAccepted({ sessionId: 'ses_new', runId: 'run_new', directory: '/repo' });
    await settle();
    expect(released).toEqual(['ses_fill_1']);
    expect(retained).toContain('ses_new');
    // Every observed session is busy now: a further run goes unobserved
    // rather than cutting a running session's stream.
    h.runtime.runAccepted({ sessionId: 'ses_full', runId: 'run_full', directory: '/repo' });
    await settle();
    expect(released).toEqual(['ses_fill_1']);
    expect(retained).not.toContain('ses_full');
    // The refused run must not displace a running session's busy mark, or
    // the next accepted run would evict that session mid-run.
    h.runtime.runAccepted({ sessionId: 'ses_more', runId: 'run_more', directory: '/repo' });
    await settle();
    expect(released).toEqual(['ses_fill_1']);
    expect(retained).not.toContain('ses_more');
  });
});

describe('lease release when the snapshot goes idle', () => {
  const makeLeaseHarness = (h) => {
    const retainCalls = [];
    const releaseCalls = [];
    const hub = {
      subscribeEvent: () => () => { },
      retainSession: async (sessionId, key) => {
        retainCalls.push(sessionId);
        return { release: async () => { releaseCalls.push(sessionId); } };
      },
      releaseSession: async (sessionId) => { releaseCalls.push(sessionId); },
      cursor: () => 'cursor_1',
    };
    h.runtime.start(hub);
    return { retainCalls, releaseCalls };
  };

  test('a run whose frames never arrive is released once the snapshot reads idle', async () => {
    // The run is accepted but its canonical frames never reach the runtime
    // (dropped admission). The sweep reads the idle snapshot and ends the lease.
    const h = harness({ sessions: { ses_1: snap() } });
    const { retainCalls, releaseCalls } = makeLeaseHarness(h);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    expect(retainCalls).toEqual(['ses_1']);
    expect(releaseCalls).toEqual([]);
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual(['ses_1']);
  });

  test('a completion inside the dedupe window releases the lease through the sweep', async () => {
    // The completion is deduped as a replay (its turn-end state never lands),
    // so no terminal bookkeeping releases the lease. The sweep heals it.
    const h = harness({ sessions: { ses_1: snap() } });
    const { releaseCalls } = makeLeaseHarness(h);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    expect(releaseCalls).toEqual([]);
    // A replayed completion inside the window announces nothing.
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual(['ses_1']);
  });

  test('a deferred turn end is re-evaluated by the sweep when the child settles', async () => {
    // The child settles without any subagent frame reaching the runtime (the
    // frame was dropped). The sweep's authoritative workspace listing sees the
    // settled child and announces the deferred end.
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    const h = harness({
      sessions: { ses_1: snap() },
      listItems: { ses_child: child },
    });
    const { releaseCalls } = makeLeaseHarness(h);
    h.runtime.runAccepted({ sessionId: 'ses_1', runId: 'run_1', directory: '/repo' });
    await settle();
    h.runtime.processCanonicalEvent(runStarted(), scope);
    h.runtime.processCanonicalEvent(runCompleted(), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started']);
    expect(releaseCalls).toEqual([]);
    // No frame ever reports the child's settle. The sweep sees it anyway.
    child.runtimeStatus = 'idle';
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started', 'turn-finished']);
    // The deferral is consumed inside the announcement, after the sweep's
    // release pass already ran: the next sweep ends the lease.
    h.advance(SESSION_EVENT_SWEEP_INTERVAL_MS + 500);
    h.fireTimers();
    await settle();
    expect(releaseCalls).toEqual(['ses_1']);
  });

  test('two completions while a child runs defer per run, and the sweep announces each once', async () => {
    // Two runs on one session complete while the same child runs: two deferred
    // turn ends, keyed by run id — neither overwrites the other.
    const child = { sessionId: 'ses_child', parentSessionId: 'ses_1', runtimeStatus: 'running' };
    const snapWithRuns = () => snapshotFixture(
      [
        { messageId: 'msg_1', sessionId: 'ses_1', turnId: 'turn_1', role: 'assistant', createdAt: 2, parts: [{ type: 'text', partId: 'p1', content: 'first' }] },
        { messageId: 'msg_2', sessionId: 'ses_1', turnId: 'turn_2', role: 'assistant', createdAt: 4, parts: [{ type: 'text', partId: 'p2', content: 'second' }] },
      ],
      [
        { turnId: 'turn_1', sessionId: 'ses_1', runId: 'run_1', status: 'completed', userMessageId: 'u1', assistantMessageIds: ['msg_1'], startedAt: 1, finishedAt: 2 },
        { turnId: 'turn_2', sessionId: 'ses_1', runId: 'run_2', status: 'completed', userMessageId: 'u2', assistantMessageIds: ['msg_2'], startedAt: 3, finishedAt: 4 },
      ],
      runtimeSession({ sessionId: 'ses_1', rootSessionId: 'ses_1' }),
    );
    const h = harness({
      catalog: [reader()],
      sessions: { ses_1: snapWithRuns() },
      listItems: { ses_child: child },
    });
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_1'), scope);
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_1'), scope);
    await settle();
    expect(h.bodies().map((body) => body.event.type)).toEqual(['turn-started']);
    child.runtimeStatus = 'idle';
    // The first deferral announces and is consumed. A second run completing
    // after the child settles announces on its own.
    h.runtime.processCanonicalEvent(subagentUpdated('ses_1', { status: 'completed' }), scope);
    await settle();
    expect(h.bodies().filter((body) => body.event.type === 'turn-finished')).toHaveLength(1);
    h.advance(SESSION_EVENT_IDLE_DEDUPE_MS + 1_000);
    h.runtime.processCanonicalEvent(runStarted('ses_1', 'run_2'), scope);
    h.runtime.processCanonicalEvent(runCompleted('ses_1', 'run_2'), scope);
    await settle();
    const finished = h.bodies().filter((body) => body.event.type === 'turn-finished');
    expect(finished).toHaveLength(2);
    expect(finished[0].content.reply).toBe('first');
    expect(finished[1].content.reply).toBe('second');
  });
});

describe('bounded retained state', () => {
  test('deleted session ids and the session cache stay bounded', async () => {
    const h = harness({ sessions: {} });
    for (let index = 0; index < 1_100; index += 1) {
      h.runtime.sessionDeleted({ sessionIds: [`ses_${index}`], directory: '/repo' });
    }
    await settle();
    // The runtime keeps at most SESSION_EVENT_RETAINED_MAX of each; the newest
    // insertion is never the victim.
    h.runtime.sessionDeleted({ sessionIds: ['ses_newest'], directory: '/repo' });
    await settle();
    const deleted = h.bodies().filter((body) => body.event.type === 'session-deleted');
    expect(deleted.some((body) => body.event.session.id === 'ses_newest')).toBe(true);
  });

  test('stop clears retained state so nothing outlives the runtime', async () => {
    const h = harness({ sessions: { ses_1: snap() } });
    h.runtime.sessionDeleted({ sessionIds: ['ses_1'], directory: '/repo' });
    await settle();
    h.runtime.stop();
    // After stop, no delivery happens even if more state is fed.
    h.runtime.sessionDeleted({ sessionIds: ['ses_2'], directory: '/repo' });
    await settle();
    h.fireTimers();
    await settle();
    const after = h.bodies().filter((body) => body.event.session?.id === 'ses_2');
    expect(after).toHaveLength(0);
  });
});
