import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PromptRequestSchema, QueueOriginalDraftSchema, type PromptAttachment, type PromptContext, type QueueOriginalDraft, type PromptRequest } from '@ohpichamber/agent-contract';
import type { LegacyAttachmentInput, PromptQueueScope, PromptQueueStore, PromptQueueStoreOptions } from './sqlite-store.js';
import { createPromptQueueStore } from './sqlite-store.js';

const roots: string[] = [];
const stores: PromptQueueStore[] = [];
const directory = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohpi-queue-'));
  roots.push(root);
  return root;
};
const open = (options: PromptQueueStoreOptions): PromptQueueStore => {
  const store = createPromptQueueStore(options);
  stores.push(store);
  return store;
};
const scope: PromptQueueScope = { sessionId: 'session-one', projectId: 'project-one', workspaceId: 'workspace-one' };
const options = { providerId: 'provider', modelId: 'model', agentId: null, variant: 'variant', reasoningEffort: 'high' } as const;
const attachment: PromptAttachment = { attachmentId: 'upload-one', name: 'file.txt', mediaType: 'text/plain', size: 3, uri: 'attachment://upload-one' };
const context = (): PromptContext[] => [
  { kind: 'context', text: 'captured diff', metadata: { issue: 5 }, instructions: 'review first', deliveryReceiptId: 'knowledge-one' },
  { kind: 'synthetic', text: 'second context' },
];
const request = (text: string): PromptRequest => ({ input: { text, attachments: [attachment], context: context() }, options });
const draft = (text: string): QueueOriginalDraft => ({
  content: text,
  text,
  attachments: [{
    ...attachment,
    agentPath: '/private/worktree/file.txt',
    original: { mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,YWJj', saveOnSend: true },
  }],
  context: [{ kind: 'context', text: 'the chip the user attached', metadata: { issue: 5 }, instructions: 'review first' }],
  agentMention: { agentId: 'agent-one' },
  options,
  goal: { objective: 'finish it', tokenBudget: 4000 },
  contextPreview: 'preview',
});
const append = (store: PromptQueueStore, revision: string, text: string, command = randomUUID()) =>
  store.append(scope, command, { expectedRevision: revision, content: text, request: request(text) });
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('sqlite prompt queue store', () => {
  it('queue command replay, captured delivery and head exclusion survive Host restart', async () => {
    const dataDir = directory();
    let clock = 1000;
    let store = open({ dataDir, now: () => clock });
    const command = randomUUID();
    const first = await append(store, '0', 'first', command);
    const second = await append(store, '1', 'second');
    expect(await append(store, '0', 'first', command)).toEqual(first);
    await expect(append(store, '0', 'changed', command)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(append(store, '0', 'stale')).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
    const claim = await store.claimHead(scope, '2', { epoch: 'epoch-one', expiresAt: 2000 });
    expect(claim.capture?.request).toEqual(request('first'));
    expect(claim.capture).not.toBeNull();
    expect(claim.queue.items[0]?.context?.[0]).not.toHaveProperty('text');
    expect((await store.claimHead(scope, '3', { epoch: 'epoch-one', expiresAt: 2000 })).capture).toBeNull();
    const queueItemId = first.items[0]?.queueItemId ?? '';
    await expect(store.remove(scope, { expectedRevision: '3', queueItemId })).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
    await expect(store.reorder(scope, { expectedRevision: '3', queueItemIds: second.items.map((item) => item.queueItemId).reverse() })).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
    const capture = claim.capture;
    if (!capture) throw new Error('head claim must capture the first queued prompt');
    await store.markSubmitting(scope, capture.leaseId);
    await store.close();
    clock = 3000;
    store = open({ dataDir, now: () => clock });
    expect((await store.recoverUnsentClaims(scope)).items[0]?.status).toBe('leased');
    expect((await store.pendingDeliveries(scope))[0]).toEqual({ leaseId: capture.leaseId, queueItemId: capture.queueItemId, runId: capture.runId, epoch: 'epoch-one', phase: 'submitting' });
    const acknowledged = await store.acknowledge(scope, capture.leaseId);
    expect(acknowledged.revision).toBe('4');
    expect(acknowledged.items[0]?.text).toBe('second');
    expect(await store.acknowledge(scope, capture.leaseId)).toEqual(acknowledged);
    const next = await store.claimHead(scope, '4', { epoch: 'epoch-two', expiresAt: 4000 });
    expect(next.capture?.request).toEqual(request('second'));
    await expect(store.getState({ ...scope, workspaceId: 'wrong-workspace' })).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND' });
  });

  it('only expired unsent claims recover; retry and terminal failure are atomic', async () => {
    let clock = 100;
    const store = open({ dataDir: directory(), now: () => clock });
    await append(store, '0', 'first');
    await append(store, '1', 'second');
    let claim = await store.claimHead(scope, '2', { epoch: 'epoch-one', expiresAt: 200 });
    clock = 300;
    const recovered = await store.recoverUnsentClaims(scope);
    expect(recovered.revision).toBe('4');
    expect(recovered.items[0]?.status).toBe('queued');
    claim = await store.claimHead(scope, '4', { epoch: 'epoch-one', expiresAt: 400 });
    const firstCapture = claim.capture;
    if (!firstCapture) throw new Error('head claim must capture the recovered prompt');
    const retried = await store.retry(scope, firstCapture.leaseId, 'SERVICE_UNAVAILABLE');
    expect(retried.revision).toBe('6');
    expect(retried.items[0]?.text).toBe('first');
    claim = await store.claimHead(scope, '6', { epoch: 'epoch-one', expiresAt: 400 });
    const secondCapture = claim.capture;
    if (!secondCapture) throw new Error('head claim must capture the retried prompt');
    const failed = await store.fail(scope, secondCapture.leaseId, 'INVALID_REQUEST');
    expect(failed.revision).toBe('8');
    expect(failed.items.map((item) => item.text)).toEqual(['second']);
    expect(await store.fail(scope, secondCapture.leaseId, 'INVALID_REQUEST')).toEqual(failed);
  });

  it('malformed owner and failed disk writes cannot erase valid sibling queues', async () => {
    const dataDir = directory();
    const db = new DatabaseSync(path.join(dataDir, 'host-metadata.sqlite'));
    const store = open({ dataDir, database: db, closeDatabase: true });
    const first = await append(store, '0', 'valid');
    const sibling = { ...scope, sessionId: 'session-two' };
    await store.append(sibling, randomUUID(), { expectedRevision: '0', content: 'second', request: request('second') });
    db.prepare('UPDATE prompt_queue_item SET payload = ? WHERE session_id = ?').run('{malformed', sibling.sessionId);
    const listed = await store.list();
    expect(listed.items).toEqual([{ scope, queue: first }]);
    expect(listed.errors).toEqual([{ sessionId: sibling.sessionId, code: 'INTERNAL_ERROR', storage: 'corrupt' }]);
    await expect(store.getState(sibling)).rejects.toMatchObject({ code: 'INTERNAL_ERROR', details: { storage: 'corrupt' } });
    db.exec('PRAGMA query_only = ON');
    await expect(append(store, '1', 'not committed')).rejects.toMatchObject({ code: 'INTERNAL_ERROR', details: { storage: 'write_failed' } });
    expect(await store.getState(scope)).toEqual(first);
  });

  it('one-time JSON conversion preserves attachments, revision and good siblings without resurrection', async () => {
    const dataDir = directory();
    const sourcePath = path.join(dataDir, 'message-queue.json');
    const legacy = {
      version: 1,
      revision: 91,
      sessions: {
        old: {
          directory: '/authorized/project',
          items: [{
            id: 'old-item',
            createdAt: 50,
            content: 'original',
            text: 'resolved text',
            attachments: [{ id: 'old-upload', filename: 'file.txt', mimeType: 'text/plain', size: 3, source: 'local', dataUrl: 'data:text/plain;base64,YWJj' }],
            context: context(),
            sendConfig: { providerID: 'provider', modelID: 'model', agent: 'agent', variant: 'variant' },
          }],
        },
        broken: { directory: '/authorized/other', items: ['malformed'] },
      },
    };
    const source = JSON.stringify(legacy);
    fs.writeFileSync(sourcePath, source);
    let store = open({ dataDir });
    let imports = 0;
    const conversion = {
      resolveScope: async (sourceId: string): Promise<PromptQueueScope> => sourceId === 'old' ? scope : { ...scope, sessionId: 'broken' },
      importAttachment: async (_queueScope: PromptQueueScope, legacyAttachment: LegacyAttachmentInput): Promise<PromptAttachment> => {
        imports += 1;
        expect(legacyAttachment.dataUrl).toBe('data:text/plain;base64,YWJj');
        return attachment;
      },
      resolveScheduledTask: async (): Promise<never> => { throw new Error('unexpected scheduled task'); },
    };
    const result = await store.convertLegacy(conversion);
    expect(result.status).toBe('partial');
    expect(result.errors.map((error) => error.sourceId)).toEqual(['broken']);
    await expect(store.getState({ ...scope, sessionId: 'broken' })).rejects.toMatchObject({ code: 'INTERNAL_ERROR', details: { storage: 'conversion_failed' } });
    const projected = await store.getState(scope);
    expect(projected.revision).toBe('91');
    expect(projected.items[0]?.text).toBe('resolved text');
    expect(projected.items[0]?.attachments?.[0]?.uri).toBe('attachment://upload-one');
    await store.remove(scope, { expectedRevision: '91', queueItemId: 'old-item' });
    await store.close();
    store = open({ dataDir });
    await store.convertLegacy(conversion);
    expect(imports).toBe(1);
    expect((await store.getState(scope)).revision).toBe('92');
    expect((await store.getState(scope)).items).toEqual([]);
    expect(fs.readFileSync(sourcePath, 'utf8')).toBe(source);
    fs.writeFileSync(sourcePath, '{malformed');
    expect((await store.convertLegacy(conversion)).status).toBe('failed');
    await expect(store.getState({ ...scope, sessionId: 'unknown' })).rejects.toMatchObject({ code: 'INTERNAL_ERROR', details: { storage: 'conversion_failed' } });
    expect((await store.getState(scope)).items).toEqual([]);
  });

  it('take returns the preserved draft, removes the item and bumps the revision atomically', async () => {
    const clock = 1000;
    const store = open({ dataDir: directory(), now: () => clock });
    const first = await store.append(scope, randomUUID(), { expectedRevision: '0', content: 'first', request: request('first'), draft: draft('first') });
    expect(first.items[0]?.originalAvailable).toBe(true);
    await store.append(scope, randomUUID(), { expectedRevision: '1', content: 'second', request: request('second'), draft: draft('second') });
    const queueItemId = first.items[0]?.queueItemId ?? '';
    const taken = await store.take(scope, { expectedRevision: '2', queueItemId });
    expect(taken.stored.draft).toEqual(draft('first'));
    expect(taken.stored.createdAt).toBe(1000);
    expect(taken.stored.request.input.text).toBe('first');
    expect(taken.stored.content).toBe('first');
    expect(taken.queue.revision).toBe('3');
    expect(taken.queue.items.map((item) => item.text)).toEqual(['second']);
    expect((await store.getState(scope)).items).toHaveLength(1);
    await expect(store.take(scope, { expectedRevision: '3', queueItemId })).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND', status: 404 });
  });

  it('take refusals leave the item queued: stale revision, lease, and a poisoned write', async () => {
    let clock = 100;
    const dataDir = directory();
    const db = new DatabaseSync(path.join(dataDir, 'host-metadata.sqlite'));
    const store = open({ dataDir, database: db, closeDatabase: true, now: () => clock });
    const first = await store.append(scope, randomUUID(), { expectedRevision: '0', content: 'first', request: request('first'), draft: draft('first') });
    await store.append(scope, randomUUID(), { expectedRevision: '1', content: 'second', request: request('second') });
    const queueItemId = first.items[0]?.queueItemId ?? '';
    await expect(store.take(scope, { expectedRevision: '1', queueItemId })).rejects.toMatchObject({ code: 'QUEUE_CONFLICT', status: 409 });
    expect((await store.getState(scope)).items).toHaveLength(2);
    const claim = await store.claimHead(scope, '2', { epoch: 'epoch-one', expiresAt: 200 });
    const capture = claim.capture;
    if (!capture) throw new Error('head claim must capture the first queued prompt');
    expect(capture.queueItemId).toBe(queueItemId);
    await expect(store.take(scope, { expectedRevision: '3', queueItemId })).rejects.toMatchObject({ code: 'QUEUE_CONFLICT', status: 409 });
    const leased = await store.getState(scope);
    expect(leased.items[0]?.status).toBe('leased');
    expect(leased.items).toHaveLength(2);
    await store.markSubmitting(scope, capture.leaseId);
    await store.acknowledge(scope, capture.leaseId);
    clock = 400;
    // Poison the owner row so the post-delete revision bump cannot commit: the
    // take must roll its delete back and the item stays queued.
    db.exec("CREATE TRIGGER poison_queue_bump BEFORE UPDATE ON prompt_queue_owner BEGIN SELECT RAISE(ABORT, 'poisoned'); END");
    const before = await store.getState(scope);
    const target = before.items[0]?.queueItemId ?? '';
    await expect(store.take(scope, { expectedRevision: before.revision, queueItemId: target })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    db.exec('DROP TRIGGER poison_queue_bump');
    const after = await store.getState(scope);
    expect(after.revision).toBe(before.revision);
    expect(after.items.map((item) => item.queueItemId)).toEqual(before.items.map((item) => item.queueItemId));
    const taken = await store.take(scope, { expectedRevision: after.revision, queueItemId: target });
    expect(taken.stored.draft).toBeUndefined();
    expect(taken.queue.items).toHaveLength(0);
  });

  it('concurrent delivery claim and take have exactly one winner with no lost or duplicated message', async () => {
    const clock = 100;
    const store = open({ dataDir: directory(), now: () => clock });
    const first = await store.append(scope, randomUUID(), { expectedRevision: '0', content: 'first', request: request('first'), draft: draft('first') });
    await store.append(scope, randomUUID(), { expectedRevision: '1', content: 'second', request: request('second'), draft: draft('second') });
    const headId = first.items[0]?.queueItemId ?? '';
    // Winner: the take commits first; the claim then sees a stale revision and never delivers.
    const taken = await store.take(scope, { expectedRevision: '2', queueItemId: headId });
    expect(taken.stored.draft).toEqual(draft('first'));
    await expect(store.claimHead(scope, '2', { epoch: 'epoch-one', expiresAt: 200 })).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
    const afterTake = await store.getState(scope);
    expect(afterTake.items.map((item) => item.text)).toEqual(['second']);
    const claim = await store.claimHead(scope, '3', { epoch: 'epoch-one', expiresAt: 200 });
    const capture = claim.capture;
    if (!capture) throw new Error('head claim must capture the second queued prompt');
    expect(capture.request.input.text).toBe('second');
    // Winner: the claim commits first; the take then hits the lease refusal and the message still delivers.
    await expect(store.take(scope, { expectedRevision: '4', queueItemId: capture.queueItemId })).rejects.toMatchObject({ code: 'QUEUE_CONFLICT', status: 409 });
    await store.markSubmitting(scope, capture.leaseId);
    const acknowledged = await store.acknowledge(scope, capture.leaseId);
    expect(acknowledged.items).toEqual([]);
    expect((await store.getState(scope)).items).toHaveLength(0);
  });

  it('converted legacy rows carry no draft and project originalAvailable false; migration preserves drafts', async () => {
    const dataDir = directory();
    const sourcePath = path.join(dataDir, 'message-queue.json');
    const legacy = {
      version: 1,
      revision: 3,
      sessions: {
        old: {
          directory: '/authorized/project',
          items: [{ id: 'old-item', createdAt: 50, content: 'original', text: 'resolved text', attachments: [], context: [], sendConfig: { providerID: 'provider', modelID: 'model' } }],
        },
      },
    };
    fs.writeFileSync(sourcePath, JSON.stringify(legacy));
    const store = open({ dataDir });
    await store.convertLegacy({
      resolveScope: async (): Promise<PromptQueueScope> => scope,
      importAttachment: async (): Promise<never> => { throw new Error('no attachments'); },
      resolveScheduledTask: async (): Promise<never> => { throw new Error('unexpected scheduled task'); },
    });
    const projected = await store.getState(scope);
    expect(projected.items[0]?.originalAvailable).toBe(false);
    const taken = await store.take(scope, { expectedRevision: projected.revision, queueItemId: 'old-item' });
    expect(taken.stored.draft).toBeUndefined();
    expect(taken.stored.content).toBe('original');
    expect(taken.stored.createdAt).toBe(50);
    expect(taken.queue.items).toHaveLength(0);
    // The root-agent migration spreads the stored payload; a draft survives it verbatim.
    const migrated: PromptRequest = { input: { text: 'kept', attachments: [], context: [] }, options: { ...options, agentId: 'agent-legacy' } };
    const withDraft = await store.append(scope, randomUUID(), { expectedRevision: taken.queue.revision, content: 'kept', request: migrated, draft: draft('kept') });
    await store.close();
    const migratedStore = open({ dataDir });
    const db = new DatabaseSync(path.join(dataDir, 'host-metadata.sqlite'));
    try {
      const row = z.object({ payload: z.string() }).parse(db.prepare('SELECT payload FROM prompt_queue_item WHERE session_id = ?').get(scope.sessionId));
      const stored = z.looseObject({ request: PromptRequestSchema, draft: QueueOriginalDraftSchema.optional() }).parse(JSON.parse(row.payload));
      expect(stored.request.options.agentId).toBeNull();
      expect(stored.draft).toEqual(draft('kept'));
    } finally {
      db.close();
    }
    const reparsed = await migratedStore.getState(scope);
    expect(reparsed.items).toHaveLength(1);
    expect(reparsed.items[0]?.originalAvailable).toBe(true);
    const migratedQueueItemId = withDraft.items[0]?.queueItemId ?? '';
    expect(reparsed.items[0]?.queueItemId).toBe(migratedQueueItemId);
    const retaken = await migratedStore.take(scope, { expectedRevision: reparsed.revision, queueItemId: migratedQueueItemId });
    expect(retaken.stored.draft).toEqual(draft('kept'));
  });
});
