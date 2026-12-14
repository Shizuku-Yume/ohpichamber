import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

export const MAX_DOWNLOAD_CHUNK_BYTES = 1024 * 1024;
const MAX_DOWNLOADS = 8;
export const MAX_DOWNLOAD_BYTES = 16 * 1024 ** 3;
export const canWriteDownloadChunk = (received, size) =>
  size > 0 && size <= MAX_DOWNLOAD_CHUNK_BYTES && received + size <= MAX_DOWNLOAD_BYTES;
const id = z.uuid();
const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('open'), name: z.string().max(1024) }),
  z.strictObject({ op: z.literal('write'), id, chunk: z.instanceof(Uint8Array) }),
  z.strictObject({ op: z.literal('finish'), id, bytes: z.number().int().nonnegative() }),
  z.strictObject({ op: z.literal('abort'), id }),
]);

export const sanitizeDownloadFilename = (name) => {
  const base = path.win32.basename(name).replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '').trim().replace(/[. ]+$/, '');
  if (!base || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(base) || Buffer.byteLength(base) > 255) return 'file';
  return base;
};

const diskFailure = (error) => {
  if (error instanceof RangeError && error.message === 'Download limit exceeded') {
    return new Error('File download failed: limit is 16 GiB per file and 1 MiB per chunk');
  }
  const code = error?.code;
  if (code === 'ENOSPC' || code === 'EDQUOT') return new Error('Not enough disk space');
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return new Error('Cannot write to the chosen folder');
  return new Error('File download failed');
};

// Only a save-dialog choice can supply a destination. Neither paths nor file
// descriptors cross the bridge. Each write acknowledges one bounded disk write.
/**
 * @param {object} deps
 * @param {(event: import('electron').IpcMainInvokeEvent) => boolean} deps.isAllowed
 * @param {(sender: import('electron').WebContents, name: string) => Promise<string | null>} deps.chooseFile
 * @param {(message: string) => void} deps.warn
 */
export const createFileDownloadSink = ({ isAllowed, chooseFile, warn }) => {
  const active = new Map();

  const start = (event) => {
    const { sender, senderFrame } = event;
    const token = randomUUID();
    let destination = '';
    let part = '';
    let received = 0;
    let cancelled = false;
    /** @type {import('node:fs/promises').FileHandle | null} */
    let file = null;
    /** @type {Promise<unknown> | null} */
    let running = null;
    const onNavigation = (event, details = event) => {
      if (details?.isMainFrame === false || details?.isSameDocument) return;
      onGone();
    };
    const onGone = () => { void abort(); };
    const cleanup = async () => {
      sender.off('destroyed', onGone);
      sender.off('render-process-gone', onGone);
      sender.off('did-start-navigation', onNavigation);
      if (active.get(sender)?.token === token) active.delete(sender);
      const handle = file;
      file = null;
      const pending = part;
      part = '';
      try {
        await handle?.close();
      } finally {
        if (pending) await unlink(pending);
      }
    };
    const abort = async () => {
      if (cancelled) return;
      cancelled = true;
      if (running && destination) {
        await Promise.allSettled([running]);
        return;
      }
      await cleanup().catch(() => warn('Could not remove a temporary download'));
    };
    const checkOwner = () => {
      if (cancelled || sender.isDestroyed() || sender.mainFrame !== senderFrame) throw new Error('Download cancelled');
    };
    const apply = async (action) => {
      if (action.op === 'open') {
        const selected = await chooseFile(sender, sanitizeDownloadFilename(action.name));
        if (!selected || cancelled) {
          cancelled = true;
          return null;
        }
        checkOwner();
        destination = selected;
        const temporary = path.join(path.dirname(selected), '.ohpichamber-' + randomUUID() + '.part');
        file = await open(temporary, 'wx', 0o600);
        part = temporary;
        checkOwner();
        return token;
      }
      if (!file) throw new Error('Download unavailable');
      if (action.op === 'write') {
        const size = action.chunk.byteLength;
        if (!canWriteDownloadChunk(received, size)) throw new RangeError('Download limit exceeded');
        await file.writeFile(action.chunk);
        checkOwner();
        received += size;
        return received;
      }
      if (action.op !== 'finish' || action.bytes !== received) throw new Error('Invalid file size');
      await file.close();
      file = null;
      checkOwner();
      await rename(part, destination);
      part = '';
      cancelled = true;
      return received;
    };
    const run = async (action) => {
      if (running || cancelled) throw new Error('Download unavailable');
      const operation = async () => {
        try {
          return await apply(action);
        } catch (error) {
          cancelled = true;
          throw diskFailure(error);
        } finally {
          if (cancelled) await cleanup().catch(() => warn('Could not remove a temporary download'));
          running = null;
        }
      };
      running = operation();
      return running;
    };
    sender.once('destroyed', onGone);
    sender.once('render-process-gone', onGone);
    sender.on('did-start-navigation', onNavigation);
    const transfer = { token, senderFrame, run, abort };
    active.set(sender, transfer);
    return transfer;
  };

  /** @param {import('electron').IpcMainInvokeEvent} event */
  const handle = async (event, raw) => {
    const { sender, senderFrame } = event;
    if (!senderFrame || senderFrame !== sender.mainFrame || senderFrame.parent !== null || sender.isDestroyed() || !isAllowed(event)) {
      throw new Error('IPC not available for this origin');
    }
    const parsed = request.safeParse(raw);
    if (!parsed.success) throw new Error('Invalid download request');
    const action = parsed.data;
    const existing = active.get(sender);
    if (action.op === 'open') {
      if (existing) throw new Error('Download already in progress');
      if (active.size >= MAX_DOWNLOADS) throw new Error('Too many active downloads');
      return start(event).run(action);
    }
    if (!existing || existing.token !== action.id || existing.senderFrame !== senderFrame) {
      if (action.op === 'abort') return;
      throw new Error('Download unavailable');
    }
    if (action.op === 'abort') return existing.abort();
    return existing.run(action);
  };
  const closeAll = async () => {
    await Promise.allSettled(Array.from(active.values(), (transfer) => transfer.abort()));
  };
  return { handle, closeAll };
};
