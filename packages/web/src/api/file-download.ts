import type { FileDownloadResult, FileDownloadTransfer } from '@ohpichamber/ui/lib/api/types';
import { getDesktopBridge } from '@ohpichamber/ui/lib/desktopBridge';
import { shareFileFromNativeApp } from '@ohpichamber/ui/lib/nativeFileShare';
import { getRuntimeSwitchRevision } from '@ohpichamber/ui/lib/runtime-switch';

const CHUNK_BYTES = 1024 * 1024;

// A Markdown link identifies an existing runtime file, never a new server or
// an outside-workspace permission. The caller supplies any grants separately.
export const parseFileDownloadLink = (href: string, windowHref: string): { path: string } | null => {
  try {
    const current = new URL(windowHref);
    const target = new URL(href, current);
    if (!['http:', 'https:', 'ohpichamber-ui:'].includes(current.protocol)
      || target.protocol !== current.protocol || target.host !== current.host || target.username || target.password
      || target.pathname !== '/api/fs/raw' || target.searchParams.get('download') !== 'true') return null;
    const path = target.searchParams.get('path');
    return path && !path.includes('\0') ? { path } : null;
  } catch {
    return null;
  }
};

type Sink = {
  write: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>;
  finish: (received: number, type: string) => Promise<FileDownloadResult>;
  abort: () => Promise<void>;
};

type BrowserWindow = Window & {
  Capacitor?: { isNativePlatform?: () => boolean };
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
};

const chooseSink = async (name: string): Promise<Sink | null> => {
  const desktop = getDesktopBridge()?.fileDownload;
  if (desktop) {
    const id = await desktop.open(name);
    if (!id) return null;
    return {
      write: async (chunk) => { await desktop.write(id, chunk); },
      finish: async (bytes) => {
        await desktop.finish(id, bytes);
        return { status: 'saved', bytes };
      },
      abort: () => desktop.abort(id),
    };
  }
  const browser: BrowserWindow | undefined = typeof window === 'undefined' ? undefined : window;
  const native = browser?.Capacitor?.isNativePlatform?.() === true;
  if (!native && browser?.showSaveFilePicker) {
    const file = await browser.showSaveFilePicker({ suggestedName: name });
    const stream = await file.createWritable();
    return {
      write: (chunk) => stream.write(chunk),
      finish: async (bytes) => {
        await stream.close();
        return { status: 'saved', bytes };
      },
      abort: () => stream.abort(),
    };
  }
  // Native share sheets and browsers without a writable file handle need a Blob.
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  return {
    write: async (chunk) => { chunks.push(chunk); },
    finish: async (_bytes, type) => {
      const file = new File(chunks, name, { type });
      if (native) {
        await shareFileFromNativeApp(file);
      } else {
        const link = document.createElement('a');
        const url = URL.createObjectURL(file);
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        try { link.click(); } finally {
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 100);
        }
      }
      return { status: 'delegated' };
    },
    abort: async () => { chunks.length = 0; },
  };
};

const contentLength = (response: Response): number | null => {
  const value = response.headers.get('content-length');
  const encoding = response.headers.get('content-encoding');
  if ((encoding && encoding !== 'identity') || !value || !/^\d+$/.test(value)) return null;
  const length = Number(value);
  return Number.isSafeInteger(length) ? length : null;
};

const transferBody = async (response: Response, sink: Sink, transfer: FileDownloadTransfer): Promise<number> => {
  const { signal, onProgress } = transfer;
  if (response.status === 200 && !response.body && contentLength(response) === 0) {
    onProgress?.({ receivedBytes: 0, totalBytes: 0 });
    return 0;
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error('Download failed (' + response.status + ')');
  }
  const totalBytes = contentLength(response);
  let receivedBytes = 0;
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    onProgress?.({ receivedBytes, totalBytes });
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      for (let offset = 0; offset < value.length; offset += CHUNK_BYTES) {
        signal?.throwIfAborted();
        const chunk = value.slice(offset, offset + CHUNK_BYTES);
        if (totalBytes !== null && receivedBytes + chunk.length > totalBytes) throw new Error('Unexpected download size');
        await sink.write(chunk);
        receivedBytes += chunk.length;
        onProgress?.({ receivedBytes, totalBytes });
      }
    }
    signal?.throwIfAborted();
    if (totalBytes !== null && totalBytes !== receivedBytes) throw new Error('Incomplete download');
    return receivedBytes;
  } catch (error) {
    abort();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
};

export const downloadRuntimeFile = async (
  name: string,
  fetchFile: () => Promise<Response>,
  transfer: FileDownloadTransfer = {},
): Promise<FileDownloadResult> => {
  const revision = getRuntimeSwitchRevision();
  let sink: Sink | null = null;
  let committing = false;
  try {
    transfer.signal?.throwIfAborted();
    sink = await chooseSink(name);
    if (!sink) return { status: 'canceled' };
    transfer.signal?.throwIfAborted();
    await transfer.beforeTransfer?.();
    transfer.signal?.throwIfAborted();
    if (revision !== getRuntimeSwitchRevision()) throw new Error('The active host changed before the download');
    const response = await fetchFile();
    const bytes = await transferBody(response, sink, transfer);
    transfer.signal?.throwIfAborted();
    committing = true;
    transfer.onCommitStart?.();
    return await sink.finish(bytes, response.headers.get('content-type') || 'application/octet-stream');
  } catch (error) {
    try {
      await sink?.abort();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Could not clean up the download');
    }
    if ((!committing && transfer.signal?.aborted) || (error instanceof Error && error.name === 'AbortError')) {
      return { status: 'canceled' };
    }
    throw error;
  }
};
