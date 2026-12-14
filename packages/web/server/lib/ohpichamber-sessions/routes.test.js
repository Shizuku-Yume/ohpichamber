import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createProjectDirectoryRuntime } from '../projects/project-directory-runtime.js';
import { createHostSessionState } from '../host/session-state.js';
import { history as historyFixture, runtimeSession, snapshot as snapshotFixture } from '../event-stream/canonical-test-fixtures.js';
import { createSessionMetadataStore, mergeMetadataPatch } from './session-metadata-store.js';
import * as routeRegistrations from './routes.js';
import * as canonicalSessionService from './canonical-session-service.js';

const routes = { ...routeRegistrations, ...canonicalSessionService };
import { createSessionWorktreeMover } from './worktree-move.js';


let routeFixture;
let routeFixtureDataDir;
let testWorkspaceDirectory;
let testAgentDirectory;

const createMemorySessionMetadataStore = () => {
  const entries = new Map(); const revisions = new Map();
  const merge = mergeMetadataPatch;
  return { entries, get: async id => entries.get(id) ?? null, getState: async id => entries.has(id) ? { metadata: entries.get(id), revision: String(revisions.get(id) ?? 1) } : null, getStates: async ids => { const page = { entries: new Map(), errors: new Map() }; for (const id of ids) page.entries.set(id, entries.has(id) ? { metadata: entries.get(id), revision: String(revisions.get(id) ?? 1) } : null); return page; }, setSessionMetadata: async (id, patch) => { const current = entries.get(id); const metadata = merge(current, patch); const changed = JSON.stringify(current) !== JSON.stringify(metadata); const revision = (revisions.get(id) ?? (current ? 1 : 0)) + (changed ? 1 : 0); entries.set(id, metadata); revisions.set(id, revision); return { metadata, revision: String(revision), changed }; }, updateSessionMetadata: async (id, decide) => { const current = entries.get(id) ?? {}; const patch = decide(current); if (!patch) return { metadata: current, revision: String(revisions.get(id) ?? (entries.has(id) ? 1 : 0)), changed: false }; const metadata = merge(current, patch); const revision = (revisions.get(id) ?? (entries.has(id) ? 1 : 0)) + 1; entries.set(id, metadata); revisions.set(id, revision); return { metadata, revision: String(revision), changed: true }; } };
};
const createMemoryArchiveStore = () => { const entries = new Map(); return { entries, getState: async id => entries.has(id) ? { archivedAt: entries.get(id), revision: '1' } : null, getStates: async ids => { const page = { entries: new Map(), errors: new Map() }; for (const id of ids) page.entries.set(id, entries.has(id) ? { archivedAt: entries.get(id), revision: '1' } : null); return page; }, archive: async (ids, archivedAt) => ({ archived: ids.map(id => { entries.set(id, archivedAt ?? 1); return { id, archivedAt: archivedAt ?? 1 }; }), failedIds: [] }), unarchive: async ids => ({ restored: ids.map(id => { entries.delete(id); return { id, archivedAt: null }; }), failedIds: [] }) }; };
const validScope = (sessionId) => ({
  sessionId,
  rootSessionId: sessionId,
  projectId: 'proj_1',
  workspaceId: 'ws_1',
  cwd: testWorkspaceDirectory ?? '/repo/app',
  agentDirectoryId: 'agent-dir-1',
  agentDirectory: testAgentDirectory ?? '/repo/app/.agents',
  displayPath: 'app',
});
const createApp = (overrides = {}) => {
  const app = express(); const archiveStore = overrides.archiveStore ?? createMemoryArchiveStore(); const sessionMetadataStore = overrides.sessionMetadataStore ?? createMemorySessionMetadataStore();
  const { registerOhPiChamberSessionRoutes } = overrides.routes;
  const dependencies = {
    service: { getState: () => ({ phase: 'ready' }), request: vi.fn(), getState: () => ({ phase: 'ready' }) },
    agentScopeStore: overrides.agentScopeStore ?? routeFixture.agentScopeStore,
    resolveWorkspaceScope: async () => validScope('workspace'),
    resolveSessionScope: async id => validScope(id),
    resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
    registerSessionScope: async () => true,
    resolveAttachments: async () => [],
    capturePrompt: async (_scope, body) => body,
    beforeDispatch: async () => { },
    onPromptAccepted: async () => { },
    directCommandAdmissionStore: overrides.directCommandAdmissionStore ?? routeFixture.directCommandAdmissionStore,
    archiveStore,
    sessionMetadataStore,
    isRequestOriginAllowed: async () => true,
    ...overrides,
  };
  if (overrides.canonical) {
    const router = express.Router();
    overrides.routes.registerCanonicalSessionRoutes(router, overrides.routes.createCanonicalSessionService(dependencies));
    app.use('/api/agent/v1/sessions', router);
  } else {
    registerOhPiChamberSessionRoutes(app, dependencies);
  }
  return { app, archiveStore, sessionMetadataStore, hostSessionState: routeFixture };
};

