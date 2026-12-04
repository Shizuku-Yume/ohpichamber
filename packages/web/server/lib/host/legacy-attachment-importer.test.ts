import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { AttachmentStore } from './attachment-store.js';
import { createAttachmentStore } from './attachment-store.js';
import type { LegacyAttachmentInput, LegacyResolvedWorkspaceScope } from './legacy-attachment-importer.js';
import { createLegacyAttachmentImporter } from './legacy-attachment-importer.js';
import { z } from 'zod';
import { openHostMetadataDatabase } from './metadata-sqlite.js';

const queueScope = { sessionId: 'session', projectId: 'project', workspaceId: 'workspace' };
const local = (bytes = Buffer.from('queued text'), extra: Partial<LegacyAttachmentInput> = {}): LegacyAttachmentInput => ({
  id: 'legacy',
  filename: 'queued.txt',
  mimeType: 'text/plain',
  size: bytes.length,
  source: 'local',
  dataUrl: `data:text/plain;base64,${bytes.toString('base64')}`,
  ...extra,
});

interface ImporterFixture {
  store: AttachmentStore;
  database: DatabaseSync;
  dir: string;
  cwd: string;
  sibling: string;
  privateScope: LegacyResolvedWorkspaceScope;
  importAttachment: ReturnType<typeof createLegacyAttachmentImporter>;
  maxBytes: number;
  resolveWorkspaceScope: (workspaceId: string) => Promise<LegacyResolvedWorkspaceScope | null>;
}

const fixtures: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of fixtures.splice(0)) await cleanup();
});

