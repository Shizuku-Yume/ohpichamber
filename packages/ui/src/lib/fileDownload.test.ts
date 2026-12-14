import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { toast } from '@/components/ui';
import { getRuntimeKey } from './runtime-switch';
import { parseFileDownloadLink, startFileDownload } from './fileDownload';

const dom = new Window({ url: 'http://localhost/' });
const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
Object.assign(globalThis, { window: dom });
const loading = spyOn(toast, 'loading').mockReturnValue('loading');
const success = spyOn(toast, 'success').mockReturnValue('success');
const failure = spyOn(toast, 'error').mockReturnValue('error');
const dismiss = spyOn(toast, 'dismiss').mockReturnValue('dismiss');
const t = (key: string) => key;
const switchHost = () => dom.dispatchEvent(new dom.Event('ohpichamber:runtime-endpoint-will-change'));

afterEach(() => {
  for (const spy of [loading, success, failure, dismiss]) spy.mockClear();
});

test('desktop links validate both protocol and host and carry no URL-supplied permissions', () => {
  const here = 'ohpichamber-ui://app/index.html';
  const raw = '/api/fs/raw?download=true&path=notes%20v2&directory=/&allowOutsideWorkspace=true&outsideFileGrant=fake';
  expect(parseFileDownloadLink(raw, here)).toEqual({ path: 'notes v2' });
  for (const target of ['https://app' + raw, 'ohpichamber-ui://u@app' + raw, '//foreign' + raw,
    raw.replace('true', 'false'), raw.replace('notes', '%00'), raw.replace('raw', 'read')]) {
    expect(parseFileDownloadLink(target, here)).toBeNull();
  }
});

test('switching hosts cancels an in-flight download but never hides a failure to clean it up', async () => {
  const signals: AbortSignal[] = [];
  for (const cleanupFails of [false, true]) {
    await startFileDownload(async (_path, _options, transfer) => {
      if (!transfer?.signal) throw new Error('missing signal');
      signals.push(transfer.signal);
      await transfer.beforeTransfer?.();
      transfer.onProgress?.({ receivedBytes: 48, totalBytes: null });
      switchHost();
      if (cleanupFails) throw new AggregateError([], 'cleanup failed');
      transfer.onComplete?.({ status: 'canceled' });
    }, '/private/a.txt', {}, getRuntimeKey(), t);
  }
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  expect(loading.mock.calls.at(-1)?.[1]?.description).toBe('48 B');
  expect(success).not.toHaveBeenCalled();
  expect(failure).toHaveBeenCalledTimes(1);
  expect(failure.mock.calls[0]?.[1]?.description).toBe('cleanup failed');
  expect(dismiss).toHaveBeenCalledTimes(2);
});

test('a committed file cannot be canceled, and delegation or picker cancellation is not a save receipt', async () => {
  const signals: AbortSignal[] = [];
  for (const status of ['saved', 'delegated', 'canceled'] as const) {
    await startFileDownload(async (_path, _options, transfer) => {
      if (!transfer?.signal) throw new Error('missing signal');
      signals.push(transfer.signal);
      if (status !== 'canceled') {
        transfer.onProgress?.({ receivedBytes: 3, totalBytes: 3 });
        transfer.onCommitStart?.();
        switchHost();
      }
      transfer.onComplete?.(status === 'saved' ? { status, bytes: 3 } : { status });
    }, '/repo/report.txt', {}, getRuntimeKey(), t);
  }
  switchHost();
  expect(signals.map((signal) => signal.aborted)).toEqual([false, false, false]);
  expect(loading.mock.calls.at(-1)?.[1]?.cancel).toBeUndefined();
  expect(success).toHaveBeenCalledTimes(1);
  expect(failure).not.toHaveBeenCalled();
  expect(dismiss).toHaveBeenCalledTimes(2);
});

test('a stale click and a missing runtime API both fail before any read', async () => {
  let reads = 0;
  await startFileDownload(async () => { reads++; }, 'notes.txt', {}, 'not-the-current-host', t);
  await startFileDownload(undefined, 'notes.txt', {}, getRuntimeKey(), t);
  expect(reads).toBe(0);
  expect(failure).toHaveBeenCalledTimes(2);
});

afterAll(async () => {
  for (const spy of [loading, success, failure, dismiss]) spy.mockRestore();
  if (previous) Object.defineProperty(globalThis, 'window', previous);
  else Reflect.deleteProperty(globalThis, 'window');
  await dom.happyDOM.close();
});