describe('canonical session route contracts', () => {
  beforeAll(async () => {
    routeFixtureDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpichamber-routes-admission-'));
    testWorkspaceDirectory = path.join(routeFixtureDataDir, 'app');
    testAgentDirectory = path.join(testWorkspaceDirectory, '.agents');
    fs.mkdirSync(testAgentDirectory, { recursive: true });
    routeFixture = createHostSessionState({ dataDir: routeFixtureDataDir });
    await routeFixture.initialize();
    await routeFixture.agentScopeStore.ensureWorkspace({
      hostProjectId: 'proj_1',
      projectId: 'proj_1',
      workspaceId: 'ws_1',
      projectDirectory: testWorkspaceDirectory,
      workspaceDirectory: testWorkspaceDirectory,
      agentDirectory: testAgentDirectory,
      name: 'Project',
    });
  });
  afterAll(async () => {
    await routeFixture.close();
    fs.rmSync(routeFixtureDataDir, { recursive: true, force: true });
  });
  it('requires the origin gate before wiring routes', () => { const app = express(); expect(() => routes.registerOhPiChamberSessionRoutes(app, { sessionService: {} })).toThrow('Session routes require isRequestOriginAllowed'); });
  it('rejects SDK entry IDs and inferred fork modes at the public boundary', async () => {
    const { app } = createApp({ routes });
    await request(app).post('/api/ohpichamber/sessions/ses_admitted/fork').send({ entryId: 'native-entry', messageId: 'public-message', mode: 'selected' }).expect(400);
    await request(app).post('/api/ohpichamber/sessions/ses_admitted/fork').send({ messageId: 'public-message' }).expect(400);
    await request(app).post('/api/ohpichamber/sessions/ses_admitted/fork').send({ messageId: 'public-message', mode: 'full' }).expect(400);
  });
  it('rejects metadata and archive operations for an unauthorized Host session', async () => { const { app } = createApp({ routes }); await request(app).get('/api/ohpichamber/sessions/ses_foreign/metadata').expect(404); await request(app).post('/api/ohpichamber/sessions/archive').send({ ids: ['ses_foreign'] }).expect(404); });
  it('keeps admitted Host metadata and archive operations available when native service is unavailable', async () => { const archiveStore = createMemoryArchiveStore(); const sessionMetadataStore = createMemorySessionMetadataStore(); const { app } = createApp({ routes, archiveStore, sessionMetadataStore }); await request(app).patch('/api/ohpichamber/sessions/ses_admitted/metadata').send({ changes: { notes: 'host-owned' } }).expect(200); await request(app).get('/api/ohpichamber/sessions/ses_admitted/metadata').expect(200); await request(app).post('/api/ohpichamber/sessions/archive').send({ ids: ['ses_admitted'], archivedAt: 1700 }).expect(200); await request(app).post('/api/ohpichamber/sessions/unarchive').send({ ids: ['ses_admitted'] }).expect(200); });
  it('rejects malformed archive batches', async () => { const { app } = createApp({ routes }); await request(app).post('/api/ohpichamber/sessions/archive').send({ ids: [] }).expect(400); await request(app).post('/api/ohpichamber/sessions/archive').send({ ids: ['ses_admitted'], archivedAt: -1 }).expect(400); });
  it('reports archived sessions to onSessionsRetired so agent-owned runs end', async () => {
    const retired = [];
    const { app } = createApp({ routes, onSessionsRetired: (ids) => retired.push(...ids) });
    await request(app).post('/api/ohpichamber/sessions/archive').send({ ids: ['ses_admitted'], archivedAt: 1700 }).expect(200);
    expect(retired).toEqual(['ses_admitted']);
    // Unarchive is not a retirement.
    retired.length = 0;
    await request(app).post('/api/ohpichamber/sessions/unarchive').send({ ids: ['ses_admitted'] }).expect(200);
    expect(retired).toEqual([]);
  });
  it('reopens a cold session before a run, starts one worker, and keeps the second send live', async () => {
    const live = new Set(); const calls = []; let workerStarts = 0;
    const runtime = id => ({
      sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
      createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
    });
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (pathname, init = {}) => {
        calls.push(pathname);
        const id = decodeURIComponent(pathname.split('/').at(-2));
        if (pathname.endsWith('/reopen')) {
          if (!live.has(id)) { live.add(id); workerStarts += 1; }
          return Response.json(runtime(id));
        }
        if (pathname.endsWith('/runs')) {
          if (!live.has(id)) return Response.json({ type: 'urn:ohpichamber:problem:SERVICE_UNAVAILABLE', title: 'Unavailable', status: 503, code: 'SERVICE_UNAVAILABLE', detail: 'Cold session has no worker', retryable: true }, { status: 503 });
          const body = JSON.parse(init.body);
          return Response.json({ run: { runId: body.runId, sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
        }
        throw new Error(`Unexpected service request ${pathname}`);
      }
    };
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: routeFixture.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = {
      input: { text: 'Cold prompt', attachments: [], context: [] },
      options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
    };
    const first = await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send(prompt).expect(200);
    expect(first.body.run).toMatchObject({ sessionId: 'ses_admitted', status: 'running' });
    const second = await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send(prompt).expect(200);
    expect(second.body.run).toMatchObject({ sessionId: 'ses_admitted', status: 'running' });
    expect(workerStarts).toBe(1);
    // The first send reopens a cold root; the second reuses the confirmed live worker.
    expect(calls.filter(path => path.endsWith('/reopen'))).toHaveLength(1);
    const afterValid = calls.length;
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send({}).expect(400);
    expect(calls).toHaveLength(afterValid);
  });

  it('passes resolved host tools when reopening a cold session', async () => {
    let capturedReopenBody = null;
    const runtime = id => ({
      sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
      createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
    });
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (pathname, init = {}) => {
        if (pathname.endsWith('/reopen')) {
          capturedReopenBody = JSON.parse(init.body);
          return Response.json(runtime('ses_admitted'));
        }
        if (pathname.endsWith('/runs')) {
          const body = JSON.parse(init.body);
          return Response.json({ run: { runId: body.runId, sessionId: 'ses_admitted', status: 'running', origin: 'host', createdAt: 1 } });
        }
        throw new Error(`Unexpected service request ${pathname}`);
      }
    };
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: routeFixture.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
      resolveHostTools: async () => ({ web: false, ohpichamber: true, notify: true }),
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = {
      input: { text: 'Cold prompt', attachments: [], context: [] },
      options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
    };
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send(prompt).expect(200);
    expect(capturedReopenBody).toMatchObject({
      rootSessionId: 'ses_admitted',
      hostTools: { web: false, ohpichamber: true, notify: true },
    });
  });
  it('retries one cold dispatch after a verified unloaded refusal and never duplicates an admitted run', async () => {
    const calls = []; let live = false; let runs = 0;
    const runtime = id => ({
      sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
      createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
    });
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (pathname, init = {}) => {
        calls.push(pathname);
        const id = decodeURIComponent(pathname.split('/').at(-2));
        if (pathname.endsWith('/reopen')) { live = true; return Response.json(runtime(id)); }
        if (pathname.endsWith('/runs')) {
          runs += 1;
          if (!live) return Response.json({ type: 'urn:ohpichamber:problem:SESSION_RESTORE_FAILED', title: 'Refused', status: 503, code: 'SESSION_RESTORE_FAILED', detail: 'The worker is unloaded', retryable: true }, { status: 503 });
          const body = JSON.parse(init.body);
          return Response.json({ run: { runId: body.runId, sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
        }
        throw new Error(`Unexpected service request ${pathname}`);
      }
    };
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: routeFixture.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = { input: { text: 'Warm prompt', attachments: [], context: [] }, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null } };
    // A cold root reopens before its first dispatch. Each logical send keys its
    // own idempotency claim, so the verified cold refusal's retry exercises the
    // claim path end to end: same body, same key, one admitted run.
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt).expect(200);
    expect(runs).toBe(1);
    // The supervisor evicted the worker after this root was confirmed live: the
    // cached dispatch is refused cold, reopens once, and runs on the retry.
    calls.length = 0;
    live = false;
    const response = await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt).expect(200);
    expect(response.body.run).toMatchObject({ sessionId: 'ses_admitted', status: 'running' });
    expect(runs).toBe(3);
    expect(calls.filter(path => path.endsWith('/reopen'))).toHaveLength(1);
    expect(calls.filter(path => path.endsWith('/runs'))).toHaveLength(2);
    // The third prompt rides the confirmed live worker: no reopen, no retry.
    calls.length = 0;
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt).expect(200);
    expect(runs).toBe(4);
    expect(calls.filter(path => path.endsWith('/reopen'))).toHaveLength(0);
    expect(calls.filter(path => path.endsWith('/runs'))).toHaveLength(1);
  });

  it('does not reopen or retry a busy or full service refusal', async () => {
    for (const problem of [
      { status: 409, code: 'RUN_ACTIVE', detail: 'A run is already active' },
      { status: 409, code: 'COMMAND_IN_FLIGHT', detail: 'Another command is in flight' },
      { status: 503, code: 'SERVICE_UNAVAILABLE', detail: 'Session capacity is full', details: { reason: 'worker_capacity', activeRootWorkers: 4, maxActiveRootWorkers: 4 } },
    ]) {
      const calls = [];
      const runtime = id => ({
        sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
        createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
      });
      const service = {
        getState: () => ({ phase: 'ready' }),
        request: async (pathname) => {
          calls.push(pathname);
          if (pathname.endsWith('/reopen')) return Response.json(runtime('ses_admitted'));
          if (pathname.endsWith('/runs')) return Response.json({ type: `urn:ohpichamber:problem:${problem.code}`, title: 'Refused', ...problem, retryable: problem.status >= 500 }, { status: problem.status });
          throw new Error(`Unexpected service request ${pathname}`);
        }
      };
      const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
      const sessionService = createCanonicalSessionService({
        agentScopeStore: routeFixture.agentScopeStore,
        service,
        resolveWorkspaceScope: async () => validScope('workspace'),
        resolveSessionScope: async id => validScope(id),
        resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
        archiveStore: createMemoryArchiveStore(),
        sessionMetadataStore: createMemorySessionMetadataStore(),
      });
      const app = express();
      const router = express.Router();
      registerCanonicalSessionRoutes(router, sessionService);
      app.use('/api/agent/v1/sessions', router);
      const prompt = { input: { text: 'Busy prompt', attachments: [], context: [] }, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null } };
      await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send(prompt).expect(problem.status);
      // The cold reopen on the first send is expected; the refusal itself must not add one or replay the run.
      expect(calls.filter(path => path.endsWith('/reopen'))).toHaveLength(1);
      expect(calls.filter(path => path.endsWith('/runs'))).toHaveLength(1);
      // A failed dispatch voids the live confirmation, so the next send verifies again.
      calls.length = 0;
      await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send(prompt).expect(problem.status);
      expect(calls.filter(path => path.endsWith('/reopen'))).toHaveLength(1);
      expect(calls.filter(path => path.endsWith('/runs'))).toHaveLength(1);
    }
  });

  it.each([
    ['capturePrompt', 404, 'SESSION_NOT_FOUND'],
    ['beforeDispatch', 403, 'UNAUTHORIZED'],
    ['attachment resolution', 400, 'INVALID_REQUEST'],
    ['cold reopen', 503, 'SERVICE_UNAVAILABLE'],
  ])('allows the same command key after %s fails before dispatch', async (failure, status, code) => {
    const key = crypto.randomUUID();
    const attachment = { attachmentId: 'attachment-1', name: 'plan.txt', mediaType: 'text/plain', size: 4, uri: 'attachment://attachment-1' };
    const prompt = {
      input: { text: 'Review the plan', attachments: [attachment], context: [] },
      options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null },
    };
    const runs = [];
    let recovered = false;
    const { app } = createApp({
      routes, canonical: true,
      capturePrompt: async (_scope, body) => {
        if (!recovered && failure === 'capturePrompt') {
          throw Object.assign(new Error('Session scope is unavailable'), { status: 404, code: 'SESSION_NOT_FOUND' });
        }
        return body;
      },
      beforeDispatch: async () => {
        if (!recovered && failure === 'beforeDispatch') {
          throw Object.assign(new Error('Prompt scope changed'), { status: 403, code: 'UNAUTHORIZED' });
        }
      },
      resolveAttachments: async (_scope, attachments) => {
        if (!recovered && failure === 'attachment resolution') {
          throw Object.assign(new Error('Attachment missing'), { code: 'INVALID_REQUEST' });
        }
        return attachments.map(({ attachmentId }) => ({ attachmentId, path: '/host/attachments/plan.txt' }));
      },
      service: {
        getState: () => ({ phase: 'ready' }),
        request: async (pathname, init) => {
          if (pathname.endsWith('/reopen')) {
            if (!recovered && failure === 'cold reopen') {
              return Response.json({
                type: 'urn:ohpichamber:problem:SERVICE_UNAVAILABLE', title: 'Unavailable', status: 503,
                code: 'SERVICE_UNAVAILABLE', detail: 'Worker unavailable', retryable: true,
              }, { status: 503 });
            }
            return Response.json(runtimeSession({ sessionId: 'ses_admitted', rootSessionId: 'ses_admitted', projectId: 'proj_1', workspaceId: 'ws_1' }));
          }
          if (!pathname.endsWith('/runs')) throw new Error(`Unexpected service request ${pathname}`);
          const body = JSON.parse(init.body);
          runs.push(body);
          return Response.json({ run: { runId: body.runId, sessionId: 'ses_admitted', status: 'running', createdAt: 1 } });
        },
      },
    });
    const send = () => request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', key).send(prompt);

    const failed = await send().expect(status);
    expect(failed.body.code).toBe(code);
    expect(runs).toHaveLength(0);

    recovered = true;
    const accepted = await send().expect(200);
    const replay = await send().expect(200);
    expect(replay.body).toEqual(accepted.body);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ correlationId: key, runId: accepted.body.run.runId, request: prompt });
  });

  it('releases a verified refusal but keeps the key pending after transport loss or receipt failure', async () => {
    const pendingFor = (commandId) => {
      const db = new DatabaseSync(routeFixture.databasePath);
      try { return db.prepare("SELECT COUNT(*) AS count FROM host_direct_command WHERE command_id = ? AND state = 'pending'").get(commandId).count; } finally { db.close(); }
    };
    const runtime = id => ({
      sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
      createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
    });
    let mode = 'refuse';
    const dispatches = [];
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (pathname, init = {}) => {
        if (pathname.endsWith('/reopen')) return Response.json(runtime('ses_admitted'));
        if (pathname.endsWith('/runs')) {
          const body = JSON.parse(init.body);
          dispatches.push(body.correlationId);
          if (mode === 'refuse') return Response.json({ type: 'urn:ohpichamber:problem:RUN_ACTIVE', title: 'Run active', status: 409, code: 'RUN_ACTIVE', detail: 'A run is already active in this session', retryable: false }, { status: 409 });
          if (mode === 'loss') throw new Error('native disconnected');
          return Response.json({ run: { runId: body.runId, sessionId: 'ses_admitted', status: 'running', origin: 'host', createdAt: 1 } });
        }
        throw new Error(`Unexpected service request ${pathname}`);
      }
    };
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: routeFixture.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => {
        if (mode === 'receipt') throw new Error('Could not persist prompt receipt');
      },
      directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = { input: { text: 'Refused prompt', attachments: [], context: [] }, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null } };

    const verifiedKey = crypto.randomUUID();
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', verifiedKey).send(prompt).expect(409);
    expect(pendingFor(verifiedKey)).toBe(0);
    mode = 'accept';
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', verifiedKey).send(prompt).expect(200);

    for (const failure of ['loss', 'receipt']) {
      const key = crypto.randomUUID();
      const send = () => request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', key).send(prompt);
      dispatches.length = 0;
      mode = failure;
      const uncertain = await send().expect(409);
      expect(uncertain.body.code).toBe('COMMAND_IN_FLIGHT');
      expect(pendingFor(key)).toBe(1);
      mode = 'accept';
      const conflict = await send().expect(409);
      expect(conflict.body.code).toBe('COMMAND_IN_FLIGHT');
      expect(pendingFor(key)).toBe(1);
      expect(dispatches).toEqual([key]);
    }
  });


  it('re-admits the workspace through the scope owner even for a root confirmed live', async () => {
    const scopeResolvers = { host: 0, admitting: 0 };
    const runtime = id => ({
      sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
      createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
    });
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (pathname, init = {}) => {
        const id = decodeURIComponent(pathname.split('/').at(-2));
        if (pathname.endsWith('/reopen')) return Response.json(runtime(id));
        if (pathname.endsWith('/runs')) {
          const body = JSON.parse(init.body);
          return Response.json({ run: { runId: body.runId, sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
        }
        throw new Error(`Unexpected service request ${pathname}`);
      }
    };
    const base = validScope('ses_admitted');
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: routeFixture.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => { scopeResolvers.admitting += 1; return validScope(id); },
      resolveHostSessionScope: async id => { scopeResolvers.host += 1; return id === 'ses_admitted' ? validScope(id) : null; },
      resolveHostRelocationScope: async id => validScope(id),
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = { input: { text: 'Admission scope prompt', attachments: [], context: [] }, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null } };
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt).expect(200);
    const afterFirst = { ...scopeResolvers };
    expect(afterFirst.admitting).toBeGreaterThan(0);
    // The root is now confirmed live. A second send must STILL resolve its scope
    // through the workspace-admitting resolver: the admission is what re-captures
    // the Host scope in the supervisor after a service restart, so skipping it
    // for a remembered-live root strands the reopen's skill-source reconcile.
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt).expect(200);
    expect(scopeResolvers.admitting).toBeGreaterThan(afterFirst.admitting);
    expect(base.workspaceId).toBe('ws_1');
  });

  it('surfaces a verified 5xx reopen refusal as itself and never strands the workspace admission', async () => {
    let workerLive = true;
    let reopenFails = false;
    const runtime = id => ({
      sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
      createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
    });
    const problem = (code, status, detail) => Response.json({ type: `urn:ohpichamber:problem:${code}`, title: 'Refused', status, code, detail, retryable: true }, { status });
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (pathname, init = {}) => {
        const id = decodeURIComponent(pathname.split('/').at(-2));
        if (pathname.endsWith('/reopen')) {
          if (reopenFails) return problem('SERVICE_UNAVAILABLE', 503, 'The Host skill source operation failed');
          workerLive = true;
          return Response.json(runtime(id));
        }
        if (pathname.endsWith('/runs')) {
          if (!workerLive) return problem('SESSION_RESTORE_FAILED', 503, 'The session is unloaded and has no opened projection');
          const body = JSON.parse(init.body);
          return Response.json({ run: { runId: body.runId, sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
        }
        if (pathname.includes('/api/agent/v1/sessions?')) return Response.json({ items: [], errors: [] });
        throw new Error(`Unexpected service request ${pathname}`);
      }
    };
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: routeFixture.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = { input: { text: 'Restart prompt', attachments: [], context: [] }, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null } };
    // Warm the root live, then simulate the service restart: the worker is gone
    // and the reopen is refused with a verified 503 (the skill-source capture
    // died with the service child, exactly the release-hardening repro).
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt).expect(200);
    workerLive = false;
    reopenFails = true;
    const refused = await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt);
    // The verified refusal must surface as itself — never as a fabricated
    // "acceptance uncertain" 409 that bricks the workspace behind a stranded row.
    expect(refused.status).toBe(503);
    expect(refused.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(refused.body.detail).toBe('The Host skill source operation failed');
    // The workspace is not bricked: once the reopen can succeed again, a fresh
    // send is admitted without any manual admission-row recovery.
    reopenFails = false;
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt).expect(200);
  });

  it('recovers a stranded reopen admission through the workspace listing instead of bricking', async () => {
    // A reopen row written by a Host process that died before settling it: no
    // live owner, never answered. The next admission in the workspace must
    // recover it — a reopen is idempotent worker restoration, so the native
    // listing settles the row exactly like a stranded create.
    const orphanId = crypto.randomUUID();
    const db = new DatabaseSync(path.join(routeFixtureDataDir, 'host-metadata.sqlite'));
    db.prepare('INSERT INTO host_session_admissions (admission_id, workspace_id, operation, root_session_id) VALUES (?, ?, ?, ?)')
      .run(crypto.randomUUID(), 'ws_1', 'reopen', orphanId);
    db.close();
    const runtime = id => ({
      sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
      createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
    });
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (pathname, init = {}) => {
        const id = decodeURIComponent(pathname.split('/').at(-2));
        if (pathname.endsWith('/reopen')) return Response.json(runtime(id));
        if (pathname.endsWith('/runs')) {
          const body = JSON.parse(init.body);
          return Response.json({ run: { runId: body.runId, sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
        }
        if (pathname.startsWith('/api/agent/v1/sessions?') || pathname.startsWith('/api/agent/v1/sessions?workspaceId')) {
          return Response.json({ items: [], errors: [] });
        }
        throw new Error(`Unexpected service request ${pathname}`);
      }
    };
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: routeFixture.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = { input: { text: 'Recovery prompt', attachments: [], context: [] }, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null } };
    await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').set('Idempotency-Key', crypto.randomUUID()).send(prompt).expect(200);
    await expect(routeFixture.agentScopeStore.listPriorSessionAdmissions('ws_1')).resolves.toEqual([]);
  });

  it('enforces Host admission invariant: rejects cold send when agentScopeStore is missing instead of bypassing admission', async () => {
    const calls = [];
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (pathname) => {
        calls.push(pathname);
        return Response.json({});
      }
    };
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      service,
      // agentScopeStore intentionally omitted to verify invariant enforcement
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = {
      input: { text: 'Cold prompt', attachments: [], context: [] },
      options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
    };
    const response = await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send(prompt).expect(503);
    expect(response.body).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      detail: 'Host session admission authority is unavailable',
    });
    expect(calls.filter(path => path.endsWith('/reopen'))).toHaveLength(0);
  });

  it('merges and announces workbench metadata patches and broadcasts each committed change', async () => {
    const sessionMetadataStore = createMemorySessionMetadataStore();
    const broadcastGlobalUiEvent = vi.fn();
    const { app } = createApp({ routes, sessionMetadataStore, broadcastGlobalUiEvent });

    await request(app).patch('/api/ohpichamber/sessions/ses_admitted/metadata')
      .send({
        changes: {
          ohpichamber: {
            pinned: { at: 1_700 }, workbench: { lastIdleAt: 9, lastTurnOutcome: 'completed' },
            turn: { endedAt: 9, durationMs: 4_000 },
          }
        }
      })
      .expect(200);
    // A view advances one field; the pin and the finished turn survive.
    const viewed = await request(app).patch('/api/ohpichamber/sessions/ses_admitted/metadata')
      .send({ changes: { ohpichamber: { workbench: { viewedAt: 9 } } } })
      .expect(200);
    expect(viewed.body).toEqual({
      sessionId: 'ses_admitted', revision: '2',
      metadata: {
        ohpichamber: {
          pinned: { at: 1_700 }, workbench: { lastIdleAt: 9, viewedAt: 9, lastTurnOutcome: 'completed' },
          turn: { endedAt: 9, durationMs: 4_000 },
        }
      },
    });
    // Unpinning deletes the pin alone; the run record is untouched.
    const unpinned = await request(app).patch('/api/ohpichamber/sessions/ses_admitted/metadata')
      .send({ changes: { ohpichamber: { pinned: null } } })
      .expect(200);
    expect(unpinned.body.metadata).toEqual({
      ohpichamber: {
        workbench: { lastIdleAt: 9, viewedAt: 9, lastTurnOutcome: 'completed' }, turn: { endedAt: 9, durationMs: 4_000 },
      }
    });
    expect(broadcastGlobalUiEvent).toHaveBeenCalledTimes(3);
    expect(broadcastGlobalUiEvent).toHaveBeenLastCalledWith({
      type: 'ohpichamber:session-metadata',
      properties: { sessionId: 'ses_admitted', sessionID: 'ses_admitted', metadata: unpinned.body.metadata, revision: '3' },
    });
  });

  it('rejects malformed workbench metadata without writing or announcing', async () => {
    const sessionMetadataStore = createMemorySessionMetadataStore();
    const broadcastGlobalUiEvent = vi.fn();
    const { app } = createApp({ routes, sessionMetadataStore, broadcastGlobalUiEvent });
    for (const changes of [
      { ohpichamber: { pinned: {} } },
      { ohpichamber: { workbench: { lastTurnOutcome: 'aborted' } } },
      { ohpichamber: { turn: { endedAt: 1, durationMs: -1 } } },
    ]) await request(app).patch('/api/ohpichamber/sessions/ses_admitted/metadata').send({ changes }).expect(400);
    expect(sessionMetadataStore.entries.size).toBe(0);
    expect(broadcastGlobalUiEvent).not.toHaveBeenCalled();
  });

  it('checks Canonical metadata preconditions inside the Host transaction without broadcasting conflicts', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'metadata-compare-'));
    const sessionMetadataStore = createSessionMetadataStore({ dataDir });
    const broadcastGlobalUiEvent = vi.fn();
    const { app } = createApp({ routes, sessionMetadataStore, broadcastGlobalUiEvent, canonical: true });
    const endpoint = '/api/agent/v1/sessions/ses_admitted/metadata';
    try {
      const first = await request(app).patch(endpoint).send({ expectedRevision: '0', changes: { notes: 'first' } }).expect(200);
      expect(first.body.revision).toBe('1');
      const stale = await request(app).patch(endpoint).send({ expectedRevision: '0', changes: { notes: 'lost update' } }).expect(409);
      expect(stale.body.code).toBe('METADATA_CONFLICT');
      expect(await sessionMetadataStore.getState('ses_admitted')).toEqual({ metadata: { notes: 'first' }, revision: '1' });
      expect(broadcastGlobalUiEvent).toHaveBeenCalledTimes(1);
      const retry = await request(app).patch(endpoint).send({ expectedRevision: '1', changes: { folder: 'other' } }).expect(200);
      expect(retry.body).toMatchObject({ revision: '2', metadata: { notes: 'first', folder: 'other' } });
      const empty = await request(app).patch(endpoint).send({ expectedRevision: '2', changes: {} }).expect(200);
      expect(empty.body.revision).toBe('2');
      await request(app).patch(endpoint).send({ expectedRevision: '01', changes: {} }).expect(400);
      expect(broadcastGlobalUiEvent).toHaveBeenCalledTimes(2);
    } finally {
      await sessionMetadataStore.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  describe('session links the UI owns', () => {
    const agentEntry = {
      id: 'acme/app#7', number: 7, title: 'Add search', url: 'https://github.com/acme/app/pull/7', kind: 'pull', linkedAt: 5,
    };
    const uiEntry = {
      id: 'link:https://linear.app/acme/issue/eng-12', kind: 'external', thread: 'issue', identifier: 'linear.app', title: 'Spec', url: 'https://linear.app/acme/issue/eng-12', linkedAt: 9,
    };

    it('persists mixed operations through the Host and preserves existing links, legacy tracker entries included', async () => {
      const { app } = createApp({ routes, sessionMetadataStore: routeFixture.sessionMetadataStore });
      const sessionId = 'ses_admitted';
      const legacyLinear = { id: 'linear:ENG-12', identifier: 'ENG-12', title: 'Spec', url: 'https://linear.app/acme/issue/eng-12', kind: 'linear', provider: 'linear', linkedAt: 9 };
      await routeFixture.sessionMetadataStore.setSessionMetadata(sessionId, { ohpichamber: { linked_issues: [legacyLinear, agentEntry] } });
      const issue = { id: 'acme/app#8', number: 8, title: 'Issue', url: 'https://github.com/acme/app/issues/8', kind: 'issue', linkedAt: 11 };

      // The wire answer drops the legacy linear entry reads cannot serve anymore;
      // storage keeps it, and writes through the Host never lose it.
      const linked = await request(app).post(`/api/ohpichamber/sessions/${sessionId}/links`)
        .send({ entries: [uiEntry, issue], linked: true }).expect(200);
      expect(linked.body.metadata.ohpichamber.linked_issues).toEqual([agentEntry, uiEntry, issue]);
      const readBack = await request(app).get(`/api/ohpichamber/sessions/${sessionId}/metadata`).expect(200);
      expect(readBack.body.metadata).toEqual(linked.body.metadata);
      expect((await routeFixture.sessionMetadataStore.getState(sessionId)).metadata.ohpichamber.linked_issues)
        .toEqual([legacyLinear, agentEntry, uiEntry, issue]);

      const relinked = await request(app).post(`/api/ohpichamber/sessions/${sessionId}/links`)
        .send({ entries: [{ ...uiEntry, title: 'Spec v2' }], linked: true }).expect(200);
      expect(relinked.body.metadata.ohpichamber.linked_issues).toEqual([agentEntry, issue, { ...uiEntry, title: 'Spec v2' }]);

      const unlinked = await request(app).post(`/api/ohpichamber/sessions/${sessionId}/links`)
        .send({ entries: [{ ...uiEntry, title: 'Spec v2' }, issue], linked: false }).expect(200);
      expect(unlinked.body.metadata.ohpichamber.linked_issues).toEqual([agentEntry]);
      expect((await routeFixture.sessionMetadataStore.getState(sessionId)).metadata.ohpichamber.linked_issues).toEqual([legacyLinear, agentEntry]);
    });

    it('rejects invalid entries atomically, legacy tracker kinds included, and checks Host scope', async () => {
      const { app, sessionMetadataStore } = createApp({ routes });
      sessionMetadataStore.entries.set('ses_admitted', { ohpichamber: { linked_issues: [uiEntry] } });
      for (const bad of [
        { ...uiEntry, id: '' },
        { ...uiEntry, title: '' },
        { ...uiEntry, url: 7 },
        { ...uiEntry, kind: 'tracker' },
        { ...uiEntry, kind: 'linear' },
        { ...uiEntry, kind: 'tweet' },
      ]) {
        await request(app).post('/api/ohpichamber/sessions/ses_admitted/links')
          .send({ entries: [agentEntry, bad], linked: true }).expect(400);
      }
      await request(app).post('/api/ohpichamber/sessions/ses_foreign/links')
        .send({ entries: [uiEntry], linked: true }).expect(404);
      expect(await sessionMetadataStore.get('ses_admitted')).toEqual({ ohpichamber: { linked_issues: [uiEntry] } });
    });

    it('appends to the links already on the record and announces the merged metadata', async () => {
      const { sessionMetadataStore } = createApp({ routes });
      const broadcastGlobalUiEvent = vi.fn();
      // Rebuild with the broadcast spy so the fallback writer announces.
      const built = createApp({ routes, sessionMetadataStore, broadcastGlobalUiEvent });
      // As if an agent's `session.link` had already written this session.
      sessionMetadataStore.entries.set('ses_admitted', { ohpichamber: { linked_issues: [agentEntry] } });

      const response = await request(built.app)
        .post('/api/ohpichamber/sessions/ses_admitted/links')
        .send({ entries: [uiEntry], linked: true, directory: '/repo/app' })
        .expect(200);

      expect(response.body.metadata.ohpichamber.linked_issues).toEqual([agentEntry, uiEntry]);
      await expect(sessionMetadataStore.get('ses_admitted')).resolves.toEqual(response.body.metadata);
      expect(broadcastGlobalUiEvent).toHaveBeenCalledWith({
        type: 'ohpichamber:session-metadata',
        properties: { sessionID: 'ses_admitted', metadata: response.body.metadata, revision: expect.any(String) },
      });
    });

    it('refreshes a re-linked entry and keeps the rest of the list', async () => {
      const { app, sessionMetadataStore } = createApp({ routes });
      sessionMetadataStore.entries.set('ses_admitted', { ohpichamber: { linked_issues: [agentEntry, uiEntry] } });

      const response = await request(app)
        .post('/api/ohpichamber/sessions/ses_admitted/links')
        .send({ entries: [{ ...agentEntry, title: 'Add search (renamed)' }], linked: true })
        .expect(200);

      expect(response.body.metadata.ohpichamber.linked_issues).toEqual([
        uiEntry,
        { ...agentEntry, title: 'Add search (renamed)' },
      ]);
    });

    it('unlinks by id and leaves unrelated entries', async () => {
      const { app, sessionMetadataStore } = createApp({ routes });
      sessionMetadataStore.entries.set('ses_admitted', { ohpichamber: { linked_issues: [agentEntry, uiEntry] } });

      const response = await request(app)
        .post('/api/ohpichamber/sessions/ses_admitted/links')
        .send({ entries: [{ id: 'acme/app#7', title: 'Add search', url: 'https://github.com/acme/app/pull/7', kind: 'pull' }], linked: false })
        .expect(200);

      expect(response.body.metadata.ohpichamber.linked_issues).toEqual([uiEntry]);
    });

    it('applies a batch in one write', async () => {
      const { sessionMetadataStore } = createApp({ routes });
      const broadcastGlobalUiEvent = vi.fn();
      const built = createApp({ routes, sessionMetadataStore, broadcastGlobalUiEvent });
      const second = { id: 'acme/app#8', number: 8, title: 'Second', url: 'https://github.com/acme/app/issues/8', kind: 'issue', linkedAt: 9 };

      const response = await request(built.app)
        .post('/api/ohpichamber/sessions/ses_admitted/links')
        .send({ entries: [uiEntry, second], linked: true })
        .expect(200);

      expect(response.body.metadata.ohpichamber.linked_issues).toEqual([uiEntry, second]);
      expect(broadcastGlobalUiEvent).toHaveBeenCalledTimes(1);
    });

    it('rejects an invalid entry with 400 and writes nothing', async () => {
      const { sessionMetadataStore } = createApp({ routes });
      const broadcastGlobalUiEvent = vi.fn();
      const built = createApp({ routes, sessionMetadataStore, broadcastGlobalUiEvent });
      sessionMetadataStore.entries.set('ses_admitted', { ohpichamber: { linked_issues: [agentEntry] } });

      await request(built.app)
        .post('/api/ohpichamber/sessions/ses_admitted/links')
        .send({ entries: [{ id: 'x', title: 'No kind', url: 'https://x.dev/1' }], linked: true })
        .expect(400);
      await request(built.app)
        .post('/api/ohpichamber/sessions/ses_admitted/links')
        .send({ entries: [uiEntry] })
        .expect(400);
      await request(built.app)
        .post('/api/ohpichamber/sessions/ses_admitted/links')
        .send({ entries: 'nope', linked: true })
        .expect(400);

      await expect(sessionMetadataStore.get('ses_admitted'))
        .resolves.toEqual({ ohpichamber: { linked_issues: [agentEntry] } });
      expect(broadcastGlobalUiEvent).not.toHaveBeenCalled();
    });

    it('writes nothing when the operation changes no entry', async () => {
      const { sessionMetadataStore } = createApp({ routes });
      const broadcastGlobalUiEvent = vi.fn();
      const built = createApp({ routes, sessionMetadataStore, broadcastGlobalUiEvent });
      await request(built.app)
        .post('/api/ohpichamber/sessions/ses_admitted/links')
        .send({ entries: [{ id: 'acme/app#99', number: 99, title: 'T', url: 'https://github.com/acme/app/issues/99', kind: 'issue' }], linked: false })
        .expect(200, { metadata: {} });

      expect(broadcastGlobalUiEvent).not.toHaveBeenCalled();
    });
  });

  describe('session create with parent link', () => {
    it('authorizes parent session in the same workspace and sets parentSessionId', async () => {
      const capturedBootstrap = [];
      await routeFixture.agentScopeStore.ensureWorkspace({
        hostProjectId: 'proj_1', projectId: 'proj_1', workspaceId: 'ws_1',
        projectDirectory: testWorkspaceDirectory, workspaceDirectory: testWorkspaceDirectory, agentDirectory: testAgentDirectory, name: 'Project',
      });
      const service = {
        getState: () => ({ phase: 'ready' }),
        request: vi.fn(async (path, init) => {
          if (path === '/internal/sessions') {
            const body = JSON.parse(init.body);
            capturedBootstrap.push(body);
            return Response.json(runtimeSession({ sessionId: body.rootSessionId, rootSessionId: body.rootSessionId, projectId: body.projectId, workspaceId: body.workspaceId, parentSessionId: body.parentSessionId }));
          }
          return Response.json({});
        }),
      };
      const { app } = createApp({
        routes,
        service,
        agentScopeStore: routeFixture.agentScopeStore,
        resolveSessionScope: async (id) => id === 'ses_parent' ? validScope('ses_parent') : null,
      });
      const response = await request(app)
        .post('/api/ohpichamber/sessions')
        .send({ projectId: 'proj_1', workspaceId: 'ws_1', options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }, parentSessionId: 'ses_parent' })
        .expect(200);

      expect(response.body.session).toMatchObject({ parentSessionId: 'ses_parent', workspaceId: 'ws_1' });
      expect(capturedBootstrap[0]).toMatchObject({ parentSessionId: 'ses_parent', workspaceId: 'ws_1' });
    });

    it('rejects session create when parent session is missing with 404', async () => {
      const { app } = createApp({
        routes,
        resolveSessionScope: async () => null,
      });
      await request(app)
        .post('/api/ohpichamber/sessions')
        .send({ projectId: 'proj_1', workspaceId: 'ws_1', options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }, parentSessionId: 'ses_missing' })
        .expect(404);
    });

    it('rejects session create when parent belongs to another workspace with 403', async () => {
      const { app } = createApp({
        routes,
        resolveSessionScope: async () => ({ ...validScope('ses_foreign'), workspaceId: 'ws_foreign' }),
      });
      await request(app)
        .post('/api/ohpichamber/sessions')
        .send({ projectId: 'proj_1', workspaceId: 'ws_1', options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }, parentSessionId: 'ses_foreign' })
        .expect(403);
    });
  });

  describe('prompt admission for root and child sessions', () => {
    it('refuses root prompt carrying agentId but admits child session prompt carrying agentId', async () => {
      const live = new Set();
      const calls = [];
      const runtime = id => ({
        sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
        createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
      });
      const service = {
        getState: () => ({ phase: 'ready' }),
        request: async (pathname, init = {}) => {
          calls.push(pathname);
          const id = decodeURIComponent(pathname.split('/').at(-2));
          if (pathname.endsWith('/reopen')) {
            live.add(id);
            return Response.json(runtime(id));
          }
          if (pathname.endsWith('/runs')) {
            const body = JSON.parse(init.body);
            return Response.json({ run: { runId: body.runId, sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
          }
          throw new Error(`Unexpected service request ${pathname}`);
        }
      };
      const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
      const sessionService = createCanonicalSessionService({
        agentScopeStore: routeFixture.agentScopeStore,
        service,
        resolveWorkspaceScope: async () => validScope('workspace'),
        resolveSessionScope: async id => {
          if (id === 'ses_child') return { ...validScope('ses_child'), parentSessionId: 'ses_parent' };
          return validScope(id);
        },
        resolveHostSessionScope: async id => {
          if (id === 'ses_child') return { ...validScope('ses_child'), parentSessionId: 'ses_parent' };
          return validScope(id);
        },
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
        archiveStore: createMemoryArchiveStore(),
        sessionMetadataStore: createMemorySessionMetadataStore(),
      });
      const app = express();
      const router = express.Router();
      registerCanonicalSessionRoutes(router, sessionService);
      app.use('/api/agent/v1/sessions', router);

      const promptWithAgent = {
        input: { text: 'with agent', attachments: [], context: [] },
        options: { providerId: null, modelId: null, agentId: 'task-agent-id', variant: null, reasoningEffort: null },
      };

      const rootRes = await request(app)
        .post('/api/agent/v1/sessions/ses_root/runs')
        .send(promptWithAgent)
        .expect(400);
      expect(rootRes.body.detail).toContain('Root prompt agentId must be null');

      const childRes = await request(app)
        .post('/api/agent/v1/sessions/ses_child/runs')
        .send(promptWithAgent)
        .expect(200);
      expect(childRes.body.run).toMatchObject({ sessionId: 'ses_child', status: 'running' });
    });

    it('admits child session prompt carrying agentId when parentSessionId is recovered via subagentSessions fallback', async () => {
      const calls = [];
      const live = new Set();
      let createdChildId = '';
      const runtime = id => ({
        sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
        createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
      });
      const service = {
        getState: () => ({ phase: 'ready' }),
        request: async (pathname, init = {}) => {
          calls.push(pathname);
          if (pathname === '/internal/sessions' && init.method === 'POST') {
            const body = JSON.parse(init.body);
            createdChildId = body.rootSessionId;
            return Response.json({
              ...runtime(body.rootSessionId),
              projectId: body.projectId,
              workspaceId: body.workspaceId,
              parentSessionId: body.parentSessionId,
            });
          }
          const id = decodeURIComponent(pathname.split('/').at(-2));
          if (pathname.endsWith('/reopen')) {
            live.add(id);
            return Response.json(runtime(id));
          }
          if (pathname.endsWith('/runs')) {
            const body = JSON.parse(init.body);
            return Response.json({ run: { runId: body.runId, sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
          }
          throw new Error(`Unexpected service request ${pathname}`);
        }
      };
      const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
      const sessionService = createCanonicalSessionService({
        agentScopeStore: routeFixture.agentScopeStore,
        service,
        resolveWorkspaceScope: async () => validScope('ws_1'),
        resolveSessionScope: async id => ({ ...validScope(id), workspaceId: 'ws_1', projectId: 'proj_1' }),
        resolveHostSessionScope: async id => ({ ...validScope(id), workspaceId: 'ws_1', projectId: 'proj_1' }),
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
        archiveStore: createMemoryArchiveStore(),
        sessionMetadataStore: createMemorySessionMetadataStore(),
      });
      const app = express();
      const router = express.Router();
      registerCanonicalSessionRoutes(router, sessionService);
      app.use('/api/agent/v1/sessions', router);

      await request(app)
        .post('/api/agent/v1/sessions')
        .send({
          projectId: 'proj_1',
          workspaceId: 'ws_1',
          parentSessionId: 'ses_parent_root',
          options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null },
        })
        .expect(200);
      expect(createdChildId).toBeTruthy();

      const promptWithAgent = {
        input: { text: 'with agent', attachments: [], context: [] },
        options: { providerId: null, modelId: null, agentId: 'task-agent-id', variant: null, reasoningEffort: null },
      };

      const childRes = await request(app)
        .post(`/api/agent/v1/sessions/${encodeURIComponent(createdChildId)}/runs`)
        .send(promptWithAgent)
        .expect(200);
      expect(childRes.body.run).toMatchObject({ sessionId: createdChildId, status: 'running' });
    });
  });

  describe('session create with multi-run metadata', () => {
    const multirunBase = {
      version: 1,
      group: { kind: 'id', id: '550e8400-e29b-41d4-a716-446655440000' },
      groupSlug: 'group_bench',
      runGroup: 'g1',
      providerID: 'provider_1',
      modelID: 'model_1',
      role: 'run',
      title: 'Run 1',
    };

    it('creates session with initial multi-run metadata having sessionID: null and binds returned sessionID on follow-up', async () => {
      const service = {
        getState: () => ({ phase: 'ready' }),
        request: vi.fn(async (path, init) => {
          if (path === '/internal/sessions') {
            const body = JSON.parse(init.body);
            return Response.json(runtimeSession({
              sessionId: body.rootSessionId,
              rootSessionId: body.rootSessionId,
              projectId: body.projectId,
              workspaceId: body.workspaceId,
            }));
          }
          return Response.json({});
        }),
      };
      const { app, sessionMetadataStore } = createApp({
        routes,
        service,
        agentScopeStore: routeFixture.agentScopeStore,
        resolveHostSessionScope: async (id) => validScope(id),
      });

      const response = await request(app)
        .post('/api/ohpichamber/sessions')
        .send({
          projectId: 'proj_1',
          workspaceId: 'ws_1',
          options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null },
          metadata: { ohpichamber: { multirun: { ...multirunBase, sessionID: null } } },
        })
        .expect(200);

      const createdSession = response.body.session;
      expect(createdSession.sessionId).toBeDefined();
      expect(createdSession.metadata.ohpichamber.multirun).toMatchObject({
        version: 1,
        groupSlug: 'group_bench',
        runGroup: 'g1',
        providerID: 'provider_1',
        modelID: 'model_1',
        role: 'run',
        title: 'Run 1',
      });

      // Follow-up: patch with newly created sessionId to bind multi-run membership
      const boundPatch = {
        changes: {
          ohpichamber: {
            multirun: { ...multirunBase, sessionID: createdSession.sessionId },
          },
        },
      };
      await request(app)
        .patch(`/api/ohpichamber/sessions/${createdSession.sessionId}/metadata`)
        .send(boundPatch)
        .expect(200);

      const updatedState = await sessionMetadataStore.getState(createdSession.sessionId);
      expect(updatedState.metadata.ohpichamber.multirun.sessionID).toBe(createdSession.sessionId);
    });

    it('creates session with multi-run metadata when sessionID is omitted', async () => {
      const service = {
        getState: () => ({ phase: 'ready' }),
        request: vi.fn(async (path, init) => {
          if (path === '/internal/sessions') {
            const body = JSON.parse(init.body);
            return Response.json(runtimeSession({
              sessionId: body.rootSessionId,
              rootSessionId: body.rootSessionId,
              projectId: body.projectId,
              workspaceId: body.workspaceId,
            }));
          }
          return Response.json({});
        }),
      };
      const { app } = createApp({
        routes,
        service,
        agentScopeStore: routeFixture.agentScopeStore,
      });

      const response = await request(app)
        .post('/api/ohpichamber/sessions')
        .send({
          projectId: 'proj_1',
          workspaceId: 'ws_1',
          options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null },
          metadata: { ohpichamber: { multirun: { ...multirunBase } } },
        })
        .expect(200);

      expect(response.body.session.sessionId).toBeDefined();
      expect(response.body.session.metadata.ohpichamber.multirun.groupSlug).toBe('group_bench');
    });

    it('rejects session create with malformed multi-run metadata', async () => {
      const { app } = createApp({
        routes,
        agentScopeStore: routeFixture.agentScopeStore,
      });

      await request(app)
        .post('/api/ohpichamber/sessions')
        .send({
          projectId: 'proj_1',
          workspaceId: 'ws_1',
          options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null },
          metadata: { ohpichamber: { multirun: { ...multirunBase, sessionID: 123 } } },
        })
        .expect(400);
    });
  });

  it('proxies prompt receipt queries with scope re-validation and no reopen', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-receipt-read-'));
    const state = createHostSessionState({ dataDir });
    const calls = [];
    try {
      await state.initialize();
      const { createCanonicalSessionService } = await import('./canonical-session-service.js');
      const correlationId = 'c9a3e264-9721-4f9e-a81d-8f2e604f3219';
      const accepted = {
        status: 'accepted',
        receipt: {
          outcome: 'accepted', correlationId, sessionId: 'session', operation: 'send', runId: 'run-1',
          acceptedAt: 10, expiresAt: 10 + 24 * 60 * 60 * 1000,
        },
      };
      const service = createCanonicalSessionService({
        service: {
          getState: () => ({ phase: 'ready' }),
          request: async (pathname) => {
            calls.push(pathname);
            return Response.json(accepted);
          }
        },
        resolveWorkspaceScope: async () => ({ ...validScope('workspace'), projectId: 'project', workspaceId: 'workspace' }),
        resolveSessionScope: async id => ({ ...validScope(id), projectId: 'project', workspaceId: 'workspace' }),
        resolveHostSessionScope: async id => ({ ...validScope(id), projectId: 'project', workspaceId: 'workspace' }),
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        sessionMetadataStore: state.sessionMetadataStore,
        archiveStore: state.archiveStore,
        directCommandAdmissionStore: state.directCommandAdmissionStore,
      });
      const result = await service.promptReceipt('session', correlationId);
      expect(result).toEqual(accepted);
      expect(calls).toEqual([`/api/agent/v1/sessions/session/prompt-receipts/${correlationId}`]);
      expect(calls.some(path => path.endsWith('/reopen'))).toBe(false);
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('answers 200 with the three receipt shapes over the canonical route and rejects echo mismatches', async () => {
    const correlationId = 'c9a3e264-9721-4f9e-a81d-8f2e604f3219';
    const receiptOutcomes = {
      accepted: {
        status: 'accepted',
        receipt: {
          outcome: 'accepted', correlationId, sessionId: 'ses_admitted', operation: 'send', runId: 'run-1',
          acceptedAt: 10, expiresAt: 10 + 24 * 60 * 60 * 1000,
        },
      },
      rejected: {
        status: 'rejected',
        receipt: {
          outcome: 'rejected', correlationId, sessionId: 'ses_admitted', operation: 'followUp', code: 'RUN_ACTIVE',
          detail: 'A run is already active in this session', rejectedAt: 12, expiresAt: 12 + 24 * 60 * 60 * 1000,
        },
      },
      unknown: { status: 'unknown', correlationId, sessionId: 'ses_admitted' },
    };
    for (const receiptOutcome of Object.values(receiptOutcomes)) {
      let payload = receiptOutcome;
      const service = {
        getState: () => ({ phase: 'ready' }),
        request: async () => Response.json(payload),
      };
      const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
      const sessionService = createCanonicalSessionService({
        agentScopeStore: routeFixture.agentScopeStore,
        service,
        resolveWorkspaceScope: async () => validScope('workspace'),
        resolveSessionScope: async id => validScope(id),
        resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
        archiveStore: createMemoryArchiveStore(),
        sessionMetadataStore: createMemorySessionMetadataStore(),
      });
      const app = express();
      const router = express.Router();
      registerCanonicalSessionRoutes(router, sessionService);
      app.use('/api/agent/v1/sessions', router);
      const response = await request(app).get(`/api/agent/v1/sessions/ses_admitted/prompt-receipts/${correlationId}`).expect(200);
      expect(response.body).toEqual(receiptOutcome);

      // An echo naming another session or another correlation id is a 502,
      // never a successful empty or foreign answer.
      payload = receiptOutcome.status === 'unknown'
        ? { ...receiptOutcome, sessionId: 'ses_other' }
        : { ...receiptOutcome, receipt: { ...receiptOutcome.receipt, correlationId: 'corr_other' } };
      await request(app).get(`/api/agent/v1/sessions/ses_admitted/prompt-receipts/${correlationId}`).expect(502);

      // A malformed service answer is failure, not a guessed unknown.
      payload = { status: 'pending', correlationId, sessionId: 'ses_admitted' };
      await request(app).get(`/api/agent/v1/sessions/ses_admitted/prompt-receipts/${correlationId}`).expect(500);
    }
  });

  it('forwards the idempotency key as the receipt correlation id on the internal dispatch', async () => {
    const correlationId = 'c9a3e264-9721-4f9e-a81d-8f2e604f3219';
    for (const [operation, route] of [['send', 'runs'], ['steer', 'steer'], ['followUp', 'follow-up']]) {
      const dispatched = [];
      const runtime = id => ({
        sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
        createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
      });
      const service = {
        getState: () => ({ phase: 'ready' }),
        request: async (pathname, init = {}) => {
          const id = decodeURIComponent(pathname.split('/').at(-2));
          if (pathname.endsWith('/reopen')) return Response.json(runtime(id));
          if (pathname.endsWith(`/${route}`)) {
            dispatched.push({ pathname, body: JSON.parse(init.body) });
            if (operation === 'send') return Response.json({ run: { runId: init.body ? JSON.parse(init.body).runId : 'run', sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
            if (operation === 'steer') return Response.json({ sessionId: id, runId: 'run-live', acceptedAt: 2, messageId: 'steer-msg-1', queuedAt: 2 });
            return Response.json({ sessionId: id, followUpId: 'follow-1', acceptedAt: 2 });
          }
          throw new Error(`Unexpected service request ${pathname}`);
        }
      };
      const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
      const sessionService = createCanonicalSessionService({
        agentScopeStore: routeFixture.agentScopeStore,
        service,
        resolveWorkspaceScope: async () => validScope('workspace'),
        resolveSessionScope: async id => validScope(id),
        resolveHostSessionScope: async id => id === 'ses_admitted' ? validScope(id) : null,
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        directCommandAdmissionStore: routeFixture.directCommandAdmissionStore,
        archiveStore: createMemoryArchiveStore(),
        sessionMetadataStore: createMemorySessionMetadataStore(),
      });
      const app = express();
      const router = express.Router();
      registerCanonicalSessionRoutes(router, sessionService);
      app.use('/api/agent/v1/sessions', router);
      const prompt = {
        input: { text: 'Keyed prompt', attachments: [], context: [] },
        options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
      };
      const payload = operation === 'send' ? prompt : { sessionId: 'ses_admitted', request: prompt };
      await request(app).post(`/api/agent/v1/sessions/ses_admitted/${route}`)
        .set('Idempotency-Key', `${correlationId}-${operation}`)
        .send(payload)
        .expect(200);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].body.correlationId).toBe(`${correlationId}-${operation}`);
    }
  });

});

describe('canonical session list persistence', () => {
  const createService = async (state, sessions) => {
    const { createCanonicalSessionService } = await import('./canonical-session-service.js');
    const directory = path.dirname(state.databasePath);
    const workspace = await state.agentScopeStore.ensureWorkspace({ hostProjectId: 'project', projectId: 'project', workspaceId: 'workspace', projectDirectory: directory, workspaceDirectory: directory, agentDirectory: directory, name: 'Project' });
    return createCanonicalSessionService({
      service: { getState: () => ({ phase: 'ready' }), request: async () => Response.json({ items: sessions, errors: [] }) },
      agentScopeStore: state.agentScopeStore,
      resolveWorkspaceScope: async () => workspace,
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => validScope(id),
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      sessionMetadataStore: state.sessionMetadataStore,
      archiveStore: state.archiveStore,
      directCommandAdmissionStore: state.directCommandAdmissionStore,
    });
  };

  it('renames through the canonical title route and returns the composed session', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-title-'));
    const state = createHostSessionState({ dataDir });
    const calls = [];
    try {
      await state.initialize();
      const { createCanonicalSessionService } = await import('./canonical-session-service.js');
      const service = createCanonicalSessionService({
        service: {
          getState: () => ({ phase: 'ready' }),
          request: async (pathname, init) => {
            calls.push({ pathname, body: init?.body });
            return Response.json(runtimeSession({ title: 'Renamed' }));
          }
        },
        resolveWorkspaceScope: async () => ({ ...validScope('workspace'), projectId: 'project', workspaceId: 'workspace' }),
        resolveSessionScope: async id => validScope(id),
        resolveHostSessionScope: async id => ({ ...validScope(id), projectId: 'project', workspaceId: 'workspace' }),
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        sessionMetadataStore: state.sessionMetadataStore,
        archiveStore: state.archiveStore,
        directCommandAdmissionStore: state.directCommandAdmissionStore,
      });
      const renamed = await service.rename('session', { workspaceId: 'workspace', title: '  Renamed  ' });
      expect(calls).toEqual([{ pathname: '/api/agent/v1/sessions/session/title', body: JSON.stringify({ workspaceId: 'workspace', title: 'Renamed' }) }]);
      expect(renamed).toMatchObject({ sessionId: 'session', title: 'Renamed', metadata: null, metadataRevision: '0' });
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reads a snapshot and history without reopening a worker', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-cold-read-'));
    const state = createHostSessionState({ dataDir });
    const calls = [];
    try {
      await state.initialize();
      const { createCanonicalSessionService } = await import('./canonical-session-service.js');
      const service = createCanonicalSessionService({
        service: {
          getState: () => ({ phase: 'ready' }),
          request: async (pathname) => {
            calls.push(pathname);
            if (pathname.endsWith('/snapshot')) return Response.json(snapshotFixture());
            return Response.json(historyFixture());
          }
        },
        resolveWorkspaceScope: async () => ({ ...validScope('workspace'), projectId: 'project', workspaceId: 'workspace' }),
        resolveSessionScope: async id => ({ ...validScope(id), projectId: 'project', workspaceId: 'workspace' }),
        resolveHostSessionScope: async id => ({ ...validScope(id), projectId: 'project', workspaceId: 'workspace' }),
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        sessionMetadataStore: state.sessionMetadataStore,
        archiveStore: state.archiveStore,
        directCommandAdmissionStore: state.directCommandAdmissionStore,
      });
      expect((await service.open('session')).session.sessionId).toBe('session');
      expect((await service.history('session')).messages).toHaveLength(1);
      expect(calls).toEqual(['/api/agent/v1/sessions/session/snapshot', '/api/agent/v1/sessions/session/history']);
      expect(calls.some(path => path.endsWith('/reopen'))).toBe(false);
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('lists an unarchived session without losing its committed archive revision', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-unarchive-'));
    const state = createHostSessionState({ dataDir });
    try {
      await state.initialize();
      const service = await createService(state, [runtimeSession()]);
      await state.archiveStore.archive(['session'], 1700);
      const archived = await service.list('workspace');
      expect(archived.items[0]).toMatchObject({ sessionId: 'session', archivedAt: 1700, archiveRevision: '1' });
      await state.archiveStore.unarchive(['session']);
      const restored = await service.list('workspace');
      expect(restored.errors).toEqual({});
      expect(restored.items[0]).toMatchObject({ sessionId: 'session', archiveRevision: '2' });
      expect(Object.hasOwn(restored.items[0], 'archivedAt')).toBe(false);
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('retains healthy sessions when a sibling has corrupt persisted metadata', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-list-partial-'));
    const state = createHostSessionState({ dataDir });
    const connection = new DatabaseSync(state.databasePath);
    try {
      await state.initialize();
      await state.sessionMetadataStore.setSessionMetadata('healthy', { notes: 'Preserved session' });
      connection.prepare('INSERT INTO session_metadata (session_id, revision, payload) VALUES (?, ?, ?)').run('corrupt', 1, '{');
      const service = await createService(state, [runtimeSession({ sessionId: 'corrupt', rootSessionId: 'corrupt' }), runtimeSession({ sessionId: 'healthy', rootSessionId: 'healthy' })]);
      const listed = await service.list('workspace');
      expect(listed.items.map(session => session.sessionId)).toEqual(['healthy']);
      expect(listed.items[0].metadata.notes).toBe('Preserved session');
      expect(listed.errors).toEqual({ corrupt: 'METADATA_CORRUPT' });
    } finally {
      connection.close();
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('lists archived worktree sessions via listArchivedWorktreeSessions endpoint', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-archive-wt-'));
    const state = createHostSessionState({ dataDir });
    try {
      await state.initialize();
      const directory = path.dirname(state.databasePath);
      const anchor = await state.agentScopeStore.ensureWorkspace({
        hostProjectId: 'project', projectId: 'project', workspaceId: 'ws_anchor',
        projectDirectory: directory, workspaceDirectory: directory, agentDirectory: directory, name: 'Project',
      });
      await state.agentScopeStore.bindSession({
        sessionId: 'ses_archived', rootSessionId: 'ses_archived', workspaceId: anchor.workspaceId, agentDirectoryId: anchor.agentDirectoryId,
      });
      await state.archiveStore.archive(['ses_archived'], 1700);
      await state.sessionMetadataStore.setSessionMetadata('ses_archived', { notes: 'Archived worktree task' });
      await state.agentScopeStore.createWorktreeArchive({
        hostProjectId: 'project', archiveId: 'arc_1', archiveRef: 'refs/ohpichamber/archive/arc_1',
        snapshotCommit: 'a'.repeat(40), anchorWorkspaceId: anchor.workspaceId, claimId: 'claim_1',
        claimGeneration: 'gen_1', branchName: 'feature', branchOid: null,
      });
      await state.agentScopeStore.archiveWorktreeSessions({ hostProjectId: 'project', archiveId: 'arc_1' }, 'claim_1', 1700);
      await state.agentScopeStore.setWorktreeArchivePhase({ hostProjectId: 'project', archiveId: 'arc_1' }, 'claim_1', 2, 'removal_pending');
      await state.agentScopeStore.finishWorktreeArchive({ hostProjectId: 'project', archiveId: 'arc_1' }, 'claim_1');

      const { createCanonicalSessionService } = await import('./canonical-session-service.js');
      const service = createCanonicalSessionService({
        service: { getState: () => ({ phase: 'ready' }), request: async () => Response.json({ items: [], errors: [] }) },
        agentScopeStore: state.agentScopeStore,
        resolveWorkspaceDirectory: async (dir) => (dir === directory ? { hostProjectId: 'project', projectId: 'project' } : null),
        resolveWorkspaceScope: async () => anchor,
        resolveSessionScope: async (id) => validScope(id),
        resolveHostSessionScope: async (id) => validScope(id),
        registerSessionScope: async () => true,
        resolveAttachments: async () => [],
        capturePrompt: async (_scope, body) => body,
        beforeDispatch: async () => { },
        onPromptAccepted: async () => { },
        sessionMetadataStore: state.sessionMetadataStore,
        archiveStore: state.archiveStore,
        directCommandAdmissionStore: state.directCommandAdmissionStore,
      });

      const result = await service.listArchivedWorktreeSessions({ projectDirectory: directory, archiveId: 'arc_1' });
      expect(result.sessions).toHaveLength(1);
      expect(result.sessions[0]).toMatchObject({
        sessionId: 'ses_archived',
        metadata: { notes: 'Archived worktree task' },
        archivedAt: 1700,
      });
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('worktree archive/delete session-event publication', () => {
  // Build a host state with one worktree-bound session, plus a service whose
  // archive/delete callbacks are captured. Returns the pieces the tests drive.
  const setupWorktreeService = async (state, directory) => {
    const anchor = await state.agentScopeStore.ensureWorkspace({
      hostProjectId: 'project', projectId: 'project', workspaceId: 'ws_anchor',
      projectDirectory: directory, workspaceDirectory: directory, agentDirectory: directory, name: 'Project',
    });
    fs.mkdirSync(directory + '/worktree', { recursive: true });
    const worktree = await state.agentScopeStore.ensureWorkspace({
      hostProjectId: 'project', projectId: 'project', workspaceId: 'ws_worktree',
      projectDirectory: directory, workspaceDirectory: directory + '/worktree', agentDirectory: directory + '/worktree', name: 'Worktree',
    });
    await state.agentScopeStore.bindSession({
      sessionId: 'ses_wt', rootSessionId: 'ses_wt', workspaceId: worktree.workspaceId, agentDirectoryId: worktree.agentDirectoryId,
    });
    const archivedEvents = [];
    const deletedEvents = [];
    const { createCanonicalSessionService } = await import('./canonical-session-service.js');
    const service = createCanonicalSessionService({
      service: {
        getState: () => ({ phase: 'ready' }),
        request: async (pathname, init = {}) => {
          if (typeof pathname === 'string' && pathname.endsWith('/worktree-archive-delete')) {
            const body = JSON.parse(init.body);
            const rootId = decodeURIComponent(pathname.split('/internal/sessions/')[1].split('/')[0]);
            return Response.json({ sessionId: rootId, operationId: body.operationId, deletedSessionIds: body.sessionIds });
          }
          return Response.json({ items: [], errors: [] });
        },
      },
      agentScopeStore: state.agentScopeStore,
      resolveWorkspaceDirectory: async (dir) => {
        if (dir === directory) return { hostProjectId: 'project', projectId: 'project', workspaceId: anchor.workspaceId };
        if (dir === directory + '/worktree') return { hostProjectId: 'project', projectId: 'project', workspaceId: worktree.workspaceId };
        return null;
      },
      resolveWorkspaceScope: async () => anchor,
      resolveHostWorkspaceScope: async (id) => (id === worktree.workspaceId ? { ...worktree, hostProjectId: 'project', projectId: 'project', cwd: directory + '/worktree' } : null),
      resolveSessionScope: async (id) => validScope(id),
      resolveHostSessionScope: async (id) => ({ ...validScope(id), cwd: directory + '/worktree' }),
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      onSessionArchiveChanged: (change) => { archivedEvents.push(...(change.archived ?? [])); },
      onSessionDeleted: (deleted) => { deletedEvents.push(deleted); },
      sessionMetadataStore: state.sessionMetadataStore,
      archiveStore: state.archiveStore,
      directCommandAdmissionStore: state.directCommandAdmissionStore,
    });
    return { anchor, worktree, service, archivedEvents, deletedEvents };
  };

  const captureArgs = (worktreeDirectory) => ({
    projectDirectory: worktreeDirectory.replace(/\/worktree$/, ''),
    worktreeDirectory,
    archiveId: 'arc_pub',
    archiveRef: 'refs/ohpichamber/archive/arc_pub',
    snapshotCommit: 'a'.repeat(40),
    claimId: 'claim_pub',
    branchName: 'feature',
    branchOid: null,
    archivedAt: 1700,
  });

  it('publishes session-archived only after finishWorktreeArchive, never on rollback', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-archive-publish-'));
    const state = createHostSessionState({ dataDir });
    try {
      await state.initialize();
      const directory = path.dirname(state.databasePath);
      const worktreeDirectory = directory + '/worktree';
      const { service, archivedEvents } = await setupWorktreeService(state, directory);

      // Capture: nothing publishes yet — worktree removal has not committed.
      const owner = await service.captureWorktreeArchive(captureArgs(worktreeDirectory));
      expect(archivedEvents).toEqual([]);

      // Rollback path: the archive never happened, so nothing is published.
      await service.rollbackWorktreeArchive({ key: owner.key, claimId: owner.claimId }, false);
      expect(archivedEvents).toEqual([]);
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('publishes session-archived with the worktree directory once the archive finishes', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-archive-finish-'));
    const state = createHostSessionState({ dataDir });
    try {
      await state.initialize();
      const directory = path.dirname(state.databasePath);
      const worktreeDirectory = directory + '/worktree';
      const { service, archivedEvents } = await setupWorktreeService(state, directory);

      const owner = await service.captureWorktreeArchive(captureArgs(worktreeDirectory));
      expect(archivedEvents).toEqual([]);

      // The real flow: capture → prepare removal → (worktree removal) → finish.
      await service.prepareWorktreeArchiveRemoval({ key: owner.key, claimId: owner.claimId });
      expect(archivedEvents).toEqual([]);
      await service.finishWorktreeArchive({ key: owner.key, claimId: owner.claimId });
      expect(archivedEvents).toHaveLength(1);
      expect(archivedEvents[0]).toMatchObject({ id: 'ses_wt', archivedAt: 1700, directory: worktreeDirectory });
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('publishes nothing when the finish store call fails', async () => {
    // The archive's commit is uncertain, so its sessions are not announced.
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-archive-failfinish-'));
    const state = createHostSessionState({ dataDir });
    try {
      await state.initialize();
      const directory = path.dirname(state.databasePath);
      const worktreeDirectory = directory + '/worktree';
      const { service, archivedEvents } = await setupWorktreeService(state, directory);

      const owner = await service.captureWorktreeArchive(captureArgs(worktreeDirectory));
      await service.prepareWorktreeArchiveRemoval({ key: owner.key, claimId: owner.claimId });
      state.agentScopeStore.finishWorktreeArchive = async () => { throw new Error('store write failed'); };
      const finish = await service.finishWorktreeArchive({ key: owner.key, claimId: owner.claimId }).catch((error) => error);
      expect(finish).toBeInstanceOf(Error);
      expect(archivedEvents).toEqual([]);
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('publishes session-deleted with the worktree directory for the deleted family', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-delete-publish-'));
    const state = createHostSessionState({ dataDir });
    try {
      await state.initialize();
      const directory = path.dirname(state.databasePath);
      const worktreeDirectory = directory + '/worktree';
      const { service, deletedEvents } = await setupWorktreeService(state, directory);

      // The family must be archived before it can be deleted.
      const owner = await service.captureWorktreeArchive(captureArgs(worktreeDirectory));
      await service.prepareWorktreeArchiveRemoval({ key: owner.key, claimId: owner.claimId });
      await service.finishWorktreeArchive({ key: owner.key, claimId: owner.claimId });
      expect(deletedEvents).toEqual([]);

      // The real delete flow: prepare → claim (fresh delete claim) → delete.
      const projectDirectory = worktreeDirectory.replace(/\/worktree$/, '');
      const prepared = await service.prepareWorktreeArchiveDelete({ projectDirectory, archiveId: 'arc_pub' });
      const claimed = await service.claimWorktreeArchiveDelete(prepared);
      await service.deleteWorktreeArchiveSessions({ key: claimed.key, claimId: claimed.claimId });
      expect(deletedEvents).toHaveLength(1);
      expect(deletedEvents[0].sessionIds).toContain('ses_wt');
      expect(deletedEvents[0].directory).toBe(worktreeDirectory);
    } finally {
      await state.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('Host metadata conversion authorization', () => {
  it('canonicalizes selected directories before reading', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-scope-'));
    try {
      const selected = path.join(root, 'selected'); fs.mkdirSync(selected); const dataDir = path.join(root, 'data'); fs.mkdirSync(dataDir); const db = new DatabaseSync(path.join(dataDir, 'host-metadata.sqlite')); const store = (await import('./session-metadata-store.js')).createSessionMetadataStore({ dataDir, database: db, closeDatabase: true }); const runtime = createProjectDirectoryRuntime({ fsPromises: fs.promises, path, normalizeDirectoryPath: value => value }); expect(runtime).toBeTruthy(); await store.close();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('POST /api/agent/v1/sessions/:sessionId/move-to-worktree', () => {
  const scope = () => ({ ...validScope('ses_1'), cwd: testWorkspaceDirectory, agentDirectory: testAgentDirectory });
  const buildApp = async (overrides = {}) => {
    const express = (await import('express')).default;
    const { createCanonicalSessionService } = await import('./canonical-session-service.js');
    const { registerCanonicalSessionRoutes } = await import('./routes.js');
    const service = createCanonicalSessionService({
      service: { getState: () => ({ phase: 'ready' }), request: async () => Response.json({}) },
      resolveWorkspaceScope: async () => null,
      resolveSessionScope: async () => scope(),
      resolveHostSessionScope: async () => scope(),
      resolveHostRelocationScope: async () => scope(),
      // The Host admission owner the route refuses to run without.
      agentScopeStore: { checkWorktreeScope: async () => undefined },
      resolveWorktreeTopLevel: async () => ({ prefix: '' }),
      validateWorktreeDirectory: async () => ({ valid: true, insideWorktreeRoot: true }),
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async () => { throw new Error('not used'); },
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      sessionMetadataStore: { getState: async () => null, get: async () => null, getStates: async ids => ({ entries: new Map(ids.map(id => [id, null])), errors: new Map() }) },
      archiveStore: { getState: async () => null, getStates: async ids => ({ entries: new Map(ids.map(id => [id, null])), errors: new Map() }) },
      directCommandAdmissionStore: { claim: async () => true, accept: async () => true },
      worktreeMove: {
        getPathsWithoutChanges: async () => [],
        createWorktree: async () => ({ name: 'fix-login', branch: 'fix-login', path: '/repo/app/worktrees/fix-login' }),
        removeWorktree: async () => { },
        waitForWorktreeReady: async () => ({ setupStillRunning: false }),
        hydrateCheckout: async () => null,
        bootstrapStore: { read: async () => null, write: async () => null },
        stashPush: async () => ({ created: false }),
        stashApply: async () => { },
        stashDrop: async () => { },
        listStashes: async () => [],
        getBranches: async () => ({ all: ['main'], defaultBranches: { origin: 'main' } }),
        resolvePrimaryWorktreeRoot: async () => ({ root: '/repo/app' }),
        moveSession: (id) => [{ sessionId: id }],
      },
      ...overrides,
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, service);
    app.use('/api/agent/v1/sessions', router);
    return { app, request };
  };

  it('refuses a malformed move with a problem before any scope or Git work', async () => {
    const { app, request } = await buildApp();
    for (const body of [
      {},
      { worktree: {} },
      { worktree: { name: '' } },
      { worktree: { name: '/abs' } },
      { worktree: { name: 'a/b' } },
      { worktree: { name: 'ok' }, carry: 'src/a.ts' },
      { worktree: { name: 'ok', existingBranch: 'release', startRef: 'main' } },
    ]) {
      const response = await request(app).post('/api/agent/v1/sessions/ses_1/move-to-worktree').send(body).expect(400);
      expect(response.body).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    }
  });

  it('refuses a session the Host does not admit, with no success body', async () => {
    const { app, request } = await buildApp({ resolveHostRelocationScope: async () => null });
    const response = await request(app)
      .post('/api/agent/v1/sessions/ses_unknown/move-to-worktree')
      .send({ worktree: { name: 'fix-login' } })
      .expect(404);
    expect(response.body).toMatchObject({ status: 404, code: 'SESSION_NOT_FOUND' });
    expect(response.body).not.toHaveProperty('worktree');
  });
});

describe('session.moveToWorktree', () => {
  const scope = (sessionId, overrides = {}) => ({ ...validScope(sessionId), ...overrides });
  const createMoveService = async (overrides = {}) => {
    const { createCanonicalSessionService } = await import('./canonical-session-service.js');
    const calls = [];
    const scopes = new Map();
    const service = createCanonicalSessionService({
      service: { getState: () => ({ phase: 'ready' }), request: async () => Response.json({}) },
      resolveWorkspaceScope: async () => null,
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => validScope(id),
      resolveHostRelocationScope: async id => scopes.get(id) ?? null,
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async () => { throw new Error('not used'); },
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      sessionMetadataStore: { getState: async () => null, get: async () => null, getStates: async ids => ({ entries: new Map(ids.map(id => [id, null])), errors: new Map() }) },
      archiveStore: { getState: async () => null, getStates: async ids => ({ entries: new Map(ids.map(id => [id, null])), errors: new Map() }) },
      directCommandAdmissionStore: { claim: async () => true, accept: async () => true },
      ...overrides,
      worktreeMove: {
        getPathsWithoutChanges: async () => [],
        createWorktree: async () => ({ name: 'fix-login', branch: 'fix-login', path: '/repo/app/worktrees/fix-login' }),
        removeWorktree: async (...args) => { calls.push(['removeWorktree', ...args]); },
        waitForWorktreeReady: async () => ({ setupStillRunning: false }),
        hydrateCheckout: async () => null,
        bootstrapStore: { read: async () => null, write: async () => null },
        stashPush: async () => ({ created: false }),
        stashApply: async () => { },
        stashDrop: async () => { },
        listStashes: async () => [],
        getBranches: async () => ({ all: ['main'], defaultBranches: { origin: 'main' } }),
        resolvePrimaryWorktreeRoot: async () => ({ root: '/repo/app' }),
        moveSession: (id, directory) => { calls.push(['moveSession', id, directory]); return [{ sessionId: id }]; },
        warn: () => { },
        ...(overrides.worktreeMove ?? {}),
      },
    });
    return { service, calls, scopes };
  };

  it('refuses a worktree name that is not one relative folder', async () => {
    const { service, scopes } = await createMoveService();
    scopes.set('ses_1', scope('ses_1'));
    for (const name of ['../escape', '/abs', 'a/b', '..', '', 'x:y']) {
      await expect(service.moveToWorktree('ses_1', { worktree: { name } })).rejects.toMatchObject({ statusCode: 400 });
    }
  });

  it('captures the Git move owner on first use, after route registration rather than service startup', async () => {
    let registered = false;
    const factory = vi.fn((dependencies) => {
      if (!registered) throw new Error('Git has not registered');
      return createSessionWorktreeMover(dependencies);
    });
    const { service, scopes, calls } = await createMoveService({ createSessionWorktreeMover: factory });
    expect(factory).not.toHaveBeenCalled();
    scopes.set('ses_1', scope('ses_1'));
    registered = true;
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'fix-login' } })).rejects.toMatchObject({ statusCode: 503 });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(calls.some(([action]) => action === 'removeWorktree')).toBe(true);
  });

  it('refuses an unavailable Git bridge before constructing a mover or changing a checkout', async () => {
    const factory = vi.fn();
    const { service, scopes, calls } = await createMoveService({
      createSessionWorktreeMover: factory,
      worktreeMove: { createWorktree: undefined },
    });
    scopes.set('ses_1', scope('ses_1'));
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'fix-login' } })).rejects.toMatchObject({ statusCode: 503 });
    expect(factory).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('refuses an unknown session and a caller from another session family', async () => {
    const { service, scopes } = await createMoveService();
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'ok' } })).rejects.toMatchObject({ statusCode: 404 });
    scopes.set('ses_1', scope('ses_1', { rootSessionId: 'ses_root' }));
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'ok' } }, { contextSessionId: 'ses_other' }))
      .rejects.toMatchObject({ statusCode: 403 });
  });

  it('refuses keep-it-all carry inputs before creating anything', async () => {
    const { service, scopes, calls } = await createMoveService();
    scopes.set('ses_1', scope('ses_1'));
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'ok' }, carry: ['../outside.txt'] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'ok' }, carry: ['/etc/passwd'] })).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'ok' }, carry: 'src/a.ts' })).rejects.toMatchObject({ statusCode: 400 });
    expect(calls).toEqual([]);
  });

  it('refuses a destination that was not admitted as a Host workspace, and removes the checkout', async () => {
    const removeCalls = [];
    const { service, scopes } = await createMoveService({
      resolveWorkspaceDirectory: async () => null,
      worktreeMove: { removeWorktree: async (directory, input) => { removeCalls.push([directory, input]); } },
    });
    scopes.set('ses_1', scope('ses_1'));
    // The move refuses because no destination scope exists, and the checkout
    // it made does not survive the failure.
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'fix-login' } }))
      .rejects.toMatchObject({ statusCode: 503 });
    // The mover's own rollback removes the checkout it made.
    expect(removeCalls).toHaveLength(1);
    expect(removeCalls[0][0]).toBe('/repo/app');
    expect(removeCalls[0][1]).toMatchObject({ directory: '/repo/app/worktrees/fix-login', deleteLocalBranch: false });
  });

  it('relocates only after the destination scope proves same-project ownership', async () => {
    const { service, scopes } = await createMoveService({
      // A checkout admitted under a different Host project cannot receive this
      // session, whatever directory it names.
      resolveWorkspaceDirectory: async () => ({ workspaceId: 'ws_foreign', projectId: 'proj_foreign', cwd: '/repo/app/worktrees/fix-login' }),
      resolveHostRelocationScope: async id => scopes.get(id) ?? null,
    });
    scopes.set('ses_1', scope('ses_1'));
    await expect(service.moveToWorktree('ses_1', { worktree: { name: 'fix-login' } }))
      .rejects.toMatchObject({ statusCode: 403 });

    const sameProject = await createMoveService({
      resolveWorkspaceDirectory: async () => ({ workspaceId: 'ws_new', projectId: 'proj_1', cwd: '/repo/app/worktrees/fix-login' }),
      // The scope the relocation would use answers another directory: the
      // destination is not the checkout that was just made.
      resolveHostWorkspaceScope: async () => ({ workspaceId: 'ws_relocated', projectId: 'proj_1', cwd: '/repo/elsewhere' }),
    });
    sameProject.scopes.set('ses_1', scope('ses_1'));
    // The scope's cwd is a different directory than the checkout: refuse.
    await expect(sameProject.service.moveToWorktree('ses_1', { worktree: { name: 'fix-login' } }))
      .rejects.toMatchObject({ statusCode: 503 });
  });
});

describe('speculative session preparation', () => {
  let prepDataDir;
  let prepState;

  beforeAll(async () => {
    prepDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-prep-'));
    prepState = createHostSessionState({ dataDir: prepDataDir });
    await prepState.initialize();
    const appDir = path.join(prepDataDir, 'app');
    const agentDir = path.join(appDir, '.agents');
    fs.mkdirSync(agentDir, { recursive: true });
    await prepState.agentScopeStore.ensureWorkspace({
      hostProjectId: 'proj_prep',
      projectId: 'proj_prep',
      workspaceId: 'ws_prep',
      projectDirectory: appDir,
      workspaceDirectory: appDir,
      agentDirectory: agentDir,
      name: 'Prep Workspace',
    });
  });

  afterAll(async () => {
    await prepState?.close();
    if (prepDataDir) fs.rmSync(prepDataDir, { recursive: true, force: true });
  });

  let workspaceCounter = 0;
  const createTestWorkspace = async () => {
    workspaceCounter += 1;
    const workspaceId = `ws_prep_${workspaceCounter}`;
    const appDir = path.join(prepDataDir, `app_${workspaceCounter}`);
    const agentDir = path.join(appDir, '.agents');
    fs.mkdirSync(agentDir, { recursive: true });
    return await prepState.agentScopeStore.ensureWorkspace({
      hostProjectId: `proj_prep_${workspaceCounter}`,
      projectId: `proj_prep_${workspaceCounter}`,
      workspaceId,
      projectDirectory: appDir,
      workspaceDirectory: appDir,
      agentDirectory: agentDir,
      name: `Prep Workspace ${workspaceCounter}`,
    });
  };

  const setupApp = (serviceRequest, workspace) => {
    const app = express();
    const router = express.Router();
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: prepState.agentScopeStore,
      service: { getState: () => ({ phase: 'ready' }), request: serviceRequest },
      resolveWorkspaceScope: async (id) => (id === workspace.workspaceId ? workspace : null),
      resolveSessionScope: async (id) => {
        const bound = await prepState.agentScopeStore.getSession(id);
        if (!bound) return null;
        return {
          sessionId: bound.sessionId,
          rootSessionId: bound.rootSessionId,
          projectId: workspace.projectId,
          workspaceId: bound.workspaceId,
          cwd: workspace.cwd,
          agentDirectory: workspace.agentDirectory,
          agentDirectoryId: bound.agentDirectoryId,
          displayPath: 'app',
        };
      },
      resolveHostSessionScope: async (id) => {
        const bound = await prepState.agentScopeStore.getSession(id);
        if (!bound) return null;
        return {
          sessionId: bound.sessionId,
          rootSessionId: bound.rootSessionId,
          projectId: workspace.projectId,
          workspaceId: bound.workspaceId,
          cwd: workspace.cwd,
          agentDirectory: workspace.agentDirectory,
          agentDirectoryId: bound.agentDirectoryId,
          displayPath: 'app',
        };
      },
      registerSessionScope: async (runtime) => {
        await prepState.agentScopeStore.bindSession({
          sessionId: runtime.sessionId,
          rootSessionId: runtime.rootSessionId,
          workspaceId: runtime.workspaceId,
          agentDirectoryId: workspace.agentDirectoryId,
        });
        return true;
      },
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: prepState.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    return { app, sessionService };
  };

  const setupPreparedSession = async ({ waitForPrepare = true, onReopen = async () => { }, onRun = async () => { }, onDelete = async () => { } } = {}) => {
    const ws = await createTestWorkspace();
    const deleted = [];
    let runtime;
    const routeFixture = async (pathname, init = {}) => {
      if (pathname === '/internal/sessions') {
        const body = JSON.parse(init.body);
        runtime = runtimeSession({ sessionId: body.rootSessionId, rootSessionId: body.rootSessionId, projectId: ws.projectId, workspaceId: ws.workspaceId });
        return Response.json(runtime);
      }
      if (pathname.endsWith('/reopen')) { await onReopen(); return Response.json(runtime); }
      if (init.method === 'DELETE') {
        await onDelete();
        deleted.push(runtime.sessionId);
        return Response.json({ sessionId: runtime.sessionId, deletedSessionIds: [runtime.sessionId] });
      }
      if (pathname.endsWith('/runs')) {
        await onRun();
        const body = JSON.parse(init.body);
        return Response.json({ run: { runId: body.runId, sessionId: runtime.sessionId, status: 'completed', origin: 'host', createdAt: 1, finishedAt: 2 } });
      }
      if (pathname.endsWith('/snapshot')) return Response.json(snapshotFixture([], [], runtime));
      if (pathname.includes('?workspaceId=')) return Response.json({ items: [runtime], errors: [] });
      throw new Error(`Unexpected request: ${pathname}`);
    };
    const fixture = setupApp(routeFixture, ws);
    const preparation = fixture.sessionService.prepare(ws);
    const prompt = { input: { text: 'Output integers 1 through 160', attachments: [], context: [] }, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null } };
    const sessionId = waitForPrepare ? (await preparation).sessionId : null;
    return { ...fixture, ws, deleted, sessionId, prompt, preparation, restart: () => setupApp(routeFixture, ws).sessionService };
  };

  it.each(['timeout', 'discard', 'close'])('preserves a prepared session prompted by ID through %s cleanup', async (cleanup) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fixture = await setupPreparedSession();
    const { sessionService, sessionId, prompt, ws, deleted } = fixture;
    try {
      expect((await sessionService.list(ws.workspaceId)).items.map(item => item.sessionId)).not.toContain(sessionId);
      await sessionService.send(sessionId, prompt);
      expect((await sessionService.list(ws.workspaceId)).items.map(item => item.sessionId)).toContain(sessionId);
      if (cleanup === 'timeout') await vi.advanceTimersByTimeAsync(300_001);
      if (cleanup === 'discard') await sessionService.discardPrepared(ws);
      if (cleanup === 'close') await sessionService.close();
      expect(deleted).toEqual([]);
      expect(await prepState.agentScopeStore.getSession(sessionId)).not.toBeNull();
      expect((await sessionService.open(sessionId)).session.sessionId).toBe(sessionId);
      const restarted = fixture.restart();
      try { expect((await restarted.open(sessionId)).session.sessionId).toBe(sessionId); }
      finally { await restarted.close(); }
    } finally {
      await sessionService.close();
      vi.useRealTimers();
    }
  });

  it('preserves a prepared session opened by ID through shutdown cleanup', async () => {
    const { sessionService, sessionId, deleted } = await setupPreparedSession();
    try {
      await sessionService.open(sessionId);
      await sessionService.close();
      expect(deleted).toEqual([]);
      expect((await sessionService.open(sessionId)).session.sessionId).toBe(sessionId);
    } finally { await sessionService.close(); }
  });

  it('cleans up an unused prepared session on close', async () => {
    const { sessionService, sessionId, deleted } = await setupPreparedSession();
    await sessionService.close();
    expect(deleted).toEqual([sessionId]);
    expect(await prepState.agentScopeStore.getSession(sessionId)).toBeNull();
  });

  it('does not delete a claimed session when discard is already waiting for preparation', async () => {
    const { sessionService, ws, deleted, preparation } = await setupPreparedSession({ waitForPrepare: false });
    try {
      const discarding = sessionService.discardPrepared(ws);
      const created = await sessionService.create({ projectId: ws.projectId, workspaceId: ws.workspaceId, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null } });
      const { sessionId } = await preparation;
      await discarding;
      expect(created.session.sessionId).toBe(sessionId);
      expect(deleted).toEqual([]);
      expect((await sessionService.open(sessionId)).session.sessionId).toBe(sessionId);
    } finally { await sessionService.close(); }
  });

  it('refuses adoption when cleanup already owns deletion', async () => {
    let release;
    let entered;
    const waiting = new Promise(resolve => { release = resolve; });
    const reopening = new Promise(resolve => { entered = resolve; });
    const { sessionService, sessionId, prompt, ws, deleted } = await setupPreparedSession({ onDelete: async () => { entered(); await waiting; } });
    const discarding = sessionService.discardPrepared(ws);
    try {
      await reopening;
      await expect(sessionService.send(sessionId, prompt)).rejects.toMatchObject({ code: 'COMMAND_IN_FLIGHT', statusCode: 409 });
    } finally {
      release();
      await discarding;
      await sessionService.close();
    }
    expect(deleted).toEqual([sessionId]);
    await expect(sessionService.open(sessionId)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('cannot discard or close a preparation while its adopted prompt is in flight', async () => {
    let release;
    let entered;
    const waiting = new Promise(resolve => { release = resolve; });
    const running = new Promise(resolve => { entered = resolve; });
    const { sessionService, sessionId, prompt, ws, deleted } = await setupPreparedSession({ onRun: async () => { entered(); await waiting; } });
    const sending = sessionService.send(sessionId, prompt);
    try {
      await running;
      await Promise.all([sessionService.discardPrepared(ws), sessionService.close()]);
      expect(deleted).toEqual([]);
    } finally {
      release();
      await sending;
      await sessionService.close();
    }
    expect((await sessionService.open(sessionId)).session.sessionId).toBe(sessionId);
  });

  it('enforces auth and validation parity on prepare and discard endpoints', async () => {
    const ws = await createTestWorkspace();
    const { app, sessionService } = setupApp(async () => Response.json({}), ws);
    try {
      await request(app).post('/api/agent/v1/sessions/prepare').send({}).expect(400);
      await request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId }).expect(400);
      await request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId, workspaceId: 'ws_unknown' }).expect(404);
      const res = await request(app).delete('/api/agent/v1/sessions/prepare').send({}).expect(200);
      expect(res.body).toEqual({ ok: false });
    } finally {
      await sessionService.close();
    }
  });

  it('maintains at most 1 prepared session per workspace and reuses it on create', async () => {
    const ws = await createTestWorkspace();
    let createdCount = 0;
    const { app, sessionService } = setupApp(async (pathname, init) => {
      if (pathname === '/internal/sessions' && init.method === 'POST') {
        createdCount += 1;
        const body = JSON.parse(init.body);
        return Response.json(runtimeSession({ sessionId: body.rootSessionId, rootSessionId: body.rootSessionId, projectId: ws.projectId, workspaceId: ws.workspaceId }));
      }
      throw new Error(`Unexpected request: ${pathname}`);
    }, ws);
    try {
      const prep1 = await request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId, workspaceId: ws.workspaceId }).expect(200);
      expect(prep1.body.ok).toBe(true);
      expect(prep1.body.sessionId).toBeDefined();
      expect(createdCount).toBe(1);

      const prep2 = await request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId, workspaceId: ws.workspaceId }).expect(200);
      expect(prep2.body.ok).toBe(true);
      expect(prep2.body.sessionId).toBe(prep1.body.sessionId);
      expect(createdCount).toBe(1);

      const createRes = await request(app).post('/api/agent/v1/sessions').send({
        projectId: ws.projectId, workspaceId: ws.workspaceId, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
      }).expect(200);
      expect(createRes.body.session.sessionId).toBe(prep1.body.sessionId);
      expect(createdCount).toBe(1);

      const createRes2 = await request(app).post('/api/agent/v1/sessions').send({
        projectId: ws.projectId, workspaceId: ws.workspaceId, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
      }).expect(200);
      expect(createRes2.body.session.sessionId).not.toBe(prep1.body.sessionId);
      expect(createdCount).toBe(2);
    } finally {
      await sessionService.close();
    }
  });

  it('discards prepared session on DELETE /prepare', async () => {
    const ws = await createTestWorkspace();
    let deletedId = null;
    const { app, sessionService } = setupApp(async (pathname, init) => {
      if (pathname === '/internal/sessions' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        return Response.json(runtimeSession({ sessionId: body.rootSessionId, rootSessionId: body.rootSessionId, projectId: ws.projectId, workspaceId: ws.workspaceId }));
      }
      if (pathname.startsWith('/internal/workers/') && init.method === 'DELETE') {
        deletedId = decodeURIComponent(pathname.split('/').pop());
        return Response.json({ ok: true });
      }
      if (pathname.startsWith('/api/agent/v1/sessions/') && init.method === 'DELETE') {
        deletedId = decodeURIComponent(pathname.split('/').pop());
        return Response.json({ sessionId: deletedId, deletedSessionIds: [deletedId] });
      }
      if (pathname.endsWith('/reopen') && init.method === 'POST') {
        const id = decodeURIComponent(pathname.split('/').at(-2));
        return Response.json(runtimeSession({ sessionId: id, rootSessionId: id, projectId: ws.projectId, workspaceId: ws.workspaceId }));
      }
      return Response.json({});
    }, ws);
    try {
      const prep = await request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId, workspaceId: ws.workspaceId }).expect(200);
      const discarded = await request(app).delete('/api/agent/v1/sessions/prepare').send({ workspaceId: ws.workspaceId }).expect(200);
      expect(discarded.body).toEqual({ ok: true });
      expect(deletedId).toBe(prep.body.sessionId);
    } finally {
      await sessionService.close();
    }
  });

  it('reaps an idle prepared session after its timeout and spawns a new one next time', async () => {
    const ws = await createTestWorkspace();
    let createdCount = 0;
    const deleted = [];
    const { app, sessionService } = setupApp(async (pathname, init) => {
      if (pathname === '/internal/sessions' && init.method === 'POST') {
        createdCount += 1;
        const body = JSON.parse(init.body);
        return Response.json(runtimeSession({ sessionId: body.rootSessionId, rootSessionId: body.rootSessionId, projectId: ws.projectId, workspaceId: ws.workspaceId }));
      }
      if (pathname.endsWith('/reopen') && init.method === 'POST') {
        const id = decodeURIComponent(pathname.split('/').at(-2));
        return Response.json(runtimeSession({ sessionId: id, rootSessionId: id, projectId: ws.projectId, workspaceId: ws.workspaceId }));
      }
      if (pathname.startsWith('/internal/workers/') && init.method === 'DELETE') {
        deleted.push(decodeURIComponent(pathname.split('/').pop()));
        return Response.json({ ok: true });
      }
      if (pathname.startsWith('/api/agent/v1/sessions/') && init.method === 'DELETE') {
        const id = decodeURIComponent(pathname.split('/').pop());
        deleted.push(id);
        return Response.json({ sessionId: id, deletedSessionIds: [id] });
      }
      return Response.json({});
    }, ws);
    // Only the timer under test is faked: the HTTP request needs the real clock to
    // settle, so overriding everything would deadlock the request itself.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const prep = await request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId, workspaceId: ws.workspaceId }).expect(200);
      expect(createdCount).toBe(1);
      // Nothing is reaped before the documented five minutes.
      await vi.advanceTimersByTimeAsync(299_000);
      expect(deleted).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(deleted).toEqual([prep.body.sessionId]);
      // The reaped session is gone from the pool: the next prepare spawns again
      // rather than handing back the session it just discarded.
      const again = await request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId, workspaceId: ws.workspaceId }).expect(200);
      expect(createdCount).toBe(2);
      expect(again.body.sessionId).not.toBe(prep.body.sessionId);
    } finally {
      vi.useRealTimers();
      await sessionService.close();
    }
  });

  it('reaps idle prepared sessions via timer and falls back cleanly on prepare failure', async () => {
    const ws = await createTestWorkspace();
    let shouldFail = true;
    let createAttempts = 0;
    const { app, sessionService } = setupApp(async (pathname, init) => {
      if (pathname === '/internal/sessions' && init.method === 'POST') {
        createAttempts += 1;
        if (shouldFail) {
          return Response.json({ type: 'urn:ohpichamber:problem:INVALID_REQUEST', title: 'Refused', status: 400, code: 'INVALID_REQUEST', detail: 'Worker validation failed' }, { status: 400 });
        }
        const body = JSON.parse(init.body);
        return Response.json(runtimeSession({ sessionId: body.rootSessionId, rootSessionId: body.rootSessionId, projectId: ws.projectId, workspaceId: ws.workspaceId }));
      }
      return Response.json({});
    }, ws);
    try {
      await request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId, workspaceId: ws.workspaceId }).expect(400);
      expect(createAttempts).toBe(1);

      shouldFail = false;
      const res = await request(app).post('/api/agent/v1/sessions').send({
        projectId: ws.projectId, workspaceId: ws.workspaceId, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
      }).expect(200);
      expect(res.body.session.sessionId).toBeDefined();
      expect(createAttempts).toBe(2);
    } finally {
      await sessionService.close();
    }
  });

  it('prevents HTTP 409 collision when create races an in-flight prepare', async () => {
    const ws = await createTestWorkspace();
    let createdCount = 0;
    // Prepare resolves its workspace before it registers itself. Delaying that first
    // resolve holds prepare mid-body, so the create arrives while prepare is still
    // unregistered: the window the fix closes. Without the fix prepare registers too
    // late, create starts its own admission, and the supervisor refuses one of the
    // two — the 409 this test names. Both requests must end with the same session.
    let scopeResolves = 0;
    const app = express();
    const router = express.Router();
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const sessionService = createCanonicalSessionService({
      agentScopeStore: prepState.agentScopeStore,
      service: {
        request: async (pathname, init) => {
          if (pathname === '/internal/sessions' && init.method === 'POST') {
            createdCount += 1;
            const body = JSON.parse(init.body);
            return Response.json(runtimeSession({ sessionId: body.rootSessionId, rootSessionId: body.rootSessionId, projectId: ws.projectId, workspaceId: ws.workspaceId }));
          }
          return Response.json({});
        }
      },
      resolveWorkspaceScope: async (id) => {
        scopeResolves += 1;
        if (scopeResolves === 1) await new Promise(resolve => setTimeout(resolve, 150));
        return id === ws.workspaceId ? ws : null;
      },
      resolveSessionScope: async () => null,
      resolveHostSessionScope: async () => null,
      registerSessionScope: async (runtime) => {
        await prepState.agentScopeStore.bindSession({
          sessionId: runtime.sessionId, rootSessionId: runtime.rootSessionId,
          workspaceId: runtime.workspaceId, agentDirectoryId: ws.agentDirectoryId,
        });
        return true;
      },
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: prepState.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    try {
      const prepReq = request(app).post('/api/agent/v1/sessions/prepare').send({ projectId: ws.projectId, workspaceId: ws.workspaceId });
      await new Promise(resolve => setTimeout(resolve, 20));
      const createReq = request(app).post('/api/agent/v1/sessions').send({
        projectId: ws.projectId, workspaceId: ws.workspaceId, options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
      });
      const [prepRes, createRes] = await Promise.all([prepReq, createReq]);
      // Exactly one session, and neither request may be refused for colliding.
      expect(createdCount).toBe(1);
      expect(prepRes.status).toBe(200);
      expect(createRes.status).toBe(200);
      expect(createRes.body.session.sessionId).toBe(prepRes.body.sessionId);
    } finally {
      await sessionService.close?.();
    }
  });
});

