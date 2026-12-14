import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { canWriteDownloadChunk, createFileDownloadSink, MAX_DOWNLOAD_BYTES, MAX_DOWNLOAD_CHUNK_BYTES, sanitizeDownloadFilename } from './file-download-sink.mjs';

const senderEvent = () => {
  const frame = { parent: null };
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false });
  return { sender, senderFrame: frame };
};

const fixture = async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ohpi-download-'));
  const selected = path.join(directory, 'report.bin');
  await writeFile(selected, 'old');
  const event = senderEvent();
  const choices = [];
  const sink = createFileDownloadSink({
    chooseFile: async (_sender, name) => { choices.push(name); return selected; },
    isAllowed: ({ sender }) => !sender.remote,
    warn: (message) => assert.fail(message),
  });
  t.after(async () => {
    await sink.closeAll();
    await rm(directory, { recursive: true, force: true });
  });
  const ask = (request) => sink.handle(event, request);
  const begin = () => ask({ op: 'open', name: '../sub\\report.bin' });
  const intact = async () => {
    assert.equal(await readFile(selected, 'utf8'), 'old');
    assert.deepEqual(await readdir(directory), ['report.bin']);
  };
  return { directory, selected, event, choices, sink, ask, begin, intact };
};

test('only the approved destination is replaced, after the last bounded write', async (t) => {
  const { event, choices, ask, begin, selected, directory } = await fixture(t);
  const id = await begin();
  assert.deepEqual(choices, ['report.bin']);
  const chunk = Buffer.alloc(MAX_DOWNLOAD_CHUNK_BYTES, 73);
  assert.equal(await ask({ op: 'write', id, chunk }), chunk.length);
  assert.equal(await ask({ op: 'write', id, chunk: Uint8Array.of(4, 0) }), chunk.length + 2);
  assert.equal(await readFile(selected, 'utf8'), 'old');
  assert.equal(await ask({ op: 'finish', id, bytes: chunk.length + 2 }), chunk.length + 2);
  assert.deepEqual(await readFile(selected), Buffer.concat([chunk, Buffer.from([4, 0])]));
  assert.deepEqual(await readdir(directory), ['report.bin']);
  await assert.rejects(ask({ op: 'finish', id, bytes: 0 }), /unavailable/);
  assert.deepEqual(event.sender.eventNames(), []);
  const empty = await begin();
  await ask({ op: 'finish', id: empty, bytes: 0 });
  assert.equal((await readFile(selected)).length, 0);
});

test('other origins, subframes, path injection and stolen tokens cannot write', async (t) => {
  const { sink, event, choices, ask, begin, intact } = await fixture(t);
  const remote = senderEvent();
  remote.sender.remote = true;
  const open = { op: 'open', name: 'report' };
  await assert.rejects(sink.handle(remote, open), /origin/);
  await assert.rejects(sink.handle({ ...event, senderFrame: { parent: event.senderFrame } }, open), /origin/);
  await assert.rejects(ask({ ...open, path: 'unexpected' }), /Invalid/);
  await assert.rejects(ask({ ...open, url: 'https://invalid.example' }), /Invalid/);
  assert.equal(choices.length, 0);
  const id = await begin();
  await assert.rejects(begin(), /progress/);
  await assert.rejects(sink.handle(senderEvent(), { op: 'write', id, chunk: Uint8Array.of(1) }), /unavailable/);
  await ask({ op: 'abort', id });
  await intact();
  assert.equal(sanitizeDownloadFilename('..'), 'file');
  assert.equal(sanitizeDownloadFilename('..\\NUL.txt'), 'file');
  assert.equal(sanitizeDownloadFilename('/tmp/test:stream'), 'teststream');
});

test('cancellation, interrupted writes, short downloads and shutdown clean only the staging file', async (t) => {
  const { event, ask, begin, intact, sink } = await fixture(t);
  const id = await begin();
  await ask({ op: 'write', id, chunk: Uint8Array.of(2) });
  await ask({ op: 'abort', id });
  await intact();
  await assert.rejects(ask({ op: 'write', id: await begin(), chunk: new Uint8Array(MAX_DOWNLOAD_CHUNK_BYTES + 1) }), /failed/);
  await intact();
  await assert.rejects(ask({ op: 'finish', id: await begin(), bytes: 1 }), /failed/);
  await intact();
  for (const name of ['did-start-navigation', 'render-process-gone', 'destroyed']) {
    const token = await begin();
    const write = ask({ op: 'write', id: token, chunk: Uint8Array.of(9) });
    event.sender.emit(name, {}, { isMainFrame: true });
    await assert.rejects(write, /failed/);
    await intact();
  }
  await begin();
  await sink.closeAll();
  await intact();
});

test('navigation while the save dialog is open invalidates the pending selection', async () => {
  const event = senderEvent();
  const dialog = Promise.withResolvers();
  const sink = createFileDownloadSink({ chooseFile: () => dialog.promise, isAllowed: () => true, warn: assert.fail });
  const opened = sink.handle(event, { op: 'open', name: 'file' });
  event.sender.emit('destroyed');
  dialog.resolve('unused');
  assert.equal(await opened, null);
  assert.deepEqual(event.sender.eventNames(), []);
});

test('checks the aggregate limit before writing and bounds pending native dialogs', async () => {
  assert.equal(canWriteDownloadChunk(MAX_DOWNLOAD_BYTES - 1, 1), true);
  assert.equal(canWriteDownloadChunk(MAX_DOWNLOAD_BYTES - 1, 2), false);
  assert.equal(canWriteDownloadChunk(0, MAX_DOWNLOAD_CHUNK_BYTES + 1), false);
  const dialog = Promise.withResolvers();
  const sink = createFileDownloadSink({ chooseFile: () => dialog.promise, isAllowed: () => true, warn: assert.fail });
  const open = () => sink.handle(senderEvent(), { op: 'open', name: 'report' });
  const pending = Array.from({ length: 8 }, open);
  await assert.rejects(open(), /Too many/);
  await sink.closeAll();
  dialog.resolve(null);
  assert.deepEqual(await Promise.all(pending), Array(8).fill(null));
});
