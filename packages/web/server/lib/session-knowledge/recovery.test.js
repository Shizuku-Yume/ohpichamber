import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createHostPromptDeliveryRuntime } from '../host/prompt-delivery-runtime.js';
import { registerSessionKnowledgeRoutes } from './routes.js';
import { createSessionKnowledgeRuntime } from './runtime.js';

const directory = '/fixture';
const sessionId = 'session_a';
const unavailable = () => Object.assign(new Error('/private/fixture'), { code: 'EAGAIN' });
const denied = () => Object.assign(new Error('/private/fixture'), { code: 'EACCES' });
const content = {
  notes: [{ id: 'n1', body: 'Trusted note', createdAt: 1, updatedAt: 1 }],
  plans: [{ id: 'p1', title: 'Trusted plan' }],
};
const pins = { notes: ['n1'], plans: ['p1'] };

const fixture = () => {
  let settings = { project_context_pins: pins };
  const readPins = vi.fn(async () => ({ ohpichamber: settings }));
  const readContext = vi.fn(async () => content);
  const readPlan = vi.fn(async () => ({ body: 'Private body' }));
  const resolveProjectId = vi.fn(async () => 'owner_project');
  const persist = vi.fn(async (_session, _directory, patch) => {
    settings = { ...settings, ...patch.ohpichamber };
  });
  const runtime = createSessionKnowledgeRuntime({
    readSessionMetadata: readPins, persistSessionMetadata: persist, resolveProjectId,
    projectContextRuntime: { readContext, readPlan },
  });
  const resolve = () => runtime.resolvePendingForSession(sessionId, directory);
  return { runtime, resolve, readPins, readContext, readPlan, resolveProjectId, persist };
};

