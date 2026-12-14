import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNotificationTriggerRuntime } from './runtime.js';
import { createNotificationTemplateRuntime } from './template-runtime.js';
import { prepareNotificationLastMessage } from './message.js';
import { event, message, runtimeSession, scope, snapshot, turn } from '../event-stream/canonical-test-fixtures.js';

const disposers = [];
afterEach(() => { for (const stop of disposers.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllEnvs?.(); });
const fixture = (settings = {}, overrides = {}) => {
  const web = []; const native = []; const ui = []; const desktop = [];
  const records = [message({ parts: [{ type: 'text', partId: 't', content: 'Final answer in /private/workspace; Authorization: Bearer secret' }] })];
  const sessionService = {
    open: async () => snapshot(records, [turn()], { title: 'Host session' }),
    history: async () => { throw new Error('not expected'); },
    list: async () => ({ items: [{ ...runtimeSession(), metadata: null, metadataRevision: '0', archiveRevision: '0' }], errors: {} }),
  };
  const readSettingsFromDisk = async () => ({ nativeNotificationsEnabled: true, notificationMode: 'always', projects: [], ...settings });
  const template = createNotificationTemplateRuntime({ sessionService, resolveSessionScope: async () => scope,
    readSettingsFromDisk, resolveGitBinaryForSpawn: () => 'git', checkDirectory: async () => 'missing' });
  const runtime = createNotificationTriggerRuntime({ sessionService, resolveSessionScope: async () => scope,
    readSettingsFromDisk, ...template, prepareNotificationLastMessage,
    emitDesktopNotification: (payload) => { desktop.push(payload); return true; }, broadcastUiNotification: (payload) => ui.push(payload),
    sendPushToAllUiSessions: (payload) => web.push(payload), sendApnsToAllUiSessions: (payload) => native.push(payload), ...overrides });
  disposers.push(runtime.stop);
  return { runtime, sessionService, web, native, ui, desktop };
};
const terminal = (sequence = 1, type = 'run.completed') => event(sequence, { type, runId: 'run', finishedAt: 2, ...(type === 'run.failed' ? { error: 'Authorization: Bearer secret /private/workspace/error-path' } : {}) });
const approval = (sequence, type = 'approval.requested') => event(sequence, { type,
  approval: { approvalId: 'approval', sessionId: 'session', turnId: 'turn', toolCallId: 'call', epoch: 'epoch', workerGeneration: 'generation',
    version: type.endsWith('resolved') ? '2' : '1', toolName: 'bash', actionType: 'bash_command', commandSummary: 'Read /private/workspace/image.png', details: {},
    status: type.endsWith('resolved') ? 'approved' : 'pending', requestedAt: 1,
    ...(type.endsWith('resolved') ? { resolvedAt: 2, resolution: { decision: 'approve' } } : {}) } });

describe('canonical notification triggers', () => {
  it('wires persistent tags into native badge counts and clears restored session notifications', async () => {
    let saved = { version: 1, tags: [] };
    const store = { read: async () => saved, write: async (state) => { saved = structuredClone(state); } };
    const first = fixture({}, { openPushTagsStore: store });
    await first.runtime.processCanonicalEvent(terminal(), scope);
    expect(saved.tags).toHaveLength(1);
    const clearApnsNotifications = vi.fn(async () => {});
    const restored = fixture({}, { openPushTagsStore: store, clearApnsNotifications });
    await restored.runtime.clearSessionPushNotifications('session');
    expect(clearApnsNotifications.mock.calls[0][0].tags).toHaveLength(1);
    expect(clearApnsNotifications.mock.calls[0][0].tags[0]).toMatch(/^ready-session@\d+$/);
    expect(clearApnsNotifications.mock.calls[0][0].badge).toBe(0);
    expect(saved.tags).toEqual([]);
    await restored.runtime.clearSessionPushNotifications('session');
    expect(clearApnsNotifications).toHaveBeenCalledTimes(1);
  });
  it('announces only an outer run completion, not a cancelled run or historical records', async () => {
    const f = fixture();
    await f.runtime.processCanonicalEvent(event(1, { type: 'run.cancelled', runId: 'run', finishedAt: 2 }), scope);
    await f.runtime.processCanonicalEvent(event(2, { type: 'turn.completed', turnId: 'turn', runId: 'run' }), scope);
    expect(f.web).toEqual([]);
    await f.runtime.processCanonicalEvent(terminal(3), scope);
    expect(f.ui).toHaveLength(1); expect(f.web).toHaveLength(1); expect(f.native[0].badge).toBe(1);
    expect(f.ui[0]).toMatchObject({ sessionId: 'session', workspaceId: 'workspace', kind: 'ready' });
    expect(JSON.stringify([...f.ui, ...f.web])).not.toContain('/private/');
  });
  it('suppresses active-goal turn alerts and sends one OMP completion alert', async () => {
    const f = fixture();
    const snapshotWithMode = (currentMode) => snapshot([], [], { mode: currentMode });
    let mode = { kind: 'goal', status: 'active', objective: 'Ship it', tokenBudget: null, tokensUsed: 0 };
    f.sessionService.open = async () => snapshotWithMode(mode);
    await f.runtime.processCanonicalEvent(terminal(), scope);
    expect(f.web).toEqual([]);
    mode = { ...mode, status: 'complete' };
    await f.runtime.processCanonicalEvent({ type: 'session.updated', sessionId: 'session', epoch: 'epoch', sequence: '2', timestamp: 2, mode }, scope);
    await f.runtime.processCanonicalEvent(terminal(3), scope);
    expect(f.web).toHaveLength(1);
    expect(f.web[0].data.type).toBe('goal_complete');
    await f.runtime.processCanonicalEvent(terminal(4), scope);
    expect(f.web).toHaveLength(2);
    expect(f.web[1].data.type).toBe('ready');
    expect(f.ui).toHaveLength(2);
    expect(f.native).toHaveLength(2);
    expect(f.desktop).toHaveLength(2);
  });
  it('announces a budget-limited goal once without an ordinary ready alert', async () => {
    const f = fixture();
    let mode = { kind: 'goal', status: 'active', objective: 'Ship it', tokenBudget: 12000, tokensUsed: 12000 };
    f.sessionService.open = async () => snapshot([], [], { mode });
    await f.runtime.processCanonicalEvent(terminal(), scope);
    expect(f.web).toEqual([]);
    mode = { ...mode, status: 'budget-limited' };
    await f.runtime.processCanonicalEvent(terminal(2), scope);
    expect(f.web).toHaveLength(1);
    expect(f.web[0].data.type).toBe('goal_budget');
    await f.runtime.processCanonicalEvent(terminal(3), scope);
    expect(f.web).toHaveLength(2);
    expect(f.web[1].data.type).toBe('ready');
  });

  it('preserves template text, redacts credentials/private cwd and suppresses repeat terminal alerts', async () => {
    const f = fixture({ notificationTemplates: { completion: { title: '{session_name}', message: '{last_message} {worktree}' } } });
    await f.runtime.processCanonicalEvent(terminal(), scope); await f.runtime.processCanonicalEvent(terminal(2), scope);
    expect(f.web).toHaveLength(1); expect(f.web[0].title).toBe('Host session');
    expect(f.web[0].body).toContain('Final answer'); expect(f.web[0].body).not.toContain('secret');
    expect(f.web[0].body).not.toContain(scope.cwd); expect(f.web[0].body).toContain('[redacted]');
  });

  it('retains focused-client routing, badge reset and per-channel failure isolation', async () => {
    const f = fixture({}, { isAnyInteractiveClientVisible: () => true, sendPushToAllUiSessions: async () => { throw new Error('push failure'); } });
    await f.runtime.processCanonicalEvent(terminal(), scope);
    expect(f.ui).toHaveLength(1); expect(f.native).toEqual([]);
    f.runtime.clearPendingPushBadge();
  });

  it('suppresses completion while a live child works or its activity is unavailable', async () => {
    const f = fixture();
    const child = { ...runtimeSession({ sessionId: 'child', parentSessionId: 'session', runtimeStatus: 'running', activeRunId: 'child-run' }), metadata: null, metadataRevision: '0', archiveRevision: '0' };
    f.sessionService.list = async () => ({ items: [child], errors: {} });
    await f.runtime.processCanonicalEvent(terminal(), scope); expect(f.web).toEqual([]);
    f.sessionService.list = async () => ({ items: [], errors: { child: 'SERVICE_UNAVAILABLE' } });
    await f.runtime.processCanonicalEvent(terminal(2), scope); expect(f.web).toEqual([]);
    f.sessionService.list = async () => ({ items: [{ ...runtimeSession(), metadata: null, metadataRevision: '0', archiveRevision: '0' }], errors: {} });
    await f.runtime.processCanonicalEvent(terminal(3), scope); expect(f.web).toHaveLength(1);
  });

  it('cancels approval debounce on authoritative resolution and suppresses auto-accepted approvals', async () => {
    vi.useFakeTimers(); const f = fixture();
    await f.runtime.processCanonicalEvent(approval(1), scope);
    await f.runtime.processCanonicalEvent(approval(2, 'approval.resolved'), scope);
    await vi.advanceTimersByTimeAsync(500); expect(f.web).toEqual([]);
    const auto = fixture({}, { getIsSessionAutoAccepting: async () => true });
    await auto.runtime.processCanonicalEvent(approval(1), scope); await vi.advanceTimersByTimeAsync(500);
    expect(auto.web).toEqual([]);
  });

  it('sends a canonical question once and clears pending timers on invalidation/stop', async () => {
    vi.useFakeTimers(); const f = fixture();
    const question = event(1, { type: 'question.requested', question: { questionId: 'question', sessionId: 'session', turnId: 'turn', prompt: 'Choose next action',
      status: 'pending', version: '1', epoch: 'epoch', workerGeneration: 'generation', requestedAt: 1 } });
    await f.runtime.processCanonicalEvent(question, scope); await f.runtime.processCanonicalEvent(question, scope);
    await vi.advanceTimersByTimeAsync(500); expect(f.web).toHaveLength(1); expect(f.web[0].body).toBe('Choose next action');
    await f.runtime.processCanonicalEvent(approval(2), scope); f.runtime.invalidateSession('session');
    await vi.advanceTimersByTimeAsync(500); expect(f.web).toHaveLength(1);
  });

  it('keeps failed-run private error details out of generic public alerts', async () => {
    const f = fixture(); await f.runtime.processCanonicalEvent(terminal(1, 'run.failed'), scope);
    expect(f.web[0].data.type).toBe('error');
    expect(JSON.stringify(f.web)).not.toContain('/private/workspace/error-path');
    expect(f.web[0].body).toContain('[redacted]/error-path');
    expect(f.native[0].sealed.body).toContain('Error: ');
    expect(f.native[0].sealed.body).toContain('[redacted]/error-path');
    expect(JSON.stringify(f.web)).not.toContain('secret');
  });

  it('writes localized default text and seals the detail for a phone', async () => {
    const f = fixture({ locale: 'zh-CN' });
    await f.runtime.processCanonicalEvent(terminal(), scope);
    expect(f.web[0].title).toBe('Agent 已完成');
    expect(f.web[0].body).toBe('Assistant 已完成任务');
    expect(f.native[0].sealed).toEqual({ title: 'Host session', body: 'Final answer in [redacted]; Authorization=[redacted] [redacted]' });
    expect(f.native[0].body).toBe('Host session');
  });

  it('notifies in the system language when the stored locale is retired', async () => {
    const previous = { LC_ALL: process.env.LC_ALL, LC_MESSAGES: process.env.LC_MESSAGES, LANG: process.env.LANG };
    process.env.LC_ALL = 'zh_CN.UTF-8';
    delete process.env.LC_MESSAGES;
    delete process.env.LANG;
    try {
      const f = fixture({ locale: 'de' });
      await f.runtime.processCanonicalEvent(terminal(), scope);
      expect(f.web[0].title).toBe('Agent 已完成');
      expect(f.web[0].body).toBe('Assistant 已完成任务');
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    const english = fixture({ locale: 'de' });
    delete process.env.LC_ALL;
    await english.runtime.processCanonicalEvent(terminal(), scope);
    expect(english.web[0].title).toBe('Agent is ready');
  });

  it('completes an empty custom template field with the language default', async () => {
    const f = fixture({ locale: 'zh-CN', notificationTemplates: { completion: { title: '', message: '' } } });
    await f.runtime.processCanonicalEvent(terminal(), scope);
    expect(f.web[0].title).toBe('Agent 已完成');
    expect(f.web[0].body).toBe('Assistant 已完成任务');
  });

  it('prefixes what a permission wants to do, redacted, in the sealed phone text', async () => {
    vi.useFakeTimers(); const f = fixture();
    await f.runtime.processCanonicalEvent(approval(1), scope);
    await vi.advanceTimersByTimeAsync(500);
    expect(f.native[0].sealed.body).toBe('Wants to run: Read [redacted]/image.png');
    expect(f.native[0].sealed.body).not.toContain('/private/workspace');
  });

});

describe('reply notification scope', () => {
  it('targets the completing run, even when a later reply is already visible', async () => {
    const f = fixture({ notificationTemplates: { completion: { title: 'Done', message: '{last_message}' } } });
    f.sessionService.open = async () => snapshot([
      message({ messageId: 'reply-a', parts: [{ type: 'text', partId: 'a', content: 'First reply' }] }),
      message({ messageId: 'reply-b', turnId: 'later', parts: [{ type: 'text', partId: 'b', content: 'Later reply' }] }),
    ], [
      turn({ assistantMessageIds: ['reply-a'] }),
      turn({ turnId: 'later', runId: 'other', assistantMessageIds: ['reply-b'] }),
    ]);
    await f.runtime.processCanonicalEvent(terminal(), scope);
    for (const target of [f.desktop[0], f.ui[0]]) {
      expect(target).toMatchObject({ sessionId: 'session', messageId: 'reply-a', body: 'First reply' });
    }
    expect(f.web[0].data).toMatchObject({ url: '/?session=session&message=reply-a', messageId: 'reply-a' });
    expect(JSON.stringify(f.native)).not.toContain('reply-a');
  });

  it('does not fall back to another run or another host epoch', async () => {
    const f = fixture();
    f.sessionService.open = async () => snapshot([message()], [turn({ runId: 'older' })]);
    await f.runtime.processCanonicalEvent(terminal(), scope);
    expect(f.desktop[0]).not.toHaveProperty('messageId');
    expect(f.web[0].data.url).toBe('/?session=session');
    const stale = fixture();
    stale.sessionService.open = async () => snapshot([message()], [turn()], { epoch: 'stale' });
    await stale.runtime.processCanonicalEvent(terminal(), scope);
    expect(stale.desktop).toEqual([]);
  });
});
