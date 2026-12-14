import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { SessionJournal } from '../../../../agent-service/src/projection/journal.ts';
import { createOhPiChamberControlService } from './service.js';
import { registerOhPiChamberControlRoutes } from './routes.js';
import { createPrWatchRuntime } from '../pr-watch/runtime.js';
import { parsePullRequestUrl } from '../pr-watch/wake-events.js';
import { trackedItemKey } from '../tracked-items/items.js';
import { createUploadStore } from '../browser-control/uploads.js';

const scopeForWorkspace = {
  projectId: 'project-1',
  hostProjectId: 'host-project-1',
  workspaceId: 'workspace-1',
  cwd: '/repo/app',
  agentDirectory: '/repo/.omp/agents',
  agentDirectoryId: 'agent-directory-1',
};
const otherScope = { ...scopeForWorkspace, workspaceId: 'workspace-2', cwd: '/repo/other' };

const createHarness = (settings = {
  agentControlToolEnabled: true,
  agentWebToolEnabled: true,
  agentNotifyToolEnabled: true,
  agentRenderToolEnabled: true,
  agentWorkflowToolEnabled: true,
}, overrides = {}) => {
  const created = [];
  const sent = [];
  const forked = [];
  const goalControls = [];
  const callOrder = [];
  const requests = [];
  const sessionScopes = new Map([
    ['session-1', { rootSessionId: 'session-1', ...scopeForWorkspace }],
  ]);
  const sessionService = {
    create: async (payload) => {
      created.push(payload);
      return { session: { sessionId: 'session-new', projectId: payload.projectId, workspaceId: payload.workspaceId } };
    },
    send: async (sessionId, payload) => {
      callOrder.push('send');
      sent.push({ sessionId, payload });
      return { run: { runId: `run-${sent.length}`, sessionId } };
    },
    control: async (sessionId, operation) => { callOrder.push('goal'); goalControls.push({ sessionId, operation }); return { type: 'goal', mode: { kind: 'goal', status: 'active', objective: operation.objective, tokenBudget: operation.tokenBudget, tokensUsed: 0 } }; },
    fork: async (sessionId, payload) => {
      forked.push({ sessionId, payload });
      return { session: { sessionId: 'session-forked', projectId: 'project-1', workspaceId: 'workspace-1' } };
    },
    open: async (sessionId) => ({ session: { sessionId, runtimeStatus: 'idle' } }),
    getMetadata: async (sessionId) => ({ sessionId, revision: '0', metadata: null }),
    history: async () => ({ turns: [], messages: [] }),
    list: async () => ({ items: [], errors: {} }),
  };
  const service = {
    request: async (pathname) => {
      requests.push(pathname);
      if (pathname.endsWith('/models')) return Response.json({ workspaceId: 'workspace-1', revision: '1', models: [{ modelId: 'model-1' }] });
      if (pathname.endsWith('/providers')) return Response.json({ workspaceId: 'workspace-1', revision: '1', providers: [{ providerId: 'provider-1' }] });
      if (pathname.includes('/images/generate')) return Response.json({
        model: { providerId: 'openrouter', modelId: 'openai/gpt-image-2' },
        images: [{ data: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'), mimeType: 'image/png' }],
      });
      return Response.json({});
    },
  };
  const control = createOhPiChamberControlService({
    readSettingsFromDiskMigrated: async () => settings,
    service,
    sessionService,
    resolveSessionScope: async (sessionId) => sessionScopes.get(sessionId) ?? null,
    resolveWorkspaceScope: async (workspaceId) => workspaceId === 'workspace-1' ? scopeForWorkspace : workspaceId === 'workspace-2' ? otherScope : null,
    listWorkspaceScopes: async () => ({ items: [{ workspaceId: 'workspace-1' }, { workspaceId: 'workspace-2' }], errors: {} }),
    listProjects: async () => ({ items: [{ projectId: 'project-1', name: 'App', workspaceIds: ['workspace-1'] }], errors: {} }),
    scheduledTaskService: {
      status: async () => ({ enabledScheduledTasksCount: 0 }),
      resolveProjectID: async ({ projectId }) => projectId,
      list: async () => [],
      upsert: async () => ({ task: {}, created: true }),
      run: async () => ({}),
      remove: async () => [],
      setEnabled: async () => ({ enabled: true }),
    },
    ...overrides,
  });
  return { control, created, sent, forked, goalControls, callOrder, requests, sessionService };
};

describe('OhPiChamber control service canonical consumers', () => {
  it('dispatches scoped usage.read only through its own Host tool and current setting', async () => {
    const scopes = [];
    const quota = { listUsagePageProviders: () => [], listConfiguredQuotaProviders: async () => [], fetchQuotaForProvider: async () => ({}) };
    const { control } = createHarness({ agentUsageToolEnabled: true }, { loadQuota: async (scope) => { scopes.push(scope); return quota; } });
    const scope = { ...scopeForWorkspace, rootSessionId: 'session-1' };
    const request = { toolName: 'ohpichamber_usage', sessionId: 'session-1', action: 'usage.read', input: {} };
    expect(await control.invokeHostAction(scope, request)).toEqual({ ok: true, value: { providers: [], notConfigured: [] } });
    expect(scopes).toEqual([{ rootSessionId: 'session-1', ...scopeForWorkspace }]);
    expect(await control.invokeHostAction(scope, { ...request, toolName: 'notify' })).toMatchObject({ ok: false, status: 400 });
    const disabled = createHarness({ agentUsageToolEnabled: false }, { loadQuota: async () => { throw new Error('Must not load quota'); } });
    await expect(disabled.control.execute('usage.read', {}, undefined, { contextSessionId: 'session-1' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(createHarness().control.execute('usage.read', {}, undefined, { contextSessionId: 'session-1' })).rejects.toMatchObject({ statusCode: 503 });
  });

  it('carries the notification failure detail and status into the control error', async () => {
    const { control } = createHarness({}, {
      notifyUser: async () => ({ status: 429, problem: { detail: 'too many notifications' } }),
    });
    await expect(control.execute('notify.send', { body: 'tick' }, undefined, { contextSessionId: 'session-1' }))
      .rejects.toMatchObject({ statusCode: 429, message: 'too many notifications' });
    const disabled = createHarness({}, { notifyUser: async () => ({ status: 403, problem: { detail: 'The notify tool is turned off in OhPiChamber settings' } }) });
    await expect(disabled.control.execute('notify.send', { body: 'tick' }, undefined, { contextSessionId: 'session-1' }))
      .rejects.toMatchObject({ statusCode: 403, message: 'The notify tool is turned off in OhPiChamber settings' });
    const delivered = createHarness({}, { notifyUser: async () => ({ status: 200, body: { delivered: true } }) });
    expect(await delivered.control.execute('notify.send', { body: 'tick' }, undefined, { contextSessionId: 'session-1' })).toEqual({ delivered: true });
  });

  it('tracks and marks done using Canonical eligibility and queued Host metadata patches', async () => {
    const patches = [];
    const { control, sessionService } = createHarness({}, {
      now: () => 100,
      updateSessionMetadata: async (id, decide, options) => { patches.push({ id, patch: decide({}), options }); return { changed: true }; },
    });
    sessionService.open = async () => ({ session: { sessionId: 'session-1', rootSessionId: 'session-1', title: 'Work' } });
    expect(await control.execute('session.track', {}, undefined, { contextSessionId: 'session-1' })).toMatchObject({ sessionId: 'session-1', inWork: true, changed: true });
    expect(await control.execute('session.markDone', { sessionId: 'session-1' })).toMatchObject({ sessionId: 'session-1', inWork: false });
    expect(patches).toEqual([
      { id: 'session-1', options: { directory: '/repo/app' }, patch: { ohpichamber: { work: { state: 'open', openedAt: 100, openedBy: 'user', doneAt: null, suggestDoneAt: null } } } },
      { id: 'session-1', options: { directory: '/repo/app' }, patch: { ohpichamber: { work: { state: 'done', doneAt: 100, suggestDoneAt: null } } } },
    ]);
  });

  it.each([
    ['pinned worktree', {}, { isWorktreePinned: async () => true }, 409],
    ['pinned session', { isPinned: true }, {}, 409],
    ['Host pin stamp', { ohpichamber: { pinned: { at: 1 } } }, {}, 409],
    ['review', { ohpichamber: { kind: 'review' } }, {}, 400],
    ['btw', { ohpichamber: { kind: 'btw' } }, {}, 400],
    ['scheduled', { ohpichamber: { kind: 'scheduled' } }, {}, 400],
    ['archived', {}, { archiveStore: { archivedAt: async () => 5 } }, 409],
    ['managed chat', {}, { chatRoots: ['/repo'] }, 400],
  ])('refuses tracking a %s but allows marking it done', async (_label, metadata, overrides, statusCode) => {
    let writes = 0;
    const { control, sessionService } = createHarness({}, { ...overrides, updateSessionMetadata: async () => { writes += 1; return { changed: true }; } });
    sessionService.open = async () => ({ session: { sessionId: 'session-1', rootSessionId: 'session-1' } });
    sessionService.getMetadata = async () => ({ metadata });
    await expect(control.execute('session.track', { sessionId: 'session-1' })).rejects.toMatchObject({ statusCode });
    expect(writes).toBe(0);
    await expect(control.execute('session.markDone', { sessionId: 'session-1' })).resolves.toMatchObject({ inWork: false });
    expect(writes).toBe(1);
  });

  it('tracks a pinned session once the user allows pinned ones in work', async () => {
    const patches = [];
    const settings = { agentControlToolEnabled: true, sessionWorkIncludesPinned: true };
    const { control, sessionService } = createHarness(settings, {
      now: () => 100,
      isWorktreePinned: async () => true,
      updateSessionMetadata: async (id, decide) => { patches.push(decide({ ohpichamber: { pinned: { at: 1 } } })); return { changed: true }; },
    });
    sessionService.open = async () => ({ session: { sessionId: 'session-1', rootSessionId: 'session-1' } });
    sessionService.getMetadata = async () => ({ metadata: { ohpichamber: { pinned: { at: 1 } } } });
    await expect(control.execute('session.track', { sessionId: 'session-1' })).resolves.toMatchObject({ sessionId: 'session-1', inWork: true, changed: true });
    expect(patches).toEqual([{ ohpichamber: { work: { state: 'open', openedAt: 100, openedBy: 'user', doneAt: null, suggestDoneAt: null } } }]);
  });

  it('refuses missing, child, out-of-scope and unreadable sessions before any work write', async () => {
    const { control, sessionService } = createHarness({}, { updateSessionMetadata: async () => { throw new Error('Unexpected write'); } });
    await expect(control.execute('session.track')).rejects.toMatchObject({ statusCode: 400 });
    sessionService.open = async () => ({ session: { sessionId: 'session-1', rootSessionId: 'parent' } });
    await expect(control.execute('session.track', { sessionId: 'session-1' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(control.execute('session.track', { sessionId: 'session-1', workspaceId: 'workspace-2' })).rejects.toMatchObject({ statusCode: 403 });
    sessionService.getMetadata = async () => { throw new Error('Metadata unreadable'); };
    await expect(control.execute('session.track', { sessionId: 'session-1' })).rejects.toThrow('Metadata unreadable');
    const disabled = createHarness({ sessionWorkEnabled: false }, { updateSessionMetadata: async () => ({ changed: true }) });
    await expect(disabled.control.execute('session.track', { sessionId: 'session-1' })).rejects.toMatchObject({ statusCode: 409 });
    await expect(createHarness().control.execute('session.track', { sessionId: 'session-1' })).rejects.toMatchObject({ statusCode: 503 });
  });
  it('refuses public secret authority and runs only the scoped worker call with private card answers', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'secret-control-'));
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace, cwd: directory };
    const waiting = Promise.withResolvers();
    const changes = [];
    const { control, requests } = createHarness(undefined, {
      resolveSessionScope: async () => scope,
      onPageWaitChange: change => { changes.push(change); if (change.type === 'waiting') waiting.resolve(); },
    });
    const app = express();
    registerOhPiChamberControlRoutes(app, { controlService: control });
    const input = {
      program: process.execPath, args: ['-e', 'console.log(process.env.TOKEN)'],
      reason: 'Sign in', inputs: [{ env: 'TOKEN', label: 'Token' }],
      authorized: true, sessionId: 'session-1', callId: 'call-secret',
    };
    try {
      await request(app).post('/api/ohpichamber/control').send({
        action: 'secret.run', input, authorized: true,
        contextSessionId: 'session-1', contextCallId: 'call-secret',
      }).expect(403);
      await expect(control.execute('secret.run', input, directory, { authorized: true })).rejects.toMatchObject({ statusCode: 403 });
      expect(changes).toEqual([]);
      const invocation = { toolName: 'ohpichamber_secret', action: 'secret.run', input, sessionId: 'session-1', toolCallId: 'call-secret' };
      await expect(control.invokeHostAction({ ...scope, workspaceId: 'other' }, invocation)).resolves.toMatchObject({ ok: false, status: 403 });
      const pending = control.invokeHostAction(scope, invocation);
      await waiting.promise;
      const fields = await request(app).get('/api/ohpichamber/secret/fields').query({ sessionId: 'session-1', callId: 'call-secret' }).expect(200);
      expect(fields.body).toEqual({ fields: ['TOKEN'], reused: [] });
      expect(fields.headers['cache-control']).toBe('no-store');
      const malformed = await request(app).post('/api/ohpichamber/secret/answer').set('Content-Type', 'application/json').send('{"values":"private-value"').expect(400);
      expect(JSON.stringify(malformed.body)).not.toContain('private-value');
      await request(app).post('/api/ohpichamber/secret/answer').send({ sessionId: 'other', callId: 'call-secret', values: { TOKEN: 'private-value' } }).expect(404);
      const answer = await request(app).post('/api/ohpichamber/secret/answer').send({ sessionId: 'session-1', callId: 'call-secret', values: { TOKEN: 'private-value' }, remember: ['TOKEN'] }).expect(200);
      const result = await pending;
      expect(result).toMatchObject({ ok: true, value: { stdout: '[secret:TOKEN]\n', remembered: ['TOKEN'] } });
      expect(JSON.stringify([result, answer.body, changes])).not.toContain('private-value');
      expect(await fs.readdir(directory)).toEqual([]);
      expect(requests).toEqual([]);
      await request(app).get('/api/ohpichamber/secret/fields').query({ sessionId: 'session-1', callId: 'call-secret' }).expect(404);
      await expect(control.invokeHostAction(scope, { ...invocation, action: 'secret.forget', input: {} })).resolves.toMatchObject({ ok: true, value: { forgotten: 1 } });
      await request(app).post('/api/ohpichamber/control').send({ action: 'secret.request', input: { label: 'Token', reason: 'Sign in' } }).expect(403);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('reads opted-in terminal output only within the captured workspace and hides Host directory fields', async () => {
    const runtime = {
      listTerminals: vi.fn(() => [{ sessionId: 'terminal-1', cwd: scopeForWorkspace.cwd, status: 'running' }]),
      readTerminal: vi.fn(() => ({ sessionId: 'terminal-1', cwd: scopeForWorkspace.cwd, text: `output in ${scopeForWorkspace.cwd}`, status: 'running' })),
    };
    const { control } = createHarness({ agentTerminalToolEnabled: true }, { getTerminalRuntime: () => runtime });
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const invoke = (action, input = {}) => control.invokeHostAction(scope, { sessionId: 'session-1', toolName: 'ohpichamber', action, input });
    const listed = await invoke('terminal.list');
    expect(listed).toMatchObject({ ok: true, value: { terminals: [{ sessionId: 'terminal-1', directory: '.' }] } });
    const read = await invoke('terminal.read', { sessionId: 'terminal-1' });
    expect(read.ok).toBe(true);
    expect(JSON.stringify(read)).not.toContain(scopeForWorkspace.cwd);
    expect(read.value.cwd).toBeUndefined();
    await expect(invoke('terminal.list', { workspaceId: 'workspace-2' })).resolves.toMatchObject({ ok: false, status: 403 });
    runtime.listTerminals.mockReturnValue([]);
    runtime.readTerminal.mockClear();
    await expect(invoke('terminal.read', { sessionId: 'foreign' })).resolves.toMatchObject({ ok: false, status: 404 });
    expect(runtime.readTerminal).not.toHaveBeenCalled();
    await expect(invoke('terminal.list')).resolves.toMatchObject({ ok: true, value: { terminals: [] } });
  });

  it('keeps terminal reads off by default and reports an unavailable panel explicitly', async () => {
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const call = { sessionId: 'session-1', toolName: 'ohpichamber', action: 'terminal.list', input: {} };
    await expect(createHarness().control.invokeHostAction(scope, call)).resolves.toMatchObject({ ok: false, status: 403 });
    await expect(createHarness({ agentTerminalToolEnabled: true }).control.invokeHostAction(scope, call)).resolves.toMatchObject({ ok: false, status: 503 });
  });

  it('refuses project actions at the Host dispatch boundary while the setting is off', async () => {
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const projectActions = {
      readSettings: async () => ({ agentActionsToolEnabled: true, projects: [{ id: 'project-1', path: '/repo/app' }] }),
      projectPathFor: async () => '/repo/app',
      readProjectSetup: async () => ({ projectActions: [{ id: 'dev', name: 'Dev', command: 'bun run dev' }], trust: { trusted: true } }),
    };
    const invoke = (control) => control.invokeHostAction(scope, { sessionId: 'session-1', toolName: 'ohpichamber_actions', action: 'actions.list', input: {} });
    // The disabled refusal comes from the boundary before scope resolution,
    // so the executor never runs — even though its own dependency settings
    // would allow the call.
    const disabled = createHarness({}, { projectActions, getTerminalRuntime: () => null });
    await expect(invoke(disabled.control)).resolves.toMatchObject({ ok: false, status: 403, detail: expect.stringContaining('turned off') });
    const disabledExplicit = createHarness({ agentActionsToolEnabled: false }, { projectActions, getTerminalRuntime: () => null });
    await expect(invoke(disabledExplicit.control)).resolves.toMatchObject({ ok: false, status: 403 });
    // Enabled at the boundary: dispatch reaches the executor, which answers
    // 503 here because no terminal runtime is wired in this harness.
    const enabled = createHarness({ agentActionsToolEnabled: true }, { projectActions, getTerminalRuntime: () => null });
    await expect(invoke(enabled.control)).resolves.toMatchObject({ ok: false, status: 503 });
  });
  it('gates schedule actions on the schedule tool setting, on by default', async () => {
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const invoke = (control, action) => control.invokeHostAction(scope, { sessionId: 'session-1', toolName: 'ohpichamber', action, input: {} });
    const disabled = createHarness({ agentScheduleToolEnabled: false });
    await expect(invoke(disabled.control, 'schedule.list')).resolves.toMatchObject({ ok: false, status: 403 });
    // `schedule.status` is not agent-exposed, so the internal executor path checks the same gate.
    await expect(disabled.control.execute('schedule.status', {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(disabled.control.execute('schedule.list', {}, '/repo/app', { contextSessionId: 'session-1' })).rejects.toMatchObject({ statusCode: 403 });
    const enabled = createHarness({ agentScheduleToolEnabled: true });
    await expect(invoke(enabled.control, 'schedule.list')).resolves.toMatchObject({ ok: true });
    await expect(enabled.control.execute('schedule.status', {})).resolves.toEqual({ enabledScheduledTasksCount: 0 });
    const defaulted = createHarness();
    await expect(invoke(defaulted.control, 'schedule.list')).resolves.toMatchObject({ ok: true });
    await expect(defaulted.control.execute('schedule.status', {})).resolves.toEqual({ enabledScheduledTasksCount: 0 });
  });

  it('reads complete and most-recent messages through the canonical paginated journal across workspaces', async () => {
    const sessionId = 'session-other';
    const turns = Array.from({ length: 205 }, (_, index) => ({
      turnId: `turn-${index}`, runId: `run-${index}`, sessionId, status: 'completed',
      userMessageId: `message-${index}`, assistantMessageIds: [], startedAt: index + 1, finishedAt: index + 1,
    }));
    const messages = turns.map((turn, index) => ({
      messageId: turn.userMessageId, sessionId, turnId: turn.turnId, role: 'user', createdAt: index + 1,
      parts: [{ type: 'text', partId: `part-${index}`, content: `message ${index}` }],
    }));
    const journal = new SessionJournal({ sessionId, projectId: 'project-1', workspaceId: 'workspace-2', displayPath: '.', rootSessionId: sessionId }, {
      createdAt: 1, updatedAt: 205, branch: { branchId: 'branch-1', branchVersion: '1', leafMessageId: 'message-204' }, turns, messages,
    });
    const { control } = createHarness(undefined, {
      resolveSessionScope: async (id) => id === 'session-1' ? { rootSessionId: id, ...scopeForWorkspace } : id === sessionId ? { rootSessionId: id, ...otherScope } : null,
      sessionService: {
        open: async () => ({ session: { runtimeStatus: 'idle' } }),
        history: async (id, query) => {
          const params = new URLSearchParams(query);
          const page = { sessionId: id, limit: Number(params.get('limit')) };
          if (params.has('cursor')) page.cursor = params.get('cursor');
          return journal.history(page);
        },
      },
    });
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const invoke = (input) => control.invokeHostAction(scope, { sessionId: 'session-1', toolName: 'ohpichamber', action: 'session.messages', input: { sessionId, ...input } });
    const all = await invoke({ all: true });
    expect(all.ok).toBe(true);
    expect(all.value.messages.map((message) => message.text)).toEqual(messages.map((message) => message.parts[0].content));
    const last = await invoke({ limit: 2 });
    expect(last.ok).toBe(true);
    expect(last.value.messages.map((message) => message.text)).toEqual(['message 203', 'message 204']);
    await expect(invoke({ workspaceId: 'workspace-1' })).resolves.toMatchObject({ ok: false, status: 403 });
  });

  it('creates a scoped session and dispatches a canonical prompt without private path fields', async () => {
    const { control, created, sent } = createHarness();

    const result = await control.execute('session.create', {
      title: 'Migration', model: 'provider-1/model-1', agent: 'build', prompt: '  Start work  ',
    }, '/repo/app');

    expect(created).toEqual([{
      projectId: 'project-1',
      workspaceId: 'workspace-1',
      options: { providerId: 'provider-1', modelId: 'model-1', agentId: 'build', variant: null, reasoningEffort: null },
      title: 'Migration',
    }]);
    expect(sent).toEqual([{
      sessionId: 'session-new',
      payload: {
        input: { text: 'Start work', attachments: [], context: [] },
        options: { providerId: 'provider-1', modelId: 'model-1', agentId: 'build', variant: null, reasoningEffort: null },
      },
    }]);
    expect(result).toMatchObject({ sessionId: 'session-new', promptDispatched: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].sessionId).toBe('session-new');
  });
  it('creates native goals before CLI create, send and fork prompts', async () => {
    const h = createHarness({
      agentControlToolEnabled: true, agentWebToolEnabled: true,
      agentNotifyToolEnabled: true, sessionGoalDefaultBudgetEnabled: true, sessionGoalDefaultBudget: 5000
    });
    const created = await h.control.execute('session.create', {
      model: 'provider-1/model-1', prompt: 'Create objective', goal: true,
    }, '/repo/app');
    expect(created).toMatchObject({ goalEnabled: true, goalTokenBudget: 5000, promptDispatched: true });
    expect(h.goalControls[0]).toMatchObject({ sessionId: 'session-new', operation: { type: 'goal', op: 'create', objective: 'Create objective', tokenBudget: 5000, providerId: 'provider-1', modelId: 'model-1' } });
    expect(h.callOrder).toEqual(['goal']);
    expect(h.sent).toEqual([]);

    h.callOrder.length = 0;
    await h.control.execute('session.send', { sessionId: 'session-1', directory: '/repo/app', prompt: 'Send objective', goal: true, goalTokenBudget: 8000 });
    expect(h.goalControls[1].operation).toMatchObject({ objective: 'Send objective', tokenBudget: 8000 });
    expect(h.callOrder).toEqual(['goal']);
    expect(h.sent).toEqual([]);

    h.callOrder.length = 0;
    await h.control.execute('session.fork', { sessionId: 'session-1', directory: '/repo/app', prompt: 'Fork objective', goal: true });
    expect(h.goalControls[2].sessionId).toBe('session-forked');
    expect(h.goalControls[2].operation).toMatchObject({ objective: 'Fork objective', tokenBudget: 5000 });
    expect(h.callOrder).toEqual(['goal']);
    expect(h.sent).toEqual([]);
  });

  it('sends and forks only after authoritative session-scope checks', async () => {
    const { control, sent, forked } = createHarness();

    await control.execute('session.send', { sessionId: 'session-1', directory: '/repo/app', prompt: 'Continue' });
    await control.execute('session.fork', { sessionId: 'session-1', directory: '/repo/app', messageId: 'message-7', prompt: 'Try again' });

    expect(sent).toHaveLength(2);
    expect(sent[0].payload.input.text).toBe('Continue');
    expect(sent[1].sessionId).toBe('session-forked');
    expect(forked).toEqual([{ sessionId: 'session-1', payload: { messageId: 'message-7' } }]);
    expect(JSON.stringify(sent)).not.toContain('/repo/app');
  });

  it('rejects conflicting or invalid session selectors before native execution', async () => {
    const { control, created, sent } = createHarness();

    await expect(control.execute('session.create', { projectId: 'project-1', directory: '/repo/app' }, '/repo/app'))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(control.execute('session.create', { model: 'not-a-model' }, '/repo/app'))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(control.execute('session.send', { sessionId: 'session-1', directory: '/other', prompt: 'Unknown' }, '/repo/app'))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(control.execute('session.send', { sessionId: 'session-1', workspaceId: 'workspace-2', prompt: 'Cross-scope' }, '/repo/app'))
      .rejects.toMatchObject({ statusCode: 403 });

    expect(created).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('refuses to wait for human input in a Host-metadata operator child', async () => {
    const { control, sessionService } = createHarness();
    sessionService.getMetadata = async (sessionId) => ({ sessionId, revision: '1', metadata: { ohpichamber: { kind: 'operator-child', parentID: 'operator-root' } } });
    const result = await control.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1',
      input: { html: '<p>Choose</p>', title: 'Choose', awaitAnswer: true }, toolCallId: 'child-call',
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
  });

  it('does not treat failed Host metadata reads as permission to wait for a human', async () => {
    const { control, sessionService } = createHarness();
    sessionService.getMetadata = async () => { throw new Error('/host/private/metadata.db is unreadable'); };
    const result = await control.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1',
      input: { html: '<p>Choose</p>', title: 'Choose', awaitAnswer: true }, toolCallId: 'unavailable-call',
    });
    expect(result).toMatchObject({ ok: false, status: 503 });
    expect(JSON.stringify(result)).not.toContain('/host/private');
  });

  it('does not wait on a page when a user message is already queued', async () => {
    const hasUnreadChat = vi.fn(async () => true);
    const onPageWaitChange = vi.fn();
    const { control } = createHarness(undefined, { hasUnreadChat, onPageWaitChange });
    const result = await control.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1', toolCallId: 'queued-page',
      input: { html: '<p>Choose</p>', title: 'Choose', awaitAnswer: true },
    });
    expect(result).toMatchObject({ ok: true, value: { answer: { answered: false, reason: 'chat-sent-earlier' } } });
    expect(hasUnreadChat).toHaveBeenCalledWith('session-1');
    expect(onPageWaitChange).not.toHaveBeenCalled();
  });

  it('does not wait on a page after an unavailable queued-message read', async () => {
    const onPageWaitChange = vi.fn();
    const { control } = createHarness(undefined, {
      hasUnreadChat: async () => { throw new Error('queue unavailable'); }, onPageWaitChange,
    });
    const result = await control.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1', toolCallId: 'unavailable-queue-page',
      input: { html: '<p>Choose</p>', title: 'Choose', awaitAnswer: true },
    });
    expect(result).toMatchObject({ ok: false });
    expect(onPageWaitChange).not.toHaveBeenCalled();
  });

  it('serves render.page through the render feature policy and carries the call id to a waiting page', async () => {
    const waiting = Promise.withResolvers();
    const { control } = createHarness(undefined, {
      onPageWaitChange: (change) => {
        if (change.type === 'waiting') waiting.resolve(change);
      },
    });
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const call = { action: 'render.page', html: '<h1>Fixture</h1>', title: 'Fixture' };
    const result = await control.invokeHostAction(scope, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1', input: call,
    });
    expect(result).toMatchObject({ ok: true, value: { shown: true, title: 'Fixture' } });
    // A page that waits publishes its call identity, which is what the answer
    // route resolves against.
    const pending = control.invokeHostAction(scope, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1',
      input: { html: '<h1>Ask</h1>', title: 'Ask', awaitAnswer: true }, toolCallId: 'call-ask',
    });
    const announced = await waiting.promise;
    expect(announced).toMatchObject({ type: 'waiting', sessionId: 'session-1', callId: 'call-ask', title: 'Ask' });
    await expect(control.answerPage({ sessionId: 'session-1', callId: 'call-ask', summary: 'chose one', data: { n: 1 } }))
      .resolves.toEqual({ answered: true });
    await expect(pending).resolves.toMatchObject({
      ok: true,
      value: { title: 'Ask', answer: { answered: true, summary: 'chose one' } },
    });
  });
  it('tells the agent its html page threw, with the errors, so it does not hear about a ui', async () => {
    let resolveWait;
    const waiting = new Promise((resolve) => { resolveWait = resolve; });
    const { control } = createHarness(undefined, {
      onPageWaitChange: (change) => {
        if (change.type === 'waiting' && change.callId === 'call-html-throw') resolveWait();
      },
    });
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const pending = control.invokeHostAction(scope, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1',
      input: { html: '<main id="app"></main><script>atob("!")</script>', title: 'Pick', awaitAnswer: true }, toolCallId: 'call-html-throw',
    });
    await waiting;
    await control.answerPage({ sessionId: 'session-1', callId: 'call-html-throw', notDrawn: ['Uncaught InvalidCharacterError: bad atob'] });
    await expect(pending).resolves.toMatchObject({
      ok: true,
      value: {
        answer: { answered: false, reason: 'ui-not-drawn' },
        note: expect.stringContaining("The page's script threw"),
      },
    });
    const result = await pending;
    expect(result.value.note).toContain('Uncaught InvalidCharacterError: bad atob');
    expect(result.value.note).not.toContain('could not draw this ui');
  });
  it('tells the agent its ui block could not be drawn, with the errors', async () => {
    let resolveWait;
    const waiting = new Promise((resolve) => { resolveWait = resolve; });
    const { control } = createHarness(undefined, {
      onPageWaitChange: (change) => {
        if (change.type === 'waiting' && change.callId === 'call-ui-fail') resolveWait();
      },
    });
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const pending = control.invokeHostAction(scope, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1',
      input: { ui: 'root = Stack([Text(123)])', title: 'Pick', awaitAnswer: true }, toolCallId: 'call-ui-fail',
    });
    await waiting;
    await control.answerPage({ sessionId: 'session-1', callId: 'call-ui-fail', notDrawn: ['Text /markdown: expects string'] });
    const result = await pending;
    expect(result).toMatchObject({
      ok: true,
      value: { answer: { answered: false, reason: 'ui-not-drawn' } },
    });
    expect(result.value.note).toContain('Text /markdown: expects string');
    expect(result.value.note).toContain('could not draw this ui');
  });
  it('keeps an answerLater page with its owner and routes the later answer there', async () => {
    const laterPages = { open: vi.fn(async () => undefined), answer: vi.fn(async () => ({ answered: true })) };
    const { control } = createHarness(undefined, { laterPages });
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const result = await control.invokeHostAction(scope, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1',
      input: { html: '<p>Which layout?</p>', title: 'Later', answerLater: true }, toolCallId: 'call-later',
    });
    expect(result).toMatchObject({ ok: true, value: { shown: true, title: 'Later', answerLater: true } });
    expect(laterPages.open).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', callId: 'call-later', title: 'Later', field: 'html', question: 'Which layout?' }));
    const answer = { sessionId: 'session-1', callId: 'call-later', summary: 'B' };
    await expect(control.answerPage(answer)).resolves.toEqual({ answered: true });
    expect(laterPages.answer).toHaveBeenCalledWith(answer);
  });

  it('creates a share group for a shared page without handing the agent its links', async () => {
    const sharePages = {
      isAvailable: () => true,
      parseRequest: vi.fn((share) => share),
      createGroup: vi.fn(async () => ({ recipients: [{ recipientId: 'r1', label: 'Ana', status: 'preparing' }], expiresAt: Date.UTC(2030, 0, 1) })),
    };
    const { control } = createHarness(undefined, { sharePages });
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const call = (input) => control.invokeHostAction(scope, {
      toolName: 'ohpichamber_render', action: 'render.page', sessionId: 'session-1', input, toolCallId: 'call-share',
    });
    const result = await call({ html: '<p>Approve?</p>', title: 'Review', share: { recipients: ['Ana'] } });
    expect(result).toMatchObject({ ok: true, value: { title: 'Review', shared: { recipients: [{ label: 'Ana' }], expiresAt: '2030-01-01T00:00:00.000Z' } } });
    expect(result.value.shared.recipients[0]).not.toHaveProperty('url');
    expect(result.value.shared.recipients[0]).not.toHaveProperty('pin');
    expect(sharePages.createGroup).toHaveBeenCalledWith({ sessionId: 'session-1', callId: 'call-share', title: 'Review', share: { recipients: ['Ana'] } });
    await expect(call({ html: '<p>Approve?</p>', share: { recipients: ['Ana'] }, awaitAnswer: true })).resolves.toMatchObject({ ok: false });
    expect(sharePages.createGroup).toHaveBeenCalledTimes(1);
  });

  it('returns canonical project and workspace-scoped model projections', async () => {
    const { control, requests } = createHarness();

    await expect(control.execute('projects.list')).resolves.toEqual({
      items: [{ projectId: 'project-1', name: 'App', workspaceIds: ['workspace-1'] }], errors: {},
    });
    await expect(control.execute('models.list', {}, undefined, { contextSessionId: 'session-1' })).resolves.toEqual({
      workspaceId: 'workspace-1',
      models: [{ modelId: 'model-1' }],
      providers: [{ providerId: 'provider-1' }],
    });
    expect(requests).toEqual([
      '/api/agent/v1/workspaces/workspace-1/models',
      '/api/agent/v1/workspaces/workspace-1/providers',
    ]);
  });

  it('enforces Host action scope and feature availability instead of forwarding untrusted requests', async () => {
    const { control } = createHarness();

    await expect(control.invokeHostAction({ cwd: '/repo/app' }, {})).resolves.toEqual({ ok: false, code: 'INVALID_REQUEST', status: 400, detail: 'Invalid session scope' });
    await expect(control.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber', action: 'session.status', sessionId: 'other-session', input: {},
    })).resolves.toEqual({ ok: false, code: 'INVALID_REQUEST', status: 400, detail: 'Invalid host action request' });
    await expect(control.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'web', action: 'browser.open', sessionId: 'session-1', input: { url: 'https://example.com' },
    })).resolves.toMatchObject({ ok: false, code: 'SERVICE_UNAVAILABLE', status: 503, detail: 'The in-app browser is not available on this server' });
    await expect(control.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber', action: 'unsupported.action', sessionId: 'session-1', input: {},
    })).resolves.toMatchObject({ ok: false, code: 'INVALID_REQUEST', status: 400 });
    const workflowHarness = createHarness(undefined, {
      workflowRuntime: {
        executeAction: async (action, input) => ({ runId: 'run-1', status: 'started', script: input.script }),
      },
    }).control;
    const workflowResult = await workflowHarness.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber_workflow', action: 'workflow.run', sessionId: 'session-1', input: { script: 'workflow.js' },
    });
    expect(workflowResult).toEqual({ ok: true, value: { runId: 'run-1', status: 'started', script: 'workflow.js' } });
    await expect(control.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber_workflow', action: 'unsupported.action', sessionId: 'session-1', input: {},
    })).resolves.toEqual({ ok: false, code: 'INVALID_REQUEST', status: 400, detail: 'Invalid host action request' });
    const conflictHarness = createHarness(undefined, {
      resolveProjectContextId: async () => 'project-1',
      projectContextRuntime: {
        updateNote: async () => { throw Object.assign(new Error('Project note changed; reload before saving'), { status: 409 }); },
        readContext: async () => ({ notes: [{ id: 'n1', body: 'stale' }], todos: [], plans: [] }),
        plansDirFor: () => '/repo/.plans',
      },
    }).control;
    await expect(conflictHarness.invokeHostAction({ rootSessionId: 'session-1', ...scopeForWorkspace }, {
      toolName: 'ohpichamber_knowledge', action: 'knowledge.save', sessionId: 'session-1',
      input: { kind: 'note', id: 'n1', body: 'new', expected: 'stale' },
    })).resolves.toEqual({ ok: false, code: 'METADATA_CONFLICT', status: 409, detail: 'Project note changed; reload before saving' });
  });
});