async function fixture(): Promise<ImporterFixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-attachments-'));
  const cwd = path.join(dir, 'workspace');
  const sibling = path.join(dir, 'workspace-other');
  await fs.mkdir(cwd);
  await fs.mkdir(sibling);
  const database = openHostMetadataDatabase({ dataDir: dir }).db;
  const store = createAttachmentStore({ database, storageDirectory: path.join(dir, 'attachments') });
  fixtures.push(async () => {
    await store.close();
    database.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const privateScope = { ...queueScope, agentDirectoryId: 'agent-dir', cwd };
  const maxBytes = 1024;
  const resolveWorkspaceScope = async (workspaceId: string): Promise<LegacyResolvedWorkspaceScope | null> => workspaceId === 'workspace' ? privateScope : null;
  return { store, database, dir, cwd, sibling, privateScope, maxBytes, resolveWorkspaceScope, importAttachment: createLegacyAttachmentImporter({ store, maxBytes, resolveWorkspaceScope }) };
}
const count = (database: DatabaseSync): number =>
  z.object({ count: z.number() }).parse(database.prepare('SELECT COUNT(*) AS count FROM host_attachments').get()).count;

describe('legacy attachment importer', () => {
  it('legacy local dataURL becomes durable opaque original bytes, not a path or legacy ID', async () => {
    const f = await fixture();
    const uploaded = await f.importAttachment(queueScope, local());
    expect(uploaded.attachmentId).toMatch(/^att_/);
    expect(uploaded.uri).toBe(`attachment://${uploaded.attachmentId}`);
    expect('createdAt' in uploaded).toBe(false);
    expect(JSON.stringify(uploaded).includes(f.dir)).toBe(false);
    const [reference] = await f.store.resolveAttachments(f.privateScope, [uploaded]);
    expect(reference).toBeDefined();
    if (!reference) throw new Error('stored attachment must resolve');
    expect(await fs.readFile(reference.path)).toEqual(Buffer.from('queued text'));
    await f.store.close();
    const restarted = createAttachmentStore({ database: f.database, storageDirectory: path.join(f.dir, 'attachments') });
    fixtures.push(() => restarted.close());
    const [persisted] = await restarted.resolveAttachments(f.privateScope, [uploaded]);
    expect(persisted?.attachmentId).toBe(uploaded.attachmentId);
  });

  it('server attachment is read only through Host-owned lexical and canonical roots', async () => {
    const f = await fixture();
    const filename = path.join(f.cwd, 'original.txt');
    const bytes = Buffer.from('server upload');
    await fs.writeFile(filename, bytes);
    const legacy = local(bytes, { source: 'server', serverPath: filename, dataUrl: `file://${filename}` });
    const uploaded = await f.importAttachment(queueScope, legacy);
    const [reference] = await f.store.resolveAttachments(f.privateScope, [uploaded]);
    if (!reference) throw new Error('stored attachment must resolve');
    expect(await fs.readFile(reference.path)).toEqual(bytes);
    const other = path.join(f.sibling, 'original.txt');
    await fs.writeFile(other, bytes);
    await expect(f.importAttachment(queueScope, { ...legacy, serverPath: other })).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    await fs.symlink(other, path.join(f.cwd, 'escape.txt'));
    await expect(f.importAttachment(queueScope, { ...legacy, serverPath: path.join(f.cwd, 'escape.txt') })).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    expect(count(f.database)).toBe(1);
  });

  it('forged ownership, URLs, corrupted base64, sizes and traversal cannot create attachments', async () => {
    const f = await fixture();
    const forged: LegacyAttachmentInput[] = [
      local(undefined, { dataUrl: 'https://example.invalid/file' }),
      local(undefined, { dataUrl: 'data:text/plain;base64,aGVsbG8$' }),
      local(undefined, { dataUrl: 'data:text/plain;base64,AB==' }),
      local(undefined, { mimeType: 'text/html', dataUrl: 'data:text/plain;base64,aGVsbG8=' }),
      local(undefined, { filename: '../secret' }),
      local(undefined, { size: 2000 }),
    ];
    for (const attachment of forged) {
      await expect(f.importAttachment(queueScope, attachment)).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    }
    await expect(f.importAttachment({ ...queueScope, projectId: 'other' }, local())).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    await expect(f.importAttachment({ ...queueScope, agentDirectoryId: 'other' }, local())).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    await expect(f.importAttachment({ ...queueScope, workspaceId: 'unknown' }, local())).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    expect(count(f.database)).toBe(0);
  });

  it('missing or changed server bytes preserve failure instead of importing an empty attachment', async () => {
    const f = await fixture();
    const filename = path.join(f.cwd, 'missing.txt');
    const legacy = local(undefined, { source: 'server', serverPath: filename, dataUrl: `file://${filename}` });
    await expect(f.importAttachment(queueScope, legacy)).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    await fs.writeFile(filename, 'short');
    await expect(f.importAttachment(queueScope, legacy)).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    const closedStoreImporter = createLegacyAttachmentImporter({ store: f.store, maxBytes: f.maxBytes, resolveWorkspaceScope: f.resolveWorkspaceScope });
    await f.store.close();
    await expect(closedStoreImporter(queueScope, local())).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    expect(count(f.database)).toBe(0);
  });

  it('same-size file replacement during read cannot acquire upload authority', async () => {
    const f = await fixture();
    const filename = path.join(f.cwd, 'queued.txt');
    const replacement = path.join(f.cwd, 'replacement.txt');
    const bytes = Buffer.from('queued text');
    await fs.writeFile(filename, bytes);
    await fs.writeFile(replacement, bytes);
    let replaced = false;
    const importer = createLegacyAttachmentImporter({
      store: f.store,
      maxBytes: f.maxBytes,
      resolveWorkspaceScope: f.resolveWorkspaceScope,
      fsPromises: {
        realpath: fs.realpath,
        stat: fs.stat,
        open: async (...args: Parameters<typeof fs.open>) => {
          const handle = await fs.open(...args);
          const originalRead = handle.read.bind(handle);
          const read: typeof handle.read = async (...readArgs: Parameters<typeof handle.read>) => {
            const result = await originalRead(...readArgs);
            if (!replaced) {
              replaced = true;
              await fs.rename(replacement, filename);
            }
            return result;
          };
          return Object.assign(handle, { read });
        },
      },
    });
    await expect(importer(queueScope, local(bytes, { source: 'server', serverPath: filename, dataUrl: `file://${filename}` }))).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
    expect(replaced).toBe(true);
    expect(count(f.database)).toBe(0);
  });
});
