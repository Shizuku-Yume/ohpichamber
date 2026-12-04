import { describe, expect, test } from 'vitest';

import {
  createExtensionSessionEvents,
} from './session-events.js';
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

const approvalRequested = (sessionId = 'ses_1', approvalId = 'perm_1', extra = {}) => canonical('approval.requested', sessionId, {
  approval: {
    approvalId, sessionId, turnId: 'turn_1', toolCallId: 'call_1', toolName: 'bash', actionType: 'bash_command',
    commandSummary: 'rm -rf dist', details: { command: 'rm -rf dist', reason: 'Clean the build' },
    status: 'pending', version: '1', epoch: 'epoch', workerGeneration: 'gen', requestedAt: 3_000, ...extra,
  },
});

const questionRequested = (sessionId = 'ses_1', questionId = 'q_1', schema) => canonical('question.requested', sessionId, {
  question: {
    questionId, sessionId, turnId: 'turn_1', prompt: 'Which branch?', schema,
    status: 'pending', version: '1', epoch: 'epoch', workerGeneration: 'gen', requestedAt: 3_000,
  },
});

const snap = (sessionId = 'ses_1', overrides = {}) => snapshotFixture(
  overrides.messages ?? [{ messageId: 'msg_1', sessionId, turnId: 'turn_1', role: 'assistant', createdAt: 2, parts: [{ type: 'text', partId: 'p1', content: 'Done.' }] }],
  overrides.turns ?? [{ turnId: 'turn_1', sessionId, runId: 'run_1', status: 'completed', userMessageId: 'u1', assistantMessageIds: ['msg_1'], startedAt: 1, finishedAt: 2 }],
  {
    ...runtimeSession({ sessionId, rootSessionId: sessionId, title: overrides.title ?? 'Fix the parser', parentSessionId: overrides.parentId }),
    ...overrides.session,
  },
);

const harness = ({ catalog = [subscriber()], sessions = {}, metadata = {}, answer } = {}) => {
  const calls = [];
  const warnings = [];
  const timers = [];
  const time = 10_000;
  const proxy = async (params) => {
    calls.push(params);
    if (answer) return answer(params);
    return { status: 200, body: JSON.stringify({ ok: true }) };
  };
  const runtime = createExtensionSessionEvents({
    listGuests: async () => (Array.isArray(catalog) ? catalog : catalog()),
    proxyServiceRequest: proxy,
    persistPath: '/data/extensions.json',
    sessionService: {
      open: async (sessionId) => {
        const record = sessions[sessionId];
        if (!record) throw Object.assign(new Error('not found'), { statusCode: 404 });
        return record;
      },
      list: async () => ({ items: [], errors: {} }),
    },
    fetchLastAssistantMessageText: async () => 'Done.',
    readSessionMetadata: (sessionId) => metadata[sessionId] ?? null,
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
  return { runtime, calls, bodies, warnings, timers, fireTimers };
};

describe('lenient payload shapes still reach subscribers', () => {
  test('a malformed linked issue entry is skipped while the valid ones are delivered', async () => {
    const h = harness({
      catalog: [reader()],
      sessions: { ses_1: snap() },
      metadata: {
        ses_1: {
          ohpichamber: {
            linked_issues: [
              { id: 'a#1', kind: 'pull', url: 'https://example.test/1', provider: '', identifier: 5, number: 'NaN-ish' },
              'not-an-object',
              null,
              { id: '', kind: 'pull', url: 'https://example.test/2' },
              { id: 'a#3', kind: 'pull', url: 'https://example.test/3', number: 7 },
            ],
          },
        },
      },
    });
    h.runtime.processCanonicalEvent(canonical('run.completed', 'ses_1', { runId: 'run_1', finishedAt: 2_000 }), scope);
    await settle();
    const finished = h.bodies().find((body) => body.event.type === 'turn-finished');
    expect(finished.event.linked).toEqual([
      { id: 'a#1', kind: 'pull', url: 'https://example.test/1' },
      { id: 'a#3', kind: 'pull', url: 'https://example.test/3', number: 7 },
    ]);
  });

  test('an omp.ask form keeps well-formed options when sibling options and controls are malformed', async () => {
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(questionRequested('ses_1', 'q_1', {
      type: 'omp.ask', form: true,
      questions: [
        null,
        { id: '', question: 'Empty id', options: [] },
        {
          id: 'branch', question: 'Which branch?', multi: 'yes', required: 1, allowCustom: 'no',
          options: [
            'not-an-object',
            { label: '' },
            { label: 'main', displayLabel: '' },
            { label: 'dev', displayLabel: 'Development', disabled: 'yes' },
          ],
        },
      ],
    }));
    await settle();
    const [body] = h.bodies();
    expect(body.content.ask.fields).toHaveLength(1);
    const [field] = body.content.ask.fields;
    expect(field.key).toBe('branch');
    expect(field.type).toBe('string');
    expect(field.required).toBe(true);
    expect(field.options).toEqual([
      { value: 'main', label: 'main' },
      { value: 'dev', label: 'Development' },
    ]);
  });

  test('an omp.ask form with malformed control scalars yields empty strings instead of dropping the field', async () => {
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(questionRequested('ses_1', 'q_1', {
      type: 'omp.ask', form: true,
      questions: [
        { id: 'branch', question: 42, header: {}, context: null, options: 'not-an-array' },
      ],
    }));
    await settle();
    const [body] = h.bodies();
    expect(body.content.ask.fields).toEqual([
      { key: 'branch', type: 'string', title: '', description: null, required: true },
    ]);
  });

  test('approval details with mistyped scalar fields fall back the way the raw reads did', async () => {
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(approvalRequested('ses_1', 'perm_1', {
      commandSummary: 'the summary',
      details: { command: '', reason: 42, options: ['--force', 5, '--force', ''] },
    }));
    await settle();
    h.fireTimers();
    await settle();
    const permission = h.bodies().find((body) => body.event.type === 'permission-asked');
    expect(permission.content.action).toBe('bash_command');
    expect(permission.content.resources).toEqual(['--force', '']);
    expect(permission.content.message).toBe('the summary');
  });

  test('approval details with a path but an empty command advertise the path', async () => {
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(approvalRequested('ses_1', 'perm_1', {
      details: { command: '', path: '/tmp/x', reason: '' },
    }));
    await settle();
    h.fireTimers();
    await settle();
    const permission = h.bodies().find((body) => body.event.type === 'permission-asked');
    expect(permission.content.resources).toEqual(['/tmp/x']);
    expect(permission.content.message).toBe('rm -rf dist');
  });

  test('a question whose schema is not an omp.ask form announces an empty form', async () => {
    const h = harness({ catalog: [reader()], sessions: { ses_1: snap() } });
    h.runtime.processCanonicalEvent(questionRequested('ses_1', 'q_1', { type: 'plan-review', title: 'T' }));
    await settle();
    const [body] = h.bodies();
    expect(body.content.ask).toEqual({ kind: 'form', id: 'q_1', title: 'Which branch?', fields: [] });
  });
});