describe('control dispatch boundaries', () => {
  it('refuses disabled tools and CLI-only actions before resolving scope or calling services', async () => {
    const resolveSessionScope = vi.fn();
    const { control, requests, created } = createHarness({ agentControlToolEnabled: false }, { resolveSessionScope });
    const scope = { rootSessionId: 'session-1', ...scopeForWorkspace };
    const invoke = (action) => control.invokeHostAction(scope, { sessionId: 'session-1', toolName: 'ohpichamber', action, input: {} });
    for (const action of ['models.search', 'session.create', 'session.messages', 'schedule.list']) {
      await expect(invoke(action)).resolves.toMatchObject({ ok: false, status: 403 });
    }
    await expect(invoke('schedule.status')).resolves.toMatchObject({ ok: false, status: 400 });
    expect(resolveSessionScope).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    expect(created).toEqual([]);
  });

  it('assembles and patches a scheduled task in the Host project without mutating the original', async () => {
    const upsert = vi.fn(async (_projectId, task) => ({ task: { ...task, id: 'task-1' }, created: true }));
    const list = vi.fn();
    const { control } = createHarness(undefined, {
      scheduledTaskService: { resolveProjectID: async ({ projectId }) => projectId, upsert, list },
    });
    const created = await control.execute('schedule.create', {
      name: 'Report', prompt: 'Summarize', targetSessionId: 'session-1', weekly: '3,1,3', time: '10:00',
      goal: true, goalTokenBudget: 4000, variant: 'high',
    }, '/repo/app');
    expect(created).toEqual({ created: true, task: {
      id: 'task-1', name: 'Report', enabled: true, targetSessionId: 'session-1',
      schedule: { kind: 'weekly', weekdays: [1, 3], times: ['10:00'] },
      execution: { prompt: 'Summarize', useDefaults: true, goalEnabled: true, goalTokenBudget: 4000, variant: 'high' },
    } });
    const original = structuredClone(created.task);
    list.mockResolvedValue([created.task]);
    const updated = await control.execute('schedule.update', {
      taskId: 'task-1', timezone: 'UTC', goal: false, model: 'a/new', disabled: true,
    }, '/repo/app');
    expect(updated).toEqual({ updated: true, task: {
      ...original, enabled: false, schedule: { ...original.schedule, timezone: 'UTC' },
      execution: { prompt: 'Summarize', providerID: 'a', modelID: 'new' },
    } });
    expect(upsert.mock.calls.map(([project]) => project)).toEqual(['host-project-1', 'host-project-1']);
    expect(created.task).toEqual(original);
    await expect(control.execute('schedule.update', { taskId: 'task-1', daily: '11:00', cron: '*' }, '/repo/app'))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('preserves the catalog failure status and detail instead of reporting an empty result', async () => {
    const { control } = createHarness(undefined, {
      service: { request: async (path) => path.endsWith('/providers')
        ? Response.json({ detail: 'Catalog offline' }, { status: 503 })
        : Response.json({ models: [] }) },
    });
    for (const action of ['models.list', 'models.search']) {
      await expect(control.execute(action, {}, '/repo/app')).rejects.toMatchObject({ statusCode: 503, message: 'Catalog offline' });
    }
  });

  it('does not finish a dispatched wait on the previous assistant answer', async () => {
    let clock = 100;
    const { control, sessionService } = createHarness(undefined, {
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    });
    sessionService.send = async () => ({ baselineAssistantMessageId: 'old' });
    sessionService.history = async () => ({
      turns: [{ turnId: 'turn', finishedAt: clock }],
      messages: [{
        turnId: 'turn', messageId: clock === 100 ? 'old' : 'new', role: 'assistant', createdAt: clock,
        parts: [{ type: 'text', content: 'answer' }],
      }],
    });
    const result = await control.execute('session.send', {
      sessionId: 'session-1', prompt: 'Continue', wait: true, timeout: 1, lastAssistant: true,
    });
    expect(result).toMatchObject({ promptDispatched: true, sessionStatus: { type: 'idle' }, lastAssistantMessage: { id: 'new' } });
    expect(result).not.toHaveProperty('baselineAssistantMessageId');
  });

  it('times out without observed activity and stops polling when cancelled mid-wait', async () => {
    let clock = 0;
    const abort = new AbortController();
    const { control, sessionService } = createHarness(undefined, {
      now: () => clock,
      sleep: async (ms) => { clock += ms; if (clock > 1000) abort.abort(); },
    });
    await expect(control.execute('session.send', { sessionId: 'session-1', prompt: 'Continue', wait: true, timeout: 1 }))
      .rejects.toMatchObject({ statusCode: 500, message: expect.stringContaining('did not become idle') });
    expect(clock).toBe(1000);
    sessionService.open = vi.fn(async () => ({ session: { runtimeStatus: 'awaiting_approval' } }));
    await expect(control.execute('session.messages', { sessionId: 'session-1', wait: true }, undefined, { signal: abort.signal }))
      .rejects.toMatchObject({ statusCode: 499 });
    expect(sessionService.open).toHaveBeenCalledTimes(1);
  });

  it('rejects a repeated history cursor rather than returning a partial journal', async () => {
    const { control, sessionService } = createHarness();
    sessionService.history = vi.fn(async () => ({ messages: [], nextCursor: 'page-2' }));
    await expect(control.execute('session.messages', { sessionId: 'session-1' }))
      .rejects.toMatchObject({ statusCode: 500, message: 'History cursor repeated' });
    expect(sessionService.history).toHaveBeenCalledTimes(2);
  });

  it('filters archives before the list limit and keeps unrecognized status distinct from idle', async () => {
    const { control, sessionService } = createHarness(undefined, {
      archiveStore: { archivedAt: async (id) => id === 'archived' ? 40 : null },
    });
    sessionService.list = async () => ({ items: [
      { sessionId: 'archived', runtimeStatus: 'idle' },
      { sessionId: 'live', runtimeStatus: 'awaiting_input' },
      { sessionId: 'other', runtimeStatus: 'unavailable' },
    ] });
    const result = await control.execute('session.list', { limit: 2, withStatus: true }, '/repo/app');
    expect(result).toMatchObject({ archived: 'excluded', sessions: [
      { sessionId: 'live', status: { type: 'busy' } },
      { sessionId: 'other', status: { type: 'unknown' } },
    ] });
  });

  it('preserves the calling session and selected files when handing off a worktree move', async () => {
    const { control, sessionService } = createHarness();
    sessionService.moveToWorktree = vi.fn(async () => ({ moved: true }));
    const input = { worktree: { name: '  feature  ', startRef: 'main' }, carry: ['readme.md'] };
    const options = { contextSessionId: 'session-1' };
    await expect(control.execute('session.moveToWorktree', { ...input, projectId: 'p', workspaceId: 'w' }, undefined, options))
      .rejects.toMatchObject({ statusCode: 400 });
    await expect(control.execute('session.moveToWorktree', input, undefined, options)).resolves.toEqual({ moved: true });
    expect(sessionService.moveToWorktree).toHaveBeenCalledExactlyOnceWith('session-1', {
      worktree: { name: 'feature', startRef: 'main' }, carry: ['readme.md'],
    }, options);
  });

  it('registers only an acknowledged dispatch and carries the idle baseline privately', async () => {
    const register = vi.fn();
    const { control, sessionService } = createHarness(undefined, { now: () => 42, dispatchResults: { register } });
    const input = { prompt: 'Summarize', returnResult: true };
    const context = { contextSessionId: 'session-1' };
    sessionService.send = async () => { throw new Error('dispatch failed'); };
    await expect(control.execute('session.create', input, '/repo/app', context)).rejects.toThrow('dispatch failed');
    expect(register).not.toHaveBeenCalled();
    sessionService.send = async () => ({ baselineIdleRecordId: 'previous' });
    const result = await control.execute('session.create', input, '/repo/app', context);
    expect(register).toHaveBeenCalledExactlyOnceWith({
      parentSessionId: 'session-1', sessionId: 'session-new', dispatchedAt: 42, afterIdleId: 'previous',
    });
    expect(result).toMatchObject({ promptDispatched: true, resultDelivery: { status: 'pending' } });
    expect(result).not.toHaveProperty('baselineIdleRecordId');
  });
});

describe('models.search over the canonical catalog', () => {
  const harness = () => createHarness({
    agentControlToolEnabled: true,
    favoriteModels: [{ providerId: 'b', modelId: 'old' }],
    hiddenModels: [{ providerId: 'a', modelId: 'secret' }],
  }, {
    service: {
      request: async (pathname) => {
        if (pathname.endsWith('/models')) {
          return Response.json({
            workspaceId: 'workspace-1', revision: '1', models: [
              { provider: 'a', modelId: 'new', name: 'Alpha New', variants: [{ variant: 'high' }], status: 'active' },
              { provider: 'a', modelId: 'older', name: 'Alpha Older', variants: [], status: 'active' },
              { provider: 'a', modelId: 'secret', name: 'Alpha Secret', variants: [], status: 'deprecated' },
              { provider: 'b', modelId: 'old', name: 'Beta Old', variants: [], status: 'deprecated' },
              { provider: 'b', modelId: 'newer', name: 'Beta Newer', variants: [], status: 'beta' },
            ]
          });
        }
        if (pathname.endsWith('/providers')) {
          return Response.json({
            workspaceId: 'workspace-1', revision: '1', providers: [
              { providerId: 'a', name: 'Alpha' }, { providerId: 'b', name: 'Beta' },
            ]
          });
        }
        return Response.json({});
      },
    },
  });

  it('leads with the favorite, hides what the picker hides, and pages', async () => {
    const { control } = harness();
    const first = await control.execute('models.search', {}, '/repo/app');
    expect(first.models.map(({ id }) => id)).toEqual(['b/old', 'a/new', 'a/older', 'b/newer']);
    expect(first.models[0]).toMatchObject({ preference: 'favorite', provider: 'Beta', variants: [] });
    expect(first.models[1].preference).toBeUndefined();
    expect(first.total).toBe(4);

    const alpha = await control.execute('models.search', { provider: 'alpha' }, '/repo/app');
    expect(alpha.models.map(({ id }) => id)).toEqual(['a/new', 'a/older']);

    const paged = await control.execute('models.search', { query: 'NEW', limit: 1 }, '/repo/app');
    expect(paged).toMatchObject({ models: [{ id: 'a/new' }], total: 2, next: 1 });
  });
});

describe('browser.close over the browser control bridge', () => {
  it('forwards the close and its tab to the browser control', async () => {
    const request = vi.fn(async () => ({ closed: true }));
    const { control } = createHarness(undefined, { browserControl: { request } });
    await expect(control.execute('browser.close', { tabId: 'tab-1' }, '/repo/app')).resolves.toEqual({ closed: true });
    expect(request).toHaveBeenCalledWith('browser.close', { tabId: 'tab-1' }, expect.objectContaining({ timeoutMs: 20_000 }));
  });
});

describe('browser.upload over the browser control bridge', () => {
  it('stages session files in the same store the download route reads', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-upload-'));
    try {
      await fs.writeFile(path.join(directory, 'a.txt'), 'hello');
      const browserUploads = createUploadStore();
      const request = vi.fn(async () => ({ uploaded: true }));
      const { control } = createHarness(undefined, { browserControl: { request }, browserUploads });
      await expect(control.execute('browser.upload', { selector: '#file', paths: ['a.txt'], directory: '/ignored' }, directory))
        .resolves.toEqual({ uploaded: true });
      const [action, parameters, options] = request.mock.calls[0];
      expect(action).toBe('browser.upload');
      expect(parameters.selector).toBe('#file');
      expect(parameters.upload.files).toEqual([{ name: 'a.txt', size: 5 }]);
      expect(browserUploads.get(parameters.upload.token, 0).bytes.toString()).toBe('hello');
      expect(options).toMatchObject({ timeoutMs: 45_000, context: { directory } });
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it('refuses empty paths, missing context and escaping files before dispatch', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'browser-upload-'));
    try {
      await fs.mkdir(path.join(directory, 'session'));
      await fs.writeFile(path.join(directory, 'outside.txt'), 'private');
      await fs.symlink(path.join(directory, 'outside.txt'), path.join(directory, 'session', 'link.txt'));
      const request = vi.fn();
      const { control } = createHarness(undefined, { browserControl: { request }, browserUploads: createUploadStore() });
      for (const paths of [[], ['../outside.txt'], ['link.txt'], ['absent']]) {
        await expect(control.execute('browser.upload', { selector: '#file', paths }, path.join(directory, 'session')))
          .rejects.toMatchObject({ statusCode: 400 });
      }
      await expect(control.execute('browser.upload', { paths: ['outside.txt'] }, directory)).rejects.toMatchObject({ statusCode: 400 });
      await expect(control.execute('browser.upload', { selector: '#file', paths: ['outside.txt'] })).rejects.toMatchObject({ statusCode: 400 });
      expect(request).not.toHaveBeenCalled();
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});

describe('pr.watch and pr.unwatch over prWatchRuntime', () => {
  it('throws 503 when prWatch is not configured', async () => {
    const { control } = createHarness();
    await expect(control.execute('pr.watch', { url: 'https://github.com/acme/repo/pull/1' }, '/repo/app', { contextSessionId: 'session-1' }))
      .rejects.toMatchObject({ statusCode: 503 });
    await expect(control.execute('pr.unwatch', {}, '/repo/app', { contextSessionId: 'session-1' }))
      .rejects.toMatchObject({ statusCode: 503 });
  });

  it('dispatches pr.watch with explicit and context session/directory', async () => {
    const watch = vi.fn(async () => ({ watching: { sessionID: 'session-1', number: 1, status: 'pending' }, next: 'message on change' }));
    const unwatch = vi.fn(async () => ({ watching: false, stopped: true }));
    const prWatch = { watch, unwatch };
    const { control } = createHarness(undefined, { prWatch });

    const result = await control.execute('pr.watch', { url: 'https://github.com/acme/repo/pull/1' }, '/repo/app', { contextSessionId: 'session-1' });
    expect(result).toMatchObject({ watching: { sessionID: 'session-1', number: 1 } });
    expect(watch).toHaveBeenCalledWith({ sessionID: 'session-1', directory: '/repo/app', url: 'https://github.com/acme/repo/pull/1' });

    const unwatchResult = await control.execute('pr.unwatch', {}, '/repo/app', { contextSessionId: 'session-1' });
    expect(unwatchResult).toEqual({ watching: false, stopped: true });
    expect(unwatch).toHaveBeenCalledWith('session-1');
  });

  it('dispatches pr.watch with explicit sessionId and resolves session directory', async () => {
    const watch = vi.fn(async () => ({ watching: { sessionID: 'session-1', number: 2 } }));
    const prWatch = { watch, unwatch: vi.fn() };
    const { control } = createHarness(undefined, { prWatch });

    await control.execute('pr.watch', { sessionId: 'session-1', url: 'https://github.com/acme/repo/pull/2' });
    expect(watch).toHaveBeenCalledWith({ sessionID: 'session-1', directory: '/repo/app', url: 'https://github.com/acme/repo/pull/2' });
  });

  it('creates watch via Host action and wakes session on PR update', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-watch-action-'));
    try {
      const hub = {
        subscribeEvent: () => () => { },
        subscribeStatus: () => () => { },
        retainSession: async () => ({ release: async () => { } }),
      };
      const sentWakes = [];
      const sessionService = {
        open: async (sessionId) => ({ session: { sessionId, runtimeStatus: 'idle', workspaceId: 'workspace-1' } }),
        list: async () => ({ items: [] }),
        send: async (sessionId, payload, commandKey) => {
          sentWakes.push({ sessionId, payload, commandKey });
          return { ok: true };
        },
      };
      const broadcasts = [];
      const watchRemoved = Promise.withResolvers();
      const prWatchRuntime = createPrWatchRuntime({
        sessionService,
        broadcastUiEvent: (event) => {
          broadcasts.push(event);
          if (event.properties.sessionID === 'session-1' && event.properties.watch === null) watchRemoved.resolve();
        },
        dataDir,
        quietMs: 0,
      });
      prWatchRuntime.start(hub);

      let listener = () => { };
      const trackedItems = {
        setServerInterest: vi.fn(),
        subscribe: (l) => { listener = l; return () => { }; },
      };
      const readers = {
        sourceControl: vi.fn(async () => ({
          status: 'ok',
          pulls: [{
            owner: 'acme', repo: 'app', number: 42, state: 'open', title: 'Feature', headSha: 'c1',
            checks: { state: 'pending' }, activity: 1,
          }],
        })),
      };
      prWatchRuntime.attach({ trackedItems, readers });

      const { control } = createHarness(undefined, { prWatch: prWatchRuntime });

      const result = await control.execute('pr.watch', {
        url: 'https://github.com/acme/app/pull/42',
      }, '/repo/app', { contextSessionId: 'session-1' });

      expect(result.watching).toMatchObject({
        sessionID: 'session-1',
        number: 42,
        status: 'pending',
      });
      expect(broadcasts.some((b) => b.type === 'ohpichamber:pr-watch.updated' && b.properties.sessionID === 'session-1')).toBe(true);

      listener([{
        key: trackedItemKey(parsePullRequestUrl('https://github.com/acme/app/pull/42')),
        state: {
          owner: 'acme', repo: 'app', number: 42, state: 'open', title: 'Feature', headSha: 'c1',
          checks: { state: 'success' }, mergeableState: 'clean', activity: 1,
        },
        requestedAt: Date.now() + 10,
      }]);

      await watchRemoved.promise;

      expect(sentWakes).toHaveLength(1);
      expect(sentWakes[0].sessionId).toBe('session-1');
      expect(sentWakes[0].payload.input.context[0].text).toContain('Pull request #42: every check passed');
      prWatchRuntime.stop();
      await prWatchRuntime.flush();
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});