describe('trusted session knowledge', () => {
  it.each([
    ['readPins', 'PINS_READ_FAILED'],
    ['readContext', 'PROJECT_READ_FAILED'],
    ['readPlan', 'PLAN_READ_FAILED'],
  ])('keeps only the last complete snapshot during a transient %s failure', async (source, code) => {
    const owner = fixture();
    const first = await owner.resolve();
    expect(first.text).toContain('Trusted note');
    expect(first.text).toContain('Private body');
    owner[source].mockRejectedValueOnce(unavailable());
    expect(await owner.resolve()).toEqual({ ...first, stale: true, error: { code, retryable: true } });
    owner.readContext.mockResolvedValueOnce({ ...content, notes: [{ ...content.notes[0], updatedAt: 2, body: 'Revised' }] });
    const next = await owner.resolve();
    expect(next.text).toContain('Revised');
    expect(next.error).toBeUndefined();
    owner.readContext.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe(next.text);
  });

  it('does not redeliver an accepted snapshot or advance the durable cursor on a failed read', async () => {
    const owner = fixture();
    const { signature } = await owner.resolve();
    await owner.runtime.recordDelivered(sessionId, directory, signature);
    const busy = Object.assign(new Error('database busy'), { code: 'ERR_SQLITE_ERROR', errcode: 5 });
    owner.readPins.mockRejectedValueOnce(Object.assign(new Error('metadata'), { code: 'METADATA_READ_FAILED', cause: busy }));
    expect(await owner.resolve()).toMatchObject({ text: '', signature, stale: true, error: { code: 'PINS_READ_FAILED' } });
    owner.readContext.mockRejectedValueOnce(unavailable());
    expect(await owner.resolve()).toMatchObject({ text: '', signature, stale: true });
    expect(owner.persist).toHaveBeenCalledTimes(1);
  });

  it('never recovers an unverified owner, other session, directory, or project', async () => {
    const owner = fixture();
    await owner.resolve();
    const other = fixture();
    other.readContext.mockRejectedValueOnce(unavailable());
    expect((await other.resolve()).text).toBe('');
    owner.readContext.mockRejectedValue(unavailable());
    expect((await owner.runtime.resolvePendingForSession('session_b', directory)).text).toBe('');
    expect((await owner.runtime.resolvePendingForSession(sessionId, '/other')).text).toBe('');
    expect((await owner.resolve()).text).toBe('');
    owner.readContext.mockResolvedValueOnce(content);
    await owner.resolve();
    owner.resolveProjectId.mockResolvedValueOnce('other_project');
    expect((await owner.resolve()).text).toBe('');
    expect((await owner.resolve()).text).toBe('');
    owner.readContext.mockResolvedValueOnce(content);
    await owner.resolve();
    owner.resolveProjectId.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe('');
    expect((await owner.resolve()).text).toBe('');
  });

  it.each([
    ['readPins', denied()],
    ['readContext', denied()],
    ['readContext', { code: 'EAGAIN', status: 403 }],
    ['readContext', { code: 'UNAUTHORIZED', status: 401 }],
    ['readContext', new Error('unknown reason')],
    ['readPins', { code: 'METADATA_READ_FAILED', cause: denied() }],
    ['readPins', { code: 'METADATA_CORRUPT' }],
  ])('drops the snapshot on a non-transient %s failure: %j', async (source, failure) => {
    const owner = fixture();
    await owner.resolve();
    owner[source].mockRejectedValueOnce(failure);
    expect(await owner.resolve()).toMatchObject({ text: '', signature: '', error: { retryable: false } });
    owner.readContext.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe('');
  });

  it('cannot use a temporary metadata outage to mask revoked project or plan access', async () => {
    for (const read of ['readContext', 'readPlan']) {
      const owner = fixture();
      await owner.resolve();
      owner.readPins.mockRejectedValueOnce(unavailable());
      owner[read].mockRejectedValueOnce(denied());
      expect((await owner.resolve()).text).toBe('');
      owner.readContext.mockRejectedValueOnce(unavailable());
      expect((await owner.resolve()).text).toBe('');
    }
  });

  it('does not replay deleted or externally unpinned content', async () => {
    const owner = fixture();
    await owner.resolve();
    owner.readPins.mockResolvedValueOnce({ ohpichamber: { project_context_pins: { notes: ['n1'] } } });
    owner.readContext.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe('');
    await owner.resolve();
    owner.readContext.mockResolvedValueOnce({ notes: [], plans: [] });
    expect(await owner.resolve()).toEqual({ text: '', signature: '' });
    owner.readContext.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe('');
    await owner.resolve();
    owner.readPins.mockResolvedValueOnce(null);
    expect(await owner.resolve()).toEqual({ text: '', signature: '' });
    owner.readPins.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe('');
  });

  it('clears pins even when the project cannot load, including a read already in flight', async () => {
    const owner = fixture();
    await owner.resolve();
    const started = Promise.withResolvers();
    const reading = Promise.withResolvers();
    owner.readContext.mockImplementationOnce(() => {
      started.resolve();
      return reading.promise;
    });
    const late = owner.resolve();
    await started.promise;
    await owner.runtime.setPin(sessionId, directory, 'note', 'n1', false);
    await owner.runtime.setPin(sessionId, directory, 'plan', 'p1', false);
    reading.resolve(content);
    expect((await late).text).toBe('');
    owner.readContext.mockClear().mockRejectedValue(unavailable());
    expect(await owner.resolve()).toEqual({ text: '', signature: '' });
    owner.readPins.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe('');
    expect(owner.readContext).not.toHaveBeenCalled();
  });

  it('reports failures in the HTTP summary without exposing prompt contents or raw errors', async () => {
    const owner = fixture();
    await owner.resolve();
    const app = express();
    registerSessionKnowledgeRoutes(app, { sessionKnowledgeRuntime: owner.runtime });
    for (const [source, code] of [['readContext', 'PROJECT_READ_FAILED'], ['readPins', 'PINS_READ_FAILED']]) {
      owner[source].mockRejectedValueOnce(unavailable());
      const response = await request(app).get('/api/session-knowledge/summary').query({ directory, sessionId }).expect(200);
      expect(response.body).toEqual({ notes: [], plans: [], error: { code, retryable: true } });
    }
    owner.readContext.mockRejectedValueOnce(unavailable());
    expect(await owner.runtime.resolvePending(directory, '', pins)).toEqual({
      text: '', signature: '', error: { code: 'PROJECT_READ_FAILED', retryable: true },
    });
  });

  it('invalidates prior trust on denied summary reads, invalid metadata and missing project ownership', async () => {
    const owner = fixture();
    for (const source of [owner.readContext, owner.readPins]) {
      await owner.resolve();
      source.mockRejectedValueOnce(denied());
      const summary = await owner.runtime.collectSummaryForSession(sessionId, directory);
      expect(summary.error.retryable).toBe(false);
      owner.readContext.mockRejectedValueOnce(unavailable());
      expect((await owner.resolve()).text).toBe('');
    }
    await owner.resolve();
    owner.readPins.mockResolvedValueOnce({ ohpichamber: { project_context_pins: 'invalid' } });
    expect(await owner.resolve()).toMatchObject({ text: '', error: { code: 'PINS_READ_FAILED', retryable: false } });
    owner.readContext.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe('');
    await owner.resolve();
    owner.resolveProjectId.mockResolvedValueOnce(null);
    expect(await owner.resolve()).toMatchObject({ text: '', error: { code: 'PROJECT_READ_FAILED', retryable: false } });
    owner.readContext.mockRejectedValueOnce(unavailable());
    expect((await owner.resolve()).text).toBe('');
  });

  it('keeps the Host scope check before any fallback and attaches only the original block', async () => {
    const owner = fixture();
    const scope = { sessionId, projectId: 'authorized', workspaceId: 'workspace_a', cwd: directory };
    const resolveSessionScope = vi.fn(async () => scope);
    const delivery = createHostPromptDeliveryRuntime({
      resolveSessionScope, sessionKnowledgeRuntime: owner.runtime, sessionRuntime: { markUserMessageSent: vi.fn() },
    });
    const prompt = {
      input: { text: 'test', attachments: [], context: [] },
      options: { providerId: 'fixture', modelId: 'model', agentId: null, variant: null, reasoningEffort: null },
    };
    const captured = await delivery.capturePrompt(scope, prompt);
    expect(captured.input.context[0].text).toContain('Private body');
    owner.readContext.mockRejectedValue(unavailable());
    expect(await delivery.capturePrompt(scope, prompt)).toEqual(captured);
    await expect(delivery.capturePrompt({ ...scope, workspaceId: 'workspace_b' }, prompt)).rejects.toMatchObject({ status: 403 });
    resolveSessionScope.mockResolvedValueOnce(null);
    await expect(delivery.capturePrompt(scope, prompt)).rejects.toMatchObject({ status: 404 });
    expect(owner.readContext).toHaveBeenCalledTimes(2);
  });
});