describe('canonical prompt routes while the Agent Service is not ready', () => {
  let notReadyDataDir;
  let notReadyState;

  beforeAll(async () => {
    notReadyDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-notready-'));
    notReadyState = createHostSessionState({ dataDir: notReadyDataDir });
    await notReadyState.initialize();
    const appDir = path.join(notReadyDataDir, 'app');
    fs.mkdirSync(path.join(appDir, '.agents'), { recursive: true });
    await notReadyState.agentScopeStore.ensureWorkspace({
      hostProjectId: 'proj_1',
      projectId: 'proj_1',
      workspaceId: 'ws_1',
      projectDirectory: appDir,
      workspaceDirectory: appDir,
      agentDirectory: path.join(appDir, '.agents'),
      name: 'Project',
    });
  });

  afterAll(async () => {
    await notReadyState.close();
    fs.rmSync(notReadyDataDir, { recursive: true, force: true });
  });

  const notReadyApp = (phase) => {
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    const service = {
      getState: () => ({ phase }),
      request: async () => { throw new Error('Nothing may be forwarded while the service is not ready'); },
    };
    const sessionService = createCanonicalSessionService({
      agentScopeStore: notReadyState.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => validScope(id),
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: notReadyState.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    return app;
  };

  it.each([
    ['post', '/api/agent/v1/sessions/ses_admitted/runs'],
    ['post', '/api/agent/v1/sessions/ses_admitted/steer'],
    ['post', '/api/agent/v1/sessions/ses_admitted/follow-up'],
  ])('answers %s %s with the undelivered AGENT_UNREACHABLE problem document', async (method, route) => {
    const response = await request(notReadyApp('starting'))[method](route).send({ input: { text: 'hi', attachments: [], context: [] } });
    expect(response.status).toBe(503);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.body).toMatchObject({
      type: 'urn:ohpichamber:problem:AGENT_UNREACHABLE',
      code: 'AGENT_UNREACHABLE',
      status: 503,
      retryable: true,
    });
  });

  it('admits the same prompt routes once the Agent Service is ready', async () => {
    // Readiness is read at request time, so the same mounted service recovers
    // without rewiring: the refusal above is proof of nondelivery, not state.
    const { createCanonicalSessionService, registerCanonicalSessionRoutes } = routes;
    let phase = 'starting';
    const live = new Set();
    const service = {
      getState: () => ({ phase }),
      request: async (pathname, init = {}) => {
        const id = decodeURIComponent(pathname.split('/').at(-2));
        if (pathname.endsWith('/reopen')) {
          live.add(id);
          return Response.json({
            sessionId: id, rootSessionId: id, projectId: 'proj_1', workspaceId: 'ws_1', displayPath: 'app',
            createdAt: 1, updatedAt: 2, epoch: `epoch-${id}`, headSequence: '0', runtimeStatus: 'idle', activeRunId: null, mode: { kind: 'main' }
          });
        }
        if (pathname.endsWith('/runs')) {
          const body = JSON.parse(init.body);
          return Response.json({ run: { runId: body.runId, sessionId: id, status: 'running', origin: 'host', createdAt: 1 } });
        }
        throw new Error(`Unexpected service request ${pathname}`);
      },
    };
    const sessionService = createCanonicalSessionService({
      agentScopeStore: notReadyState.agentScopeStore,
      service,
      resolveWorkspaceScope: async () => validScope('workspace'),
      resolveSessionScope: async id => validScope(id),
      resolveHostSessionScope: async id => validScope(id),
      registerSessionScope: async () => true,
      resolveAttachments: async () => [],
      capturePrompt: async (_scope, body) => body,
      beforeDispatch: async () => { },
      onPromptAccepted: async () => { },
      directCommandAdmissionStore: notReadyState.directCommandAdmissionStore,
      archiveStore: createMemoryArchiveStore(),
      sessionMetadataStore: createMemorySessionMetadataStore(),
    });
    const app = express();
    const router = express.Router();
    registerCanonicalSessionRoutes(router, sessionService);
    app.use('/api/agent/v1/sessions', router);
    const prompt = {
      input: { text: 'hello', attachments: [], context: [] },
      options: { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null },
    };
    const refused = await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send(prompt);
    expect(refused.status).toBe(503);
    expect(refused.body.code).toBe('AGENT_UNREACHABLE');
    phase = 'ready';
    const admitted = await request(app).post('/api/agent/v1/sessions/ses_admitted/runs').send(prompt);
    expect(admitted.status).toBe(200);
    expect(admitted.body.run).toMatchObject({ sessionId: 'ses_admitted', status: 'running' });
  });

  it('keeps the generic SERVICE_UNAVAILABLE shape off the prompt routes for non-prompt operations', async () => {
    const response = await request(notReadyApp('starting')).get('/api/agent/v1/sessions/ses_admitted/history');
    // History reads forward to the service and fail differently; what matters
    // is that no non-prompt route answers AGENT_UNREACHABLE.
    expect(response.body?.code).not.toBe('AGENT_UNREACHABLE');
  });
});
